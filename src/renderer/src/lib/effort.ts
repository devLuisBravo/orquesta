// Indicador de esfuerzo en barras (como el de señal): cuántas barras se rellenan. Sin color: el color es solo de los
// estados (Te necesita, Error y Listo).
import type { AgentEffort } from '@shared/types'

export const EFFORT_BAR_COUNT = 5

/** Barras rellenas por nivel: low 1 … max 5. Los de Grok: `none` ninguna y `minimal` una, como `low`. */
const FILLED: Record<AgentEffort, number> = { none: 0, minimal: 1, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }

export const EFFORT_MEANING: Record<AgentEffort, string> = {
  none: 'Sin razonamiento: lo más rápido.',
  minimal: 'Razona lo mínimo.',
  low: 'Respuestas rápidas, razona poco.',
  medium: 'Equilibrio entre rapidez y razonamiento.',
  high: 'Razona más a fondo antes de responder.',
  xhigh: 'Razonamiento muy profundo: más lento y gasta más.',
  max: 'Razonamiento máximo: el más lento y el que más gasta.'
}

export function effortFilledCount(level: AgentEffort | null): number {
  return level ? FILLED[level] : 0
}

/** Las 5 barras, de la más baja a la más alta: rellena o tenue. */
export function effortBars(level: AgentEffort | null): boolean[] {
  const filled = effortFilledCount(level)
  return Array.from({ length: EFFORT_BAR_COUNT }, (_, i) => i < filled)
}

export const EFFORT_NO_DATA = 'Esfuerzo: sin datos (el modelo no lo admite o aún no ha llegado)'

export function effortTooltip(level: AgentEffort | null): string {
  return level ? `Esfuerzo: ${level}\n${EFFORT_MEANING[level]}` : EFFORT_NO_DATA
}
