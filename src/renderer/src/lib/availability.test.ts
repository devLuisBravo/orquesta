import { describe, expect, it } from 'vitest'
import type { BootRecord, MachineAvailability, PowerSettings } from '@shared/availability'
import {
  arsoSummary,
  arsoText,
  autostartText,
  availabilityChecks,
  bitlockerText,
  bootLine,
  formatActiveHours,
  formatPowerSeconds,
  formatPowerValue,
  formatSpan,
  formatWhen,
  powerChangeRows,
  powerProfileState,
  powerSettingRows,
  powerSourceText,
  standbyDayTip,
  standbySummary,
  tailscaleText,
  weekdayInitial,
  worstAvailabilityTone
} from './availability'
import type { AvailabilityCheck } from './availability'
import { NO_VALUE } from './health'

const DAY = 86_400_000
const NOW = new Date(2026, 11, 14, 12, 0).getTime()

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

function availability(overrides: Partial<MachineAvailability> = {}, power: Partial<MachineAvailability['power']> = {}): MachineAvailability {
  return {
    at: NOW,
    rebootPending: false,
    activeHours: { start: 9, end: 0 },
    boots: [],
    standby: [],
    power: { settings: OFFICE, source: 'ac', batteryPercent: null, onBatterySince: null, backup: null, backupAt: null, ...power },
    arso: 'on',
    bitlocker: 'on',
    tailscale: null,
    autostart: { enabled: true, runKey: true, approved: true },
    ...overrides
  }
}

const checkOf = (a: MachineAvailability, id: AvailabilityCheck['id']): AvailabilityCheck | undefined =>
  availabilityChecks(a, NOW).find((c) => c.id === id)

describe('energía en español', () => {
  it('tiempos', () => {
    expect(formatPowerSeconds(null)).toBe(NO_VALUE)
    expect(formatPowerSeconds(0)).toBe('nunca')
    expect(formatPowerSeconds(45)).toBe('45 s')
    expect(formatPowerSeconds(1800)).toBe('30 min')
    expect(formatPowerSeconds(3600)).toBe('1 h')
    expect(formatPowerSeconds(5400)).toBe('1 h 30 min')
  })

  it('la tapa por su opción', () => {
    expect(formatPowerValue({ kind: 'lid' }, 0)).toBe('no hacer nada')
    expect(formatPowerValue({ kind: 'lid' }, 1)).toBe('suspender')
    expect(formatPowerValue({ kind: 'lid' }, 3)).toBe('apagar')
    expect(formatPowerValue({ kind: 'lid' }, 9)).toBe('opción 9')
    expect(formatPowerValue({ kind: 'seconds' }, 600)).toBe('10 min')
  })

  it('el antes → después del diálogo', () => {
    expect(
      powerChangeRows([
        { id: 'display', from: 1800, to: 0 },
        { id: 'lid', from: 1, to: 0 }
      ])
    ).toEqual([
      { id: 'display', label: 'Apagar la pantalla', from: '30 min', to: 'nunca' },
      { id: 'lid', label: 'Al cerrar la tapa', from: 'suspender', to: 'no hacer nada' }
    ])
  })

  it('el botón: aplicar con su plan y restaurar solo con copia', () => {
    const laptop = powerProfileState(availability({}, { settings: LAPTOP }))
    expect(laptop.applied).toBe(false)
    expect(laptop.apply).toHaveLength(5)
    expect(laptop.restore).toEqual([])

    const office = powerProfileState(availability({}, { backup: { display: 1800, lid: 1 } }))
    expect(office).toEqual({
      applied: true,
      apply: [],
      restore: [
        { id: 'display', from: 0, to: 1800 },
        { id: 'lid', from: 0, to: 1 }
      ]
    })
    // Puesto a mano (sin copia): aplicado, sin ofrecer aplicarlo ni restaurar.
    expect(powerProfileState(availability())).toEqual({ applied: true, apply: [], restore: [] })
    // Sin leer la energía: no se sabe y no se ofrece nada, aunque haya copia.
    expect(powerProfileState(availability({}, { settings: null, backup: { lid: 1 } }))).toEqual({
      applied: null,
      apply: [],
      restore: []
    })
  })

  it('la lista con corriente y con batería', () => {
    expect(powerSettingRows(availability())[0]).toEqual({ id: 'display', label: 'Apagar la pantalla', ac: 'nunca', dc: '5 min' })
    expect(powerSettingRows(availability({}, { settings: null }))[4]).toEqual({
      id: 'lid',
      label: 'Al cerrar la tapa',
      ac: NO_VALUE,
      dc: NO_VALUE
    })
  })

  it('corriente o batería', () => {
    expect(powerSourceText(availability({}, { batteryPercent: 80 }), NOW)).toBe('Corriente · 80 %')
    expect(powerSourceText(availability(), NOW)).toBe('Corriente')
    expect(powerSourceText(availability({}, { source: 'battery', batteryPercent: 27, onBatterySince: NOW - 12 * 60_000 }), NOW)).toBe(
      'Batería 27 % · 12 min'
    )
    expect(powerSourceText(availability({}, { source: null }), NOW)).toBe(NO_VALUE)
  })
})

