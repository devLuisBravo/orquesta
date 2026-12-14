import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { POWER_SETTINGS } from '@shared/availability'
import type { PowerChange, PowerSettingId } from '@shared/availability'
import type { AuditEvent } from '../audit'
import { parsePowerBackup, readPowerBackup } from '../hostLock'
import { withRequestOrigin } from '../requestOrigin'
import {
  POWER_NOTHING_TO_RESTORE_MESSAGE,
  POWER_PLAN_STALE_MESSAGE,
  powercfgPath,
  PowerActions,
  readActiveScheme,
  readPowerSettings
} from './powerActions'
import type { PowercfgRun } from './powerActions'

const SCHEME = '381b4222-f694-41f0-9685-ff5bb260df2e'
const hex = (n: number): string => `0x${n.toString(16).padStart(8, '0')}`

/**
 * `powercfg` falso: un plan en memoria con sus valores con corriente y con batería. Nunca toca el plan de energía de
 * verdad. `stuck`: ajustes que no cambian al escribirlos (para probar la comprobación).
 */
function fakePowercfg(
  ac: Record<PowerSettingId, number>,
  options: { stuck?: PowerSettingId[]; unreadable?: PowerSettingId[] } = {}
) {
  const values = { ...ac }
  const dc: Record<PowerSettingId, number> = { display: 300, lockDisplay: 30, sleep: 7200, unattendedSleep: 120, lid: 1 }
  const calls: string[][] = []
  const run: PowercfgRun = async (args) => {
    calls.push(args)
    const [command, scheme, subgroup, setting, value] = args
    if (command === '/getactivescheme') return `GUID de plan de energía: ${SCHEME}  (Equilibrado)\r\n`
    if (command === '/setactive') return ''
    const def = POWER_SETTINGS.find((d) => d.subgroup === subgroup && d.setting === setting)
    if (!def || (scheme !== SCHEME && scheme !== 'SCHEME_CURRENT')) throw new Error('Parámetros no válidos.')
    if (command === '/qh') {
      if (options.unreadable?.includes(def.id)) throw new Error('Parámetros no válidos.')
      return [
        `GUID de plan de energía: ${SCHEME}  (Equilibrado)`,
        `      Mínima configuración posible: 0x00000000`,
        `      Máxima configuración posible: 0xffffffff`,
        `    Índice de configuración de corriente alterna actual: ${hex(values[def.id])}`,
        `    Índice de configuración de corriente continua actual: ${hex(dc[def.id])}`
      ].join('\r\n')
    }
    if (command === '/setacvalueindex') {
      if (!options.stuck?.includes(def.id)) values[def.id] = Number(value)
      return ''
    }
    throw new Error(`Inesperado: ${args.join(' ')}`)
  }
  return { run, calls, values, dc }
}

const LAPTOP = { display: 1800, lockDisplay: 60, sleep: 1800, unattendedSleep: 120, lid: 1 }
const OFFICE_PLAN: PowerChange[] = [
  { id: 'display', from: 1800, to: 0 },
  { id: 'lockDisplay', from: 60, to: 0 },
  { id: 'sleep', from: 1800, to: 0 },
  { id: 'unattendedSleep', from: 120, to: 0 },
  { id: 'lid', from: 1, to: 0 }
]

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orquesta-power-'))
  writeFileSync(join(dir, 'host.json'), JSON.stringify({ machineId: 'm-1', extra: { keep: true } }))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const hostJson = (): Record<string, unknown> => JSON.parse(readFileSync(join(dir, 'host.json'), 'utf8')) as Record<string, unknown>

describe('lectura', () => {
  it('el plan activo y los ajustes por índice (también los ocultos, con /qh)', async () => {
    const fake = fakePowercfg(LAPTOP)
    expect(await readActiveScheme(fake.run)).toBe(SCHEME)
    const settings = await readPowerSettings(fake.run, SCHEME)
    expect(settings.lockDisplay).toEqual({ ac: 60, dc: 30 })
    expect(settings.lid).toEqual({ ac: 1, dc: 1 })
    expect(fake.calls).toContainEqual(['/qh', SCHEME, 'SUB_VIDEO', 'VIDEOCONLOCK'])
    expect(fake.calls).toContainEqual(['/qh', SCHEME, 'SUB_SLEEP', 'UNATTENDSLEEP'])
  })

  it('sin powercfg: sin leer', async () => {
    const run: PowercfgRun = async () => {
      throw new Error('ENOENT')
    }
    expect(await readActiveScheme(run)).toBeNull()
    expect((await readPowerSettings(run)).display).toEqual({ ac: null, dc: null })
  })

  it('powercfg por su ruta de Windows', () => {
    expect(powercfgPath({ SystemRoot: 'D:\\Win' })).toBe(join('D:\\Win', 'System32', 'powercfg.exe'))
  })
})

