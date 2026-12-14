// Lo que se dice a un agente de los docs (`docs/rediseno/05-documentacion.md` §D2). Por defecto, nada. Con «Decir a
// los agentes dónde están los docs» marcado en un nivel, una sola línea fija con las rutas (sin contenido, fechas ni
// recuentos: no rompe la caché del prompt). Con «y darles acceso» (space y equipo), su carpeta va con `--add-dir`.

import { promises as fs } from 'node:fs'
import type { ConfigLevel } from '@shared/cascade'
import { DOCS_DEFAULT_DIR, docsAgentLine } from '@shared/docs'
import type { DocsAgentEntry, DocsLevelSettings } from '@shared/docs'
import type { Space } from '@shared/types'
import { findRegisteredRepoSpace } from '../spaces/scanRepos'
import type { DocsRoots } from './roots'

export interface DocsAgentInfo {
  /** La línea para el prompt de sistema; null = ningún nivel marcado con carpeta. */
  line: string | null
  /** Carpetas para `--add-dir` (space y equipo con «y darles acceso»). */
  dirs: string[]
}

export interface DocsAgentDeps {
  roots: Pick<DocsRoots, 'resolve'>
  getSpaces(): Space[]
  getDocsLevel(level: ConfigLevel): DocsLevelSettings
}

async function isDirectory(path: string): Promise<boolean> {
  const st = await fs.stat(path).catch(() => null)
  return st?.isDirectory() ?? false
}

/** Lo de los docs para un agente de ese repo: repo, su space y el equipo, solo los marcados y con carpeta. */
export async function docsAgentInfo(deps: DocsAgentDeps, projectPath: string): Promise<DocsAgentInfo> {
  const found = await findRegisteredRepoSpace(projectPath, deps.getSpaces()).catch(() => null)
  const levels: ConfigLevel[] = [{ kind: 'machine' }]
  if (found) levels.push({ kind: 'space', spaceId: found.spaceId }, { kind: 'repo', projectPath: found.repo })
  const entries: DocsAgentEntry[] = []
  const dirs: string[] = []
  for (const level of levels) {
    const settings = deps.getDocsLevel(level)
    if (!settings.tellAgents && !settings.grantAccess) continue
    const root = await deps.roots.resolve(level).catch(() => null)
    if (!root?.dir || !(await isDirectory(root.dir))) continue
    if (settings.tellAgents) {
      const path = level.kind === 'repo' ? (settings.dir ?? DOCS_DEFAULT_DIR) : root.dir
      entries.push({ kind: level.kind, path: path === '.' ? '.' : path })
    }
    if (settings.grantAccess && level.kind !== 'repo') dirs.push(root.dir)
  }
  return { line: docsAgentLine(entries), dirs }
}

/** Añade la línea de los docs al final del prompt compuesto (separada como una sección más). */
export function withDocsLine(prompt: string, line: string | null): string {
  if (!line) return prompt
  return prompt.trim() === '' ? line : `${prompt}\n\n${line}`
}