describe('horas y días', () => {
  it('cuándo', () => {
    expect(formatWhen(new Date(2026, 11, 14, 4, 6).getTime(), NOW)).toBe('hoy 4:06')
    expect(formatWhen(new Date(2026, 11, 13, 23, 10).getTime(), NOW)).toBe('ayer 23:10')
    expect(formatWhen(new Date(2026, 11, 1, 4, 6).getTime(), NOW)).toMatch(/^1 dic 4:06$/)
    expect(formatWhen(new Date(2026, 11, 10, 4, 6).getTime(), NOW)).toMatch(/^\S+ 4:06$/)
  })

  it('cuánto', () => {
    expect(formatSpan(-5)).toBe('0 min')
    expect(formatSpan(2 * 60_000)).toBe('2 min')
    expect(formatSpan(65 * 60_000)).toBe('1 h 5 min')
    expect(formatSpan(3 * 3_600_000)).toBe('3 h')
    expect(formatSpan(3 * DAY)).toBe('3 d')
  })

  it('horas activas e inicial del día', () => {
    expect(formatActiveHours({ start: 9, end: 0 })).toBe('9:00–0:00')
    expect(formatActiveHours(null)).toBeNull()
    expect(weekdayInitial('2026-12-14')).toBe('L')
    expect(weekdayInitial('2026-12-16')).toBe('X')
    expect(weekdayInitial('2026-12-13')).toBe('D')
  })
})

describe('arranques', () => {
  const at = new Date(2026, 11, 14, 4, 6).getTime()

  it('volvió solo, en verde', () => {
    expect(bootLine(boot(at), NOW)).toEqual({
      at,
      when: 'hoy 4:06',
      cause: 'Windows Update',
      result: 'Volvió solo en 2 min',
      tone: 'ok'
    })
  })

  it('Windows Update con sesión abierta que no volvió: ámbar; si no había sesión, sin saber', () => {
    expect(bootLine(boot(at, { sessionAt: null }), NOW)).toMatchObject({ result: 'Sin sesión', tone: 'warn' })
    expect(bootLine(boot(at, { sessionAt: at + 3 * 3_600_000 }), NOW)).toMatchObject({ result: 'Sesión a mano: hoy 7:06', tone: 'warn' })
    expect(bootLine(boot(at, { sessionOpen: false, sessionAt: null }), NOW).tone).toBe('unknown')
    expect(bootLine(boot(at, { cause: 'user', sessionAt: null }), NOW).tone).toBe('unknown')
  })

  it('un apagado inesperado siempre en ámbar', () => {
    expect(bootLine(boot(at, { cause: 'unexpected' }), NOW)).toMatchObject({ cause: 'Apagado inesperado', tone: 'warn' })
  })

  it('el resumen de ARSO', () => {
    expect(arsoSummary([])).toBeNull()
    expect(arsoSummary([boot(at)])).toEqual({ text: 'Tras Windows Update: 1 de 1 volvió solo', tone: 'ok' })
    expect(arsoSummary([boot(at), boot(at - DAY, { sessionAt: null })])).toEqual({
      text: 'Tras Windows Update: 1 de 2 volvieron solos',
      tone: 'warn'
    })
  })
})

describe('esperas', () => {
  it('el tooltip de un día y el resumen de la semana', () => {
    expect(standbyDayTip({ day: '2026-12-14', count: 0, ms: 0, reasons: {} })).toBe('Sin esperas')
    expect(standbyDayTip({ day: '2026-12-14', count: 3, ms: 130 * 60_000, reasons: { idle: 2, lid: 1 } })).toBe(
      '3 esperas · 2 h 10 min (inactividad 2, tapa 1)'
    )
    expect(standbyDayTip({ day: '2026-12-14', count: 1, ms: 5 * 60_000, reasons: {} })).toBe('1 espera · 5 min')
    // Sin entradas ese día, pero con tiempo: una espera que venía de antes.
    expect(standbyDayTip({ day: '2026-12-09', count: 0, ms: DAY, reasons: {} })).toBe('En espera 24 h')
    expect(standbySummary([])).toBe('Sin esperas en 7 días')
    expect(
      standbySummary([
        { day: '2026-12-14', count: 2, ms: 3 * 3_600_000, reasons: {} },
        { day: '2026-12-13', count: 3, ms: 6 * 3_600_000, reasons: {} }
      ])
    ).toBe('5 esperas · 9 h en 7 días')
  })
})

