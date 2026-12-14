import { describe, expect, it } from 'vitest'
import {
  arsoTally,
  AUTO_SESSION_MS,
  BOOT_HISTORY_MAX,
  cameBack,
  OFFICE_PROFILE,
  officeProfileApplied,
  officeProfileChanges,
  parseMachineAvailability,
  POWER_SETTING_IDS,
  POWER_SETTINGS,
  POWER_VALUE_MAX,
  restoreChanges,
  samePowerPlan,
  STANDBY_DAYS
} from './availability'
import type { BootRecord, MachineAvailability, PowerChange, PowerSettings } from './availability'

const LAPTOP: PowerSettings = {
  display: { ac: 1800, dc: 300 },
  lockDisplay: { ac: 60, dc: 30 },
  sleep: { ac: 1800, dc: 900 },
  unattendedSleep: { ac: 120, dc: 120 },
  lid: { ac: 1, dc: 1 }
}

const OFFICE: PowerSettings = {
  display: { ac: 0, dc: 300 },
  lockDisplay: { ac: 0, dc: 30 },
  sleep: { ac: 0, dc: 900 },
  unattendedSleep: { ac: 0, dc: 120 },
  lid: { ac: 0, dc: 1 }
}

function boot(at: number, overrides: Partial<BootRecord> = {}): BootRecord {
  return { at, cause: 'update', by: 'MoUsoCoreWorker.exe', sessionOpen: true, sessionAt: at + 120_000, hostAt: null, ...overrides }
}

function sample(): MachineAvailability {
  return {
    at: 1_000,
    rebootPending: true,
    activeHours: { start: 9, end: 0 },
    boots: [boot(500)],
    standby: [{ day: '2026-12-14', count: 2, ms: 3_600_000, reasons: { idle: 2 } }],
    power: { settings: LAPTOP, source: 'battery', batteryPercent: 42, onBatterySince: 900, backup: { lid: 1 }, backupAt: 800 },
    arso: 'on',
    bitlocker: 'on',
    tailscale: { unattended: true, keyExpiry: null, keyExpiryDisabled: true },
    autostart: { enabled: true, runKey: true, approved: true }
  }
}

describe('perfil oficina', () => {
  it('solo cambia con corriente lo que no está ya en el perfil', () => {
    expect(officeProfileChanges(LAPTOP)).toEqual([
      { id: 'display', from: 1800, to: 0 },
      { id: 'lockDisplay', from: 60, to: 0 },
      { id: 'sleep', from: 1800, to: 0 },
      { id: 'unattendedSleep', from: 120, to: 0 },
      { id: 'lid', from: 1, to: 0 }
    ])
    expect(officeProfileChanges(OFFICE)).toEqual([])
    expect(officeProfileChanges({ ...OFFICE, sleep: { ac: 600, dc: 0 } })).toEqual([{ id: 'sleep', from: 600, to: 0 }])
    // Todo a 0: ni la pantalla ni la suspensión ni la tapa (0 = no hacer nada).
    expect(Object.values(OFFICE_PROFILE).every((v) => v === 0)).toBe(true)
    // Los alias de `powercfg` de cada ajuste (los argumentos fijos de `/qh` y `/setacvalueindex`).
    expect(POWER_SETTINGS.map((d) => d.setting)).toEqual(['VIDEOIDLE', 'VIDEOCONLOCK', 'STANDBYIDLE', 'UNATTENDSLEEP', 'LIDACTION'])
  })

  it('lo que no se pudo leer no cuenta (un sobremesa sin tapa)', () => {
    const desktop: PowerSettings = { ...OFFICE, lid: { ac: null, dc: null } }
    expect(officeProfileChanges(desktop)).toEqual([])
    expect(officeProfileApplied(desktop)).toBe(true)
    expect(officeProfileChanges(null)).toEqual([])
  })

  it('¿aplicado?: sí, no, o null sin ajustes leídos', () => {
    expect(officeProfileApplied(OFFICE)).toBe(true)
    expect(officeProfileApplied(LAPTOP)).toBe(false)
    expect(officeProfileApplied(null)).toBeNull()
    const unread = Object.fromEntries(POWER_SETTING_IDS.map((id) => [id, { ac: null, dc: 5 }])) as PowerSettings
    expect(officeProfileApplied(unread)).toBeNull()
  })

  it('restaurar: vuelve a la copia solo en lo que hoy es otro y se puede leer', () => {
    expect(restoreChanges(OFFICE, { display: 1800, lid: 1, sleep: 0 })).toEqual([
      { id: 'display', from: 0, to: 1800 },
      { id: 'lid', from: 0, to: 1 }
    ])
    expect(restoreChanges({ ...OFFICE, lid: { ac: null, dc: null } }, { lid: 1 })).toEqual([])
    expect(restoreChanges(OFFICE, null)).toEqual([])
    expect(restoreChanges(null, { lid: 1 })).toEqual([])
  })

  it('aplicar y restaurar con la copia de antes deja los valores exactos', () => {
    const applied = officeProfileChanges(LAPTOP)
    const backup = Object.fromEntries(applied.map((c) => [c.id, c.from]))
    const after: PowerSettings = { ...LAPTOP }
    for (const c of applied) after[c.id] = { ...after[c.id], ac: c.to }
    const back = restoreChanges(after, backup)
    for (const c of back) after[c.id] = { ...after[c.id], ac: c.to }
    expect(after).toEqual(LAPTOP)
  })

  it('mismo plan: mismos ajustes, de lo mismo a lo mismo, en cualquier orden', () => {
    const a: PowerChange[] = [
      { id: 'display', from: 1800, to: 0 },
      { id: 'lid', from: 1, to: 0 }
    ]
    expect(samePowerPlan(a, [...a].reverse())).toBe(true)
    expect(samePowerPlan(a, [a[0] as PowerChange])).toBe(false)
    expect(samePowerPlan(a, [{ id: 'display', from: 600, to: 0 }, a[1] as PowerChange])).toBe(false)
    expect(samePowerPlan(a, [{ id: 'display', from: 1800, to: 5 }, a[1] as PowerChange])).toBe(false)
    expect(samePowerPlan([], [])).toBe(true)
  })
})

