// Copia continua en GitHub del anfitrión (`docs/plan-copia-continua.md`): por cada repo con la copia activada, una
// instantánea de cada rama o worktree cada 5 min si algo cambió, al pasar un agente a «Listo» y con «Copiar ahora»; y
// un push atómico a `refs/orquesta/backup/<máquina>/<fecha>/<rama>` del mismo repo privado de GitHub.
//
// - Una copia a la vez (cola de la máquina); lo que llega mientras tanto se junta en una pasada más.
// - Sin cambios (misma huella o mismo árbol) no hay commit, ni push, ni llamada a la API.
// - Antes de cada push, sin caché, `gh repo view`: solo repos `PRIVATE` con permiso de escritura. Los de otra cuenta u
//   organización, solo si el usuario lo confirmó para ese repo. Públicos e internos: nunca.
// - git a medias (lock, rebase, merge): se aplaza 30 s, hasta 4 veces. Sin red o sin sesión: se reintenta a los 5, 10,
//   20 y 30 min. Lo que GitHub rechaza no se reintenta hasta que cambie el árbol.
// - Retención en el mismo push (`retainBackupRefs`).

import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import {
  BACKUP_DONE_DELAY_MS,
  BACKUP_INTERVAL_MS,
  BACKUP_JITTER_MS,
  MAX_EXCLUDED_SHOWN,
  backupRefName,
  isNameWithOwner,
  machineRefKey,
  parseBackupRef
} from '@shared/backup'
import type {
  BackupCopy,
  BackupDeleteScope,
  BackupProblem,
  BackupRepoStatus,
  BackupRestoreResult,
  BackupSettingsPatch,
  BackupTargetStatus,
  ParsedBackupRef
} from '@shared/backup'
import { retainBackupRefs } from '@shared/backup'
import { BackupStateStore } from './backupState'
import type { RepoState } from './backupState'
import type { GhRepoClient } from './ghRepo'
import type { BackupGitRun } from './git'
import { ghCredentialConfig, pushRefs } from './push'
import type { RefUpdate } from './push'
import { resolvePushRemote } from './remote'
import type { RepoRemote } from './remote'
import { deleteRemoteCopies, listRemoteCopies, restoreAsBranch } from './restore'
import { gitBusy, listTargets, takeSnapshot } from './snapshot'
import type { BackupTarget, HistoryCheck } from './snapshot'

export const BUSY_RETRY_MS = 30_000
export const BUSY_RETRIES = 4
export const RETRY_DELAYS_MS = [5, 10, 20, 30].map((m) => m * 60_000)
export const FINAL_PASS_MS = 20_000

const WRITE_PERMISSIONS = new Set(['WRITE', 'MAINTAIN', 'ADMIN'])
/** Problemas que bloquean subir hasta que cambie algo (no se reintentan solos). */
const BLOCKING: ReadonlySet<BackupProblem> = new Set(['public', 'internal', 'needs-confirm', 'no-permission', 'no-github', 'unknown-visibility'])

export interface BackupIdentity {
  machineId: string
  name: string
}

export interface BackupServiceDeps {
  git: BackupGitRun
  gh: GhRepoClient
  /** La cuenta de `gh` con sesión (null sin `gh` o sin sesión). */
  githubLogin(): Promise<string | null>
  /** `machineId` y nombre de esta máquina; null mientras no se sepa (entonces no se copia). */
  identity(): BackupIdentity | null
  /** Carpeta de la copia en los datos de la app (`state.json` e índices temporales). */
  dataDir: string
  emit(status: BackupRepoStatus): void
  now?(): number
  intervalMs?: number
  jitterMs?: number
  doneDelayMs?: number
  busyRetryMs?: number
  retryDelaysMs?: readonly number[]
}

interface Waiter {
  resolve(): void
}

export class BackupService {
  private readonly state: BackupStateStore
  private readonly now: () => number
  private readonly queue = new Map<string, { scheduled: boolean; waiters: Waiter[] }>()
  private running: string | null = null
  private draining: Promise<void> | null = null
  private tick: NodeJS.Timeout | null = null
  private readonly timers = new Set<NodeJS.Timeout>()
  private readonly doneTimers = new Map<string, NodeJS.Timeout>()
  private readonly busyCount = new Map<string, number>()
  private readonly retry = new Map<string, { failures: number; at: number; since: number }>()
  private readonly history = new Map<string, HistoryCheck>()
  /** Repos cuyas refs propias ya se leyeron de GitHub en esta ejecución. */
  private readonly refsLoaded = new Set<string>()
  private stopped = false
  private loaded: Promise<void> | null = null

