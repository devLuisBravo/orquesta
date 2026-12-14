// Las 4 herramientas del servidor MCP de Orquesta (`docs/rediseno/04-agentes-y-assist.md`, D4–D8): `agents`,
// `agent_send`, `agent_new` y `agent_wait`, puras contra el `AgentPort`. Validan con zod, aplican la política del repo
// de quien llama (o el ámbito global de Assist) y devuelven JSON compacto. Los errores de validación o de permiso
// salen como `isError` con un mensaje corto en inglés (lo lee el modelo). Cada llamada queda en `port.log`, sin el
// texto de mensajes ni tareas.

import {
  AGENT_NEW_NAME_MAX,
  AGENT_NEW_TASK_MAX,
  AGENT_SEND_MAX,
  AGENT_WAIT_MAX_IDS,
  AGENTS_LIST_MAX,
  effectiveLinksPolicy,
  LINK_STATES,
  LINK_TOOL_DESCRIPTIONS,
  LINKS_SEE,
  SPAWN_WAIT_MS,
  WAIT_DEFAULT_SECONDS,
  WAIT_MAX_SECONDS
} from '@shared/agentLinks'
import type { AgentLinksPolicy, LinksSee, LinkTool } from '@shared/agentLinks'
import { PROVIDERS } from '@shared/providers'
import {
  AgentNewToolInputSchema,
  AgentSendToolInputSchema,
  AgentsToolInputSchema,
  AgentWaitToolInputSchema
} from '@shared/schemas'
import type { z } from 'zod'
import { samePath } from '../spaces/scanRepos'
import type { McpToolDefinition, McpToolProvider, McpToolResult } from './mcpServer'
import {
  agentDetail,
  agentRow,
  canSend,
  checkSpawnLimits,
  compareSeen,
  fitDetail,
  GLOBAL_LINKS_POLICY,
  isAlive,
  isReady,
  narrowScope,
  pickRepo,
  repoInScope,
  resolveId,
  shortIds,
  visibleLocal
} from './policy'
import type { RowContext, SeenAgent } from './policy'
import type { AgentPort, LinkAgent, LinkRepo } from './port'
import type { McpCaller } from './tokens'

/** Definiciones tal cual van en `tools/list`: mínimas (cada token cuenta en cada sesión). */
const TOOL_DEFINITIONS: Record<LinkTool, McpToolDefinition> = {
  agents: {
    name: 'agents',
    description: LINK_TOOL_DESCRIPTIONS.agents,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        scope: { type: 'string', enum: [...LINKS_SEE] },
        state: { type: 'string', enum: [...LINK_STATES] }
      }
    },
    annotations: { readOnlyHint: true }
  },
  agent_send: {
    name: 'agent_send',
    description: LINK_TOOL_DESCRIPTIONS.agent_send,
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, text: { type: 'string', maxLength: AGENT_SEND_MAX } },
      required: ['id', 'text']
    }
  },
  agent_new: {
    name: 'agent_new',
    description: LINK_TOOL_DESCRIPTIONS.agent_new,
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', maxLength: AGENT_NEW_TASK_MAX },
        name: { type: 'string', maxLength: AGENT_NEW_NAME_MAX },
        repo: { type: 'string' },
        worktree: { type: 'boolean' },
        ai: { type: 'string', enum: [...PROVIDERS] },
        model: { type: 'string' }
      },
      required: ['task']
    }
  },
  agent_wait: {
    name: 'agent_wait',
    description: LINK_TOOL_DESCRIPTIONS.agent_wait,
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: AGENT_WAIT_MAX_IDS },
        all: { type: 'boolean' },
        seconds: { type: 'integer', minimum: 1, maximum: WAIT_MAX_SECONDS }
      },
      required: ['ids']
    },
    annotations: { readOnlyHint: true, idempotentHint: true }
  }
}

export interface LinkToolsOptions {
  /** Reloj (tests). */
  now?: () => number
}

/** Quien llama, ya resuelto: su agente (null solo en el ámbito global), su política efectiva y los agentes de ahora. */
interface CallContext {
  caller: McpCaller
  self: LinkAgent | null
  policy: AgentLinksPolicy
  global: boolean
  machineId: string
  agents: LinkAgent[]
}

/** Error de una herramienta: sale como `isError` y queda en el log con su resultado. */
class ToolError extends Error {
  constructor(
    message: string,
    readonly result: string = 'invalid',
    readonly target: string | null = null
  ) {
    super(message)
  }
}

const text = (payload: unknown, isError = false): McpToolResult => ({
  content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }],
  ...(isError ? { isError: true } : {})
})

