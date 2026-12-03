// Rutas de los archivos de configuración de Claude Code dentro de un repo.
// Nada puede quedar fuera del repo: ni con `..`, ni a través de un enlace simbólico o una junction.

import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { ConfigFileRef } from '@shared/config'

export const OUTSIDE_REPO_MESSAGE = 'Esa ruta sale del repo (¿un enlace simbólico o una junction?). Orquesta no la toca.'

/** Nombre de un agente (sin `.md`) o de la carpeta de una skill: un solo segmento, sin `..`. */
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

function assertName(name: string): void {
  if (!NAME_RE.test(name) || name.includes('..') || name.endsWith('.')) {
    throw new Error(`Nombre no válido: «${name}».`)
  }
}

/** Ruta relativa al repo, con `/`. Lanza si el nombre no es un segmento válido. */
export function configRelPath(ref: ConfigFileRef): string {
  switch (ref.kind) {
    case 'claudeMd':
      if (ref.file !== 'CLAUDE.md' && ref.file !== '.claude/CLAUDE.md' && ref.file !== 'CLAUDE.local.md') {
        throw new Error('Archivo CLAUDE.md no válido.')
      }
      return ref.file
    case 'settings':
      if (ref.scope === 'shared') return '.claude/settings.json'
      if (ref.scope === 'local') return '.claude/settings.local.json'
      throw new Error('Ámbito de settings no válido.')
    case 'agent':
      assertName(ref.file)
      return `.claude/agents/${ref.file}.md`
    case 'skill':
      assertName(ref.dir)
      return `.claude/skills/${ref.dir}/SKILL.md`
    case 'mcp':
      return '.mcp.json'
  }
}

export const AGENTS_DIR = '.claude/agents'
export const SKILLS_DIR = '.claude/skills'

/** Une repo + ruta relativa sin dejar salir (pura: no mira el disco). */
export function joinInside(repoRoot: string, relPath: string): string {
  if (relPath === '' || isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath) || relPath.startsWith('\\\\')) {
    throw new Error(OUTSIDE_REPO_MESSAGE)
  }
  const parts = relPath.split(/[\\/]+/)
  if (parts.some((p) => p === '..' || p === '.' || p === '')) throw new Error(OUTSIDE_REPO_MESSAGE)
  const abs = join(repoRoot, ...parts)
  if (!isInside(repoRoot, abs)) throw new Error(OUTSIDE_REPO_MESSAGE)
  return abs
}

export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  if (rel === '') return true
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../')
}

function isEnoent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Comprueba en disco que `abs` (exista o no) queda dentro del repo: realpath del repo y del antepasado
 * existente más profundo. Un enlace roto también se rechaza. `forbidden` = carpetas reales que nunca
 * se tocan (p. ej. `~/.claude`), aunque estén dentro del repo.
 */
export async function assertInsideRepo(repoRoot: string, abs: string, forbidden: readonly string[] = []): Promise<void> {
  if (!isInside(repoRoot, abs)) throw new Error(OUTSIDE_REPO_MESSAGE)
  const repoReal = await fs.realpath(repoRoot)
  let current = abs
  const tail: string[] = []
  for (;;) {
    let real: string | null = null
    try {
      real = await fs.realpath(current)
    } catch (error) {
      if (!isEnoent(error)) throw error
      // ¿Existe como enlace pero apunta a nada? Entonces no se sabe adónde iría: fuera.
      const isDangling = await fs.lstat(current).then(
        () => true,
        () => false
      )
      if (isDangling) throw new Error(OUTSIDE_REPO_MESSAGE, { cause: error })
    }
    if (real !== null) {
      const resolved = tail.length > 0 ? join(real, ...[...tail].reverse()) : real
      if (!isInside(repoReal, resolved)) throw new Error(OUTSIDE_REPO_MESSAGE)
      for (const dir of forbidden) {
        const dirReal = await fs.realpath(dir).catch(() => dir)
        if (isInside(dirReal, resolved)) throw new Error('Orquesta no toca la configuración de usuario de Claude Code.')
      }
      return
    }
    const parent = dirname(current)
    if (parent === current) throw new Error(OUTSIDE_REPO_MESSAGE)
    tail.push(current.slice(parent.length).replace(/^[\\/]+/, ''))
    current = parent
  }
}

export interface ResolvedConfigPath {
  abs: string
  relPath: string
}

/** De `ConfigFileRef` a ruta absoluta comprobada dentro del repo. */
export async function resolveConfigPath(
  repoRoot: string,
  ref: ConfigFileRef,
  forbidden: readonly string[] = []
): Promise<ResolvedConfigPath> {
  const relPath = configRelPath(ref)
  const abs = joinInside(repoRoot, relPath)
  await assertInsideRepo(repoRoot, abs, forbidden)
  return { abs, relPath }
}

/** Carpeta relativa (p. ej. `.claude/agents`) comprobada dentro del repo. */
export async function resolveConfigDir(
  repoRoot: string,
  relPath: string,
  forbidden: readonly string[] = []
): Promise<string> {
  const abs = joinInside(repoRoot, relPath)
  await assertInsideRepo(repoRoot, abs, forbidden)
  return abs
}
