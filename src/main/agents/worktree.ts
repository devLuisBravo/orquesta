// Datos de un repo para el diálogo de nuevo agente: commits, rama, rama base del worktree, orquestador y slugs.
// Todo en solo lectura. De la carpeta de configuración de la cuenta (`~/.claude`, `CLAUDE_CONFIG_DIR` o la de
// una cuenta de Orquesta) solo se lee `settings.json` (nunca credenciales ni `.claude.json`).

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import type {
  OrchestratorInfo,
  ProjectInspection,
  WorktreeBaseInfo,
  WorktreeBaseMode,
  WorktreeBaseModeSource
} from '@shared/types'
import type { Env } from '../env/shellEnv'

const GIT_TIMEOUT_MS = 10000

export interface GitResult {
  ok: boolean
  stdout: string
}

export function runGit(cwd: string, args: string[], env?: Env): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, env, timeout: GIT_TIMEOUT_MS, encoding: 'utf8', windowsHide: true },
      (error, stdout) => resolve({ ok: !error, stdout: (stdout ?? '').trim() })
    )
  })
}

export async function hasCommits(repo: string, env?: Env): Promise<boolean> {
  return (await runGit(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'], env)).ok
}

/** Rama actual (`HEAD` si está desacoplado). null si no hay commits o no es un repo. */
export async function currentBranch(dir: string, env?: Env): Promise<string | null> {
  const r = await runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], env)
  return r.ok && r.stdout ? r.stdout : null
}

/** `refs/remotes/origin/main` → `origin/main`. null si origin/HEAD no se puede resolver. */
export async function originHead(repo: string, env?: Env): Promise<string | null> {
  const r = await runGit(repo, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], env)
  if (!r.ok || !r.stdout) return null
  return r.stdout.replace(/^refs\/remotes\//, '')
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as unknown
  } catch {
    return undefined // no existe o JSON no válido: se salta
  }
}

function baseRefOf(settings: unknown): WorktreeBaseMode | null {
  if (typeof settings !== 'object' || settings === null) return null
  const worktree = (settings as Record<string, unknown>)['worktree']
  if (typeof worktree !== 'object' || worktree === null) return null
  const value = (worktree as Record<string, unknown>)['baseRef']
  return value === 'fresh' || value === 'head' ? value : null
}

/**
 * `worktree.baseRef`: `.claude/settings.local.json` → `.claude/settings.json` → `<carpeta de usuario>/settings.json`.
 * `userConfigDir` es la carpeta de configuración de Claude Code de la cuenta del agente (`~/.claude`,
 * `CLAUDE_CONFIG_DIR` o `<userData>/accounts/<id>`).
 */
export async function readWorktreeBaseMode(
  repo: string,
  userConfigDir: string
): Promise<{ mode: WorktreeBaseMode; source: WorktreeBaseModeSource }> {
  const candidates: [string, WorktreeBaseModeSource][] = [
    [join(repo, '.claude', 'settings.local.json'), 'settings.local'],
    [join(repo, '.claude', 'settings.json'), 'settings'],
    [join(userConfigDir, 'settings.json'), 'user']
  ]
  for (const [file, source] of candidates) {
    const mode = baseRefOf(await readJson(file))
    if (mode) return { mode, source }
  }
  return { mode: 'fresh', source: 'default' }
}

export async function resolveWorktreeBase(repo: string, userConfigDir: string, env?: Env): Promise<WorktreeBaseInfo> {
  const { mode, source } = await readWorktreeBaseMode(repo, userConfigDir)
  if (!(await hasCommits(repo, env))) {
    return { mode, modeSource: source, ref: null, fellBackToLocal: false }
  }
  if (mode === 'fresh') {
    const remote = await originHead(repo, env)
    if (remote) return { mode, modeSource: source, ref: remote, fellBackToLocal: false }
    return { mode, modeSource: source, ref: await currentBranch(repo, env), fellBackToLocal: true }
  }
  return { mode, modeSource: source, ref: await currentBranch(repo, env), fellBackToLocal: false }
}

export function worktreesDir(repo: string): string {
  return join(repo, '.claude', 'worktrees')
}

export function worktreePath(repo: string, slug: string): string {
  return join(worktreesDir(repo), slug)
}

/** Carpetas de `.claude/worktrees/`. */
export async function listWorktreeSlugs(repo: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(worktreesDir(repo), { withFileTypes: true })
    return entries.filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
}

/** `name:` del frontmatter YAML (sin parser: `yaml` llega en la Fase 4). */
export function parseFrontmatterName(content: string): string | null {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content)
  if (!fm) return null
  const line = /^name:[ \t]*(.+?)[ \t]*$/m.exec(fm[1] ?? '')
  if (!line) return null
  let value = (line[1] ?? '').replace(/[ \t]+#.*$/, '').trim()
  if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1).trim()
  return value === '' ? null : value
}

export async function findOrchestrator(repo: string): Promise<OrchestratorInfo | null> {
  const file = join(repo, '.claude', 'agents', 'orquestador.md')
  let content: string
  try {
    content = await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
  return { agentName: parseFrontmatterName(content) ?? basename(file, '.md'), file }
}

export interface InspectDeps {
  /** Carpeta de configuración de Claude Code de la cuenta (para `worktree.baseRef` del usuario). */
  userConfigDir: string
  env?: Env
  /** Agentes vivos del repo (running/closing) y sus slugs de worktree. */
  liveAgents: { worktreeSlug: string | null }[]
}

export async function inspectProject(repo: string, deps: InspectDeps): Promise<ProjectInspection> {
  const [orchestrator, commits, worktreeBase, dirs] = await Promise.all([
    findOrchestrator(repo),
    hasCommits(repo, deps.env),
    resolveWorktreeBase(repo, deps.userConfigDir, deps.env),
    listWorktreeSlugs(repo)
  ])
  const branch = commits ? await currentBranch(repo, deps.env) : null
  const live = deps.liveAgents.map((a) => a.worktreeSlug).filter((s): s is string => !!s)
  const taken = Array.from(new Set([...dirs, ...live]))
  return {
    projectPath: repo,
    orchestrator,
    hasCommits: commits,
    currentBranch: branch,
    worktreeBase,
    liveAgentCount: deps.liveAgents.length,
    takenWorktreeSlugs: taken
  }
}
