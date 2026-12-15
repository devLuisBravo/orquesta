// Agentes guardados (Fase 5): historial, reanudar y reiniciar, archivar, restaurar y olvidar,
// y estado y borrado seguro de su worktree. Une el AgentManager (sesión) con el store (registros).

import { missingCliMessage, PROVIDER_INFO, recordProvider, unknownProviderMessage } from '@shared/providers'
import type { ProviderId } from '@shared/providers'
import type { AgentExpiry, AgentInfo, AgentRecord, WorktreeStatus } from '@shared/types'
import type { Env } from '../env/shellEnv'
import type { AppStore } from '../store/appStore'
import type { AgentCascadeLaunch, AgentManager, AgentResumePlan, AgentSessionHooks } from './agentManager'
import { getWorktreeStatus, NO_WORKTREE_STATUS, removeWorktree } from './worktreeStatus'
import { samePath } from '../spaces/scanRepos'

export interface AgentHistoryDeps {
  manager: Pick<AgentManager, 'has' | 'isLive' | 'get' | 'resume' | 'close' | 'dismiss' | 'liveAgents'>
  store: Pick<AppStore, 'getAgents' | 'getAgent' | 'upsertAgent' | 'removeAgent'>
  getEnv(): Promise<Env>
  /**
   * Cuenta del agente (la 1 si el registro es anterior a las cuentas) y su entorno (`CLAUDE_CONFIG_DIR`),
   * para reanudar con la misma carpeta. Lanza si la cuenta ya no existe. Omitido = `getEnv()` sin cuenta.
   */
  getAgentAccount?(record: AgentRecord): Promise<{ accountId: string; env: Env }>
  /** CLI del proveedor (la del agente: sin `provider` en el registro, `claude`), o null si no está. */
  getCliPath(provider: ProviderId): Promise<string | null>
  /** Caducidad de la conversación del registro (solo lectura); null si no se sabe. Omitido = sin avisos. */
  getExpiry?(record: AgentRecord): Promise<AgentExpiry | null>
  /** `--settings` y entorno de los hooks; null si el servidor de hooks no está disponible. */
  getSessionHooks(): Promise<AgentSessionHooks | null>
  /**
   * La cascada de ahora para reanudar (`CascadeService.prepareResume`): `--settings`, `--mcp-config` y `--add-dir`
   * no se restauran con `--resume`. Omitido: como antes de la cascada.
   */
  prepareResume?(record: AgentRecord, session: AgentSessionHooks | null): Promise<AgentCascadeLaunch>
  /**
   * Los proveedores sin cascada (Grok, `launchDefaults: false`): deja lo de su cuenta (hooks y status line) y devuelve
   * las instrucciones extra como texto (null = ninguna) y si lleva el MCP de Orquesta. Omitido: sin nada.
   */
  prepareProviderResume?(
    record: AgentRecord,
    accountId: string | null,
    session: AgentSessionHooks | null
  ): Promise<{ instructions: string | null; mcp?: boolean }>
  /**
   * Assist (`record.kind === 'assist'`): sus archivos de ahora (sin cascada de repo), si lleva el MCP y el mensaje que
   * se pega al estar lista. Omitido: un registro de Assist no se reanuda.
   */
  prepareAssistResume?(
    record: AgentRecord,
    accountId: string | null,
    session: AgentSessionHooks | null
  ): Promise<Pick<AgentResumePlan, 'cascade' | 'instructions' | 'mcp' | 'initialPrompt'>>
  pathExists(path: string): Promise<boolean>
  /**
   * Dónde puede estar el worktree de un agente cuya CLI los crea fuera del repo (Grok: `<GROK_HOME>/worktrees` de su
   * cuenta) y qué hacer tras borrarlo (olvidarlo en el registro de la CLI). null = los de Claude, en
   * `<repo>/.claude/worktrees`. Lanza si no se puede saber. Omitido = siempre null.
   */
  worktreeScope?(record: AgentRecord): Promise<WorktreeScope | null>
  now?: () => Date
}

/** Carpeta de worktrees de la CLI del agente y lo que se hace tras borrar uno. */
export interface WorktreeScope {
  root: string
  /** Después de `git worktree remove`. Nunca lanza. */
  forget?(path: string): Promise<void>
}

export class AgentHistory {
  /** Reanudaciones en curso: id → ruta de su worktree (null si no tiene o aún no se sabe). */
  private readonly resuming = new Map<string, string | null>()
  /** Rutas de worktrees que se están borrando. */
  private readonly removing = new Set<string>()
  /** Última caducidad calculada por registro: `list()` la adjunta sin volver a leer disco. */
  private readonly expiries = new Map<string, AgentExpiry>()
  private readonly now: () => Date

