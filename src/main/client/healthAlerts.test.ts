import { describe, expect, it } from 'vitest'
import type { HealthAlert } from '@shared/health'
import { HEALTH_NOTIFY_COOLDOWN_MS, HealthAlertWatch, healthNotificationText } from './healthAlerts'

const disk = (level: HealthAlert['level'], value = 8): HealthAlert => ({
  key: 'disk:C:',
  metric: 'disk',
  level,
  value,
  target: 'C:'
})
const ram = (level: HealthAlert['level']): HealthAlert => ({ key: 'ram', metric: 'ram', level, value: 93, target: null })

describe('HealthAlertWatch', () => {
  it('la primera muestra de una máquina se adopta sin notificar', () => {
    const watch = new HealthAlertWatch(() => 0)
    expect(watch.update('m1', [disk('warn')])).toEqual([])
    expect(watch.update('m1', [disk('warn')])).toEqual([])
  })

  it('notifica lo que aparece y lo que sube de nivel, una vez', () => {
    const watch = new HealthAlertWatch(() => 0)
    watch.update('m1', [])
    expect(watch.update('m1', [disk('warn')])).toEqual([disk('warn')])
    expect(watch.update('m1', [disk('warn')])).toEqual([])
    expect(watch.update('m1', [disk('critical', 4)])).toEqual([disk('critical', 4)])
    // Bajar no avisa.
    expect(watch.update('m1', [disk('warn')])).toEqual([])
    expect(watch.update('m1', [disk('warn'), ram('warn')])).toEqual([ram('warn')])
  })

  it('la misma alerta que baja y vuelve a subir no se repite hasta pasado un rato', () => {
    let now = 0
    const watch = new HealthAlertWatch(() => now)
    watch.update('m1', [])
    expect(watch.update('m1', [disk('warn')])).toHaveLength(1)
    watch.update('m1', [])
    now = HEALTH_NOTIFY_COOLDOWN_MS - 1
    expect(watch.update('m1', [disk('warn')])).toEqual([])
    watch.update('m1', [])
    now = HEALTH_NOTIFY_COOLDOWN_MS * 2
    expect(watch.update('m1', [disk('warn')])).toHaveLength(1)
  })

  it('cada máquina por su lado; forget la olvida', () => {
    const watch = new HealthAlertWatch(() => 0)
    watch.update('m1', [])
    watch.update('m2', [])
    expect(watch.update('m1', [disk('warn')])).toHaveLength(1)
    expect(watch.update('m2', [disk('warn')])).toHaveLength(1)
    watch.forget('m1')
    // Otra vez la primera muestra.
    expect(watch.update('m1', [disk('critical')])).toEqual([])
  })
})

describe('healthNotificationText', () => {
  it('textos cortos con la máquina', () => {
    expect(healthNotificationText(disk('warn', 8.4), 'Portátil')).toEqual({
      title: 'Disco casi lleno en Portátil',
      body: 'C: · 8 % libre'
    })
    expect(healthNotificationText(ram('critical'), 'vps')).toEqual({ title: 'Memoria muy llena en vps', body: '93 % en uso' })
    expect(
      healthNotificationText({ key: 'cpu-temp', metric: 'cpu-temp', level: 'warn', value: 88, target: null }, 'PC')
    ).toEqual({ title: 'CPU muy caliente en PC', body: '88 °C' })
    expect(
      healthNotificationText(
        { key: 'gpu-temp:RTX', metric: 'gpu-temp', level: 'critical', value: 96, target: 'RTX 4050' },
        'PC'
      )
    ).toEqual({ title: 'GPU demasiado caliente en PC', body: 'RTX 4050 · 96 °C' })
  })
})
