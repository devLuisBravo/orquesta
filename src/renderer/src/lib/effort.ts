// Indicador de esfuerzo en barras (como el de señal): cuántas barras se rellenan y de qué color.
import type { EffortLevel } from '@shared/types'
import type { ResolvedTheme } from './theme'

export const EFFORT_BAR_COUNT = 5

/** Barras rellenas por nivel: low 1 … max 5. */
const FILLED: Record<EffortLevel, number> = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }

/** Color de cada nivel (tonos para tema oscuro). max no tiene uno solo: es arcoíris. */
export const EFFORT_COLOR: Record<Exclude<EffortLevel, 'max'>, string> = {
  low: '#e8925a',
  medium: '#9ece6a',
  high: '#c4a7f5',
  xhigh: '#8b5cf6'
}

/** Un color por barra en `max`, de rojo a morado. */
export const EFFORT_RAINBOW = ['#f7768e', '#e0af68', '#9ece6a', '#7aa2f7', '#bb9af7'] as const

/** Tonos para el tema claro: más oscuros, legibles sobre blanco. */
export const EFFORT_COLOR_LIGHT: Record<Exclude<EffortLevel, 'max'>, string> = {
  low: '#c25a12',
  medium: '#3d7a1a',
  high: '#8b5cf6',
  xhigh: '#5b21b6'
}

export const EFFORT_RAINBOW_LIGHT = ['#c8243f', '#b06d00', '#3d7a1a', '#2f63d8', '#8a3fc4'] as const

export function effortRainbow(theme: ResolvedTheme = 'dark'): readonly string[] {
  return theme === 'light' ? EFFORT_RAINBOW_LIGHT : EFFORT_RAINBOW
}

function levelColors(theme: ResolvedTheme): Record<Exclude<EffortLevel, 'max'>, string> {
  return theme === 'light' ? EFFORT_COLOR_LIGHT : EFFORT_COLOR
}

export const EFFORT_MEANING: Record<EffortLevel, string> = {
  low: 'Respuestas rápidas, razona poco.',
  medium: 'Equilibrio entre rapidez y razonamiento.',
  high: 'Razona más a fondo antes de responder.',
  xhigh: 'Razonamiento muy profundo: más lento y gasta más.',
  max: 'Razonamiento máximo: el más lento y el que más gasta.'
}

export interface EffortBar {
  filled: boolean
  /** Color de la barra rellena; null si va tenue. */
  color: string | null
}

export function effortFilledCount(level: EffortLevel | null): number {
  return level ? FILLED[level] : 0
}

/** Las 5 barras, de la más baja a la más alta. */
export function effortBars(level: EffortLevel | null, theme: ResolvedTheme = 'dark'): EffortBar[] {
  const filled = effortFilledCount(level)
  return Array.from({ length: EFFORT_BAR_COUNT }, (_, i) => {
    if (!level || i >= filled) return { filled: false, color: null }
    return { filled: true, color: level === 'max' ? effortRainbow(theme)[i] : levelColors(theme)[level] }
  })
}

/** Color de la etiqueta; en `max`, null (va con degradado arcoíris). */
export function effortLabelColor(level: EffortLevel, theme: ResolvedTheme = 'dark'): string | null {
  return level === 'max' ? null : levelColors(theme)[level]
}

/** Brillo fijo: xhigh (morado) y max (suave). null en el resto. En el tema claro, sin brillo. */
export function effortGlow(level: EffortLevel | null, theme: ResolvedTheme = 'dark'): string | null {
  if (theme === 'light') return null
  if (level === 'xhigh') return 'drop-shadow(0 0 2.5px rgba(139, 92, 246, 0.9))'
  if (level === 'max') return 'drop-shadow(0 0 2px rgba(187, 154, 247, 0.6))'
  return null
}

export const EFFORT_NO_DATA = 'Esfuerzo: sin datos (el modelo no lo admite o aún no ha llegado)'

export function effortTooltip(level: EffortLevel | null): string {
  return level ? `Esfuerzo: ${level}\n${EFFORT_MEANING[level]}` : EFFORT_NO_DATA
}
