// Columna izquierda: los avisos de cada repositorio, space y máquina plegada. El punto se enciende según el estado de
// los agentes (rojo, naranja, verde, azul; «Visto», «En espera» y cerrados no lo encienden) y el contador cuenta los
// que te necesitan o con error. Funciones puras.
import type { VisibleState } from './agentState'

/** Tono del punto de un grupo, de mayor a menor prioridad: error, te necesita, listo sin ver, trabajando, esperando. */
export type DotTone = 'error' | 'needs' | 'done' | 'work' | 'wait'

const DOT_ORDER: readonly DotTone[] = ['error', 'needs', 'done', 'work', 'wait']

const DOT_OF_STATE: Partial<Record<VisibleState, DotTone>> = {
  failed: 'error',
  'needs-input': 'needs',
  done: 'done',
  working: 'work',
  waiting: 'wait'
}

/** El tono del punto según el estado que se pinta de cada agente; null si ninguno enciende nada. */
export function dotToneOf(states: Iterable<VisibleState>): DotTone | null {
  let best = DOT_ORDER.length
  for (const state of states) {
    const tone = DOT_OF_STATE[state]
    if (tone) best = Math.min(best, DOT_ORDER.indexOf(tone))
  }
  return DOT_ORDER[best] ?? null
}

/** Agentes de un grupo que te necesitan y con error, y el tono del punto. */
export interface Attention {
  needs: number
  errors: number
  dot: DotTone | null
}

export const NO_ATTENTION: Attention = { needs: 0, errors: 0, dot: null }

function makeAttention(needs: number, errors: number, dot: DotTone | null): Attention {
  return needs === 0 && errors === 0 && !dot ? NO_ATTENTION : { needs, errors, dot }
}

/** Los avisos de un grupo de agentes según el estado que se pinta de cada uno. */
export function attentionOf(states: Iterable<VisibleState>): Attention {
  const list = [...states]
  let needs = 0
  let errors = 0
  for (const state of list) {
    if (state === 'needs-input') needs++
    else if (state === 'failed') errors++
  }
  return makeAttention(needs, errors, dotToneOf(list))
}

/** La suma de los avisos de varios grupos (una máquina plegada: los de sus spaces); el punto, el más prioritario. */
export function sumAttention(list: Iterable<Attention>): Attention {
  let needs = 0
  let errors = 0
  let best = DOT_ORDER.length
  for (const item of list) {
    needs += item.needs
    errors += item.errors
    if (item.dot) best = Math.min(best, DOT_ORDER.indexOf(item.dot))
  }
  return makeAttention(needs, errors, DOT_ORDER[best] ?? null)
}

/** El número del contador: te necesitan + errores. */
export function attentionCount(attention: Attention): number {
  return attention.needs + attention.errors
}

/** Color del punto y del contador: naranja si alguno te necesita, rojo si solo hay errores; null si nada. */
export function attentionTone(attention: Attention): 'needs' | 'error' | null {
  if (attention.needs > 0) return 'needs'
  return attention.errors > 0 ? 'error' : null
}

/** «1 agente te necesita», «2 te necesitan · 1 con error», «3 agentes con error»; vacío si nada. */
export function attentionText(attention: Attention): string {
  const { needs, errors } = attention
  const needsText = needs === 1 ? '1 te necesita' : `${needs} te necesitan`
  const errorsText = `${errors} con error`
  if (needs > 0 && errors > 0) return `${needsText} · ${errorsText}`
  if (needs > 0) return needs === 1 ? '1 agente te necesita' : `${needs} agentes te necesitan`
  if (errors > 0) return errors === 1 ? '1 agente con error' : `${errors} agentes con error`
  return ''
}

/** Para guardar en el store como texto (con `useShallow`, la columna solo se repinta si cambia algún contador). */
export function attentionKey(attention: Attention): string {
  return `${attention.needs}|${attention.errors}|${attention.dot ?? ''}`
}

export function parseAttentionKey(key: string | undefined): Attention {
  if (!key) return NO_ATTENTION
  const [needs, errors, dot] = key.split('|')
  const tone = DOT_ORDER.find((t) => t === dot) ?? null
  return makeAttention(Number(needs) || 0, Number(errors) || 0, tone)
}
