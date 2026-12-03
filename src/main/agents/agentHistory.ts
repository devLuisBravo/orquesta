// Agentes guardados (Fase 5): historial, reanudar y reiniciar, archivar, restaurar y olvidar,
// y estado y borrado seguro de su worktree. Une el AgentManager (sesión) con el store (registros).

import type { AgentInfo, AgentRecord, WorktreeStatus } from '@shared/types'
import type { Env } from '../env/shellEnv'
import type { AppStore } from '../store/appStore'
import type { AgentManager, AgentSessionHooks } from './agentManager'
import { getWorktreeStatus, NO_WORKTREE_STATUS, removeWorktree } from './worktreeStatus'
import { samePath } from '../spaces/scanRepos'

export interface AgentHistoryDeps {
  manager: Pick<AgentManager, 'has' | 'isLive' | 'get' | 'resume' | 'close' | 'dismiss' | 'liveAgents'>
  store: Pick<AppStore, 'getAgents' | 'getAgent' | 'upsertAgent' | 'removeAgent'>
  getEnv(): Promise<Env>
  getClaudePath(): Promise<string | null>
  /** `--settings` y entorno de los hooks; null si el servidor de hooks no está disponible. */
  getSessionHooks(): Promise<AgentSessionHooks | null>
  pathExists(path: string): Promise<boolean>
  now?: () => Date
}

export class AgentHistory {
  private readonly resuming = new Set<string>()
  private readonly now: () => Date

  constructor(private readonly deps: AgentHistoryDeps) {
    this.now = deps.now ?? (() => new Date())
  }

  /** Registros que no están en la sesión: dormidos (sin `archivedAt`) y archivados. */
  list(): AgentRecord[] {
    return this.deps.store
      .getAgents()
      .filter((r) => !this.deps.manager.has(r.id))
      .map((r) => structuredClone(r))
  }

  /** `claude --resume` del agente (de otra ejecución o de esta sesión ya cerrado). */
  async resume(id: string, cols: number, rows: number): Promise<AgentInfo> {
    if (this.resuming.has(id)) throw new Error('Ese agente ya se está reanudando.')
    this.resuming.add(id)
    try {
      this.assertNotLive(id, 'Ese agente ya está en marcha.')
      const record = this.requireRecord(id)
      const claudePath = await this.deps.getClaudePath()
      if (!claudePath) throw new Error('No se encontró el ejecutable de claude. Instala Claude Code y reinicia Orquesta.')
      if (!(await this.deps.pathExists(record.projectPath))) throw new Error('La carpeta del proyecto ya no existe.')
      const worktreeExists = record.worktree ? await this.deps.pathExists(record.worktree.path) : false
      const [env, session] = await Promise.all([this.deps.getEnv(), this.deps.getSessionHooks()])
      return this.deps.manager.resume(record, { claudePath, env, worktreeExists, cols, rows, session })
    } finally {
      this.resuming.delete(id)
    }
  }

  /** Cierre limpio (si está vivo) y reanudación: conserva la conversación y ve la configuración nueva. */
  async restart(id: string, cols: number, rows: number): Promise<AgentInfo> {
    if (this.deps.manager.isLive(id)) await this.deps.manager.close(id)
    return this.resume(id, cols, rows)
  }

  /** Archiva (no puede estar vivo). Si es de esta sesión, se quita de ella como `dismiss`. */
  archive(id: string): AgentRecord[] {
    this.assertNotLive(id, 'Cierra el agente antes de archivarlo.')
    if (this.resuming.has(id)) throw new Error('Ese agente se está reanudando.')
    if (this.deps.manager.has(id)) this.deps.manager.dismiss(id)
    const record = this.deps.store.getAgent(id)
    if (!record) throw new Error('Ese agente no existe.')
    record.archivedAt = this.now().toISOString()
    delete record.endedWithApp
    this.deps.store.upsertAgent(record)
    return this.list()
  }

  restore(id: string): AgentRecord[] {
    const record = this.deps.store.getAgent(id)
    if (!record) throw new Error('Ese agente no existe.')
    if (record.archivedAt !== undefined) {
      delete record.archivedAt
      this.deps.store.upsertAgent(record)
    }
    return this.list()
  }

  /** Borra el registro, solo si está archivado. No toca su worktree ni su conversación. */
  forget(id: string): AgentRecord[] {
    if (this.deps.manager.has(id)) throw new Error('Ese agente está en la sesión: archívalo antes de olvidarlo.')
    const record = this.deps.store.getAgent(id)
    if (!record) throw new Error('Ese agente no existe.')
    if (!record.archivedAt) throw new Error('Solo se pueden olvidar agentes archivados.')
    this.deps.store.removeAgent(id)
    return this.list()
  }

  async worktreeStatus(id: string): Promise<WorktreeStatus> {
    const record = this.requireRecord(id)
    if (!record.worktree) return { ...NO_WORKTREE_STATUS }
    return getWorktreeStatus(record.projectPath, record.worktree, await this.deps.getEnv())
  }

  /** `git worktree remove` del worktree del agente. Nunca con el agente (ni otro en esa carpeta) vivo. */
  async removeWorktree(id: string, force: boolean): Promise<WorktreeStatus> {
    this.assertNotLive(id, 'Cierra el agente antes de borrar su worktree.')
    if (this.resuming.has(id)) throw new Error('Ese agente se está reanudando.')
    const record = this.requireRecord(id)
    const worktree = record.worktree
    if (!worktree) throw new Error('Ese agente no tiene worktree.')
    const others = this.deps.manager.liveAgents((r) => !!r.worktree && samePath(r.worktree.path, worktree.path))
    if (others.length > 0) throw new Error('Hay un agente en marcha en ese worktree.')
    return removeWorktree(record.projectPath, worktree, force, await this.deps.getEnv())
  }

  private assertNotLive(id: string, message: string): void {
    if (this.deps.manager.isLive(id)) throw new Error(message)
  }

  /** El de la sesión si está (es el más reciente) y, si no, el guardado. */
  private requireRecord(id: string): AgentRecord {
    if (this.deps.manager.has(id)) return this.deps.manager.get(id).record
    const record = this.deps.store.getAgent(id)
    if (!record) throw new Error('Ese agente no existe.')
    return record
  }
}
