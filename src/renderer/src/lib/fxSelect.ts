// Selector propio de Foco (`FxSelect`): lógica pura del teclado. Flechas sin dar la vuelta y saltando las opciones
// desactivadas, Inicio/Fin y «escribir para saltar» (la primera opción que empieza por lo tecleado, sin tildes).
import { normalizeText } from './focus'

export interface SelectOptionLike {
  label: string
  disabled?: boolean
}

/** La opción activa tras moverse `delta` (±1) desde `index`, saltando las desactivadas; la misma si no hay otra. */
export function stepOption(options: readonly SelectOptionLike[], index: number, delta: 1 | -1): number {
  for (let i = index + delta; i >= 0 && i < options.length; i += delta) if (!options[i].disabled) return i
  return index
}

/** La primera (o la última) opción activable; -1 si ninguna. */
export function edgeOption(options: readonly SelectOptionLike[], edge: 'first' | 'last'): number {
  if (edge === 'first') return options.findIndex((o) => !o.disabled)
  for (let i = options.length - 1; i >= 0; i--) if (!options[i].disabled) return i
  return -1
}

/**
 * «Escribir para saltar»: con lo tecleado hasta ahora (`query`), la primera opción activable que empieza por ello, a
 * partir de la siguiente a `from` y dando la vuelta. Con una sola letra repetida, pasa a la siguiente que empieza
 * por esa letra. -1 si ninguna.
 */
export function typeahead(options: readonly SelectOptionLike[], query: string, from: number): number {
  const q = normalizeText(query)
  if (q === '') return -1
  const single = q.length > 1 && [...q].every((ch) => ch === q[0]) ? q[0] : q
  const n = options.length
  const start = single.length === 1 ? from + 1 : from
  for (let k = 0; k < n; k++) {
    const i = (((start + k) % n) + n) % n
    const option = options[i]
    if (!option.disabled && normalizeText(option.label).startsWith(single)) return i
  }
  return -1
}
