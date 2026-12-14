// Lo puro de las herramientas MCP de Orquesta (`docs/rediseno/04-agentes-y-assist.md`, D4, D6 y D8): qué ve y a quién
// escribe un agente, ids cortos, estado tal como lo ve otro agente, límites de `agent_new` y las filas y fichas con
// sus recortes. Sin E/S: todo sale del `AgentPort` (`tools.ts` lo llama). Nunca se lee entorno, ajustes ni archivos:
// la ficha sale del `TurnDigest` (ya saneado) y del runtime.

import {
  AGENT_DETAIL_MAX_BYTES,
  AGENTS_TASK_MAX,
  LINKS_HARD_CAPS,
  LINKS_MAX_AGENTS_RANGE,
  SHORT_ID_LENGTH
} from '@shared/agentLinks'
import type { AgentLinksPolicy, LinkState, LinksSee } from '@shared/agentLinks'
import type { AgentInfo } from '@shared/types'
import { samePath } from '../spaces/scanRepos'
import type { LinkAgent, LinkRepo } from './port'

/** De menos a más amplio. */
export const SEE_ORDER: readonly LinksSee[] = ['repo', 'space', 'machine', 'all']

/** Assist (pieza 2): lo ve todo y escribe a cualquiera visible de su máquina, sin límites de repo pero con los topes fijos. */
export const GLOBAL_LINKS_POLICY: AgentLinksPolicy = {
  linksEnabled: true,
  linksSee: 'all',
  linksSend: 'visible',
  linksSpawn: 'ask',
  linksSpawnWhere: 'visible',
  linksMaxAgents: LINKS_MAX_AGENTS_RANGE.max,
  linksMaxDepth: LINKS_HARD_CAPS.depth
}

/** El ámbito pedido, nunca más amplio que el de la política. */
export function narrowScope(allowed: LinksSee, requested: LinksSee | undefined): LinksSee {
  if (!requested) return allowed
  return SEE_ORDER.indexOf(requested) < SEE_ORDER.indexOf(allowed) ? requested : allowed
}

const idOf = (a: LinkAgent): string => a.info.record.id

/** ¿Está `target` dentro del ámbito `see` de `self` (en la misma máquina)? */
export function inScope(self: LinkAgent, target: LinkAgent, see: LinksSee): boolean {
  if (see === 'machine' || see === 'all') return true
  const sameRepo = samePath(self.info.record.projectPath, target.info.record.projectPath)
  if (see === 'repo') return sameRepo
  return self.space ? target.space?.id === self.space.id : sameRepo
}

/** ¿Está ese repo dentro del ámbito `see` de `self`? */
export function repoInScope(self: LinkAgent, repo: LinkRepo, see: LinksSee): boolean {
  if (see === 'machine' || see === 'all') return true
  const sameRepo = samePath(self.info.record.projectPath, repo.projectPath)
  if (see === 'repo') return sameRepo
  return self.space ? repo.space?.id === self.space.id : sameRepo
}

/** Los que creó y su propio padre (en esta máquina): siempre los ve y les puede escribir. */
export function isRelated(self: LinkAgent, target: LinkAgent, machineId: string): boolean {
  if (target.info.record.createdBy?.agentId === idOf(self)) return true
  const parent = self.info.record.createdBy
  return !!parent && parent.machineId === machineId && parent.agentId === idOf(target)
}

/** Los agentes de esta máquina que ve `self` con ese ámbito (sin él mismo). */
export function visibleLocal(
  self: LinkAgent | null,
  agents: LinkAgent[],
  see: LinksSee,
  options: { callerId: string; machineId: string; global: boolean }
): LinkAgent[] {
  return agents.filter((a) => {
    if (idOf(a) === options.callerId) return false
    if (!self) return options.global
    return inScope(self, a, see) || isRelated(self, a, options.machineId)
  })
}

// ── Estado ──

export function isAlive(info: AgentInfo): boolean {
  return info.runtime.status === 'running'
}

export function isClosed(info: AgentInfo): boolean {
  return info.runtime.status === 'closed' || info.runtime.status === 'closing' || info.runtime.status === 'error'
}

