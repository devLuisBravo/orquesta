// Lo que las herramientas MCP de Orquesta necesitan del anfitrión (`docs/rediseno/04-agentes-y-assist.md`, pieza 1). Las
// herramientas (`tools.ts`, `policy.ts`) son puras contra esta interfaz; la implementa `host/agentLinks.ts` con el
// `AgentManager`, la cascada y los spaces. Ninguna ruta llega de un agente: los repos van por nombre y los agentes por id.

import type { AgentLinksPolicy } from '@shared/agentLinks'
import type { AssistAction, AssistActionPlace, AssistLevel } from '@shared/assist'
import type { ProviderId } from '@shared/providers'
import type { AgentInfo } from '@shared/types'

/** Un agente de esta máquina tal como lo ven las herramientas. */
export interface LinkAgent {
  /** Registro y estado (vivo o cerrado en esta ejecución del anfitrión). `runtime.turn` es el `TurnDigest`, ya saneado. */
  info: AgentInfo
  /** Nombre del repo (como en `where` y en `agent_new.repo`). */
  repoName: string
  /** Space del repo; null si ya no es de ninguno. */
  space: { id: string; name: string } | null
  /**
   * Mensajes de otros agentes aún sin empezar: en cola o ya pegados sin que haya llegado su `UserPromptSubmit`. Mientras
   * sea > 0, el agente no cuenta como «listo» en `agent_wait` (su estado aún es el de antes del mensaje).
   */
  inbox: number
}

/** Un repo de esta máquina (de algún space). */
export interface LinkRepo {
  name: string
  projectPath: string
  space: { id: string; name: string } | null
}

/** Lo que pide `agent_new`, ya con permiso y límites comprobados por las herramientas. */
export interface SpawnPlan {
  parentId: string
  /** Repo destino (de `repos()`). */
  projectPath: string
  task: string
  name: string | null
  /** Omitido = lo decide el anfitrión (aislamiento de «Nuevos agentes» o worktree si el padre está en la rama principal). */
  worktree?: boolean
  /** Omitido = el del padre si vale en ese repo; si no, el que resuelva el repo. */
  provider?: ProviderId
  /** Se valida con la lista del proveedor (lanza si no está). */
  model?: string
  /** `ask` = petición `spawn` en el padre (Foco) y espera; `auto` = se crea ya. */
  approval: 'ask' | 'auto'
  /** Profundidad del nuevo: la del padre + 1. */
  depth: number
  /** Cuánto se retiene la llamada esperando al usuario antes de devolver `pending` (`SPAWN_WAIT_MS`). */
  waitMs: number
}

export type SpawnOutcome =
  | { status: 'started'; id: string }
  /** Sin respuesta a tiempo: cuando el usuario decida, el anfitrión se lo dice al padre con un mensaje de Orquesta. */
  | { status: 'pending' }
  | { status: 'denied'; message: string | null }

/** Una línea de `logs/agents.log`: sin el texto de los mensajes ni de las tareas. */
export interface LinkLogEntry {
  agentId: string
  tool: string
  /** Id del agente o nombre del repo destino; null si no hay. */
  target: string | null
  /** `ok`, `queued`, `pending`, `denied`, `limit`, `forbidden`, `invalid`, `error`… */
  result: string
}

export interface AgentPort {
  machineId(): string
  machineName(): string
  /** Agentes de esta máquina en esta ejecución (vivos y cerrados), con su repo y su space. */
  agents(): LinkAgent[]
  /** Repos de los spaces de esta máquina. */
  repos(): Promise<LinkRepo[]>
  /** Política resuelta para ese repo (repo > space > equipo); la del equipo si el repo ya no es de ningún space. */
  policy(projectPath: string): Promise<AgentLinksPolicy>
  /**
   * Entrega un mensaje de `from` a `to` (permiso ya comprobado): en reposo se pega y se pulsa Enter; trabajando o
   * esperándote, a la cola. Lanza (mensaje en español) si la cola está llena o `to` no está vivo.
   */
  send(from: string, to: string, text: string): { sent: true } | { queued: number }
  /** Crea un agente (o abre la petición y espera). Lanza (mensaje en español) si no se puede (IA, modelo, repo…). */
  spawn(plan: SpawnPlan, signal: AbortSignal): Promise<SpawnOutcome>
  /** Peticiones de crear sin responder: cuentan para los límites. */
  pendingSpawns(): { parentId: string; projectPath: string }[]
  /** Cada cambio de un agente (para `agent_wait`). Devuelve cómo dejar de escuchar. */
  onUpdate(listener: (info: AgentInfo) => void): () => void
  /** Aviso sin color en el hilo de Foco del agente («api-auth no pudo crear otro agente: límite de 4 en orquesta»). */
  note(agentId: string, text: string): void
  log(entry: LinkLogEntry): void
  /**
   * Agentes de otras máquinas (`linksSee: 'all'` y Assist), por el relé del visor (pieza 2): las que el visor tiene
   * marcadas y conectadas, y los nombres de las marcadas a las que no llega. null u omitido: no hay ningún visor que
   * haga de relé (salen como `unreachable`).
   */
  otherMachines?(): Promise<OtherMachines | null>
}

/** Lo que devuelve el relé de `list`. */
export interface OtherMachines {
  machines: { machineId: string; machine: string; agents: LinkAgent[] }[]
  unreachable: string[]
}

/** Lo que pasó con una acción de Assist. */
export type AssistRequestOutcome =
  /** Quedó como propuesta en Foco (nivel 1, o nivel 2 sin permiso que la cubra). */
  | { status: 'proposed'; n: number }
  /** Se hizo ya, por un permiso de nivel 2. */
  | { status: 'done'; result: string | null }
  | { status: 'paused' }
  | { status: 'failed'; error: string }

/** Lo que las herramientas necesitan de Assist (`assist/assistActions.ts`). Solo para el token de Assist. */
export interface AssistToolsPort {
  level(): AssistLevel
  /** Convierte la acción en propuesta o, si un permiso de nivel 2 la cubre, la hace. Nunca lanza. */
  request(action: AssistAction, place: AssistActionPlace, options: { targetNeedsYou: boolean }): Promise<AssistRequestOutcome>
}
