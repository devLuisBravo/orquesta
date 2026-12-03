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

interface SpaceLike {
  path: string
  extraProjects?: readonly string[]
}

/** `path` es un proyecto externo de `space` o está dentro de su carpeta. */
export function belongsToSpace(path: string, space: SpaceLike, windows: boolean): boolean {
  return (
    isPathInside(path, space.path, windows) || (space.extraProjects ?? []).some((p) => samePath(p, path, windows))
  )
}

/** El space de un proyecto: el que lo tiene como externo y, si no, el que lo contiene (el más interior). */
export function spaceOfProject<T extends SpaceLike>(spaces: readonly T[], path: string, windows: boolean): T | null {
  const external = spaces.find((s) => (s.extraProjects ?? []).some((p) => samePath(p, path, windows)))
  return external ?? containerOf(spaces, path, windows)
}

/** ¿Corre en Windows? Mientras no haya `appInfo`, se deduce del navegador. */
export function detectWindows(platform: string | null | undefined): boolean {
  if (platform) return platform === 'win32'
  return typeof navigator !== 'undefined' && /win/i.test(navigator.platform)
}