describe('perfil oficina', () => {
  it('guarda la copia, cambia solo con corriente, activa el plan, lo comprueba y lo anota', async () => {
    const fake = fakePowercfg(LAPTOP)
    const audit: AuditEvent[] = []
    const actions = new PowerActions({ userDataDir: dir, run: fake.run, audit: (e) => audit.push(e), now: () => 1234 })
    await actions.applyOffice(OFFICE_PLAN)

    expect(fake.values).toEqual({ display: 0, lockDisplay: 0, sleep: 0, unattendedSleep: 0, lid: 0 })
    // Con batería, nada: ni una llamada de corriente continua.
    expect(fake.calls.some((c) => c[0] === '/setdcvalueindex')).toBe(false)
    expect(fake.calls).toContainEqual(['/setacvalueindex', SCHEME, 'SUB_BUTTONS', 'LIDACTION', '0'])
    expect(fake.calls).toContainEqual(['/setactive', 'SCHEME_CURRENT'])
    // La copia, con el resto de host.json intacto.
    expect(hostJson()).toEqual({
      machineId: 'm-1',
      extra: { keep: true },
      powerBackup: { at: 1234, scheme: SCHEME, ac: LAPTOP }
    })
    expect(audit).toEqual([
      {
        event: 'power-profile',
        action: 'apply',
        changes: { display: '1800→0', lockDisplay: '60→0', sleep: '1800→0', unattendedSleep: '120→0', lid: '1→0' },
        deviceId: null
      }
    ])
  })

  it('el registro dice qué dispositivo lo pidió (el de la petición en curso)', async () => {
    const fake = fakePowercfg(LAPTOP)
    const audit: AuditEvent[] = []
    const actions = new PowerActions({ userDataDir: dir, run: fake.run, audit: (e) => audit.push(e) })
    await withRequestOrigin({ deviceId: 'dev-casa' }, () => actions.applyOffice(OFFICE_PLAN))
    const back = OFFICE_PLAN.map((c) => ({ id: c.id, from: c.to, to: c.from }))
    await withRequestOrigin({ deviceId: null }, () => actions.restore(back))
    expect(audit.map((e) => e.event === 'power-profile' && [e.action, e.deviceId])).toEqual([
      ['apply', 'dev-casa'],
      ['restore', null]
    ])
  })

  it('si el plan ya no es el que se enseñó, no toca nada', async () => {
    const fake = fakePowercfg({ ...LAPTOP, display: 600 })
    const actions = new PowerActions({ userDataDir: dir, run: fake.run })
    await expect(actions.applyOffice(OFFICE_PLAN)).rejects.toThrow(POWER_PLAN_STALE_MESSAGE)
    expect(fake.calls.some((c) => c[0] === '/setacvalueindex')).toBe(false)
    expect(hostJson()['powerBackup']).toBeUndefined()
  })

  it('ya aplicado: nada que hacer (plan vacío)', async () => {
    const fake = fakePowercfg({ display: 0, lockDisplay: 0, sleep: 0, unattendedSleep: 0, lid: 0 })
    await new PowerActions({ userDataDir: dir, run: fake.run }).applyOffice([])
    expect(fake.calls.some((c) => c[0] === '/setacvalueindex' || c[0] === '/setactive')).toBe(false)
    expect(hostJson()['powerBackup']).toBeUndefined()
  })

  it('un ajuste que no cambia: falla diciendo cuál, anota solo lo que cambió y la copia queda para restaurar', async () => {
    const fake = fakePowercfg(LAPTOP, { stuck: ['lid'] })
    const audit: AuditEvent[] = []
    const actions = new PowerActions({ userDataDir: dir, run: fake.run, audit: (e) => audit.push(e) })
    await expect(actions.applyOffice(OFFICE_PLAN)).rejects.toThrow(/lid/)
    expect(await readPowerBackup(dir)).toMatchObject({ scheme: SCHEME, ac: LAPTOP })
    expect(audit).toEqual([
      {
        event: 'power-profile',
        action: 'apply',
        changes: { display: '1800→0', lockDisplay: '60→0', sleep: '1800→0', unattendedSleep: '120→0' },
        deviceId: null
      }
    ])
    // Restaurar devuelve lo que sí cambió.
    await actions.restore(OFFICE_PLAN.filter((c) => c.id !== 'lid').map((c) => ({ id: c.id, from: c.to, to: c.from })))
    expect(fake.values).toEqual(LAPTOP)
    expect(hostJson()['powerBackup']).toBeUndefined()
  })

  it('aplicar otra vez conserva los valores de antes del primero', async () => {
    const fake = fakePowercfg(LAPTOP)
    const actions = new PowerActions({ userDataDir: dir, run: fake.run, now: () => 1 })
    await actions.applyOffice(OFFICE_PLAN)
    // Alguien vuelve a poner la pantalla a 5 min a mano.
    fake.values.display = 300
    await new PowerActions({ userDataDir: dir, run: fake.run, now: () => 2 }).applyOffice([{ id: 'display', from: 300, to: 0 }])
    expect(await readPowerBackup(dir)).toEqual({ at: 1, scheme: SCHEME, ac: LAPTOP })
  })

  it('restaurar vuelve a la copia, quita la copia y lo anota', async () => {
    const fake = fakePowercfg(LAPTOP)
    const audit: AuditEvent[] = []
    const actions = new PowerActions({ userDataDir: dir, run: fake.run, audit: (e) => audit.push(e) })
    await actions.applyOffice(OFFICE_PLAN)
    const back = OFFICE_PLAN.map((c) => ({ id: c.id, from: c.to, to: c.from }))
    await actions.restore(back)
    expect(fake.values).toEqual(LAPTOP)
    expect(hostJson()).toEqual({ machineId: 'm-1', extra: { keep: true } })
    expect(audit.map((e) => e.event === 'power-profile' && e.action)).toEqual(['apply', 'restore'])
    await expect(actions.restore(back)).rejects.toThrow(POWER_NOTHING_TO_RESTORE_MESSAGE)
  })

  it('aplicar y restaurar deja los valores exactos de antes, con corriente y con batería', async () => {
    const fake = fakePowercfg(LAPTOP)
    const dcBefore = { ...fake.dc }
    const actions = new PowerActions({ userDataDir: dir, run: fake.run })
    const before = await readPowerSettings(fake.run, SCHEME)
    await actions.applyOffice(OFFICE_PLAN)
    await actions.restore(OFFICE_PLAN.map((c) => ({ id: c.id, from: c.to, to: c.from })))
    expect(await readPowerSettings(fake.run, SCHEME)).toEqual(before)
    expect(fake.dc).toEqual(dcBefore)
    // Nunca otra orden que leer, escribir con corriente o activar el plan.
    expect(new Set(fake.calls.map((c) => c[0]))).toEqual(new Set(['/getactivescheme', '/qh', '/setacvalueindex', '/setactive']))
  })

  it('restaurar exige el antes que se enseñó: si cambió entretanto, no toca nada', async () => {
    const fake = fakePowercfg(LAPTOP)
    const actions = new PowerActions({ userDataDir: dir, run: fake.run })
    await actions.applyOffice(OFFICE_PLAN)
    const shown = OFFICE_PLAN.map((c) => ({ id: c.id, from: c.to, to: c.from }))
    // Alguien pone la pantalla a 5 min a mano después de ver el diálogo.
    fake.values.display = 300
    const before = fake.calls.length
    await expect(actions.restore(shown)).rejects.toThrow(POWER_PLAN_STALE_MESSAGE)
    expect(fake.calls.slice(before).some((c) => c[0] === '/setacvalueindex')).toBe(false)
    expect(fake.values.display).toBe(300)
  })

  it('restaurar con un ajuste que hoy no se lee: lo deja en la copia para la próxima vez', async () => {
    const fake = fakePowercfg(LAPTOP)
    const actions = new PowerActions({ userDataDir: dir, run: fake.run, now: () => 7 })
    await actions.applyOffice(OFFICE_PLAN)
    const reading = fakePowercfg({ ...fake.values }, { unreadable: ['lid'] })
    const restoring = new PowerActions({ userDataDir: dir, run: reading.run })
    await restoring.restore(OFFICE_PLAN.filter((c) => c.id !== 'lid').map((c) => ({ id: c.id, from: c.to, to: c.from })))
    expect(await readPowerBackup(dir)).toEqual({ at: 7, scheme: SCHEME, ac: { lid: 1 } })
  })

  it('restaurar con un plan que no es el de la copia: no toca nada', async () => {
    const fake = fakePowercfg(LAPTOP)
    const actions = new PowerActions({ userDataDir: dir, run: fake.run })
    await actions.applyOffice(OFFICE_PLAN)
    const before = fake.calls.length
    await expect(actions.restore([{ id: 'display', from: 0, to: 60 }])).rejects.toThrow(POWER_PLAN_STALE_MESSAGE)
    expect(fake.calls.slice(before).some((c) => c[0] === '/setacvalueindex')).toBe(false)
    expect(await readPowerBackup(dir)).not.toBeNull()
  })
})

describe('copia en host.json', () => {
  it('descarta lo que no vale', () => {
    expect(parsePowerBackup({ at: 1, scheme: SCHEME, ac: { display: 60, lid: -1, sleep: 1.5, otro: 3 } })).toEqual({
      at: 1,
      scheme: SCHEME,
      ac: { display: 60 }
    })
    expect(parsePowerBackup({ at: 1, scheme: 'SCHEME_CURRENT', ac: { display: 60 } })).toBeNull()
    expect(parsePowerBackup({ at: 1, scheme: SCHEME, ac: {} })).toBeNull()
    expect(parsePowerBackup('x')).toBeNull()
  })
})