describe('arranques', () => {
  it('volvió solo: sesión hasta 15 min después de arrancar', () => {
    expect(cameBack(boot(0, { sessionAt: AUTO_SESSION_MS }))).toBe(true)
    expect(cameBack(boot(0, { sessionAt: AUTO_SESSION_MS + 1 }))).toBe(false)
    expect(cameBack(boot(0, { sessionAt: null }))).toBe(false)
    expect(cameBack(boot(1000, { sessionAt: 999 }))).toBe(false)
  })

  it('ARSO: solo cuentan los de Windows Update con la sesión abierta', () => {
    expect(
      arsoTally([
        boot(0),
        boot(10, { sessionAt: null }),
        boot(20, { cause: 'user', sessionAt: null }),
        boot(30, { sessionOpen: false, sessionAt: null }),
        boot(40, { sessionOpen: null })
      ])
    ).toEqual({ ok: 1, total: 2 })
    expect(arsoTally([])).toEqual({ ok: 0, total: 0 })
  })
})

describe('parseMachineAvailability', () => {
  it('una lectura buena pasa tal cual', () => {
    const value = sample()
    expect(parseMachineAvailability(JSON.parse(JSON.stringify(value)))).toEqual(value)
  })

  it('sin `at` o sin objeto, null', () => {
    expect(parseMachineAvailability(null)).toBeNull()
    expect(parseMachineAvailability([])).toBeNull()
    expect(parseMachineAvailability({ rebootPending: true })).toBeNull()
    expect(parseMachineAvailability({ at: Number.NaN })).toBeNull()
  })

  it('lo que no se entiende queda en null (un anfitrión más nuevo o roto)', () => {
    const parsed = parseMachineAvailability({
      at: 5,
      rebootPending: 'sí',
      activeHours: { start: 9, end: 24 },
      boots: [{ at: 1, cause: 'meteorito', by: 42, sessionOpen: 'x', sessionAt: 'y' }, { cause: 'update' }, 'x'],
      standby: [{ day: '14-12-2026', count: 1, ms: 1 }, { day: '2026-12-14', count: -1, ms: 1 }],
      power: {
        settings: { display: { ac: -1, dc: 1.5 }, lid: { ac: POWER_VALUE_MAX + 1, dc: 2 } },
        source: 'solar',
        batteryPercent: 101,
        backup: { display: -5, otro: 3 }
      },
      arso: 'maybe',
      bitlocker: 7,
      autostart: 'sí'
    })
    expect(parsed).toEqual({
      at: 5,
      rebootPending: null,
      activeHours: null,
      boots: [{ at: 1, cause: 'unknown', by: null, sessionOpen: null, sessionAt: null, hostAt: null }],
      standby: [],
      power: {
        settings: {
          display: { ac: null, dc: null },
          lockDisplay: { ac: null, dc: null },
          sleep: { ac: null, dc: null },
          unattendedSleep: { ac: null, dc: null },
          lid: { ac: null, dc: 2 }
        },
        source: null,
        batteryPercent: null,
        onBatterySince: null,
        backup: null,
        backupAt: null
      },
      arso: null,
      bitlocker: null,
      tailscale: null,
      autostart: { enabled: null, runKey: null, approved: null }
    })
  })

  it('BitLocker en pausa pasa; Tailscale con campos raros, cada uno en null; sin ajustes de energía, null', () => {
    const parsed = parseMachineAvailability({
      ...sample(),
      bitlocker: 'suspended',
      tailscale: { unattended: 'yes', keyExpiry: 'mañana' },
      power: { ...sample().power, settings: undefined }
    })
    expect(parsed?.bitlocker).toBe('suspended')
    expect(parsed?.tailscale).toEqual({ unattended: null, keyExpiry: null, keyExpiryDisabled: null })
    expect(parsed?.power.settings).toBeNull()
    expect(parsed?.power.backup).toEqual({ lid: 1 })
  })

  it('recorta listas y textos largos', () => {
    const many = Array.from({ length: BOOT_HISTORY_MAX + 10 }, (_, i) => boot(i, { by: 'x'.repeat(500) }))
    const days = Array.from({ length: STANDBY_DAYS + 3 }, () => ({ day: '2026-12-14', count: 0, ms: 0 }))
    const parsed = parseMachineAvailability({ ...sample(), boots: many, standby: days })
    expect(parsed?.boots).toHaveLength(BOOT_HISTORY_MAX)
    expect(parsed?.boots[0]?.by).toHaveLength(80)
    expect(parsed?.standby).toHaveLength(STANDBY_DAYS)
  })

  it('motivos de espera: solo los conocidos y mayores que 0', () => {
    const parsed = parseMachineAvailability({
      ...sample(),
      standby: [{ day: '2026-12-14', count: 3, ms: 10, reasons: { idle: 2, lid: 0, magic: 4, battery: -1, other: 1 } }]
    })
    expect(parsed?.standby[0]?.reasons).toEqual({ idle: 2, other: 1 })
  })
})