  constructor(private readonly deps: AgentHistoryDeps) {
    this.now = deps.now ?? (() => new Date())
  }

  /** Registros que no están en la sesión: dormidos (sin `archivedAt`) y archivados. */
  list(): AgentRecord[] {
    return this.deps.store
      .getAgents()
      .filter((r) => !this.deps.manager.has(r.id))
      .map((r) => {
        const record = structuredClone(r)
        const expiry = this.expiries.get(r.id)
        if (expiry) record.expiry = expiry
        return record
      })
  }

  /** `list()` con la caducidad de cada conversación recalculada (lee la fecha de sus transcripts). */
  async listWithExpiry(): Promise<AgentRecord[]> {
    const getExpiry = this.deps.getExpiry
    if (getExpiry) {
      const records = this.list()
      const entries = await Promise.all(
        records.map(async (r) => [r.id, await getExpiry(r).catch(() => null)] as const)
      )
      this.expiries.clear()
      for (const [id, expiry] of entries) if (expiry) this.expiries.set(id, expiry)
    }
    return this.list()
  }

  /** Reanuda el agente con la CLI de su proveedor (`claude --resume`), de otra ejecución o de esta sesión ya cerrado. */
  async resume(id: string, cols: number, rows: number): Promise<AgentInfo> {
    if (this.resuming.has(id)) throw new Error('Ese agente ya se está reanudando.')
    this.resuming.set(id, null)
    try {
      this.assertNotLive(id, 'Ese agente ya está en marcha.')
      const record = this.requireRecord(id)
      const wtPath = record.worktree?.path ?? null
      if (wtPath !== null) {
        if (this.isBeingRemoved(wtPath)) throw new Error('Se está borrando el worktree de este agente.')
        this.resuming.set(id, wtPath)
      }
      // Un proveedor que esta versión no conoce (de una versión más nueva): se ve, pero no se lanza.
      const provider = recordProvider(record)
      if (!provider) throw new Error(unknownProviderMessage(String(record.provider)))
      const cliPath = await this.deps.getCliPath(provider)
      if (!cliPath) throw new Error(missingCliMessage(provider))
      if (!(await this.deps.pathExists(record.projectPath))) throw new Error('La carpeta del proyecto ya no existe.')
      const worktreeExists = record.worktree ? await this.deps.pathExists(record.worktree.path) : false
      const [account, session] = await Promise.all([this.agentAccount(record), this.deps.getSessionHooks()])
      if (record.kind === 'assist') {
        if (!this.deps.prepareAssistResume) throw new Error('Assist no está disponible en este equipo.')
        const plan = await this.deps.prepareAssistResume(record, account.accountId, session)
        return this.deps.manager.resume(record, { cliPath, ...account, worktreeExists: false, cols, rows, session, ...plan })
      }
      if (!PROVIDER_INFO[provider].capabilities.launchDefaults) {
        // Sin cascada (es de Claude): las instrucciones como texto y lo que necesita su cuenta.
        const extra = this.deps.prepareProviderResume
          ? await this.deps.prepareProviderResume(record, account.accountId, session)
          : { instructions: null }
        return this.deps.manager.resume(record, {
          cliPath,
          ...account,
          worktreeExists,
          cols,
          rows,
          session,
          cascade: null,
          instructions: extra.instructions,
          mcp: extra.mcp === true
        })
      }
      const cascade = this.deps.prepareResume ? await this.deps.prepareResume(record, session) : null
      return this.deps.manager.resume(record, { cliPath, ...account, worktreeExists, cols, rows, session, cascade })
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
    const resumingHere = [...this.resuming.values()].some((p) => p !== null && samePath(p, worktree.path))
    if (resumingHere) throw new Error('Se está reanudando un agente en ese worktree.')
    if (this.isBeingRemoved(worktree.path)) throw new Error('Ya se está borrando ese worktree.')
    this.removing.add(worktree.path)
    try {
      const scope = this.deps.worktreeScope ? await this.deps.worktreeScope(record) : null
      const env = await this.deps.getEnv()
      const status = await removeWorktree(record.projectPath, worktree, force, env, undefined, scope?.root)
      if (scope?.forget && !status.exists) await scope.forget(worktree.path)
      return status
    } finally {
      this.removing.delete(worktree.path)
    }
  }

  private async agentAccount(record: AgentRecord): Promise<{ accountId: string | null; env: Env }> {
    if (this.deps.getAgentAccount) return this.deps.getAgentAccount(record)
    return { accountId: null, env: await this.deps.getEnv() }
  }

  private isBeingRemoved(path: string): boolean {
    return [...this.removing].some((p) => samePath(p, path))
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
