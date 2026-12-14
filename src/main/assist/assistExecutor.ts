// Hace lo que Assist pide, ya aprobado (por el usuario o por un permiso de nivel 2): en esta máquina con los mismos
// caminos que la interfaz (mensaje con la cabecera «no es del usuario», «Nuevo agente», responder una petición,
// dormir, reanudar, cerrar, renombrar y «visto») y, en otra, por el relé del visor. Nunca elimina agentes, borra
// worktrees, toca ajustes ni ejecuta nada: esas operaciones no existen aquí.

import { assistAnswerResponse } from '@shared/assist'
import type { AssistAction, AssistTarget, RelayOp } from '@shared/assist'
import { LaunchRequestSchema } from '@shared/schemas'
import type { AgentCreatedBy } from '@shared/agentLinks'
import type { AgentInfo, AgentRequestResponse, LaunchRequest } from '@shared/types'
import { pickRepo } from '../mcp/policy'
import type { LinkRepo } from '../mcp/port'
import { spawnTitle } from '../host/agentLinks'
import type { AssistExecution, AssistExecutor } from './assistActions'

/** Lo de esta máquina que hace falta (lo arma `createHost` con el gestor, el historial y los canales). */
export interface AssistLocalOps {
  deliver(agentId: string, text: string): { sent: true } | { queued: number }
  launch(request: LaunchRequest, createdBy: AgentCreatedBy | null): Promise<AgentInfo>
  repos(): Promise<LinkRepo[]>
  respondRequest(agentId: string, requestId: string, response: AgentRequestResponse): boolean
  close(agentId: string): Promise<AgentInfo>
  resume(agentId: string): Promise<AgentInfo>
  archive(agentId: string): void
  rename(agentId: string, title: string): AgentInfo
  isLive(agentId: string): boolean
  /** Avisa a los visores de que Assist marcó ese agente como visto (`assist:seen`). */
  seen(agentId: string): void
}

/** Una operación del relé en otra máquina; lanza con un mensaje en español si no llega o falla. */
export type AssistRelayCall = (machineId: string, op: RelayOp, args: Record<string, unknown>) => Promise<unknown>

export interface AssistExecutorDeps {
  machineId(): string
  /** La conversación de Assist (los agentes que crea llevan `createdBy` con ella). */
  assistAgentId(): string | null
  local: AssistLocalOps
  /** Sin él, las acciones en otras máquinas fallan («no se llega»). */
  relay?: AssistRelayCall
}

export const UNREACHABLE_MESSAGE = 'No se llega a esa máquina: abre una ventana de Orquesta conectada a ella.'

const CONTROL_RESULT = {
  sleep: 'Dormido',
  resume: 'Reanudado',
  close: 'Cerrado',
  seen: 'Marcado como visto',
  rename: 'Renombrado'
} as const

function deliveredText(result: unknown): string {
  const queued = (result as { queued?: unknown } | null)?.queued
  return typeof queued === 'number' ? `En cola (${queued})` : 'Mensaje entregado'
}

/** Cómo deshacer un control: dormir ↔ reanudar y renombrar (al nombre de antes). */
function undoOf(target: AssistTarget, action: AssistAction): AssistExecution['undo'] {
  if (action.kind !== 'control') return null
  if (action.action === 'sleep') return { kind: 'control', target, action: 'resume' }
  if (action.action === 'resume') return { kind: 'control', target, action: 'sleep' }
  if (action.action === 'rename') return { kind: 'rename', target, name: target.title }
  return null
}

export function createAssistExecutor(deps: AssistExecutorDeps): AssistExecutor {
  const relay = (machineId: string, op: RelayOp, args: Record<string, unknown>): Promise<unknown> => {
    if (!deps.relay) throw new Error(UNREACHABLE_MESSAGE)
    return deps.relay(machineId, op, args)
  }

  const local = async (action: AssistAction): Promise<AssistExecution> => {
    const ops = deps.local
    switch (action.kind) {
      case 'send':
        return { result: deliveredText(ops.deliver(action.target.agentId, action.text)), undo: null }
      case 'new': {
        const picked = pickRepo(await ops.repos(), action.repo, null)
        if ('error' in picked) throw new Error(`No encuentro el repo «${action.repo}» en esta máquina.`)
        const { title, autoTitle } = spawnTitle(action.name, action.task)
        const request: LaunchRequest = {
          projectPath: picked.ok.projectPath,
          title,
          kind: 'claude',
          worktree: action.worktree ?? false,
          initialPrompt: action.task,
          ...(autoTitle ? { autoTitle } : {}),
          ...(action.ai ? { provider: action.ai } : {}),
          ...(action.model ? { model: action.model } : {})
        }
        const parsed = LaunchRequestSchema.safeParse(request)
        if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Petición no válida.')
        const assistId = deps.assistAgentId()
        const createdBy = assistId ? { agentId: assistId, machineId: deps.machineId(), depth: 1 } : null
        const info = await ops.launch(parsed.data, createdBy)
        return { result: `Creado «${info.record.title}»`, undo: null, createdId: info.record.id }
      }
      case 'answer': {
        const ok = ops.respondRequest(
          action.target.agentId,
          action.requestId,
          assistAnswerResponse(action.answer, action.option, action.text)
        )
        if (!ok) throw new Error('Esa petición ya no está abierta.')
        return { result: 'Respondido', undo: null }
      }
      case 'control': {
        const id = action.target.agentId
        if (action.action === 'sleep') await ops.close(id)
        else if (action.action === 'resume') await ops.resume(id)
        else if (action.action === 'close') {
          if (ops.isLive(id)) await ops.close(id)
          ops.archive(id)
        } else if (action.action === 'seen') ops.seen(id)
        else {
          if (!action.name) throw new Error('Falta el nombre.')
          ops.rename(id, action.name)
        }
        return { result: CONTROL_RESULT[action.action], undo: undoOf(action.target, action) }
      }
      case 'rule':
        // La escribe el usuario en Ajustes, con su diff.
        return { result: null, undo: null }
    }
  }

  const remote = async (machineId: string, action: AssistAction): Promise<AssistExecution> => {
    switch (action.kind) {
      case 'send':
        return {
          result: deliveredText(await relay(machineId, 'send', { agentId: action.target.agentId, text: action.text })),
          undo: null
        }
      case 'new': {
        const value = (await relay(machineId, 'new', {
          repo: action.repo,
          task: action.task,
          name: action.name,
          ai: action.ai,
          model: action.model,
          worktree: action.worktree
        })) as { id?: unknown; title?: unknown } | null
        const title = typeof value?.title === 'string' ? value.title : (action.name ?? 'agente')
        return {
          result: `Creado «${title}»`,
          undo: null,
          ...(typeof value?.id === 'string' ? { createdId: value.id } : {})
        }
      }
      case 'answer':
        await relay(machineId, 'answer', {
          agentId: action.target.agentId,
          requestId: action.requestId,
          answer: action.answer,
          option: action.option,
          text: action.text
        })
        return { result: 'Respondido', undo: null }
      case 'control':
        await relay(machineId, 'control', { agentId: action.target.agentId, action: action.action, name: action.name })
        return { result: CONTROL_RESULT[action.action], undo: undoOf(action.target, action) }
      case 'rule':
        return { result: null, undo: null }
    }
  }

  return {
    execute(action) {
      const machineId = action.kind === 'new' || action.kind === 'rule' ? action.machineId : action.target.machineId
      return machineId === deps.machineId() ? local(action) : remote(machineId, action)
    }
  }
}
