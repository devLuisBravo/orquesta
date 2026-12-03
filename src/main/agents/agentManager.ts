// Agentes vivos de esta ejecución: PTYs, lotes de salida, buffer de repetición, salida limpia y kill.

import { randomUUID } from 'node:crypto'
import type {
  AgentBufferSnapshot,
  AgentDataEvent,
  AgentInfo,
  AgentKind,
  AgentRecord,
  AgentRuntimeState,
  AgentWorktree,
  EffortLevel,
  PermissionMode
} from '@shared/types'
import { worktreeBranch } from '@shared/slug'
import type { Env } from '../env/shellEnv'
import type { PtyFactory, PtyProcess } from '../pty/ptyFactory'
import { buildClaudeArgs, buildSpawnCommand } from './buildArgs'
import type { ProcInfo, ProcessTreeOps } from './processTree'
import { reapSurvivors, snapshotTree } from './processTree'

export interface AgentManagerOptions {
  batchMs: number
  bufferMaxChars: number
  ctrlCGapMs: number
  closeTimeoutMs: number
  /** Espera extra al `exit` tras `pty.kill()`; si no llega, se da por cerrado. */
  killGraceMs: number
  worktreePollMs: number
}

export const DEFAULT_AGENT_OPTIONS: AgentManagerOptions = {
  batchMs: 10,
  bufferMaxChars: 2 * 1024 * 1024,
  ctrlCGapMs: 150,
  closeTimeoutMs: 3000,
  killGraceMs: 2000,
  worktreePollMs: 1000
}

export interface AgentManagerDeps {
  ptyFactory: PtyFactory
  platform: NodeJS.Platform
  /** Persistir el registro (debounced en el store). */
  persist(record: AgentRecord): void
  emitData(event: AgentDataEvent): void
  emitUpdate(info: AgentInfo): void
  /** ¿Existe la ruta? (para detectar el worktree). */
  pathExists(path: string): Promise<boolean>
  /** `git rev-parse --abbrev-ref HEAD` en una carpeta. */
  currentBranch(dir: string): Promise<string | null>
  /** Solo Windows: foto del árbol de procesos y kill de huérfanos. */
  processOps?: ProcessTreeOps | null
  newId?: () => string
  now?: () => Date
  options?: Partial<AgentManagerOptions>
}

/** Lanzamiento ya resuelto por quien llama (ruta canónica, orquestador, slug y rama). */
export interface AgentLaunchPlan {
  claudePath: string
  env: Env
  projectPath: string
  title: string
  kind: AgentKind
  agentName: string | null
  worktree: AgentWorktree | null
  /** Rama del repo si no hay worktree. */
  branch: string | null
  model?: string | null
  effort?: EffortLevel | null
  permissionMode?: PermissionMode | null
  cols?: number
  rows?: number
}

interface AgentEntry {
  record: AgentRecord
  runtime: AgentRuntimeState
  pty: PtyProcess | null
  chunks: string[]
  bufferChars: number
  seq: number
  pending: string
  batchTimer: NodeJS.Timeout | null
  closedByUs: boolean
  closing: Promise<AgentInfo> | null
  exited: Promise<void>
  resolveExited: () => void
  worktreeTimer: NodeJS.Timeout | null
}

/**
 * Marcadores de una sesión de Claude Code padre (si Orquesta se arranca desde una). Si los hereda,
 * el `claude` del agente se cree hijo: desactiva el transcript, hereda el esfuerzo y recibe el token
 * de mensajería del padre. La configuración del usuario (`CLAUDE_CODE_MAX_…`, `ANTHROPIC_*`…) se conserva.
 */
const PARENT_SESSION_VARS = new Set([
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_SSE_PORT'
])
const PARENT_SESSION_PREFIXES = ['ELECTRON_', 'CLAUDE_CODE_CHILD_', 'CLAUDE_CODE_MESSAGING_']

