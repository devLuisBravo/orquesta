import { describe, expect, it } from 'vitest'
import { BATTERY_ALERT_AFTER_MS } from '@shared/availability'
import type { BootRecord, MachineAvailability, PowerSettings } from '@shared/availability'
import { AvailabilityAlertWatch, availabilityNotificationText } from './availabilityAlerts'

const office: PowerSettings = {
  display: { ac: 0, dc: 300 },
  lockDisplay: { ac: 0, dc: 30 },
  sleep: { ac: 0, dc: 1800 },
  unattendedSleep: { ac: 0, dc: 120 },
  lid: { ac: 0, dc: 1 }
}

function boot(at: number, overrides: Partial<BootRecord> = {}): BootRecord {
  return {
    at,
    cause: 'update',
    by: 'MoUsoCoreWorker.exe',
    sessionOpen: true,
    sessionAt: at + 110_000,
    hostAt: null,
    ...overrides
  }
}

function availability(overrides: Partial<MachineAvailability> = {}): MachineAvailability {
  return {
    at: 1,
    rebootPending: false,
    activeHours: { start: 9, end: 0 },
    boots: [boot(1000)],
    standby: [],
    power: { settings: office, source: 'ac', batteryPercent: 90, onBatterySince: null, backup: null, backupAt: null },
    arso: 'on',
    bitlocker: 'on',
    tailscale: null,
    autostart: { enabled: true, runKey: true, approved: true },
    ...overrides
  }
}

describe('AvailabilityAlertWatch', () => {
  it('lo primero se adopta sin avisar; después, un reinicio nuevo y un reinicio pendiente nuevo', () => {
    const watch = new AvailabilityAlertWatch()
    expect(watch.updateAvailability('m', availability({ rebootPending: false }))).toEqual([])
    expect(watch.updateAvailability('m', availability())).toEqual([])
    expect(watch.updateAvailability('m', availability({ rebootPending: true }))).toEqual([
      { kind: 'reboot-pending', activeHours: { start: 9, end: 0 } }
    ])
    // Sigue pendiente: no se repite.
    expect(watch.updateAvailability('m', availability({ rebootPending: true }))).toEqual([])
    const next = boot(5_000_000)
    expect(watch.updateAvailability('m', availability({ boots: [next, boot(1000)], rebootPending: false }))).toEqual([
      { kind: 'restarted', boot: next }
    ])
    expect(watch.updateAvailability('m', availability({ boots: [next] }))).toEqual([])
  })

  it('con batería y el perfil oficina: una vez, pasado un rato; sin el perfil, nada', () => {
    let now = 0
    const watch = new AvailabilityAlertWatch(() => now)
    watch.updateAvailability('m', availability())
    expect(watch.updatePower('m', { ac: true, battery: 90 })).toEqual([])
    expect(watch.updatePower('m', { ac: false, battery: 89 })).toEqual([])
    now = BATTERY_ALERT_AFTER_MS - 1
    expect(watch.updatePower('m', { ac: false, battery: 88 })).toEqual([])
    now = BATTERY_ALERT_AFTER_MS
    expect(watch.updatePower('m', { ac: false, battery: 88 })).toEqual([{ kind: 'battery', percent: 88 }])
    now += 60_000
    expect(watch.updatePower('m', { ac: false, battery: 87 })).toEqual([])
    // Se enchufa y se vuelve a desenchufar: otra vez.
    expect(watch.updatePower('m', { ac: true, battery: 87 })).toEqual([])
    expect(watch.updatePower('m', { ac: false, battery: 87 })).toEqual([])
    now += BATTERY_ALERT_AFTER_MS
    expect(watch.updatePower('m', { ac: false, battery: 85 })).toHaveLength(1)

    const plain = new AvailabilityAlertWatch(() => now)
    const sleeps = { ...office, sleep: { ac: 1800, dc: 1800 } }
    plain.updateAvailability('p', availability({ power: { ...availability().power, settings: sleeps } }))
    plain.updatePower('p', { ac: true, battery: 90 })
    plain.updatePower('p', { ac: false, battery: 90 })
    now += 10 * BATTERY_ALERT_AFTER_MS
    expect(plain.updatePower('p', { ac: false, battery: 80 })).toEqual([])
  })

  it('ya con batería la primera vez que se ve: no avisa', () => {
    let now = 0
    const watch = new AvailabilityAlertWatch(() => now)
    watch.updateAvailability('m', availability())
    watch.updatePower('m', { ac: false, battery: 50 })
    now = 10 * BATTERY_ALERT_AFTER_MS
    expect(watch.updatePower('m', { ac: false, battery: 40 })).toEqual([])
    expect(watch.updatePower('m', null)).toEqual([])
  })

  it('una máquina olvidada vuelve a empezar', () => {
    const watch = new AvailabilityAlertWatch()
    watch.updateAvailability('m', availability())
    watch.forget('m')
    expect(watch.updateAvailability('m', availability({ boots: [boot(9_000_000)] }))).toEqual([])
  })
})

describe('availabilityNotificationText', () => {
  it('textos', () => {
    const at = new Date(2026, 11, 13, 4, 6).getTime()
    const restarted = { kind: 'restarted' as const, boot: boot(at, { sessionAt: at + 2 * 60_000 }) }
    expect(availabilityNotificationText(restarted, 'Portátil')).toEqual({
      title: 'Portátil se reinició y volvió',
      body: 'Windows Update · arrancó a las 4:06. Sesión abierta sola a las 4:08.'
    })
    expect(
      availabilityNotificationText({ kind: 'restarted', boot: boot(at, { cause: 'unexpected', sessionAt: null }) }, 'PC').body
    ).toBe('Apagado inesperado · arrancó a las 4:06.')
    expect(availabilityNotificationText({ kind: 'reboot-pending', activeHours: { start: 9, end: 0 } }, 'PC')).toEqual({
      title: 'Reinicio pendiente en PC',
      body: 'Windows Update reiniciará fuera de las horas activas (9:00–0:00).'
    })
    expect(availabilityNotificationText({ kind: 'battery', percent: 64 }, 'PC')).toEqual({
      title: 'PC va con batería',
      body: '64 %. Con batería se suspende como siempre y dejará de responder.'
    })
  })
})
