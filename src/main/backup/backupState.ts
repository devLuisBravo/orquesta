// Estado de la copia continua en `<userData>/backup/state.json`: qué repos tienen la copia activada y lo último de
// cada uno (huella, árbol y base de cada rama o worktree, refs propias en GitHub, avisos). Nada de tokens ni de
// contenido de archivos. Se guarda con escritura atómica y un pequeño retardo; lo que no valga al cargar se descarta.

import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { BACKUP_EXCLUDE_REASONS, BACKUP_PROBLEMS, MAX_EXCLUDED_SHOWN, isBackupRef } from '@shared/backup'
import type { BackupExcluded, BackupProblem, BackupVisibility } from '@shared/backup'
import { writeFileAtomic } from '../store/appStore'

export interface TargetState {
  worktree: boolean
  /** Huella, árbol y base de la última copia subida. */
  fingerprint?: string
  tree?: string
  base?: string | null
  lastCopyAt?: string
  files: number
  excluded: BackupExcluded[]
  flattened: boolean
  /** Árbol que GitHub rechazó: no se reintenta hasta que cambie. */
  rejectedTree?: string
  /** Huella que no se pudo subir por un bloqueo (repo público, sin confirmar…): no se rehace hasta que cambie. */
  blockedFingerprint?: string
}

export interface RepoState {
  enabled: boolean
  /** `dueño/repo` de otra cuenta u organización que el usuario confirmó. */
  sharedConfirmed?: string
  nameWithOwner?: string
  repoId?: string
  personal?: boolean
  visibility?: BackupVisibility
  lastCopyAt?: string
  lastCheckAt?: string
  problem?: BackupProblem
  message?: string
  targets: Record<string, TargetState>
  /** Refs de esta máquina que hay en GitHub (para la retención). */
  refs: string[]
}

const ISO = z.string().max(40)
const Sha = z.string().regex(/^[0-9a-f]{40,64}$/)

const TargetSchema = z.object({
  worktree: z.boolean().catch(false),
  fingerprint: z.string().max(80).optional(),
  tree: Sha.optional(),
  base: Sha.nullable().optional(),
  lastCopyAt: ISO.optional(),
  files: z.number().int().min(0).catch(0),
  excluded: z
    .array(z.object({ path: z.string().max(4096), reason: z.enum(BACKUP_EXCLUDE_REASONS) }))
    .max(MAX_EXCLUDED_SHOWN)
    .catch([]),
  flattened: z.boolean().catch(false),
  rejectedTree: Sha.optional(),
  blockedFingerprint: z.string().max(80).optional()
})

const RepoSchema = z.object({
  enabled: z.boolean(),
  sharedConfirmed: z.string().max(200).optional(),
  nameWithOwner: z.string().max(200).optional(),
  repoId: z.string().max(200).optional(),
  personal: z.boolean().optional(),
  visibility: z.enum(['PRIVATE', 'PUBLIC', 'INTERNAL']).optional(),
  lastCopyAt: ISO.optional(),
  lastCheckAt: ISO.optional(),
  problem: z.enum(BACKUP_PROBLEMS).optional(),
  message: z.string().max(500).optional(),
  targets: z.record(z.string().max(300), TargetSchema).catch({}),
  refs: z.array(z.string().max(400)).max(2000).catch([])
})

const FileSchema = z.object({ version: z.literal(1), repos: z.record(z.string().max(4096), z.unknown()) })

export function emptyRepoState(): RepoState {
  return { enabled: false, targets: {}, refs: [] }
}

export class BackupStateStore {
  private repos = new Map<string, RepoState>()
  private timer: NodeJS.Timeout | null = null
  private saving: Promise<void> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly delayMs = 1000
  ) {}

  async load(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch {
      return
    }
    try {
      const parsed = FileSchema.parse(JSON.parse(raw))
      for (const [key, value] of Object.entries(parsed.repos)) {
        const repo = RepoSchema.safeParse(value)
        if (!repo.success) continue
        this.repos.set(key, { ...repo.data, refs: repo.data.refs.filter((r) => isBackupRef(r)) } as RepoState)
      }
    } catch (error) {
      console.warn('[backup] No se pudo leer el estado de la copia; se empieza de cero:', error instanceof Error ? error.message : error)
    }
  }

  get(repo: string): RepoState | undefined {
    return this.repos.get(repo)
  }

  /** El de ese repo (lo crea desactivado si no había). */
  ensure(repo: string): RepoState {
    let state = this.repos.get(repo)
    if (!state) {
      state = emptyRepoState()
      this.repos.set(repo, state)
    }
    return state
  }

  enabledRepos(): string[] {
    return [...this.repos.entries()].filter(([, s]) => s.enabled).map(([repo]) => repo)
  }

  scheduleSave(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.write()
    }, this.delayMs)
    this.timer.unref?.()
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    await this.write()
  }

  private write(): Promise<void> {
    const content = `${JSON.stringify({ version: 1, repos: Object.fromEntries(this.repos) }, null, 2)}\n`
    this.saving = this.saving
      .then(async () => {
        await fs.mkdir(dirname(this.file), { recursive: true })
        await writeFileAtomic(this.file, content)
      })
      .catch((error) => console.error('[backup] No se pudo guardar el estado de la copia:', error))
    return this.saving
  }
}
