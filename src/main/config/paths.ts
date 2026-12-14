// Rutas de los archivos de configuración de Claude Code dentro de una raíz: un repo, la carpeta de un space o la del
// equipo (`<userData>/cascade/equipo`; ver `levels.ts`). Las tres tienen el mismo formato real.
// Nada puede quedar fuera de la raíz: ni con `..`, ni a través de un enlace simbólico o una junction.

import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { ConfigLevel } from '@shared/cascade'
import { AGENTS_MD_FILE, GROK_AGENTS_DIR } from '@shared/config'
import type { ConfigFileRef } from '@shared/config'

export const OUTSIDE_ROOT_MESSAGE = 'Esa ruta sale de su carpeta (¿un enlace simbólico o una junction?). Orquesta no la toca.'
export const MISSING_ROOT_MESSAGE = 'Esa carpeta ya no existe.'

/**
 * Una raíz de configuración: la carpeta y su nivel. La carpeta la pone siempre main (`requireRepo`, el space de
 * `orquesta.json` o la del equipo), nunca el renderer. En un repo, `level.projectPath` es la propia carpeta.
 */
export interface ConfigRoot {
  dir: string
  level: ConfigLevel
}

/** La raíz de un repo ya comprobado (la ruta canónica de `findRegisteredRepo`). */
export function repoConfigRoot(repo: string): ConfigRoot {
  return { dir: repo, level: { kind: 'repo', projectPath: repo } }
}

/** Nombre de un agente (sin `.md`) o de la carpeta de una skill: un solo segmento, sin `..`. */
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

function assertName(name: string): void {
  if (!NAME_RE.test(name) || name.includes('..') || name.endsWith('.')) {
    throw new Error(`Nombre no válido: «${name}».`)
  }
}

/** Ruta relativa a la raíz, con `/`. Lanza si el nombre no es un segmento válido. */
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
    case 'agentsMd':
      return AGENTS_MD_FILE
    case 'grokAgent':
      assertName(ref.file)
      return `${GROK_AGENTS_DIR}/${ref.file}.md`
  }
}

export const AGENTS_DIR = '.claude/agents'
export const SKILLS_DIR = '.claude/skills'

/** Une raíz + ruta relativa sin dejar salir (pura: no mira el disco). */
export function joinInside(root: string, relPath: string): string {
  if (relPath === '' || isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath) || relPath.startsWith('\\\\')) {
    throw new Error(OUTSIDE_ROOT_MESSAGE)
  }
  const parts = relPath.split(/[\\/]+/)
  if (parts.some((p) => p === '..' || p === '.' || p === '')) throw new Error(OUTSIDE_ROOT_MESSAGE)
  const abs = join(root, ...parts)
  if (!isInside(root, abs)) throw new Error(OUTSIDE_ROOT_MESSAGE)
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
 * Comprueba en disco que `abs` (exista o no) queda dentro de la raíz: realpath de la raíz y del antepasado
 * existente más profundo. Un enlace roto también se rechaza. `forbidden` = carpetas reales que nunca
 * se tocan (p. ej. `~/.claude`), aunque estén dentro de la raíz (un space en la carpeta de usuario).
 */
export async function assertInsideRoot(root: string, abs: string, forbidden: readonly string[] = []): Promise<void> {
  if (!isInside(root, abs)) throw new Error(OUTSIDE_ROOT_MESSAGE)
  const rootReal = await fs.realpath(root).catch((error: unknown) => {
    throw isEnoent(error) ? new Error(MISSING_ROOT_MESSAGE, { cause: error }) : error
  })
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
      if (isDangling) throw new Error(OUTSIDE_ROOT_MESSAGE, { cause: error })
    }
    if (real !== null) {
      const resolved = tail.length > 0 ? join(real, ...[...tail].reverse()) : real
      if (!isInside(rootReal, resolved)) throw new Error(OUTSIDE_ROOT_MESSAGE)
      for (const dir of forbidden) {
        const dirReal = await fs.realpath(dir).catch(() => dir)
        if (isInside(dirReal, resolved)) throw new Error('Orquesta no toca la configuración de usuario de Claude Code.')
      }
      return
    }
    const parent = dirname(current)
    if (parent === current) throw new Error(OUTSIDE_ROOT_MESSAGE)
    tail.push(current.slice(parent.length).replace(/^[\\/]+/, ''))
    current = parent
  }
}

export interface ResolvedConfigPath {
  abs: string
  relPath: string
}

/** De `ConfigFileRef` a ruta absoluta comprobada dentro de la raíz. */
export async function resolveConfigPath(
  root: string,
  ref: ConfigFileRef,
  forbidden: readonly string[] = []
): Promise<ResolvedConfigPath> {
  const relPath = configRelPath(ref)
  const abs = joinInside(root, relPath)
  await assertInsideRoot(root, abs, forbidden)
  return { abs, relPath }
}

/** Carpeta relativa (p. ej. `.claude/agents`) comprobada dentro de la raíz. */
export async function resolveConfigDir(root: string, relPath: string, forbidden: readonly string[] = []): Promise<string> {
  const abs = joinInside(root, relPath)
  await assertInsideRoot(root, abs, forbidden)
  return abs
}