/** Estado tal como lo ve otro agente (`LINK_STATES`). */
export function linkState(info: AgentInfo): LinkState {
  const r = info.runtime
  if (r.status === 'error' || r.activity === 'failed') return 'error'
  if (isClosed(info)) return r.activity === 'idle' ? 'idle' : 'done'
  if (r.request?.state === 'pending' || r.activity === 'needs-input') return 'needs-you'
  if (r.activity === 'working' || r.activity === 'waiting') return 'working'
  if (r.activity === 'done') return 'done'
  return 'idle'
}

/**
 * Listo para `agent_wait`: terminó, te necesita, falló o se cerró, y sin mensajes de otros agentes por empezar
 * (mientras haya, su estado aún es el de antes del mensaje).
 */
export function isReady(agent: LinkAgent): boolean {
  if (agent.inbox > 0 && !isClosed(agent.info)) return false
  if (isClosed(agent.info)) return true
  const s = linkState(agent.info)
  return s === 'done' || s === 'needs-you' || s === 'error'
}

// ── Ids cortos ──

/** Id corto de cada uno: 8 caracteres, más si dos comparten el prefijo. */
export function shortIds(ids: readonly string[]): Map<string, string> {
  const out = new Map<string, string>()
  const lower = [...new Set(ids.map((id) => id.toLowerCase()))]
  for (const id of lower) {
    let len = Math.min(SHORT_ID_LENGTH, id.length)
    while (len < id.length && lower.some((o) => o !== id && o.startsWith(id.slice(0, len)))) len++
    out.set(id, id.slice(0, len))
  }
  return new Map(ids.map((id) => [id, out.get(id.toLowerCase()) as string]))
}

export type IdResolution<T> = { ok: T } | { error: string }

/** Resuelve un id (entero o prefijo) entre `candidates`. Mensajes en inglés: los lee el modelo. */
export function resolveId<T>(input: string, candidates: readonly T[], idOfCandidate: (c: T) => string): IdResolution<T> {
  const q = input.trim().toLowerCase()
  const exact = candidates.filter((c) => idOfCandidate(c).toLowerCase() === q)
  if (exact.length === 1) return { ok: exact[0] as T }
  const matches = candidates.filter((c) => idOfCandidate(c).toLowerCase().startsWith(q))
  if (matches.length === 1) return { ok: matches[0] as T }
  if (matches.length === 0) return { error: `No visible agent with id ${input}.` }
  return { error: `Id ${input} matches ${matches.length} agents: use more characters.` }
}

// ── Textos ──