/** Entorno del PTY: PATH resuelto, colores y sin variables de Electron ni de una sesión de Claude Code padre. */
export function buildPtyEnv(base: Env): Env {
  const env: Env = {}
  for (const [k, v] of Object.entries(base)) {
    const upper = k.toUpperCase()
    if (PARENT_SESSION_VARS.has(upper) || PARENT_SESSION_PREFIXES.some((p) => upper.startsWith(p))) continue
    env[k] = v
  }
  env['TERM'] = 'xterm-256color'
  env['COLORTERM'] = 'truecolor'
  return env
}

export class AgentManager {
  private readonly agents = new Map<string, AgentEntry>()
  private readonly opts: AgentManagerOptions
  private readonly newId: () => string
  private readonly now: () => Date

  constructor(private readonly deps: AgentManagerDeps) {
    this.opts = { ...DEFAULT_AGENT_OPTIONS, ...deps.options }
    this.newId = deps.newId ?? randomUUID
    this.now = deps.now ?? (() => new Date())
  }

  list(): AgentInfo[] {
    return Array.from(this.agents.values(), (e) => this.info(e))
  }

  get(id: string): AgentInfo {
    return this.info(this.require(id))
  }

  /** Agentes running o closing (opcionalmente, de un repo). */
  liveAgents(filter?: (record: AgentRecord) => boolean): AgentRecord[] {
    return Array.from(this.agents.values())
      .filter((e) => (e.runtime.status === 'running' || e.runtime.status === 'closing') && (!filter || filter(e.record)))
      .map((e) => e.record)
  }

  hasLiveAgents(): boolean {
    return this.liveAgents().length > 0
  }

  launch(plan: AgentLaunchPlan): AgentInfo {
    const id = this.newId()
    const record: AgentRecord = {
      id,
      title: plan.title,
      projectPath: plan.projectPath,
      kind: plan.kind,
      agentName: plan.agentName,
      worktree: plan.worktree,
      branch: plan.worktree ? worktreeBranch(plan.worktree.slug) : plan.branch,
      model: plan.model ?? null,
      effort: plan.effort ?? null,
      permissionMode: plan.permissionMode ?? null,
      createdAt: this.now().toISOString(),
      lastStatus: 'running'
    }
    let resolveExited: () => void = () => undefined
    const exited = new Promise<void>((r) => (resolveExited = r))
    const entry: AgentEntry = {
      record,
      runtime: { status: 'running', pid: null, exitCode: null, errorMessage: null },
      pty: null,
      chunks: [],
      bufferChars: 0,
      seq: 0,
      pending: '',
      batchTimer: null,
      closedByUs: false,
      closing: null,
      exited,
      resolveExited,
      worktreeTimer: null
    }
    this.agents.set(id, entry)

    const args = buildClaudeArgs({
      sessionId: id,
      title: plan.title,
      agentName: plan.agentName,
      worktreeSlug: plan.worktree?.slug ?? null,
      model: plan.model,
      effort: plan.effort,
      permissionMode: plan.permissionMode
    })
    const command = buildSpawnCommand(plan.claudePath, args, this.deps.platform, plan.env['ComSpec'] ?? plan.env['COMSPEC'])

    try {
      const pty = this.deps.ptyFactory({
        file: command.file,
        args: command.args,
        cwd: plan.projectPath,
        env: buildPtyEnv(plan.env),
        cols: plan.cols ?? 120,
        rows: plan.rows ?? 32
      })
      entry.pty = pty
      entry.runtime.pid = pty.pid
      pty.onData((data) => this.onData(entry, data))
      pty.onExit(({ exitCode }) => this.onExit(entry, exitCode))
    } catch (error) {
      entry.runtime = {
        status: 'error',
        pid: null,
        exitCode: null,
        errorMessage: `No se pudo lanzar claude: ${error instanceof Error ? error.message : String(error)}`
      }
      record.lastStatus = 'error'
      entry.resolveExited()
    }

    this.deps.persist(record)
    if (entry.runtime.status === 'running' && plan.worktree) this.watchWorktree(entry, plan.worktree)
    const info = this.info(entry)
    this.deps.emitUpdate(info)
    return info
  }