describe('comprobaciones y tonos', () => {
  it('todo bien: vuelve solo, no se dormirá, sin reinicio pendiente y Tailscale desatendido', () => {
    const a = availability({ tailscale: { unattended: true, keyExpiry: null, keyExpiryDisabled: true } })
    expect(availabilityChecks(a, NOW)).toEqual([
      { id: 'return', tone: 'ok', label: 'Vuelve solo tras reiniciar' },
      { id: 'sleep', tone: 'ok', label: 'No se dormirá con corriente' },
      { id: 'reboot', tone: 'ok', label: 'Sin reinicio pendiente' },
      { id: 'tailscale', tone: 'ok', label: 'Tailscale desatendido' }
    ])
    expect(worstAvailabilityTone(availabilityChecks(a, NOW))).toBe('ok')
  })

  it('vuelta tras reiniciar: ARSO, BitLocker en pausa, arranque con Windows y el último reinicio', () => {
    expect(checkOf(availability({ arso: 'policy-off' }), 'return')).toMatchObject({ tone: 'warn', label: 'ARSO quitado por directiva' })
    expect(checkOf(availability({ arso: 'opted-out' }), 'return')?.label).toBe('ARSO desactivado')
    // Con BitLocker en pausa, ARSO no entra: no volverá solo (aunque ARSO esté activo y arranque con Windows).
    expect(checkOf(availability({ bitlocker: 'suspended' }), 'return')).toMatchObject({ tone: 'warn', label: 'BitLocker en pausa' })
    expect(checkOf(availability({ arso: 'opted-out', bitlocker: 'suspended' }), 'return')?.label).toBe('ARSO desactivado')
    const noAutostart = { enabled: false, runKey: true, approved: true }
    expect(checkOf(availability({ bitlocker: 'suspended', autostart: noAutostart }), 'return')?.label).toBe('BitLocker en pausa')
    expect(checkOf(availability({ bitlocker: 'off' }), 'return')?.label).toBe('Vuelve solo tras reiniciar')
    for (const autostart of [
      { enabled: false, runKey: true, approved: true },
      { enabled: true, runKey: false, approved: true },
      { enabled: true, runKey: true, approved: false }
    ]) {
      expect(checkOf(availability({ autostart }), 'return')?.label).toBe('Orquesta no arranca con Windows')
    }
    expect(checkOf(availability({ boots: [boot(NOW - DAY, { sessionAt: null })] }), 'return')).toMatchObject({
      tone: 'warn',
      label: 'El último reinicio no volvió'
    })
    expect(checkOf(availability({ arso: null }), 'return')?.tone).toBe('unknown')
  })

  it('si se dormirá: sin el perfil, «puede», sin decir cuándo (lo primero que lo duerme depende del equipo)', () => {
    expect(checkOf(availability({}, { settings: LAPTOP }), 'sleep')).toMatchObject({ tone: 'warn', label: 'Puede dormirse con corriente' })
    // Suspender en «nunca» pero la pantalla se apaga: con espera moderna, eso ya lo duerme.
    expect(checkOf(availability({}, { settings: { ...OFFICE, display: { ac: 600, dc: 600 } } }), 'sleep')?.label).toBe(
      'Puede dormirse con corriente'
    )
    expect(checkOf(availability({}, { source: 'battery' }), 'sleep')).toMatchObject({ tone: 'warn', label: 'Con batería: se dormirá' })
    expect(checkOf(availability({}, { settings: null }), 'sleep')?.tone).toBe('unknown')
  })

  it('reinicio pendiente con las horas activas', () => {
    expect(checkOf(availability({ rebootPending: true }), 'reboot')).toMatchObject({
      tone: 'warn',
      label: 'Reinicio pendiente (fuera de 9:00–0:00)'
    })
    expect(checkOf(availability({ rebootPending: true, activeHours: null }), 'reboot')?.label).toBe('Reinicio pendiente')
    expect(checkOf(availability({ rebootPending: null }), 'reboot')?.tone).toBe('unknown')
  })

  it('Tailscale: caducada en rojo, por caducar o sin desatendido en ámbar; sin Tailscale, nada', () => {
    const ts = (t: Partial<NonNullable<MachineAvailability['tailscale']>>): MachineAvailability =>
      availability({ tailscale: { unattended: true, keyExpiry: null, keyExpiryDisabled: null, ...t } })
    expect(checkOf(ts({ keyExpiry: NOW - 1 }), 'tailscale')).toMatchObject({ tone: 'critical', label: 'Clave de Tailscale caducada' })
    expect(checkOf(ts({ keyExpiry: NOW + 3 * DAY }), 'tailscale')).toMatchObject({ tone: 'warn', label: 'Tailscale caduca en 3 d' })
    expect(checkOf(ts({ keyExpiry: NOW + 30 * DAY }), 'tailscale')?.tone).toBe('ok')
    expect(checkOf(ts({ unattended: false }), 'tailscale')).toMatchObject({ tone: 'warn', label: 'Tailscale sin modo desatendido' })
    expect(checkOf(ts({ unattended: null }), 'tailscale')).toBeUndefined()
    expect(checkOf(availability(), 'tailscale')).toBeUndefined()
    expect(worstAvailabilityTone(availabilityChecks(ts({ keyExpiry: NOW - 1 }), NOW))).toBe('critical')
  })

  it('cada comprobación, de 2 a 6 palabras (el tooltip del icono)', () => {
    const ts = (t: Partial<NonNullable<MachineAvailability['tailscale']>>): MachineAvailability['tailscale'] => ({
      unattended: true,
      keyExpiry: null,
      keyExpiryDisabled: null,
      ...t
    })
    const cases = [
      availability({ tailscale: ts({ keyExpiryDisabled: true }) }),
      availability({ arso: 'opted-out', rebootPending: true, tailscale: ts({ unattended: false }) }),
      availability({ arso: 'policy-off', rebootPending: null }, { source: 'battery' }),
      availability({ bitlocker: 'suspended', tailscale: ts({ keyExpiry: NOW + 3 * DAY }) }),
      availability(
        { autostart: { enabled: true, runKey: false, approved: true }, tailscale: ts({ keyExpiry: NOW - 1 }) },
        { settings: LAPTOP }
      ),
      availability({ boots: [boot(NOW - DAY, { sessionAt: null })] }, { settings: null }),
      availability({ arso: null, rebootPending: true, activeHours: null })
    ]
    for (const value of cases) {
      for (const check of availabilityChecks(value, NOW)) {
        const words = check.label.split(/\s+/).length
        expect(words, check.label).toBeGreaterThanOrEqual(2)
        expect(words, check.label).toBeLessThanOrEqual(6)
      }
    }
  })

  it('el peor tono', () => {
    expect(worstAvailabilityTone([])).toBe('unknown')
    expect(worstAvailabilityTone([{ id: 'reboot', tone: 'unknown', label: '' }])).toBe('unknown')
    expect(
      worstAvailabilityTone([
        { id: 'reboot', tone: 'unknown', label: '' },
        { id: 'sleep', tone: 'ok', label: '' }
      ])
    ).toBe('ok')
    expect(
      worstAvailabilityTone([
        { id: 'reboot', tone: 'warn', label: '' },
        { id: 'sleep', tone: 'ok', label: '' }
      ])
    ).toBe('warn')
  })
})

