// Columna izquierda: los avisos de cada repo, space y máquina plegada. Un aviso es un agente que te necesita o con
// error; «Listo», «Trabajando», «Visto» y los demás no dejan marca. Funciones puras.
import type { VisibleState } from './agentState'

/** Agentes de un grupo que te necesitan y con error. */
export interface Attention {
  needs: number
  errors: number
}

export const NO_ATTENTION: Attention = { needs: 0, errors: 0 }

/** Los avisos de un grupo de agentes según el estado que se pinta de cada uno. */
export function attentionOf(states: Iterable<VisibleState>): Attention {
  let needs = 0
  let errors = 0
  for (const state of states) {
    if (state === 'needs-input') needs++
    else if (state === 'failed') errors++
  }
  return needs === 0 && errors === 0 ? NO_ATTENTION : { needs, errors }
}

/** La suma de los avisos de varios grupos (una máquina plegada: los de sus spaces). */
export function sumAttention(list: Iterable<Attention>): Attention {
  let needs = 0
  let errors = 0
  for (const item of list) {
    needs += item.needs
    errors += item.errors
  }
  return needs === 0 && errors === 0 ? NO_ATTENTION : { needs, errors }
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
  return `${attention.needs}|${attention.errors}`
}

export function parseAttentionKey(key: string | undefined): Attention {
  if (!key) return NO_ATTENTION
  const [needs, errors] = key.split('|').map((n) => Number(n) || 0)
  return sumAttention([{ needs: needs ?? 0, errors: errors ?? 0 }])
}