  write(id: string, data: string): void {
    const e = this.agents.get(id)
    if (!e?.pty || (e.runtime.status !== 'running' && e.runtime.status !== 'closing')) return
    e.pty.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const e = this.agents.get(id)
    if (!e?.pty || e.runtime.status !== 'running') return
    try {
      e.pty.resize(cols, rows)
    } catch (error) {
      console.warn(`[agents] resize falló para ${id}:`, error)
    }
  }

  /** Buffer de repetición. Antes se emite lo pendiente, para que `seq` cubra todo lo devuelto. */
  getBuffer(id: string): AgentBufferSnapshot {
    const e = this.require(id)
    this.flush(e)
    return { data: e.chunks.join(''), seq: e.seq }
  }

  /** Quita de la sesión un agente ya terminado. El registro persistido se conserva. */
  dismiss(id: string): void {
    const e = this.require(id)
    if (e.runtime.status === 'running' || e.runtime.status === 'closing') {
      throw new Error('Cierra el agente antes de quitar su pestaña.')
    }
    this.stopWorktreeWatch(e)
    this.agents.delete(id)
  }

  /**
   * Salida limpia: dos Ctrl+C separados, espera hasta `closeTimeoutMs` y, si sigue vivo, `pty.kill()`.
   * Termina como `closed` aunque el código no sea 0. Nunca borra el worktree.
   */
  close(id: string): Promise<AgentInfo> {
    const e = this.require(id)
    if (e.closing) return e.closing
    if (e.runtime.status !== 'running' || !e.pty) return Promise.resolve(this.info(e))
    e.closedByUs = true
    this.setStatus(e, 'closing')
    e.closing = this.doClose(e).finally(() => {
      e.closing = null
    })
    return e.closing
  }

  closeAll(): Promise<AgentInfo[]> {
    return Promise.all(this.liveAgents().map((r) => this.close(r.id)))
  }

  private async doClose(e: AgentEntry): Promise<AgentInfo> {
    const pty = e.pty
    const pid = e.runtime.pid
    const ops = this.deps.platform === 'win32' ? (this.deps.processOps ?? null) : null
    const label = `«${e.record.title}» (PID ${pid ?? '?'})`

    let snapshot: ProcInfo[] = []
    if (ops && pid) {
      try {
        snapshot = await snapshotTree(ops, pid)
      } catch (error) {
        console.warn(`[orphans] ${label}: no se pudo tomar la foto de procesos:`, error)
      }
    }

    if (pty && this.isAlive(e)) {
      pty.write('\x03')
      await this.raceExit(e, this.opts.ctrlCGapMs)
      if (this.isAlive(e)) pty.write('\x03')
    }
    const exitedClean = await this.raceExit(e, this.opts.closeTimeoutMs)
    if (!exitedClean && pty) {
      console.info(`[agents] ${label}: no salió en ${this.opts.closeTimeoutMs} ms; pty.kill().`)
      try {
        pty.kill()
      } catch (error) {
        console.warn(`[agents] ${label}: pty.kill() falló:`, error)
      }
      if (!(await this.raceExit(e, this.opts.killGraceMs))) {
        // Sin evento exit: se da por cerrado igualmente.
        this.onExit(e, null)
      }
    }

    if (ops && snapshot.length > 0) {
      try {
        await reapSurvivors(ops, snapshot, label)
      } catch (error) {
        console.warn(`[orphans] ${label}: no se pudo comprobar los huérfanos:`, error)
      }
    }
    return this.info(e)
  }

  private isAlive(e: AgentEntry): boolean {
    return e.pty !== null
  }

