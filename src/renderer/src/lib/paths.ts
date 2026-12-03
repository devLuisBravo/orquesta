/**
 * Comparación de rutas. En Windows no se distinguen mayúsculas y `\` vale lo mismo que `/`;
 * en macOS y Linux se comparan tal cual (salvo barras repetidas o finales).
 */
export function normalizePath(path: string, windows: boolean): string {
  let normalized = windows ? path.replace(/[\\/]+/g, '/') : path.replace(/\/+/g, '/')
  if (normalized.length > 1 && normalized.endsWith('/')) normalized = normalized.slice(0, -1)
  return windows ? normalized.toLowerCase() : normalized
}

export function samePath(a: string, b: string, windows: boolean): boolean {
  return normalizePath(a, windows) === normalizePath(b, windows)
}

/** `child` es `parent` o está dentro de ella. */
export function isPathInside(child: string, parent: string, windows: boolean): boolean {
  const c = normalizePath(child, windows)
  const p = normalizePath(parent, windows)
  if (c === p) return true
  return c.startsWith(p.endsWith('/') ? p : `${p}/`)
}

/** El elemento cuya ruta contiene a `path`; si hay varios (anidados), el más interior. */
export function containerOf<T extends { path: string }>(
  items: readonly T[],
  path: string,
  windows: boolean
): T | null {
  let best: T | null = null
  for (const item of items) {
    if (!isPathInside(path, item.path, windows)) continue
    if (!best || normalizePath(item.path, windows).length > normalizePath(best.path, windows).length) {
      best = item
    }
  }
  return best
}

/** ¿Corre en Windows? Mientras no haya `appInfo`, se deduce del navegador. */
export function detectWindows(platform: string | null | undefined): boolean {
  if (platform) return platform === 'win32'
  return typeof navigator !== 'undefined' && /win/i.test(navigator.platform)
}
