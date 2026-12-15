// Assist en su máquina casa (`docs/rediseno/04-agentes-y-assist.md` §4 y §5): configuración, conversación del día y
// mensajes del usuario. Assist no se despierta solo: solo trabaja cuando le escribes (0 tokens en reposo). Una
// conversación por día: el primer mensaje del día cierra la anterior (queda archivada y sus notas, guardadas en su git
// local) y abre otra con el diario anterior; «Nueva conversación» hace lo mismo a mano.
//
// Las propuestas, los permisos de nivel 2 y lo que hizo van en `assistActions.ts` (se enchufa con `setActions`).

import { randomUUID } from 'node:crypto'
import { ASSIST_NAME, localDay } from '@shared/assist'
import type {
  AssistConfig,
  AssistConfigPatch,
  AssistGrantInput,
  AssistProposalEdit,
  AssistSession,
  AssistState
} from '@shared/assist'
import { AssistGrantInputSchema } from '@shared/assistSchemas'
import type { AgentInfo, AgentRecord } from '@shared/types'
import { stripAnsi } from '../agents/buildArgs'
import type { HostAssistApi } from '../host/handlers'
import type { AssistFolder } from './assistFolder'

export const ASSIST_OFF_MESSAGE = 'Activa Assist antes de escribirle.'
export const ASSIST_TRUST_MESSAGE =
  'Assist necesita que abras su terminal una vez y aceptes la carpeta («Yes, I trust this folder»).'
export const ASSIST_PROVIDER_ACCOUNT_MESSAGE = 'Esa cuenta es de otra IA.'

/** Textos del diálogo de confianza de Claude (paso 0), sin espacios ni ANSI: la TUI mueve el cursor. */
const TRUST_MARKERS = ['Quicksafetycheck', 'Itrustthisfolder', 'Doyoutrustthefiles']
const TRUST_TAIL = 400

/** Lo que hacen las propuestas y los permisos (paso 13). Sin ellas, Assist conversa pero no propone nada. */
export interface AssistActionsPort {
  proposals(): AssistState['proposals']
  activity(): AssistState['activity']
  respond(proposalId: string, decision: 'do' | 'no', edit?: AssistProposalEdit): Promise<void>
  undo(activityId: string): Promise<void>
  /** La configuración cambió (pausa, nivel o permisos): quizá hay que avisar o caducar algo. */
  configChanged?(): void
}

export interface AssistServiceDeps {
  store: {
    getAssist(): AssistConfig
    setAssist(config: AssistConfig): AssistConfig
    getAssistSession(): AssistSession
    setAssistSession(session: AssistSession): void
    getAgent(id: string): AgentRecord | undefined
  }
  manager: {
    has(id: string): boolean
    get(id: string): AgentInfo
    isLive(id: string): boolean
    deliverMessage(id: string, text: string, fromName: string | null): { sent: true } | { queued: number }
    close(id: string): Promise<AgentInfo>
  }
  folder: Pick<AssistFolder, 'ensure' | 'commitNotes' | 'previousDiary'>
  /** Proveedor de una cuenta (null si no existe). */
  accountProvider(accountId: string): string | null
  /** Lanza la conversación nueva con su primer mensaje (cuenta, CLI y archivos los pone quien lo arma). */
  launch(config: AssistConfig, initialPrompt: string): Promise<AgentInfo>
  /** Reanuda la conversación de hoy (`AgentHistory.resume`); el mensaje lo recoge con `takeResumePrompt`. */
  resume(agentId: string): Promise<AgentInfo>
  /** La archiva (fuera de los dormidos). Nunca lanza. */
  archive(agentId: string): void
  emit(state: AssistState): void
  /** Mensaje de Assist (por el relé de otra máquina) a un agente de esta, con la cabecera «no es del usuario». */
  now?: () => Date
}

export class AssistService implements HostAssistApi {
  private actions: AssistActionsPort | null = null
  private needsTrust = false
  private trustTail = ''
  /** Mensajes en serie: dos seguidos no abren dos conversaciones. */
  private queue: Promise<unknown> = Promise.resolve()
  private resumePrompt: string | null = null

  constructor(private readonly deps: AssistServiceDeps) {}

  setActions(actions: AssistActionsPort): void {
    this.actions = actions
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  config(): AssistConfig {
    return this.deps.store.getAssist()
  }

  /** Agente de la conversación de hoy (null si no hay o ya no está en el registro). */
  agentId(): string | null {
    const id = this.deps.store.getAssistSession().agentId
    return id && (this.deps.manager.has(id) || this.deps.store.getAgent(id)) ? id : null
  }

  isAssist(agentId: string): boolean {
    return this.deps.store.getAssistSession().agentId === agentId
  }

  state(): AssistState {
    const session = this.deps.store.getAssistSession()
    return {
      config: this.config(),
      agentId: this.agentId(),
      day: session.day,
      needsTrust: this.needsTrust,
      proposals: this.actions?.proposals() ?? [],
      activity: this.actions?.activity() ?? []
    }
  }

  emit(): void {
    try {
      this.deps.emit(this.state())
    } catch (error) {
      console.error('[assist] No se pudo avisar del estado:', error)
    }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn)
    this.queue = next.catch(() => undefined)
    return next
  }

  // ── Configuración ──