  /** true si el proceso salió antes de `ms`. */
  private async raceExit(e: AgentEntry, ms: number): Promise<boolean> {
    if (!this.isAlive(e)) return true
    let timer: NodeJS.Timeout | null = null
    const timeout = new Promise<false>((r) => {
      timer = setTimeout(() => r(false), ms)
    })
    const result = await Promise.race([e.exited.then(() => true as const), timeout])
    if (timer) clearTimeout(timer)
    return result
  }

  private onData(e: AgentEntry, data: string): void {
    e.pending += data
    if (!e.batchTimer) e.batchTimer = setTimeout(() => this.flush(e), this.opts.batchMs)
  }

  private flush(e: AgentEntry): void {
    if (e.batchTimer) {
      clearTimeout(e.batchTimer)
      e.batchTimer = null
    }
    if (e.pending === '') return
    const data = e.pending
    e.pending = ''
    e.seq += 1
    this.appendBuffer(e, data)
    this.deps.emitData({ id: e.record.id, data, seq: e.seq })
  }

  private appendBuffer(e: AgentEntry, data: string): void {
    const max = this.opts.bufferMaxChars
    if (data.length >= max) {
      e.chunks = [data.slice(data.length - max)]
      e.bufferChars = max
      return
    }
    e.chunks.push(data)
    e.bufferChars += data.length
    while (e.bufferChars > max && e.chunks.length > 0) {
      const first = e.chunks[0] as string
      const excess = e.bufferChars - max
      if (first.length <= excess) {
        e.chunks.shift()
        e.bufferChars -= first.length
      } else {
        e.chunks[0] = first.slice(excess)
        e.bufferChars -= excess
      }
    }
  }

  private onExit(e: AgentEntry, exitCode: number | null): void {
    if (!e.pty) return
    this.flush(e)
    e.pty = null
    this.stopWorktreeWatch(e)
    e.runtime.exitCode = exitCode
    if (e.closedByUs || exitCode === 0) {
      e.runtime.errorMessage = null
      this.setStatus(e, 'closed')
    } else {
      e.runtime.errorMessage = `claude terminó con código ${exitCode ?? 'desconocido'}.`
      this.setStatus(e, 'error')
    }
    e.resolveExited()
  }

  private setStatus(e: AgentEntry, status: AgentRuntimeState['status']): void {
    e.runtime.status = status
    e.record.lastStatus = status
    this.deps.persist(e.record)
    this.deps.emitUpdate(this.info(e))
  }

  /** Claude crea el worktree después del diálogo de confianza: se sondea hasta que aparece. */
  private watchWorktree(e: AgentEntry, worktree: AgentWorktree): void {
    const tick = async (): Promise<void> => {
      e.worktreeTimer = null
      if (!e.pty) return
      const found = await this.deps.pathExists(worktree.path).catch(() => false)
      if (!e.pty) return
      if (!found) {
        e.worktreeTimer = setTimeout(() => void tick(), this.opts.worktreePollMs)
        return
      }
      const branch = await this.deps.currentBranch(worktree.path).catch(() => null)
      if (!branch || branch === 'HEAD') {
        // La carpeta existe pero git aún no ha terminado el checkout: se vuelve a mirar.
        if (e.pty) e.worktreeTimer = setTimeout(() => void tick(), this.opts.worktreePollMs)
        return
      }
      if (branch !== e.record.branch) {
        e.record.branch = branch
        this.deps.persist(e.record)
        this.deps.emitUpdate(this.info(e))
      }
    }
    e.worktreeTimer = setTimeout(() => void tick(), this.opts.worktreePollMs)
  }

  private stopWorktreeWatch(e: AgentEntry): void {
    if (e.worktreeTimer) clearTimeout(e.worktreeTimer)
    e.worktreeTimer = null
  }

  private require(id: string): AgentEntry {
    const e = this.agents.get(id)
    if (!e) throw new Error('Ese agente no existe en esta sesión.')
    return e
  }

  private info(e: AgentEntry): AgentInfo {
    return { record: structuredClone(e.record), runtime: { ...e.runtime } }
  }
}
