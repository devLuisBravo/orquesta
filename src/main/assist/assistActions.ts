// Lo que Assist pide hacer (`docs/rediseno/04-agentes-y-assist.md` §5.1): por defecto, toda acción es una propuesta en
// la cola de Foco ([Hacer] [No] [Editar]) y la herramienta devuelve `proposed` al momento. En el nivel 2, lo que cubre
// un permiso explícito (con nombre, ámbito y caducidad) se hace sin preguntar y queda en «Assist hizo», con «Deshacer»
// si se puede. `agent_answer` y las reglas nunca se hacen solas (`findGrant`). «Pausar» devuelve `paused` a todo.
// Las propuestas viven en memoria: al reiniciar el anfitrión, se pierden las que no se respondieron.

import { randomUUID } from 'node:crypto'
import {
  ASSIST_HISTORY_MAX,
  ASSIST_PROPOSAL_TTL_MS,
  ASSIST_PROPOSALS_MAX,
  findGrant
} from '@shared/assist'
import type {
  AssistAction,
  AssistActionPlace,
  AssistActivity,
  AssistConfig,
  AssistGrant,
  AssistLevel,
  AssistProposal,
  AssistProposalEdit,
  AssistUndo
} from '@shared/assist'
import type { AssistActionsPort } from './assistService'
import type { AssistRequestOutcome, AssistToolsPort } from '../mcp/port'

/** Hace una acción, en esta máquina o por el relé. Lanza con un mensaje en español si no se pudo. */
export interface AssistExecutor {
  execute(action: AssistAction): Promise<AssistExecution>
}

export interface AssistExecution {
  /** Una línea para el hilo («Mensaje entregado», «Creado «docs-fix»»). */
  result: string | null
  undo: AssistUndo | null
  /** Agente creado (`new`): cuenta para el tope del permiso. */
  createdId?: string
}

export interface AssistActionsDeps {
  config(): AssistConfig
  executor: AssistExecutor
  /** Cambió algo que enseña la interfaz. */
  changed(): void
  /** ¿Sigue vivo un agente creado por un permiso? null = no se sabe (de otra máquina: cuenta como vivo). */
  isLive?(machineId: string, agentId: string): boolean | null
  /** Registro (`logs/agents.log`), sin el texto. */
  log?(entry: { tool: string; target: string | null; result: string }): void
  now?: () => number
  newId?: () => string
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** La acción con lo que editó el usuario (texto de un mensaje; tarea y nombre de un agente nuevo). */
export function applyEdit(action: AssistAction, edit: AssistProposalEdit | undefined): AssistAction {
  if (!edit) return action
  if (action.kind === 'send' && edit.text) return { ...action, text: edit.text }
  if (action.kind === 'new') {
    return {
      ...action,
      ...(edit.task ? { task: edit.task } : {}),
      ...(edit.name !== undefined ? { name: edit.name } : {})
    }
  }
  return action
}

export class AssistActions implements AssistActionsPort, AssistToolsPort {
  private list: AssistProposal[] = []
  private done: AssistActivity[] = []
  private counter = 0
  /** Agentes creados con cada permiso (para su `maxNew`). */
  private readonly created = new Map<string, { machineId: string; agentId: string }[]>()

