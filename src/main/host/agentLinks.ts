// El `AgentPort` del MCP de Orquesta en el anfitrión (`docs/rediseno/04-agentes-y-assist.md`, pieza 1): agentes de esta
// máquina con su repo y su space, la política en cascada de cada repo, mensajes, crear con aprobación y el registro
// `logs/agents.log` (sin el texto de los mensajes ni de las tareas). Ninguna ruta llega de un agente: los repos van por
// nombre (los resuelve `tools.ts` entre `repos()`) y el lanzamiento pasa por el mismo «Nuevo agente» del usuario.

import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { compressTitle } from '@shared/agentTitle'
import { DEFAULT_LINKS_POLICY, LINKS_POLICY_KEYS, spawnDecisionText } from '@shared/agentLinks'
import type { AgentLinksPolicy } from '@shared/agentLinks'
import { LaunchRequestSchema } from '@shared/schemas'
import { recordProvider } from '@shared/providers'
import type { AgentDefaults, AgentInfo, AgentSpawnEdit, LaunchRequest, Space } from '@shared/types'
import type { AgentManager, SpawnDecision } from '../agents/agentManager'
import type { AgentPort, LinkAgent, LinkLogEntry, LinkRepo, SpawnOutcome, SpawnPlan } from '../mcp/port'
import { isScanLocation, samePath, scanRepos } from '../spaces/scanRepos'
import type { LaunchOrigin } from './handlers'

export const AGENTS_LOG_FILE = 'agents.log'
/** Tope de `agents.log`: al pasarlo se rota una vez (`agents.1.log`). */
export const AGENTS_LOG_MAX_BYTES = 2 * 1024 * 1024

export interface HostAgentLinksDeps {
  manager: Pick<
    AgentManager,
    'list' | 'has' | 'get' | 'deliverMessage' | 'inboxSize' | 'openSpawnRequest' | 'pendingSpawns' | 'setLinkNote'
  >
  getSpaces(): Space[]
  /** «Nuevos agentes» resueltos para ese repo (repo > space > equipo); lanza si ya no es de ningún space. */
  repoDefaults(projectPath: string): Promise<AgentDefaults>
  /** Los del equipo (si el repo ya no es de ningún space). */
  machineDefaults(): AgentDefaults
  launchAgent(request: LaunchRequest, origin: LaunchOrigin): Promise<AgentInfo>
  /** Cuenta y proveedor (para saber si la cuenta del padre vale en el destino). */
  providerOfAccount(accountId: string): string | null
  machineId(): string
  machineName(): string
  /** Carpeta `logs/` del anfitrión. */
  logDir: string
  /** Cada agentUpdate (para `agent_wait`). */
  subscribe(listener: (info: AgentInfo) => void): () => void
  now?: () => Date
}

function policyOf(defaults: AgentDefaults): AgentLinksPolicy {
  const out = { ...DEFAULT_LINKS_POLICY }
  for (const key of LINKS_POLICY_KEYS) Object.assign(out, { [key]: defaults[key] })
  return out
}

/** El space que contiene ese repo (su carpeta, una de primer nivel o uno añadido de fuera); null si ninguno. */
export function spaceOf(spaces: readonly Space[], projectPath: string): Space | null {
  return (
    spaces.find(
      (s) => isScanLocation(s.path, projectPath) || (s.extraProjects ?? []).some((p) => samePath(p, projectPath))
    ) ?? null
  )
}

/** Título de un agente creado por otro: el nombre que pide o 2-3 palabras de la tarea (automático). */
export function spawnTitle(name: string | null, task: string): { title: string; autoTitle: boolean } {
  if (name) return { title: name, autoTitle: false }
  return { title: compressTitle(task) ?? 'Agente', autoTitle: true }
}

