// Título de agente → nombre de worktree (`-w <slug>`, carpeta `.claude/worktrees/<slug>`, rama `worktree-<slug>`).

const MAX_SLUG_LENGTH = 40
const FALLBACK_SLUG = 'agente'

/** Nombres de dispositivo que Windows no admite como carpeta (con o sin extensión). */
const WINDOWS_RESERVED = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`)
])

/**
 * Minúsculas, sin tildes (ñ → n), solo `[a-z0-9-]`, sin guiones repetidos ni en los extremos,
 * como mucho 40 caracteres. Si no queda nada, `agente`. Evita los nombres reservados de Windows.
 */
export function slugify(title: string): string {
  let slug = title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

  if (slug.length > MAX_SLUG_LENGTH) {
    slug = slug.slice(0, MAX_SLUG_LENGTH).replace(/-+$/g, '')
  }
  if (slug === '') return FALLBACK_SLUG
  if (WINDOWS_RESERVED.has(slug)) return `${slug}-1`
  return slug
}

/**
 * Devuelve `base` si está libre; si no, `base-2`, `base-3`… Compara sin distinguir mayúsculas
 * (Windows y macOS no distinguen en el sistema de archivos).
 */
export function uniqueSlug(base: string, taken: Iterable<string>): string {
  const used = new Set(Array.from(taken, (s) => s.toLowerCase()))
  if (!used.has(base.toLowerCase())) return base
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const head = base.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/g, '')
    const candidate = `${head}${suffix}`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

/** Rama que crea Claude Code para `-w <slug>`. */
export function worktreeBranch(slug: string): string {
  return `worktree-${slug}`
}