  constructor(private readonly deps: AssistActionsDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private newId(): string {
    return this.deps.newId?.() ?? randomUUID()
  }

  level(): AssistLevel {
    return this.deps.config().level
  }

  // ── Lo que ve la interfaz ──

  proposals(): AssistProposal[] {
    this.expire()
    const pending = this.list.filter((p) => p.state === 'pending')
    const decided = this.list.filter((p) => p.state !== 'pending').slice(-ASSIST_HISTORY_MAX)
    return structuredClone([...pending, ...decided.reverse()])
  }

  activity(): AssistActivity[] {
    return structuredClone([...this.done].reverse())
  }

  configChanged(): void {
    this.expire()
  }

  // ── Lo que pide Assist ──

  async request(
    action: AssistAction,
    place: AssistActionPlace,
    options: { targetNeedsYou: boolean }
  ): Promise<AssistRequestOutcome> {
    const config = this.deps.config()
    if (config.paused) return { status: 'paused' }
    if (config.level === 'watch') return { status: 'failed', error: 'Assist only watches: actions are off.' }
    const grant = findGrant(config, action, place, this.now(), options)
    if (grant && this.underMaxNew(grant)) {
      try {
        const execution = await this.deps.executor.execute(action)
        this.remember(action, { kind: 'grant', grantId: grant.id, grantName: grant.name }, true, execution)
        if (execution.createdId) this.trackCreated(grant, action, execution.createdId)
        this.deps.changed()
        return { status: 'done', result: execution.result }
      } catch (error) {
        this.remember(action, { kind: 'grant', grantId: grant.id, grantName: grant.name }, false, {
          result: message(error),
          undo: null
        })
        this.deps.changed()
        return { status: 'failed', error: message(error) }
      }
    }
    this.expire()
    const pending = this.list.filter((p) => p.state === 'pending')
    if (pending.length >= ASSIST_PROPOSALS_MAX) this.settle(pending[0] as AssistProposal, 'expired', null)
    const proposal: AssistProposal = {
      id: this.newId(),
      n: ++this.counter,
      createdAt: new Date(this.now()).toISOString(),
      action,
      state: 'pending',
      result: null,
      decidedAt: null
    }
    this.list.push(proposal)
    this.trim()
    this.deps.changed()
    return { status: 'proposed', n: proposal.n }
  }

  // ── Lo que decide el usuario ──

  async respond(proposalId: string, decision: 'do' | 'no', edit?: AssistProposalEdit): Promise<void> {
    this.expire()
    const proposal = this.list.find((p) => p.id === proposalId && p.state === 'pending')
    if (!proposal) throw new Error('Esa propuesta ya no existe.')
    if (decision === 'no') {
      this.settle(proposal, 'rejected', null)
      this.log('respond', proposal, 'rejected')
      this.deps.changed()
      return
    }
    const action = applyEdit(proposal.action, edit)
    proposal.action = action
    // Una regla la escribe el usuario en Ajustes (con su diff): aquí solo se marca.
    if (action.kind === 'rule') {
      this.settle(proposal, 'done', 'Regla revisada en Ajustes.')
      this.log('respond', proposal, 'ok')
      this.deps.changed()
      return
    }
    // Ya decidida antes de ejecutar: un doble clic no la hace dos veces.
    proposal.state = 'done'
    try {
      const execution = await this.deps.executor.execute(action)
      this.settle(proposal, 'done', execution.result)
      this.remember(action, { kind: 'approved', proposalN: proposal.n }, true, execution)
      this.log('respond', proposal, 'ok')
    } catch (error) {
      this.settle(proposal, 'failed', message(error))
      this.remember(action, { kind: 'approved', proposalN: proposal.n }, false, { result: message(error), undo: null })
      this.log('respond', proposal, 'error')
      this.deps.changed()
      throw error instanceof Error ? error : new Error(message(error))
    }
    this.deps.changed()
  }

  async undo(activityId: string): Promise<void> {
    const entry = this.done.find((a) => a.id === activityId)
    if (!entry?.undo || entry.undone || !entry.ok) throw new Error('Eso ya no se puede deshacer.')
    const undo = entry.undo
    const action: AssistAction =
      undo.kind === 'rename'
        ? { kind: 'control', target: undo.target, action: 'rename', name: undo.name }
        : { kind: 'control', target: undo.target, action: undo.action, name: null }
    await this.deps.executor.execute(action)
    entry.undone = true
    this.deps.log?.({ tool: 'undo', target: undo.target.agentId, result: 'ok' })
    this.deps.changed()
  }

  // ── Interno ──

  private settle(proposal: AssistProposal, state: AssistProposal['state'], result: string | null): void {
    proposal.state = state
    proposal.result = result
    proposal.decidedAt = new Date(this.now()).toISOString()
  }

  /** Caducan las que llevan más de `ASSIST_PROPOSAL_TTL_MS` sin respuesta. */
  private expire(): void {
    const limit = this.now() - ASSIST_PROPOSAL_TTL_MS
    for (const p of this.list) {
      if (p.state === 'pending' && Date.parse(p.createdAt) < limit) this.settle(p, 'expired', null)
    }
    this.trim()
  }

  private trim(): void {
    const decided = this.list.filter((p) => p.state !== 'pending')
    if (decided.length <= ASSIST_HISTORY_MAX) return
    const drop = new Set(decided.slice(0, decided.length - ASSIST_HISTORY_MAX))
    this.list = this.list.filter((p) => !drop.has(p))
  }

  private remember(action: AssistAction, by: AssistActivity['by'], ok: boolean, execution: AssistExecution): void {
    this.done.push({
      id: this.newId(),
      at: new Date(this.now()).toISOString(),
      action,
      by,
      ok,
      result: execution.result,
      undo: ok ? execution.undo : null,
      undone: false
    })
    if (this.done.length > ASSIST_HISTORY_MAX) this.done = this.done.slice(-ASSIST_HISTORY_MAX)
  }

  private log(tool: string, proposal: AssistProposal, result: string): void {
    const a = proposal.action
    const target = a.kind === 'new' || a.kind === 'rule' ? a.machineId : a.target.agentId
    this.deps.log?.({ tool: `${tool}:${a.kind}`, target, result })
  }

  /** `maxNew` de un permiso de crear: cuántos de los que creó siguen vivos. */
  private underMaxNew(grant: AssistGrant): boolean {
    if (grant.action !== 'new' || grant.maxNew === null) return true
    const list = (this.created.get(grant.id) ?? []).filter((c) => this.deps.isLive?.(c.machineId, c.agentId) ?? true)
    this.created.set(grant.id, list)
    return list.length < grant.maxNew
  }

  private trackCreated(grant: AssistGrant, action: AssistAction, agentId: string): void {
    if (action.kind !== 'new') return
    const list = this.created.get(grant.id) ?? []
    list.push({ machineId: action.machineId, agentId })
    this.created.set(grant.id, list)
  }
}