const isLinkTool = (name: string): name is LinkTool => Object.prototype.hasOwnProperty.call(TOOL_DEFINITIONS, name)

/** Mensaje corto de un error de zod: los campos que fallan. */
function invalidArgs(error: z.ZodError): string {
  const fields = [...new Set(error.issues.map((i) => i.path.join('.') || 'arguments'))]
  return `Invalid arguments: ${fields.join(', ')}.`
}

export function createLinkTools(port: AgentPort, options: LinkToolsOptions = {}): McpToolProvider {
  const now = options.now ?? Date.now
  /** Creaciones por agente (marcas de tiempo de la última hora): el tope fijo por hora. */
  const spawnTimes = new Map<string, number[]>()

  const recentSpawns = (agentId: string): number[] => {
    const t = now()
    const list = (spawnTimes.get(agentId) ?? []).filter((at) => t - at < 60 * 60_000)
    spawnTimes.set(agentId, list)
    return list
  }

  const log = (caller: McpCaller, tool: string, target: string | null, result: string): void => {
    try {
      port.log({ agentId: caller.agentId, tool, target, result })
    } catch {
      // El registro nunca rompe una llamada.
    }
  }

  /** null = sin agente o con el MCP apagado en su repo. */
  const context = async (caller: McpCaller): Promise<CallContext | null> => {
    const agents = port.agents()
    const self = agents.find((a) => a.info.record.id === caller.agentId) ?? null
    const machineId = port.machineId()
    if (caller.global) return { caller, self, policy: GLOBAL_LINKS_POLICY, global: true, machineId, agents }
    if (!self) return null
    const policy = effectiveLinksPolicy(await port.policy(self.info.record.projectPath))
    if (!policy.linksEnabled) return null
    return { caller, self, policy, global: false, machineId, agents }
  }

  const availableTools = (ctx: CallContext): LinkTool[] =>
    (Object.keys(TOOL_DEFINITIONS) as LinkTool[]).filter((t) => t !== 'agent_new' || ctx.policy.linksSpawn !== 'off')

  /** Los de esta máquina que ve (con su ámbito, sus hijos y su padre). */
  const localSeen = (ctx: CallContext, see: LinksSee): SeenAgent[] =>
    visibleLocal(ctx.self, ctx.agents, see, { callerId: ctx.caller.agentId, machineId: ctx.machineId, global: ctx.global }).map(
      (agent) => ({ agent, machine: port.machineName(), local: true, peers: ctx.agents })
    )

  /** Todo lo visible con ese ámbito; con `all`, también otras máquinas (o `unreachable` si no hay relé). */
  const allSeen = async (ctx: CallContext, see: LinksSee): Promise<{ seen: SeenAgent[]; unreachable: boolean }> => {
    const seen = localSeen(ctx, see)
    if (see !== 'all') return { seen, unreachable: false }
    let others: Awaited<ReturnType<NonNullable<AgentPort['otherMachines']>>>
    try {
      others = (await port.otherMachines?.()) ?? null
    } catch {
      others = null
    }
    if (!others) return { seen, unreachable: true }
    for (const m of others) {
      for (const agent of m.agents) seen.push({ agent, machine: m.machine, local: false, peers: m.agents })
    }
    return { seen, unreachable: false }
  }

  const rowContext = (seen: readonly SeenAgent[]): RowContext => ({
    now: now(),
    short: shortIds(seen.map((s) => s.agent.info.record.id))
  })

  const resolveSeen = (input: string, seen: readonly SeenAgent[]): SeenAgent => {
    const r = resolveId(input, seen, (s) => s.agent.info.record.id)
    if ('error' in r) throw new ToolError(r.error, 'invalid', input)
    return r.ok
  }

  // ── agents ──

  const agentsTool = async (ctx: CallContext, raw: unknown): Promise<unknown> => {
    const parsed = AgentsToolInputSchema.safeParse(raw)
    if (!parsed.success) throw new ToolError(invalidArgs(parsed.error))
    const args = parsed.data
    const see = narrowScope(ctx.policy.linksSee, args.scope)
    const { seen, unreachable } = await allSeen(ctx, see)
    const rc = rowContext(seen)
    if (args.id) {
      const target = resolveSeen(args.id, seen)
      log(ctx.caller, 'agents', target.agent.info.record.id, 'ok')
      return fitDetail(agentDetail(target, rc))
    }
    let rows = [...seen].sort(compareSeen).map((s) => agentRow(s, rc))
    if (args.state) rows = rows.filter((r) => r.state === args.state)
    const out: Record<string, unknown> = { agents: rows.slice(0, AGENTS_LIST_MAX) }
    if (rows.length > AGENTS_LIST_MAX) out.more = rows.length - AGENTS_LIST_MAX
    if (unreachable) out.unreachable = ['other machines']
    log(ctx.caller, 'agents', null, 'ok')
    return out
  }

  // ── agent_send ──

  const sendTool = (ctx: CallContext, raw: unknown): unknown => {
    const parsed = AgentSendToolInputSchema.safeParse(raw)
    if (!parsed.success) throw new ToolError(invalidArgs(parsed.error))
    const { id, text: message } = parsed.data
    // Solo esta máquina: nunca se escribe a otras (D10).
    const seen = localSeen(ctx, ctx.policy.linksSee)
    const q = id.toLowerCase()
    const isSelf = (a: LinkAgent): boolean => a.info.record.id.toLowerCase().startsWith(q)
    if (ctx.self && isSelf(ctx.self) && !seen.some((s) => isSelf(s.agent))) {
      throw new ToolError('You cannot send a message to yourself.', 'forbidden', ctx.caller.agentId)
    }
    const target = resolveSeen(id, seen).agent
    const targetId = target.info.record.id
    if (!canSend(ctx.self, target, ctx.policy, { machineId: ctx.machineId, global: ctx.global })) {
      throw new ToolError('Not allowed: you can only message agents you started and your parent.', 'forbidden', targetId)
    }
    if (!isAlive(target.info)) throw new ToolError('That agent is closed.', 'invalid', targetId)
    let result: { sent: true } | { queued: number }
    try {
      result = port.send(ctx.caller.agentId, targetId, message)
    } catch (error) {
      throw new ToolError(`Not sent: ${error instanceof Error ? error.message : String(error)}`, 'error', targetId)
    }
    log(ctx.caller, 'agent_send', targetId, 'sent' in result ? 'ok' : 'queued')
    return result
  }

  // ── agent_new ──

  const newTool = async (ctx: CallContext, raw: unknown, signal: AbortSignal): Promise<unknown> => {
    if (ctx.policy.linksSpawn === 'off') throw new ToolError('Starting agents is off for this repo.', 'forbidden')
    const parsed = AgentNewToolInputSchema.safeParse(raw)
    if (!parsed.success) throw new ToolError(invalidArgs(parsed.error))
    const args = parsed.data
    const repos = await port.repos()
    const self = ctx.self

    let target: LinkRepo
    if (args.repo) {
      const r = pickRepo(repos, args.repo, self)
      if ('error' in r) throw new ToolError(r.error, 'invalid', args.repo)
      target = r.ok
    } else if (self) {
      target = repos.find((r) => samePath(r.projectPath, self.info.record.projectPath)) ?? {
        name: self.repoName,
        projectPath: self.info.record.projectPath,
        space: self.space
      }
    } else {
      throw new ToolError('Missing repo.')
    }
    if (!ctx.global && self) {
      const allowed =
        ctx.policy.linksSpawnWhere === 'repo'
          ? samePath(target.projectPath, self.info.record.projectPath)
          : repoInScope(self, target, ctx.policy.linksSee)
      if (!allowed) {
        const where = ctx.policy.linksSpawnWhere === 'repo' ? 'your repo' : 'repos you can see'
        throw new ToolError(`Not allowed: you can only start agents in ${where}.`, 'forbidden', target.name)
      }
    }

    const targetPolicy = ctx.global ? GLOBAL_LINKS_POLICY : effectiveLinksPolicy(await port.policy(target.projectPath))
    const callerName = self?.info.record.title ?? 'Assist'
    const check = checkSpawnLimits({
      callerName,
      callerDepth: self?.info.record.createdBy?.depth ?? 0,
      global: ctx.global,
      callerPolicy: ctx.policy,
      targetPolicy,
      target,
      agents: ctx.agents,
      pending: port.pendingSpawns(),
      recentSpawns: recentSpawns(ctx.caller.agentId).length
    })
    if ('hit' in check) {
      try {
        port.note(ctx.caller.agentId, check.hit.note)
      } catch {
        // El aviso no cambia la respuesta.
      }
      throw new ToolError(check.hit.message, 'limit', target.name)
    }

    recentSpawns(ctx.caller.agentId).push(now())
    let outcome: Awaited<ReturnType<AgentPort['spawn']>>
    try {
      outcome = await port.spawn(
        {
          parentId: ctx.caller.agentId,
          projectPath: target.projectPath,
          task: args.task,
          name: args.name ?? null,
          ...(args.worktree !== undefined ? { worktree: args.worktree } : {}),
          ...(args.ai ? { provider: args.ai } : {}),
          ...(args.model ? { model: args.model } : {}),
          approval: ctx.policy.linksSpawn === 'auto' ? 'auto' : 'ask',
          depth: check.depth,
          waitMs: SPAWN_WAIT_MS
        },
        signal
      )
    } catch (error) {
      throw new ToolError(`Not started: ${error instanceof Error ? error.message : String(error)}`, 'error', target.name)
    }
    log(ctx.caller, 'agent_new', target.name, outcome.status === 'started' ? 'ok' : outcome.status)
    if (outcome.status === 'started') return { id: shortIds([outcome.id]).get(outcome.id), status: 'started' }
    if (outcome.status === 'pending') {
      return { status: 'pending', note: 'Waiting for the user. You will get a message when they decide.' }
    }
    return { status: 'denied', ...(outcome.message ? { note: outcome.message } : {}) }
  }

  // ── agent_wait ──

  const waitTool = async (ctx: CallContext, raw: unknown, signal: AbortSignal): Promise<unknown> => {
    const parsed = AgentWaitToolInputSchema.safeParse(raw)
    if (!parsed.success) throw new ToolError(invalidArgs(parsed.error))
    const args = parsed.data
    // Solo esta máquina: de otras no llegan cambios.
    const seen = localSeen(ctx, ctx.policy.linksSee)
    const ids = [...new Set(args.ids.map((id) => resolveSeen(id, seen).agent.info.record.id))]
    const all = args.all ?? false
    const seconds = Math.min(args.seconds ?? WAIT_DEFAULT_SECONDS, WAIT_MAX_SECONDS)

    const state = (): { ready: string[]; still: string[]; done: boolean } => {
      const current = new Map(port.agents().map((a) => [a.info.record.id, a]))
      const ready = ids.filter((id) => {
        const a = current.get(id)
        return !a || isReady(a)
      })
      const still = ids.filter((id) => !ready.includes(id))
      return { ready, still, done: all ? still.length === 0 : ready.length > 0 }
    }

    if (!state().done && !signal.aborted) {
      await new Promise<void>((resolve) => {
        let finished = false
        let off: () => void = () => {}
        const finish = (): void => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          off()
          signal.removeEventListener('abort', finish)
          resolve()
        }
        const timer = setTimeout(finish, seconds * 1000)
        signal.addEventListener('abort', finish, { once: true })
        off = port.onUpdate((info) => {
          if (ids.includes(info.record.id) && state().done) finish()
        })
        if (finished) off()
      })
    }

    const final = state()
    const agents = port.agents()
    const rc = rowContext(seen)
    const byId = new Map(agents.map((a) => [a.info.record.id, a]))
    const ready = final.ready.map((id) => {
      const agent = byId.get(id)
      if (!agent) return { id: rc.short.get(id) ?? id.slice(0, 8), closed: true }
      return agentRow({ agent, machine: port.machineName(), local: true, peers: agents }, rc)
    })
    log(ctx.caller, 'agent_wait', ids.length === 1 ? (ids[0] as string) : null, final.still.length ? 'still' : 'ok')
    return { ready, still: final.still.map((id) => rc.short.get(id) ?? id.slice(0, 8)) }
  }

  return {
    async enabled(caller) {
      return (await context(caller)) !== null
    },

    async listTools(caller) {
      const ctx = await context(caller)
      if (!ctx) return []
      return availableTools(ctx).map((t) => TOOL_DEFINITIONS[t])
    },

    async callTool(caller, name, args, signal) {
      let ctx: CallContext | null
      try {
        ctx = await context(caller)
      } catch {
        ctx = null
      }
      if (!ctx) {
        log(caller, name.slice(0, 60), null, 'forbidden')
        return text('Agent links are off for this agent.', true)
      }
      if (!isLinkTool(name) || !availableTools(ctx).includes(name)) {
        log(caller, name.slice(0, 60), null, 'invalid')
        return text(`Unknown tool: ${name.slice(0, 60)}.`, true)
      }
      try {
        let result: unknown
        if (name === 'agents') result = await agentsTool(ctx, args)
        else if (name === 'agent_send') result = sendTool(ctx, args)
        else if (name === 'agent_new') result = await newTool(ctx, args, signal)
        else result = await waitTool(ctx, args, signal)
        return text(result)
      } catch (error) {
        if (error instanceof ToolError) {
          log(caller, name, error.target, error.result)
          return text(error.message, true)
        }
        log(caller, name, null, 'error')
        return text('Internal error.', true)
      }
    }
  }
}
