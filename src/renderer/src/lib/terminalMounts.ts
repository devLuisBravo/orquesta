// Qué terminales del centro siguen montadas: las de los paneles del repo que se ve y unas pocas vistas hace poco (para
// volver a ellas sin repetir su buffer). Las demás se desmontan: su xterm se libera y su salida deja de llegar.

/** Terminales vistas hace poco que siguen montadas, además de las de los paneles. */
export const RECENT_TERMINALS = 4

/**
 * Lista de montadas, de la más reciente a la más vieja: las que se ven ahora (`shown`, en su orden) y, detrás, las de
 * antes que aún existen, como mucho `max` que no se ven.
 */
export function nextMounted(
  previous: readonly string[],
  shown: readonly string[],
  exists: (key: string) => boolean,
  max = RECENT_TERMINALS
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const key of shown) {
    if (seen.has(key) || !exists(key)) continue
    seen.add(key)
    out.push(key)
  }
  let extra = 0
  for (const key of previous) {
    if (extra >= max) break
    if (seen.has(key) || !exists(key)) continue
    seen.add(key)
    out.push(key)
    extra += 1
  }
  return out
}

/** Misma lista (mismo orden): para no cambiar el estado si nada cambió. */
export function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, i) => key === b[i])
}