describe('datos del equipo', () => {
  it('BitLocker, ARSO y arranque con Windows', () => {
    expect(bitlockerText('on')).toBe('Activo')
    expect(bitlockerText('suspended')).toBe('En pausa')
    expect(bitlockerText('changing')).toBe('Cifrando o descifrando')
    expect(bitlockerText(null)).toBe(NO_VALUE)
    expect(arsoText('policy-off')).toBe('Quitado por directiva')
    expect(arsoText(null)).toBe(NO_VALUE)
    expect(autostartText({ enabled: true, runKey: true, approved: true })).toEqual({ text: 'Sí', tone: 'ok' })
    expect(autostartText({ enabled: false, runKey: true, approved: true })).toEqual({ text: 'No', tone: 'warn' })
    expect(autostartText({ enabled: true, runKey: false, approved: null })).toEqual({ text: 'Falta en Windows', tone: 'warn' })
    expect(autostartText({ enabled: true, runKey: true, approved: false })).toEqual({ text: 'Desactivado en Windows', tone: 'warn' })
    expect(autostartText({ enabled: null, runKey: null, approved: null })).toEqual({ text: NO_VALUE, tone: 'unknown' })
  })

  it('Tailscale en una línea', () => {
    expect(tailscaleText(null, NOW)).toBe(NO_VALUE)
    expect(tailscaleText({ unattended: true, keyExpiry: null, keyExpiryDisabled: true }, NOW)).toBe('Desatendido · la clave no caduca')
    expect(tailscaleText({ unattended: false, keyExpiry: NOW - 1, keyExpiryDisabled: false }, NOW)).toBe(
      'Sin modo desatendido · clave caducada'
    )
    expect(tailscaleText({ unattended: null, keyExpiry: new Date(2027, 0, 5).getTime(), keyExpiryDisabled: false }, NOW)).toMatch(
      /^clave hasta 5 ene$/
    )
    expect(tailscaleText({ unattended: null, keyExpiry: null, keyExpiryDisabled: null }, NOW)).toBe(NO_VALUE)
  })
})