export class HostAgentLinks implements AgentPort {
  private logQueue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: HostAgentLinksDeps) {}

  machineId(): string {
    return this.deps.machineId()
  }

  machineName(): string {
    return this.deps.machineName()
  }

  /** Los agentes de esta máquina, sin Assist: nadie lo ve ni le escribe por aquí (él usa su token global). */
  agents(): LinkAgent[] {
    const spaces = this.deps.getSpaces()
    return this.deps.manager.list().filter((info) => info.record.kind !== 'assist').map((info) => {
      const space = spaceOf(spaces, info.record.projectPath)
      return {
        info,
        repoName: basename(info.record.projectPath) || info.record.projectPath,
        space: space ? { id: space.id, name: space.name } : null,
        inbox: this.deps.manager.inboxSize(info.record.id)
      }
    })
  }

  async repos(): Promise<LinkRepo[]> {
    const out: LinkRepo[] = []
    for (const space of this.deps.getSpaces()) {
      const projects = await scanRepos(space).catch(() => [])
      for (const p of projects) out.push({ name: p.name, projectPath: p.path, space: { id: space.id, name: space.name } })
    }
    return out
  }

  async policy(projectPath: string): Promise<AgentLinksPolicy> {
    try {
      return policyOf(await this.deps.repoDefaults(projectPath))
    } catch {
      return policyOf(this.deps.machineDefaults())
    }
  }

  send(from: string, to: string, text: string): { sent: true } | { queued: number } {
    const fromName = this.deps.manager.has(from) ? this.deps.manager.get(from).record.title : 'agente'
    return this.deps.manager.deliverMessage(to, text, fromName)
  }

  pendingSpawns(): { parentId: string; projectPath: string }[] {
    return this.deps.manager.pendingSpawns()
  }

  onUpdate(listener: (info: AgentInfo) => void): () => void {
    return this.deps.subscribe(listener)
  }

  note(agentId: string, text: string): void {
    this.deps.manager.setLinkNote(agentId, text)
  }

  /** Una línea JSON por llamada, sin texto de mensajes ni de tareas. Nunca lanza. */
  log(entry: LinkLogEntry): void {
    const line = `${JSON.stringify({ at: (this.deps.now?.() ?? new Date()).toISOString(), ...entry })}\n`
    const file = join(this.deps.logDir, AGENTS_LOG_FILE)
    this.logQueue = this.logQueue
      .then(async () => {
        await fs.mkdir(this.deps.logDir, { recursive: true })
        const size = (await fs.stat(file).catch(() => null))?.size ?? 0
        if (size > AGENTS_LOG_MAX_BYTES) await fs.rename(file, join(dirname(file), 'agents.1.log')).catch(() => undefined)
        await fs.appendFile(file, line, 'utf8')
      })
      .catch((error) => console.warn('[mcp] No se pudo escribir agents.log:', error))
  }

  /** Espera a que se escriba lo pendiente del registro (cierre y tests). */
  flushLog(): Promise<void> {
    return this.logQueue
  }

  async spawn(plan: SpawnPlan, signal: AbortSignal): Promise<SpawnOutcome> {
    const parent = this.deps.manager.get(plan.parentId)
    const request = this.launchRequest(plan, parent, {})
    if (plan.approval === 'auto') return { status: 'started', id: (await this.launch(plan, parent, {})).record.id }

    const { decision } = this.deps.manager.openSpawnRequest(plan.parentId, {
      task: request.initialPrompt ?? plan.task,
      name: plan.name,
      projectPath: plan.projectPath,
      provider: request.provider ?? 'claude',
      accountId: request.accountId ?? null,
      model: request.model ?? null,
      worktree: request.worktree
    })
    let timer: NodeJS.Timeout | null = null
    const waited = await Promise.race([
      decision,
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), plan.waitMs)
        signal.addEventListener('abort', () => resolve('timeout'), { once: true })
      })
    ])
    if (timer) clearTimeout(timer)
    if (waited !== 'timeout') return this.settle(plan, parent, waited, false)
    // Sin respuesta a tiempo: cuando el usuario decida, se le dice al padre con un mensaje de Orquesta.
    void decision.then((d) => this.settle(plan, parent, d, true)).catch((error) => {
      console.warn('[mcp] No se pudo crear el agente pedido:', error)
      this.tell(plan.parentId, `[Orquesta] No se pudo crear el agente que pediste: ${String((error as Error)?.message ?? error)}`)
    })
    return { status: 'pending' }
  }

  private async settle(plan: SpawnPlan, parent: AgentInfo, decision: SpawnDecision, late: boolean): Promise<SpawnOutcome> {
    if (decision.kind === 'create') {
      const info = await this.launch(plan, parent, decision.edit)
      this.log({ agentId: plan.parentId, tool: 'agent_new', target: info.record.id, result: 'started' })
      if (late) this.tell(plan.parentId, spawnDecisionText({ created: true, name: info.record.title, id: info.record.id }))
      return { status: 'started', id: info.record.id }
    }
    const message = decision.kind === 'deny' ? decision.message : null
    this.log({ agentId: plan.parentId, tool: 'agent_new', target: null, result: decision.kind === 'deny' ? 'denied' : 'expired' })
    if (late && decision.kind === 'deny') this.tell(plan.parentId, spawnDecisionText({ created: false, message }))
    return { status: 'denied', message }
  }

  /** Mensaje de Orquesta al padre si sigue vivo (si no, se pierde: no hay a quién decírselo). */
  private tell(parentId: string, text: string): void {
    try {
      this.deps.manager.deliverMessage(parentId, text, null)
    } catch {
      // El padre ya no está en marcha.
    }
  }

  private launch(plan: SpawnPlan, parent: AgentInfo, edit: AgentSpawnEdit): Promise<AgentInfo> {
    const depth = plan.depth
    return this.deps.launchAgent(this.launchRequest(plan, parent, edit), {
      createdBy: { agentId: plan.parentId, machineId: this.deps.machineId(), depth }
    })
  }

  /**
   * La petición de «Nuevo agente»: la tarea como primer prompt; la IA y la cuenta del padre si valen (lo pedido manda);
   * worktree si se pide o si el padre trabaja sin worktree en el mismo repo. Validada con el mismo esquema que la del
   * usuario (lanza con el mensaje de zod).
   */
  private launchRequest(plan: SpawnPlan, parent: AgentInfo, edit: AgentSpawnEdit): LaunchRequest {
    const parentProvider = recordProvider(parent.record) ?? 'claude'
    const provider = plan.provider ?? parentProvider
    const parentAccount = parent.record.accountId ?? null
    const accountId =
      parentAccount && this.deps.providerOfAccount(parentAccount) === provider ? parentAccount : undefined
    const sameRepo = samePath(parent.record.projectPath, plan.projectPath)
    const worktree = edit.worktree ?? plan.worktree ?? (sameRepo && parent.record.worktree === null)
    const task = edit.task ?? plan.task
    const name = edit.name === undefined ? plan.name : edit.name
    const { title, autoTitle } = spawnTitle(name, task)
    const request: LaunchRequest = {
      projectPath: plan.projectPath,
      title,
      kind: 'claude',
      worktree,
      initialPrompt: task,
      ...(autoTitle ? { autoTitle } : {}),
      ...(provider !== 'claude' ? { provider } : {}),
      ...(accountId ? { accountId } : {}),
      ...(plan.model ? { model: plan.model } : {})
    }
    const parsed = LaunchRequestSchema.safeParse(request)
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Petición no válida.')
    return parsed.data
  }
}
