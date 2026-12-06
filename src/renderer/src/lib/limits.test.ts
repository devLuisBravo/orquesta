import { describe, expect, it } from 'vitest'
import { formatAgo, limitLoad, limitTooltip, limitView, noLimitsTooltip } from './limits'

const NOW = Date.parse('2026-06-01T12:00:00Z')
const inSeconds = (ms: number): number => Math.floor((NOW + ms) / 1000)

describe('limitView', () => {
  it('porcentaje y cuenta atrás', () => {
    const v = limitView({ usedPercentage: 32.4, resetsAt: inSeconds((3 * 60 + 37) * 60_000) }, '2026-06-01T11:55:00Z', NOW)
    expect(v).toEqual({ percent: 32, countdown: '3 h 37 min', stale: false, updatedAgo: 'hace 5 min' })
  })

  it('viejo: más de 30 min sin actualizarse', () => {
    const v = limitView({ usedPercentage: 65, resetsAt: inSeconds(76 * 3_600_000) }, '2026-06-01T10:00:00Z', NOW)
    expect(v.stale).toBe(true)
    expect(v.countdown).toBe('3 d 4 h')
    expect(v.updatedAgo).toBe('hace 2 h')
  })

  it('sin datos o ventana ya reiniciada: sin cifra', () => {
    expect(limitView(null, null, NOW)).toEqual({ percent: null, countdown: null, stale: false, updatedAgo: null })
    expect(limitView({ usedPercentage: 50, resetsAt: inSeconds(-1000) }, '2026-06-01T11:00:00Z', NOW).percent).toBeNull()
  })
})

describe('formatAgo', () => {
  it('min, h y d', () => {
    expect(formatAgo('2026-06-01T11:59:40Z', NOW)).toBe('hace un momento')
    expect(formatAgo('2026-05-30T12:00:00Z', NOW)).toBe('hace 2 d')
    expect(formatAgo('x', NOW)).toBeNull()
  })
})

describe('limitLoad', () => {
  it('umbrales de 75 % (aviso) y 90 % (peligro)', () => {
    expect(limitLoad(null)).toBe('ok')
    expect(limitLoad(0)).toBe('ok')
    expect(limitLoad(74)).toBe('ok')
    expect(limitLoad(75)).toBe('warm')
    expect(limitLoad(89)).toBe('warm')
    expect(limitLoad(90)).toBe('hot')
    expect(limitLoad(100)).toBe('hot')
  })
})

describe('noLimitsTooltip', () => {
  it('sin claude, sin sesión, consultando o plan sin límites', () => {
    expect(noLimitsTooltip(false, true)).toMatch(/No se encontró Claude Code/)
    expect(noLimitsTooltip(true, false)).toMatch(/Sin sesión/)
    expect(noLimitsTooltip(null, true)).toBe('Consultando los límites…')
    expect(noLimitsTooltip(true, undefined)).toBe('Consultando los límites…')
    expect(noLimitsTooltip(true, true)).toMatch(/no informa de límites/)
    expect(noLimitsTooltip(true, null)).toMatch(/no informa de límites/)
  })
})

describe('limitTooltip', () => {
  it('porcentaje y reinicio', () => {
    const v = limitView({ usedPercentage: 32, resetsAt: inSeconds((3 * 60 + 37) * 60_000) }, '2026-06-01T11:55:00Z', NOW)
    expect(limitTooltip('Límite de 5 horas', v, 'x')).toBe('Límite de 5 horas: 32 % usado · se reinicia en 3 h 37 min')
  })

  it('con nota si los datos son viejos', () => {
    const v = limitView({ usedPercentage: 65, resetsAt: inSeconds(76 * 3_600_000) }, '2026-06-01T10:00:00Z', NOW)
    expect(limitTooltip('Límite de 7 días', v, 'x')).toBe(
      'Límite de 7 días: 65 % usado · se reinicia en 3 d 4 h\nActualizado hace 2 h; se refresca cada 5 min o cuando responda un agente.'
    )
  })

  it('sin cifra: el motivo', () => {
    expect(limitTooltip('Límite de 5 horas', limitView(null, null, NOW), 'Consultando los límites…')).toBe(
      'Consultando los límites…'
    )
  })
})
