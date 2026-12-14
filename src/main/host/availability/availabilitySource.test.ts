import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { officeProfileChanges, POWER_SETTINGS, restoreChanges } from '@shared/availability'
import type { AuditEvent } from '../audit'
import { WINDOWS_RUN_NAME } from '../autostart/windows'
import { AVAILABILITY_UNSUPPORTED_MESSAGE, createAvailabilitySource } from './availabilitySource'
import { bootLogPath, readHostStarts, recordHostStart } from './bootLog'
import { createFakeAvailability } from './fakeAvailability'
import type { FakeAvailabilityState } from './fakeAvailability'
import type { PowercfgRun } from './powerActions'
import { probeScriptContent } from './probe'

const SCHEME = '381b4222-f694-41f0-9685-ff5bb260df2e'
const NOW = new Date(2026, 11, 13, 10, 0).getTime()

/** `powercfg` falso de solo lectura: todo con corriente a 0 (el perfil oficina) salvo la tapa. */
const powercfg: PowercfgRun = async (args) => {
  if (args[0] === '/getactivescheme') return `GUID: ${SCHEME}  (Equilibrado)`
  const def = POWER_SETTINGS.find((d) => d.setting === args[3])
  if (args[0] !== '/qh' || !def) throw new Error('solo lectura')
  return `x: 0x00000000 0xffffffff\nAC: 0x0000000${def.id === 'lid' ? 1 : 0}\nDC: 0x0000012c\n`
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orquesta-availability-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('createAvailabilitySource', () => {
  it('fuera de Windows: sin lectura y las acciones fallan', async () => {
    const source = createAvailabilitySource({
      platform: 'linux',
      userDataDir: dir,
      tailscale: async () => null,
      autostartEnabled: () => null
    })
    expect(await source.read()).toBeNull()
    await expect(source.applyOffice([])).rejects.toThrow(AVAILABILITY_UNSUPPORTED_MESSAGE)
  })

  it('junta el PowerShell, powercfg, la copia, Tailscale y el arranque con el sistema', async () => {
    const boot = new Date(2026, 11, 13, 4, 6, 30).getTime()
    writeFileSync(join(dir, 'host.json'), JSON.stringify({ powerBackup: { at: 5, scheme: SCHEME, ac: { lid: 1, display: 600 } } }))
    const probe = async (): Promise<string> =>
      JSON.stringify({
        reboot: [0, 0, 1],
        hours: [9, 0],
        arso: [-1, -1],
        bitlocker: 1,
        run: [1, -1],
        pwr: [1, 0.8, 0],
        ev: [
          ['l', boot - 3600_000, null],
          ['r', boot - 60_000, 'MoUsoCoreWorker.exe'],
          ['b', boot, null],
          ['l', boot + 111_000, null]
        ]
      })
    const source = createAvailabilitySource({
      platform: 'win32',
      userDataDir: dir,
      tailscale: async () => ({ unattended: true, keyExpiry: null, keyExpiryDisabled: true }),
      autostartEnabled: () => true,
      probe,
      powercfg,
      now: () => NOW,
      skipBootLog: true
    })
    const value = await source.read()
    expect(value).toMatchObject({
      at: NOW,
      rebootPending: true,
      activeHours: { start: 9, end: 0 },
      arso: 'on',
      bitlocker: 'on',
      tailscale: { unattended: true, keyExpiryDisabled: true },
      autostart: { enabled: true, runKey: true, approved: true },
      power: { source: 'ac', batteryPercent: 80, onBatterySince: null, backup: { lid: 1, display: 600 }, backupAt: 5 }
    })
    expect(value?.power.settings?.lid).toEqual({ ac: 1, dc: 300 })
    expect(value?.boots).toEqual([
      { at: boot, cause: 'update', by: 'MoUsoCoreWorker.exe', sessionOpen: null, sessionAt: boot + 111_000, hostAt: null }
    ])
    expect(value?.standby).toHaveLength(7)
  })

  it('una copia de otro plan no cuenta; sin PowerShell ni powercfg, null', async () => {
    const otherScheme = '00000000-0000-0000-0000-000000000001'
    writeFileSync(join(dir, 'host.json'), JSON.stringify({ powerBackup: { at: 5, scheme: otherScheme, ac: { lid: 1 } } }))
    const base = {
      platform: 'win32' as const,
      userDataDir: dir,
      tailscale: async () => null,
      autostartEnabled: () => null,
      skipBootLog: true
    }
    const only = await createAvailabilitySource({ ...base, probe: async () => null, powercfg }).read()
    expect(only?.power.backup).toBeNull()
    expect(only?.boots).toEqual([])
    const none = await createAvailabilitySource({
      ...base,
      probe: async () => null,
      powercfg: async () => {
        throw new Error('ENOENT')
      }
    }).read()
    expect(none).toBeNull()
  })
})

describe('disponibilidad falsa de los e2e (`ORQUESTA_FAKE_AVAILABILITY`)', () => {
  it('lee el archivo y el powercfg falso escribe en él: aplicar y restaurar dejan los valores exactos y se anotan', async () => {
    const file = join(dir, 'availability.json')
    const state: FakeAvailabilityState = {
      probe: { reboot: [1, 0, 0], hours: [9, 0], arso: [-1, -1], bitlocker: 1, run: [1, -1], pwr: [1, 0.9, 9], ev: [] },
      scheme: SCHEME,
      ac: { display: 1800, lockDisplay: 30, sleep: 10800, unattendedSleep: 120, lid: 1 },
      dc: { display: 300, lockDisplay: 30, sleep: 7200, unattendedSleep: 120, lid: 1 },
      tailscale: { unattended: false, keyExpiry: null, keyExpiryDisabled: true }
    }
    writeFileSync(file, JSON.stringify(state))
    writeFileSync(join(dir, 'host.json'), JSON.stringify({ machineId: 'm-1' }))
    const audit: AuditEvent[] = []
    const source = createAvailabilitySource({
      platform: 'win32',
      userDataDir: dir,
      autostartEnabled: () => true,
      audit: (event) => audit.push(event),
      skipBootLog: true,
      // El PowerShell, `powercfg` y Tailscale, del archivo.
      ...createFakeAvailability(file)
    })
    const before = await source.read()
    expect(before).toMatchObject({ rebootPending: true, tailscale: { unattended: false }, power: { backup: null } })
    expect(before?.power.settings?.lockDisplay).toEqual({ ac: 30, dc: 30 })

    const plan = officeProfileChanges(before?.power.settings ?? null)
    expect(plan).toHaveLength(5)
    await source.applyOffice(plan)
    const applied = JSON.parse(readFileSync(file, 'utf8')) as FakeAvailabilityState
    expect(applied.ac).toEqual({ display: 0, lockDisplay: 0, sleep: 0, unattendedSleep: 0, lid: 0 })
    expect(applied.dc).toEqual(state.dc)
    const after = await source.read()
    expect(after?.power.backup).toEqual(state.ac)

    await source.restore(restoreChanges(after?.power.settings ?? null, after?.power.backup ?? null))
    const restored = JSON.parse(readFileSync(file, 'utf8')) as FakeAvailabilityState
    expect(restored.ac).toEqual(state.ac)
    expect(restored.dc).toEqual(state.dc)
    expect((await source.read())?.power.backup).toBeNull()
    expect(audit.map((e) => e.event === 'power-profile' && [e.action, Object.keys(e.changes).length, e.deviceId])).toEqual([
      ['apply', 5, null],
      ['restore', 5, null]
    ])
  })
})

describe('script del PowerShell', () => {
  it('con BOM, el nombre de la clave Run del anfitrión y sin escribir nada', () => {
    const script = probeScriptContent()
    expect(script.charCodeAt(0)).toBe(0xfeff)
    expect(script).toContain(`$runName = '${WINDOWS_RUN_NAME}'`)
    // Solo lectura: ni Set-ItemProperty, ni New-Item, ni powercfg, ni la contraseña de Autologon.
    for (const forbidden of ['Set-ItemProperty', 'New-ItemProperty', 'Remove-Item', 'New-Item ', 'powercfg', 'DefaultPassword']) {
      expect(script.includes(forbidden), forbidden).toBe(false)
    }
  })
})

describe('registro de arranques del anfitrión', () => {
  it('apunta el primer arranque del anfitrión tras cada arranque de Windows', async () => {
    const first = await recordHostStart(dir, { now: () => 1_000_000, uptime: () => 100 })
    expect(first).toEqual({ boot: 900_000, host: 1_000_000 })
    // El mismo arranque de Windows (el anfitrión se reinicia): no se apunta otra vez.
    expect(await recordHostStart(dir, { now: () => 1_500_000, uptime: () => 600 })).toBeNull()
    // Otro arranque.
    await recordHostStart(dir, { now: () => 9_000_000, uptime: () => 60 })
    expect(await readHostStarts(dir)).toEqual([
      { boot: 900_000, host: 1_000_000 },
      { boot: 8_940_000, host: 9_000_000 }
    ])
    expect(readFileSync(bootLogPath(dir), 'utf8').split('\n').filter(Boolean)).toHaveLength(2)
  })
})
