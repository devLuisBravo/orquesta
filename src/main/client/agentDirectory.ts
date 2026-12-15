// Los agentes de la sesión del anfitrión, para el texto de las notificaciones del sistema (título, repo y rama): el
// anfitrión solo manda `agent:alert` con el id. Se siembra con `agentsList` tras cada `welcome` y se actualiza con
// cada `agent:update`. Si llega un aviso de un agente que no está (se lanzó justo antes), se vuelve a pedir la lista
// una vez y se reintenta.
//
// No usa Electron.

import type { AgentInfo } from '@shared/types'

export interface AgentDirectoryDeps {
  /** `agentsList` del anfitrión; null si no se pudo. */
  listAgents(): Promise<AgentInfo[] | null>
}

export class AgentDirectory {
  private readonly agents = new Map<string, AgentInfo>()

  constructor(private readonly deps: AgentDirectoryDeps) {}

  /** Sustituye todo por la lista del anfitrión (tras conectar). No lanza. */
  async seed(): Promise<void> {
    const list = await this.deps.listAgents().catch(() => null)
    if (!list) return
    this.agents.clear()
    for (const info of list) this.agents.set(info.record.id, info)
  }

  update(info: AgentInfo): void {
    this.agents.set(info.record.id, info)
  }

  /** El agente de ese id; si no está, se pide la lista otra vez. null si sigue sin estar. */
  async resolve(agentId: string): Promise<AgentInfo | null> {
    const known = this.agents.get(agentId)
    if (known) return known
    await this.seed()
    return this.agents.get(agentId) ?? null
  }

  /** Los que conoce ahora (copia). */
  list(): AgentInfo[] {
    return [...this.agents.values()]
  }

  get size(): number {
    return this.agents.size
  }
}