/** Una línea, recortada con «…». */
export function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, Math.max(0, max - 1)).trimEnd()}…` : one
}

/** Texto multilínea recortado con «…» (conserva los saltos). */
export function clipBlock(text: string, max: number): string {
  const t = text.trim()
  return t.length > max ? `${t.slice(0, Math.max(0, max - 1)).trimEnd()}…` : t
}

/** «45s», «2m», «1h», «3d». */
export function compactDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

/** «máquina › space › repo · rama». */
export function whereOf(machine: string, agent: LinkAgent): string {
  const parts = [machine, agent.space?.name, agent.repoName].filter((p): p is string => !!p)
  const branch = agent.info.record.branch
  return `${parts.join(' › ')}${branch ? ` · ${branch}` : ''}`
}

// ── Filas y fichas ──

/** Un agente visto por quien llama: de qué máquina y con qué otros agentes de esa máquina (para `by` y `children`). */
export interface SeenAgent {
  agent: LinkAgent
  machine: string
  machineId: string
  local: boolean
  peers: readonly LinkAgent[]
}

export interface RowContext {
  now: number
  short: ReadonlyMap<string, string>
}

export interface AgentRow {
  id: string
  name: string
  where: string
  ai: string
  state: LinkState
  for: string
  task?: string
  by?: string
  /** Proceso cerrado: no recibe mensajes. */
  closed?: true
}

const shortOf = (ctx: RowContext, id: string): string => ctx.short.get(id) ?? id.slice(0, SHORT_ID_LENGTH)

export function agentRow(seen: SeenAgent, ctx: RowContext): AgentRow {
  const { info } = seen.agent
  const since = Date.parse(info.runtime.activitySince)
  const row: AgentRow = {
    id: shortOf(ctx, info.record.id),
    name: clip(info.record.title, 80),
    where: whereOf(seen.machine, seen.agent),
    ai: info.record.provider ?? 'claude',
    state: linkState(info),
    for: compactDuration(Number.isFinite(since) ? ctx.now - since : 0)
  }
  const asked = info.runtime.turn?.asked?.text
  if (asked) row.task = clip(asked, AGENTS_TASK_MAX)
  const parentId = info.record.createdBy?.agentId
  if (parentId) {
    const parent = seen.peers.find((p) => idOf(p) === parentId)
    row.by = parent ? clip(parent.info.record.title, 80) : parentId.slice(0, SHORT_ID_LENGTH)
  }
  if (isClosed(info)) row.closed = true
  return row
}

const STATE_ORDER: Record<LinkState, number> = { 'needs-you': 0, working: 1, error: 2, done: 3, idle: 4 }

/** Orden de la lista: primero los que te necesitan y trabajan; dentro, el cambio más reciente primero. */
export function compareSeen(a: SeenAgent, b: SeenAgent): number {
  const d = STATE_ORDER[linkState(a.agent.info)] - STATE_ORDER[linkState(b.agent.info)]
  if (d !== 0) return d
  return Date.parse(b.agent.info.runtime.activitySince) - Date.parse(a.agent.info.runtime.activitySince) || 0
}

const DETAIL_ASKED_MAX = 1000
const DETAIL_QUESTION_MAX = 600
const DETAIL_LAST_MAX = 2000
const DETAIL_FAILURE_DETAIL_MAX = 600
const DETAIL_TOP_FILES = 5

/** Texto de lo que pide ahora (sin el detalle de un permiso, que puede llevar contenido de archivos). */
function questionOf(info: AgentInfo): { kind: string; text: string } | null {
  const req = info.runtime.request
  if (req && req.state === 'pending') {
    const parts = [req.title]
    for (const q of req.questions) {
      const options = q.options.map((o) => o.label).join(' / ')
      parts.push(options ? `${q.question} (${options})` : q.question)
    }
    if (req.kind === 'plan' && req.plan) parts.push(req.plan)
    return { kind: req.kind, text: clipBlock(parts.join('\n'), DETAIL_QUESTION_MAX) }
  }
  const pending = info.runtime.turn?.pendingPermission
  if (pending && !isClosed(info)) return { kind: 'permission', text: clip(pending, DETAIL_QUESTION_MAX) }
  return null
}

/** Ficha de un agente (`agents` con `id`), aún sin recortar a `AGENT_DETAIL_MAX_BYTES`. */
export function agentDetail(seen: SeenAgent, ctx: RowContext): Record<string, unknown> {
  const { info } = seen.agent
  const digest = info.runtime.turn ?? null
  const detail: Record<string, unknown> = { ...agentRow(seen, ctx) }
  const model = info.runtime.model ?? info.record.model
  if (model) detail.model = model
  if (digest?.asked) {
    detail.asked = {
      text: clipBlock(digest.asked.text, DETAIL_ASKED_MAX),
      ...(digest.asked.from ? { from: digest.asked.from } : {})
    }
  }
  if (digest) {
    const did: Record<string, unknown> = {}
    if (digest.filesTotal > 0) {
      did.files = digest.filesTotal
      did.top = digest.files.slice(0, DETAIL_TOP_FILES).map((f) => f.path)
    }
    if (digest.commands.total > 0) did.commands = { total: digest.commands.total, failed: digest.commands.failed }
    if (digest.tests) did.tests = testsText(digest.tests)
    if (digest.subagents.total > 0) did.subagents = digest.subagents.total
    if (digest.git) {
      did.git = {
        commits: digest.git.commits,
        pushed: digest.git.pushed,
        ...(digest.git.pr ? { pr: digest.git.pr.url } : {})
      }
    }
    if (Object.keys(did).length > 0) detail.did = did
    if (digest.current) detail.now = digest.current
  }
  const question = questionOf(info)
  if (question) detail.question = question
  if (digest?.failure) {
    detail.failure = {
      kind: digest.failure.kind,
      text: digest.failure.text,
      ...(digest.failure.detail ? { detail: clipBlock(digest.failure.detail, DETAIL_FAILURE_DETAIL_MAX) } : {})
    }
  }
  if (info.runtime.lastMessage) detail.last = clipBlock(info.runtime.lastMessage, DETAIL_LAST_MAX)
  const children = seen.peers.filter((p) => p.info.record.createdBy?.agentId === info.record.id).map((p) => shortOf(ctx, idOf(p)))
  if (children.length > 0) detail.children = children
  return detail
}

function testsText(tests: NonNullable<NonNullable<AgentInfo['runtime']['turn']>['tests']>): string {
  const parts: string[] = []
  if (tests.outcome === 'failed') parts.push(tests.failed !== null ? `failed ${tests.failed}` : 'failed')
  if (tests.passed !== null) parts.push(`passed ${tests.passed}`)
  else if (tests.outcome === 'passed') parts.push('passed')
  if (parts.length === 0) parts.push(tests.outcome)
  return parts.join(', ')
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), 'utf8')

/** Recorta la ficha hasta que quepa en `max` bytes (lo menos útil primero; la fila nunca se quita). */
export function fitDetail(detail: Record<string, unknown>, max = AGENT_DETAIL_MAX_BYTES): Record<string, unknown> {
  const d: Record<string, unknown> = structuredClone(detail)
  const setText = (key: 'asked' | 'question', n: number): void => {
    const v = d[key] as { text: string } | undefined
    if (v) v.text = clipBlock(v.text, n)
  }
  const steps: (() => void)[] = [
    () => typeof d.last === 'string' && (d.last = clipBlock(d.last, 1000)),
    () => {
      const f = d.failure as { detail?: string } | undefined
      if (f) delete f.detail
    },
    () => setText('asked', 500),
    () => setText('question', 300),
    () => typeof d.last === 'string' && (d.last = clipBlock(d.last, 300)),
    () => {
      const did = d.did as { top?: string[] } | undefined
      if (did) delete did.top
    },
    () => Array.isArray(d.children) && d.children.length > 10 && (d.children = [...d.children.slice(0, 10), `+${d.children.length - 10}`]),
    () => setText('asked', 150),
    () => setText('question', 150),
    () => delete d.last,
    () => delete d.failure,
    () => delete d.did,
    () => delete d.children,
    () => delete d.question,
    () => delete d.asked,
    () => typeof d.task === 'string' && (d.task = clip(d.task, 40)),
    () => typeof d.now === 'string' && (d.now = clip(d.now, 40))
  ]
  for (const step of steps) {
    if (bytes(d) <= max) break
    step()
  }
  return d
}

// ── Escribir ──

/** ¿Puede `self` escribir a `target`? (vivo, de esta máquina y visible ya comprobados aparte). */
export function canSend(
  self: LinkAgent | null,
  target: LinkAgent,
  policy: AgentLinksPolicy,
  options: { machineId: string; global: boolean }
): boolean {
  if (options.global) return true
  if (!self || idOf(self) === idOf(target)) return false
  if (policy.linksSend === 'visible') return true
  return isRelated(self, target, options.machineId)
}

// ── Crear: límites ──

export type SpawnLimitKind = 'repo' | 'depth' | 'machine' | 'hour'

export interface SpawnLimitHit {
  kind: SpawnLimitKind
  limit: number
  /** Para el modelo (inglés, corto). */
  message: string
  /** Aviso en Foco (español). */
  note: string
}

export interface SpawnLimitInput {
  callerName: string
  /** Profundidad de quien crea (0 si lo creó el usuario). */
  callerDepth: number
  global: boolean
  /** Política (efectiva) de quien crea: profundidad. */
  callerPolicy: AgentLinksPolicy
  /** Política (efectiva) del repo destino: agentes por repo. */
  targetPolicy: AgentLinksPolicy
  target: LinkRepo
  agents: readonly LinkAgent[]
  pending: readonly { parentId: string; projectPath: string }[]
  /** Creaciones de quien crea en la última hora. */
  recentSpawns: number
}

/** Comprueba los límites de `agent_new` (los de nivel y los topes fijos). Devuelve la profundidad nueva o el límite. */
export function checkSpawnLimits(input: SpawnLimitInput): { depth: number } | { hit: SpawnLimitHit } {
  const who = input.callerName
  const prefix = `${who} no pudo crear otro agente`
  const live = input.agents.filter((a) => a.info.record.createdBy && isAlive(a.info))

  if (input.recentSpawns >= LINKS_HARD_CAPS.spawnsPerHour) {
    const n = LINKS_HARD_CAPS.spawnsPerHour
    return hit('hour', n, `Limit reached: ${n} new agents per hour. Try later.`, `${prefix}: límite de ${n} por hora`)
  }

  const depth = input.callerDepth + 1
  const maxDepth = input.global ? LINKS_HARD_CAPS.depth : Math.min(input.callerPolicy.linksMaxDepth, LINKS_HARD_CAPS.depth)
  if (depth > maxDepth) {
    return hit(
      'depth',
      maxDepth,
      `Limit reached: agents at depth ${maxDepth} cannot start more agents.`,
      `${prefix}: profundidad máxima de ${maxDepth}`
    )
  }

  const onMachine = live.length + input.pending.length
  const machineCap = LINKS_HARD_CAPS.liveSpawnedPerMachine
  if (onMachine >= machineCap) {
    return hit(
      'machine',
      machineCap,
      `Limit reached: ${machineCap} live agents started by agents on this machine.`,
      `${prefix}: límite de ${machineCap} en esta máquina`
    )
  }

  if (!input.global) {
    const repoPath = input.target.projectPath
    const inRepo =
      live.filter((a) => samePath(a.info.record.projectPath, repoPath)).length +
      input.pending.filter((p) => samePath(p.projectPath, repoPath)).length
    const max = input.targetPolicy.linksMaxAgents
    if (inRepo >= max) {
      return hit(
        'repo',
        max,
        `Limit reached: ${max} live agents started by agents in ${input.target.name}. Wait for one to finish.`,
        `${prefix}: límite de ${max} en ${input.target.name}`
      )
    }
  }
  return { depth }
}

function hit(kind: SpawnLimitKind, limit: number, message: string, note: string): { hit: SpawnLimitHit } {
  return { hit: { kind, limit, message, note } }
}

// ── Repos por nombre ──

/**
 * El repo de `agent_new.repo`: el nombre tal como sale en `where` («orquesta», «self › orquesta» o la línea entera
 * con máquina y rama). Si el nombre se repite, el del space de quien llama; si no, error.
 */
export function pickRepo(repos: readonly LinkRepo[], input: string, self: LinkAgent | null): IdResolution<LinkRepo> {
  const parts = input
    .split('›')
    .map((p) => p.trim())
    .filter(Boolean)
  const repoName = (parts[parts.length - 1] ?? '').split(' · ')[0]?.trim().toLowerCase() ?? ''
  const spaceName = parts.length >= 2 ? (parts[parts.length - 2] as string).toLowerCase() : null
  let matches = repos.filter((r) => r.name.toLowerCase() === repoName)
  if (spaceName && matches.length > 1) {
    const inSpace = matches.filter((r) => r.space?.name.toLowerCase() === spaceName)
    if (inSpace.length > 0) matches = inSpace
  }
  if (matches.length > 1 && self) {
    const own = matches.filter((r) => samePath(r.projectPath, self.info.record.projectPath))
    const sameSpace = matches.filter((r) => self.space && r.space?.id === self.space.id)
    if (own.length === 1) matches = own
    else if (sameSpace.length === 1) matches = sameSpace
  }
  if (matches.length === 1) return { ok: matches[0] as LinkRepo }
  if (matches.length === 0) return { error: `Unknown repo "${clip(input, 80)}". Use the repo name shown in "where".` }
  return { error: `Repo name "${clip(input, 80)}" is ambiguous: use "space › repo".` }
}