  configure(patch: AssistConfigPatch): Promise<AssistState> {
    return this.serial(async () => {
      const before = this.config()
      const next: AssistConfig = { ...before, ...patch }
      if (patch.provider && patch.provider !== before.provider && patch.accountId === undefined) next.accountId = null
      if (patch.provider && patch.provider !== before.provider && patch.model === undefined) next.model = null
      if (next.accountId && this.deps.accountProvider(next.accountId) !== next.provider) {
        throw new Error(ASSIST_PROVIDER_ACCOUNT_MESSAGE)
      }
      if (next.enabled && !before.enabled) await this.deps.folder.ensure()
      const relaunch =
        !next.enabled ||
        next.provider !== before.provider ||
        next.accountId !== before.accountId ||
        next.model !== before.model ||
        next.effort !== before.effort
      this.deps.store.setAssist(next)
      // Con otra IA, cuenta o modelo, el siguiente mensaje abre una conversación nueva con ellos.
      if (relaunch && (before.enabled || !next.enabled)) await this.endConversation()
      this.actions?.configChanged?.()
      this.emit()
      return this.state()
    })
  }

  pause(paused: boolean): AssistState {
    this.deps.store.setAssist({ ...this.config(), paused })
    this.actions?.configChanged?.()
    this.emit()
    return this.state()
  }

  addGrant(input: AssistGrantInput): AssistState {
    const grant = AssistGrantInputSchema.parse(input)
    const config = this.config()
    this.deps.store.setAssist({
      ...config,
      grants: [...config.grants, { ...grant, id: randomUUID(), createdAt: this.now().toISOString() }]
    })
    this.actions?.configChanged?.()
    this.emit()
    return this.state()
  }

  revokeGrant(grantId: string): AssistState {
    const config = this.config()
    if (!config.grants.some((g) => g.id === grantId)) throw new Error('Ese permiso ya no existe.')
    this.deps.store.setAssist({ ...config, grants: config.grants.filter((g) => g.id !== grantId) })
    this.actions?.configChanged?.()
    this.emit()
    return this.state()
  }

  async respond(proposalId: string, decision: 'do' | 'no', edit?: AssistProposalEdit): Promise<AssistState> {
    if (!this.actions) throw new Error('Esa propuesta ya no existe.')
    await this.actions.respond(proposalId, decision, edit)
    this.emit()
    return this.state()
  }

  async undo(activityId: string): Promise<AssistState> {
    if (!this.actions) throw new Error('Eso ya no se puede deshacer.')
    await this.actions.undo(activityId)
    this.emit()
    return this.state()
  }

  deliver(agentId: string, text: string): { sent: true } | { queued: number } {
    if (this.isAssist(agentId)) throw new Error('No se escribe a Assist por aquí.')
    return this.deps.manager.deliverMessage(agentId, text, ASSIST_NAME)
  }

  // ── Conversación ──

  /** Un mensaje del usuario: a la conversación de hoy (reanudándola si duerme) o a una nueva si es otro día. */
  send(text: string): Promise<AssistState> {
    return this.serial(async () => {
      const config = this.config()
      if (!config.enabled) throw new Error(ASSIST_OFF_MESSAGE)
      if (this.needsTrust) throw new Error(ASSIST_TRUST_MESSAGE)
      const today = localDay(this.now())
      const session = this.deps.store.getAssistSession()
      const id = this.agentId()
      if (id && session.day === today) {
        if (this.deps.manager.isLive(id)) {
          this.deps.manager.deliverMessage(id, text, null)
          return this.state()
        }
        const record = this.deps.store.getAgent(id)
        if (record && !record.archivedAt) {
          this.resumePrompt = text
          try {
            await this.deps.resume(id)
          } finally {
            this.resumePrompt = null
          }
          this.emit()
          return this.state()
        }
      }
      await this.endConversation()
      await this.deps.folder.ensure()
      const carry = await this.deps.folder.previousDiary(today)
      const prompt = carry
        ? `[Orquesta] Conversación nueva (${today}). Diario del ${carry.day}:\n${carry.text}\n\n${text}`
        : text
      this.trustTail = ''
      const info = await this.deps.launch(config, prompt)
      this.deps.store.setAssistSession({ agentId: info.record.id, day: today })
      this.emit()
      return this.state()
    })
  }

  /** «Nueva conversación»: cierra la de hoy; el siguiente mensaje abre otra. */
  newConversation(): Promise<AssistState> {
    return this.serial(async () => {
      await this.endConversation()
      this.emit()
      return this.state()
    })
  }

  /** El mensaje que despertó una conversación dormida (lo pega `AgentManager.resume` cuando la CLI está lista). */
  takeResumePrompt(): string | null {
    const prompt = this.resumePrompt
    this.resumePrompt = null
    return prompt
  }

  private async endConversation(): Promise<void> {
    const session = this.deps.store.getAssistSession()
    const id = session.agentId
    if (id) {
      if (this.deps.manager.isLive(id)) await this.deps.manager.close(id).catch(() => undefined)
      this.deps.archive(id)
      await this.deps.folder.commitNotes(`Notas ${session.day ?? localDay(this.now())}`)
    }
    this.deps.store.setAssistSession({ agentId: null, day: null })
    this.needsTrust = false
    this.trustTail = ''
  }

  // ── Confianza de la carpeta (Claude, la primera vez) ──

  /** Salida del PTY de un agente: si es Assist y enseña el diálogo de confianza, se avisa en Foco. */
  onAgentData(agentId: string, data: string): void {
    if (this.needsTrust || !this.isAssist(agentId)) return
    this.trustTail = (this.trustTail + stripAnsi(data).replace(/\s+/g, '')).slice(-TRUST_TAIL)
    if (TRUST_MARKERS.some((m) => this.trustTail.includes(m))) {
      this.needsTrust = true
      this.emit()
    }
  }

  /** Cambio de un agente: el diálogo ya se aceptó (empezó a trabajar) o el proceso se cerró. */
  onAgentUpdate(info: AgentInfo): void {
    if (!this.needsTrust || !this.isAssist(info.record.id)) return
    const r = info.runtime
    if (r.activity === 'working' || r.status !== 'running') {
      this.needsTrust = false
      this.trustTail = ''
      this.emit()
    }
  }
}