  constructor(private readonly deps: BackupServiceDeps) {
    this.state = new BackupStateStore(join(deps.dataDir, 'state.json'))
    this.now = deps.now ?? Date.now
  }

  private load(): Promise<void> {
    this.loaded ??= this.state.load()
    return this.loaded
  }

  async start(): Promise<void> {
    await this.load()
    this.armTick()
  }

  /** Para los temporizadores y hace una última pasada de `finalPassMs` como mucho. */
  async stop(options: { finalPassMs?: number } = {}): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    if (this.tick) clearTimeout(this.tick)
    this.tick = null
    for (const t of [...this.timers, ...this.doneTimers.values()]) clearTimeout(t)
    this.timers.clear()
    this.doneTimers.clear()
    const finalMs = options.finalPassMs ?? 0
    const pass =
      finalMs > 0 && this.deps.identity()
        ? Promise.all(this.state.enabledRepos().map((repo) => this.enqueue(repo, false)))
        : (this.draining ?? Promise.resolve())
    // La pasada en curso (o la última) termina, con un tope.
    await Promise.race([pass, new Promise((resolve) => setTimeout(resolve, Math.max(finalMs, 5000)).unref?.())])
    await this.state.flush()
  }

  // ---------- Canales ----------

  async status(repo: string): Promise<BackupRepoStatus> {
    await this.load()
    return this.toStatus(repo, await this.remoteOf(repo).catch(() => undefined))
  }

  async set(repo: string, patch: BackupSettingsPatch): Promise<BackupRepoStatus> {
    await this.load()
    const st = this.state.ensure(repo)
    st.enabled = patch.enabled
    const remote = await this.remoteOf(repo).catch(() => undefined)
    if (patch.confirmShared && remote?.nameWithOwner) st.sharedConfirmed = remote.nameWithOwner
    if (!patch.enabled) {
      st.problem = undefined
      st.message = undefined
    }
    this.unblock(st)
    this.state.scheduleSave()
    if (st.enabled) void this.enqueue(repo, false)
    const status = await this.toStatus(repo, remote)
    this.deps.emit(status)
    return status
  }

  /** «Copiar ahora»: espera a la pasada de ese repo (aunque esté en espera por un fallo de red). */
  async runNow(repo: string): Promise<BackupRepoStatus> {
    await this.load()
    const st = this.state.get(repo)
    if (!st?.enabled) throw new Error('La copia de este repo está desactivada.')
    this.unblock(st)
    this.retry.delete(repo)
    this.busyCount.delete(repo)
    await this.enqueue(repo, false)
    return this.status(repo)
  }

  async list(repo: string): Promise<BackupCopy[]> {
    const remote = await this.requireGithubRemote(repo)
    const gh = await this.credentialConfig(remote.url)
    return listRemoteCopies(this.deps.git, repo, remote.url, this.deps.identity()?.machineId ?? null, gh)
  }

  async restore(repo: string, ref: string): Promise<BackupRestoreResult> {
    if (!parseBackupRef(ref)) throw new Error('Esa no es una copia de Orquesta.')
    const remote = await this.requireGithubRemote(repo)
    const gh = await this.credentialConfig(remote.url)
    const copies = await listRemoteCopies(this.deps.git, repo, remote.url, this.deps.identity()?.machineId ?? null, gh)
    const copy = copies.find((c) => c.ref === ref)
    if (!copy) throw new Error('Esa copia ya no está en GitHub.')
    return restoreAsBranch(this.deps.git, repo, remote.url, copy, gh)
  }

  /** Borra de GitHub las copias de esta máquina (o todas) de ese repo. */
  async deleteCopies(repo: string, scope: BackupDeleteScope): Promise<BackupRepoStatus> {
    await this.load()
    const remote = await this.requireGithubRemote(repo)
    const gh = await this.credentialConfig(remote.url)
    const machineId = this.deps.identity()?.machineId ?? null
    const copies = await listRemoteCopies(this.deps.git, repo, remote.url, machineId, gh)
    const refs = copies.filter((c) => scope === 'all' || c.thisMachine).map((c) => c.ref)
    await deleteRemoteCopies(this.deps.git, repo, remote.url, refs, gh)
    const st = this.state.ensure(repo)
    st.refs = st.refs.filter((r) => !refs.includes(r))
    for (const target of Object.values(st.targets)) {
      target.fingerprint = undefined
      target.tree = undefined
    }
    st.lastCopyAt = undefined
    this.state.scheduleSave()
    const status = await this.toStatus(repo, remote)
    this.deps.emit(status)
    return status
  }

  /** «Crear repo privado»: `gh repo create … --private --source <repo> --remote origin`, sin subir ramas. */
  async createRepo(repo: string): Promise<BackupRepoStatus> {
    await this.load()
    const remote = await this.remoteOf(repo).catch(() => undefined)
    if (remote?.nameWithOwner) throw new Error('Este repo ya tiene un remoto de GitHub.')
    if (remote) throw new Error(`Este repo ya tiene el remoto ${remote.name} (no es de GitHub).`)
    if (!(await this.deps.githubLogin())) throw new Error('Conecta GitHub en esta máquina primero.')
    await this.deps.gh.createPrivate(basename(repo), repo)
    const st = this.state.ensure(repo)
    st.nameWithOwner = undefined
    st.repoId = undefined
    st.problem = undefined
    st.message = undefined
    this.unblock(st)
    this.state.scheduleSave()
    if (st.enabled) void this.enqueue(repo, false)
    const status = await this.toStatus(repo, await this.remoteOf(repo).catch(() => undefined))
    this.deps.emit(status)
    return status
  }

  /** Un agente pasó a «Listo»: su repo se copia tras `doneDelayMs` (los avisos seguidos se juntan). */
  onAgentDone(repo: string): void {
    if (this.stopped || !this.state.get(repo)?.enabled) return
    const previous = this.doneTimers.get(repo)
    if (previous) clearTimeout(previous)
    const timer = setTimeout(() => {
      this.doneTimers.delete(repo)
      void this.enqueue(repo, true)
    }, this.deps.doneDelayMs ?? BACKUP_DONE_DELAY_MS)
    timer.unref?.()
    this.doneTimers.set(repo, timer)
  }

  // ---------- Cola y temporizadores ----------

  private armTick(): void {
    if (this.stopped) return
    const interval = this.deps.intervalMs ?? BACKUP_INTERVAL_MS
    const jitter = this.deps.jitterMs ?? BACKUP_JITTER_MS
    const delay = Math.max(1000, interval + Math.round((Math.random() * 2 - 1) * jitter))
    this.tick = setTimeout(() => {
      this.tick = null
      for (const repo of this.state.enabledRepos()) void this.enqueue(repo, true)
      this.armTick()
    }, delay)
    this.tick.unref?.()
  }

  private later(ms: number, fn: () => void): void {
    if (this.stopped) return
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, ms)
    timer.unref?.()
    this.timers.add(timer)
  }

  /** Pone el repo en la cola (una sola vez) y espera a su pasada. `scheduled`: respeta la espera tras un fallo. */
  private enqueue(repo: string, scheduled: boolean): Promise<void> {
    return new Promise<void>((resolve) => {
      const entry = this.queue.get(repo)
      if (entry) {
        entry.scheduled &&= scheduled
        entry.waiters.push({ resolve })
      } else {
        this.queue.set(repo, { scheduled, waiters: [{ resolve }] })
      }
      this.draining ??= this.drain().finally(() => {
        this.draining = null
      })
    })
  }

  private async drain(): Promise<void> {
    for (;;) {
      const next = this.queue.entries().next()
      if (next.done) return
      const [repo, entry] = next.value
      this.queue.delete(repo)
      this.running = repo
      try {
        await this.runRepo(repo, entry.scheduled)
      } catch (error) {
        const st = this.state.ensure(repo)
        st.problem = 'error'
        st.message = errorText(error)
        console.warn('[backup] La copia falló:', st.message)
      } finally {
        this.running = null
      }
      this.state.scheduleSave()
      try {
        this.deps.emit(await this.toStatus(repo, undefined))
      } catch {
        // Sin estado que dar: el siguiente lo dará.
      }
      for (const w of entry.waiters) w.resolve()
    }
  }

  // ---------- Una pasada ----------

  private async runRepo(repo: string, scheduled: boolean): Promise<void> {
    const st = this.state.get(repo)
    const identity = this.deps.identity()
    if (!st?.enabled || !identity) return
    const retry = this.retry.get(repo)
    if (scheduled && retry && this.now() < retry.at) return
    const git = this.deps.git
    this.deps.emit(await this.toStatus(repo, undefined))

    if (await gitBusy(git, repo)) {
      const count = this.busyCount.get(repo) ?? 0
      if (count < BUSY_RETRIES) {
        this.busyCount.set(repo, count + 1)
        this.later(this.deps.busyRetryMs ?? BUSY_RETRY_MS, () => void this.enqueue(repo, true))
      } else {
        this.busyCount.delete(repo)
      }
      return
    }
    this.busyCount.delete(repo)

    const targets = await listTargets(git, repo)
    const remote = await resolvePushRemote(git, repo, targets[0]?.branch ?? null)
    if (!remote?.nameWithOwner) {
      this.setProblem(st, 'no-remote', remote ? `El remoto ${remote.name} no es de GitHub.` : 'Este repo no tiene remoto.')
      return
    }
    if (st.nameWithOwner !== remote.nameWithOwner) {
      st.nameWithOwner = remote.nameWithOwner
      st.repoId = undefined
      st.visibility = undefined
      st.personal = undefined
      this.refsLoaded.delete(repo)
    }

    const now = new Date(this.now())
    const made: { target: BackupTarget; snap: Extract<Awaited<ReturnType<typeof takeSnapshot>>, { kind: 'commit' }> }[] = []
    const labels = new Set<string>()
    for (const target of targets) {
      labels.add(target.label)
      if (target.worktree && (await gitBusy(git, target.dir))) continue
      const prev = st.targets[target.label]
      const fingerprint = prev?.blockedFingerprint ?? prev?.fingerprint
      const snap = await takeSnapshot(git, {
        target,
        indexFile: join(this.deps.dataDir, 'idx', `${createHash('sha1').update(target.dir).digest('hex').slice(0, 16)}.index`),
        remoteName: remote.name,
        previous: fingerprint ? { fingerprint, tree: prev?.tree ?? null, base: prev?.base ?? null } : null,
        history: this.history.get(target.dir) ?? null,
        machineName: identity.name,
        now
      })
      if (snap.kind !== 'unchanged' && snap.history) this.history.set(target.dir, snap.history)
      if (snap.kind === 'unchanged') continue
      if (snap.kind === 'same-tree') {
        if (prev) {
          prev.fingerprint = snap.fingerprint
          prev.blockedFingerprint = undefined
        }
        continue
      }
      if (prev?.rejectedTree === snap.tree) continue
      made.push({ target, snap })
    }
    // Ramas o worktrees que ya no están: fuera de la vista.
    for (const label of Object.keys(st.targets)) if (!labels.has(label)) delete st.targets[label]
    st.lastCheckAt = now.toISOString()
    if (made.length === 0) {
      if (!st.problem || !BLOCKING.has(st.problem)) this.clearProblem(st)
      return
    }

    const block = (problem: BackupProblem, message: string): void => {
      for (const { target, snap } of made) {
        const t = (st.targets[target.label] ??= { worktree: target.worktree, files: 0, excluded: [], flattened: false })
        t.blockedFingerprint = snap.fingerprint
      }
      this.setProblem(st, problem, message)
    }

    // Visibilidad y permiso, sin caché, antes de subir nada.
    const login = await this.deps.githubLogin()
    if (!login) return block('no-github', 'Conecta GitHub en esta máquina para copiar.')
    const view = await this.deps.gh.view(remote.nameWithOwner)
    if (!view.ok) {
      if (view.reason === 'no-gh') return block('no-github', view.message)
      return block('unknown-visibility', view.message)
    }
    st.visibility = view.repo.visibility
    st.personal = view.repo.owner.toLowerCase() === login.toLowerCase()
    if (view.repo.visibility === 'PUBLIC') {
      const had = st.refs.length > 0
      return block(
        'public',
        had
          ? 'El repo es público: la copia se ha parado. Lo ya subido pudo verse; borra las copias.'
          : 'Los repos públicos no tienen copia.'
      )
    }
    if (view.repo.visibility === 'INTERNAL') return block('internal', 'Los repos internos de una empresa no tienen copia.')
    if (!WRITE_PERMISSIONS.has(view.repo.viewerPermission)) return block('no-permission', 'Tu cuenta de GitHub no puede escribir en este repo.')
    if (!st.personal && st.sharedConfirmed !== remote.nameWithOwner) {
      return block('needs-confirm', `${remote.nameWithOwner} no es de tu cuenta: las copias las verá quien tenga acceso. Confírmalo para copiar.`)
    }
    if (st.repoId && st.repoId !== view.repo.id) {
      st.refs = []
      this.refsLoaded.delete(repo)
    }
    st.repoId = view.repo.id

    const credential = await this.credentialConfig(remote.url)
    const key = machineRefKey(identity.machineId)
    if (!this.refsLoaded.has(repo)) {
      try {
        const copies = await listRemoteCopies(git, repo, remote.url, identity.machineId, credential)
        st.refs = copies.filter((c) => c.thisMachine).map((c) => c.ref)
        this.refsLoaded.add(repo)
      } catch (error) {
        return this.failed(repo, st, { problem: 'network', message: errorText(error) })
      }
    }

    const taken = new Set(st.refs)
    const updates: (RefUpdate & { label: string })[] = []
    for (const { target, snap } of made) {
      let when = now
      let ref = backupRefName(key, when, target.label)
      while (ref && taken.has(ref)) {
        when = new Date(when.getTime() + 1000)
        ref = backupRefName(key, when, target.label)
      }
      if (!ref) continue
      taken.add(ref)
      updates.push({ sha: snap.commit, ref, label: target.label })
    }
    const own = [...st.refs, ...updates.map((u) => u.ref)].map((r) => parseBackupRef(r)).filter((r): r is ParsedBackupRef => r !== null)
    const fresh = new Set(updates.map((u) => u.ref))
    const deletes = retainBackupRefs(own, now, labels)
      .map((r) => r.ref)
      .filter((r) => !fresh.has(r))

    const outcome = await pushRefs(git, { dir: repo, url: remote.url, updates, deletes, credentialConfig: credential })
    if (!outcome.ok) {
      if (outcome.problem === 'rejected') {
        for (const { target, snap } of made) {
          const t = (st.targets[target.label] ??= { worktree: target.worktree, files: 0, excluded: [], flattened: false })
          t.rejectedTree = snap.tree
        }
        this.setProblem(st, 'rejected', outcome.message)
        return
      }
      return this.failed(repo, st, outcome)
    }
    const removed = new Set(deletes)
    st.refs = [...st.refs.filter((r) => !removed.has(r)), ...updates.map((u) => u.ref)]
    for (const { target, snap } of made) {
      if (!updates.some((u) => u.label === target.label)) continue
      st.targets[target.label] = {
        worktree: target.worktree,
        fingerprint: snap.fingerprint,
        tree: snap.tree,
        base: snap.base,
        lastCopyAt: now.toISOString(),
        files: snap.files,
        excluded: snap.excluded.slice(0, MAX_EXCLUDED_SHOWN),
        flattened: snap.flattened
      }
    }
    st.lastCopyAt = now.toISOString()
    this.retry.delete(repo)
    this.clearProblem(st)
  }

  private failed(repo: string, st: RepoState, outcome: { problem: BackupProblem; message: string }): void {
    const previous = this.retry.get(repo)
    const failures = (previous?.failures ?? 0) + 1
    const delays = this.deps.retryDelaysMs ?? RETRY_DELAYS_MS
    const delay = delays[Math.min(failures - 1, delays.length - 1)] ?? RETRY_DELAYS_MS[0]!
    const since = previous?.since ?? this.now()
    this.retry.set(repo, { failures, at: this.now() + delay, since })
    this.later(delay, () => void this.enqueue(repo, true))
    const long = this.now() - since > 60 * 60_000 ? ' (más de 1 h sin copia)' : ''
    this.setProblem(st, outcome.problem, `${outcome.message}${long}`)
  }

  private setProblem(st: RepoState, problem: BackupProblem, message: string): void {
    st.problem = problem
    st.message = message.slice(0, 500)
  }

  private clearProblem(st: RepoState): void {
    st.problem = undefined
    st.message = undefined
  }

  /** Vuelve a intentar lo bloqueado o rechazado (tras activar, confirmar o «Copiar ahora»). */
  private unblock(st: RepoState): void {
    for (const t of Object.values(st.targets)) {
      t.blockedFingerprint = undefined
      t.rejectedTree = undefined
    }
    if (st.problem && BLOCKING.has(st.problem)) this.clearProblem(st)
  }

  // ---------- Ayudas ----------

  private async remoteOf(repo: string): Promise<RepoRemote | null> {
    const targets = await listTargets(this.deps.git, repo).catch(() => [])
    return resolvePushRemote(this.deps.git, repo, targets[0]?.branch ?? null)
  }

  private async requireGithubRemote(repo: string): Promise<RepoRemote & { nameWithOwner: string }> {
    const remote = await this.remoteOf(repo)
    if (!remote?.nameWithOwner || !isNameWithOwner(remote.nameWithOwner)) throw new Error('Este repo no tiene remoto de GitHub.')
    return remote as RepoRemote & { nameWithOwner: string }
  }

  /** El ayudante de credenciales de `gh` (solo la de verdad y con un remoto https de github.com). */
  private async credentialConfig(url: string): Promise<string[]> {
    const cli = await this.deps.gh.cliPath().catch(() => null)
    return cli && this.deps.gh.isRealCli(cli) ? ghCredentialConfig(cli, url) : []
  }

  /** `remote`: el de ahora (null = ninguno) o undefined si no se miró (solo se mira si hace falta). */
  private async toStatus(repo: string, known: RepoRemote | null | undefined): Promise<BackupRepoStatus> {
    const st = this.state.get(repo)
    const remote = known === undefined && st?.problem === 'no-remote' ? await this.remoteOf(repo).catch(() => undefined) : known
    const enabled = st?.enabled === true
    const targets: BackupTargetStatus[] = Object.entries(st?.targets ?? {}).map(([label, t]) => ({
      label,
      worktree: t.worktree,
      ...(t.lastCopyAt ? { lastCopyAt: t.lastCopyAt } : {}),
      files: t.files,
      excluded: t.excluded,
      flattened: t.flattened
    }))
    const nameWithOwner = remote ? remote.nameWithOwner : (st?.nameWithOwner ?? null)
    const status: BackupRepoStatus = {
      projectPath: repo,
      enabled,
      state: 'off',
      remote: nameWithOwner
        ? {
            nameWithOwner,
            personal: nameWithOwner === st?.nameWithOwner ? (st?.personal ?? null) : null,
            visibility: nameWithOwner === st?.nameWithOwner ? (st?.visibility ?? null) : null
          }
        : null,
      targets,
      canCreateRepo: false
    }
    if (st?.lastCopyAt) status.lastCopyAt = st.lastCopyAt
    if (st?.lastCheckAt) status.lastCheckAt = st.lastCheckAt
    if (remote && !remote.nameWithOwner) {
      status.problem = 'no-remote'
      status.message = `El remoto ${remote.name} no es de GitHub.`
    } else if (remote === null) {
      status.canCreateRepo = (await this.deps.githubLogin().catch(() => null)) !== null
    }
    if (st?.problem && !status.problem && !(st.problem === 'no-remote' && remote?.nameWithOwner)) {
      status.problem = st.problem
      if (st.message) status.message = st.message
    }
    if (!enabled) status.state = 'off'
    else if (this.running === repo) status.state = 'running'
    else if (status.problem) status.state = 'error'
    else if (!st?.lastCheckAt) status.state = 'pending'
    else if (targets.some((t) => t.excluded.length > 0 || t.flattened)) status.state = 'warning'
    else status.state = 'ok'
    return status
  }
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}
