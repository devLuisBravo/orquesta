// Copia continua en GitHub (`docs/plan-copia-continua.md`): tipos, nombres de las refs propias, retención, remotos de
// GitHub y filtros de secretos. Puro: sin Node ni DOM.
//
// Cada copia es un commit suelto (HEAD más lo que no está commiteado y los archivos nuevos no ignorados) que se sube a
// `refs/orquesta/backup/<máquina>/<fecha>/<rama>` del mismo repo privado de GitHub. Nunca toca la rama, el índice, el
// stash ni la carpeta del usuario, y no crea refs locales.

/** Prefijo de todas las refs de las copias. */
export const BACKUP_REF_PREFIX = 'refs/orquesta/backup/'

/** Límites de cada copia. */
export const BACKUP_LIMITS = {
  /** Tamaño máximo de un archivo que se copia. */
  fileBytes: 5 * 1024 * 1024,
  /** Contenido nuevo por copia (lo que no está en la base): se quitan los más grandes hasta que quepa. */
  copyBytes: 50 * 1024 * 1024,
  /** Archivos nuevos (sin seguimiento) por copia: con más, «¿Falta un .gitignore?». */
  newFiles: 2000,
  /** Archivos de texto de hasta este tamaño se miran por dentro en busca de secretos. */
  scanBytes: 1024 * 1024,
  /** Commits sin subir que se revisan; con más, la copia va aplanada. */
  unpushedCommits: 500,
  /** Refs de una máquina en un repo. */
  refsPerMachine: 100
} as const

/** Cada cuánto se mira si algo cambió (con hasta `BACKUP_JITTER_MS` de más o de menos por repo). */
export const BACKUP_INTERVAL_MS = 5 * 60_000
export const BACKUP_JITTER_MS = 30_000
/** Espera tras «Listo» de un agente: junta los avisos seguidos. */
export const BACKUP_DONE_DELAY_MS = 10_000

export const BACKUP_PROBLEMS = [
  /** Sin `gh` o sin sesión de GitHub en esta máquina. */
  'no-github',
  /** El remoto de push no es de github.com (o no hay remoto). */
  'no-remote',
  /** Repo público: nunca se copia. */
  'public',
  /** Repo interno de una empresa (lo ve toda la organización): no se copia. */
  'internal',
  /** No se pudo saber la visibilidad (GitHub no respondió o no existe el repo). */
  'unknown-visibility',
  /** Sin permiso de escritura en el repo. */
  'no-permission',
  /** Repo de otra cuenta u organización: hace falta confirmarlo. */
  'needs-confirm',
  /** GitHub rechazó la copia (push protection, una regla del repo o un archivo demasiado grande). */
  'rejected',
  /** Sin red o sin sesión al subir: se reintenta. */
  'network',
  'auth',
  'error'
] as const
export type BackupProblem = (typeof BACKUP_PROBLEMS)[number]

/** Por qué un archivo no entró en la copia. */
export const BACKUP_EXCLUDE_REASONS = ['secret-name', 'secret-content', 'size', 'budget', 'lfs', 'too-many'] as const
export type BackupExcludeReason = (typeof BACKUP_EXCLUDE_REASONS)[number]

export const BACKUP_EXCLUDE_TEXT: Record<BackupExcludeReason, string> = {
  'secret-name': 'posible secreto',
  'secret-content': 'posible secreto',
  size: 'demasiado grande',
  budget: 'no cabe en la copia',
  lfs: 'Git LFS',
  'too-many': 'demasiados archivos nuevos'
}

export interface BackupExcluded {
  path: string
  reason: BackupExcludeReason
}

/** Lo último de una rama o un worktree del repo en esta máquina. */
export interface BackupTargetStatus {
  /** Rama (o `-detached-<carpeta>` con HEAD suelto). */
  label: string
  /** ¿Es un worktree aparte (no la carpeta del repo)? */
  worktree: boolean
  /** ISO de la última copia subida. */
  lastCopyAt?: string
  /** Archivos sin commit en la última copia. */
  files: number
  /** Lo que se quedó fuera (como mucho `MAX_EXCLUDED_SHOWN`). */
  excluded: BackupExcluded[]
  /** Copia sin historial: algún commit sin subir llevaba un posible secreto. */
  flattened: boolean
}

export const MAX_EXCLUDED_SHOWN = 50

export type BackupVisibility = 'PRIVATE' | 'PUBLIC' | 'INTERNAL'

export interface BackupRemote {
  /** `dueño/repo` de github.com. */
  nameWithOwner: string
  /** De la propia cuenta de `gh` (null si aún no se sabe). */
  personal: boolean | null
  visibility: BackupVisibility | null
}

/** Estado de la copia de un repo en esta máquina. */
export interface BackupRepoStatus {
  projectPath: string
  enabled: boolean
  /**
   * - `off`: desactivada.
   * - `pending`: activada, aún sin ninguna pasada.
   * - `running`: copiando.
   * - `ok`: al día.
   * - `warning`: copiada, con excluidos o sin historial.
   * - `error`: no se puede copiar (`problem`).
   */
  state: 'off' | 'pending' | 'running' | 'ok' | 'warning' | 'error'
  problem?: BackupProblem
  /** Detalle en español (sin tokens). */
  message?: string
  remote: BackupRemote | null
  /** ISO de la última copia subida (de cualquier rama). */
  lastCopyAt?: string
  /** ISO de la última vez que se miró (con o sin cambios). */
  lastCheckAt?: string
  targets: BackupTargetStatus[]
  /** Sin remoto de GitHub y con `gh` con sesión: se puede crear un repo privado. */
  canCreateRepo: boolean
}

/** `backup:set`: activar o desactivar. `confirmShared` confirma un repo de otra cuenta u organización. */
export interface BackupSettingsPatch {
  enabled: boolean
  confirmShared?: boolean
}

/** Una copia en GitHub (de esta máquina o de otra). */
export interface BackupCopy {
  ref: string
  sha: string
  /** Los 12 caracteres de la máquina que la hizo (`machineRefKey`). */
  machineKey: string
  /** ¿La hizo esta máquina? */
  thisMachine: boolean
  branch: string
  /** ISO (UTC). */
  date: string
}

export type BackupDeleteScope = 'this-machine' | 'all'

export interface BackupRestoreResult {
  /** La rama nueva con la copia. La carpeta no se toca. */
  branch: string
}

// ---------- Refs ----------

/** Los 12 primeros caracteres alfanuméricos del `machineId` (no cambia al renombrar la máquina). */
export function machineRefKey(machineId: string): string {
  return machineId
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 12)
    .toLowerCase()
}

const MACHINE_KEY_PATTERN = /^[a-z0-9]{1,12}$/
const STAMP_PATTERN = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/

/** `AAAAMMDDTHHMMSSZ` en UTC. */
export function refStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

export function stampDate(stamp: string): Date | null {
  const m = STAMP_PATTERN.exec(stamp)
  if (!m) return null
  const date = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!))
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * ¿Vale como final de una ref? Las reglas de `git check-ref-format` que importan: sin espacios ni `~^:?*[\`, sin
 * caracteres de control, sin `..` ni `@{`, sin componentes vacíos o que empiecen por `.`, y sin acabar en `.lock`, `/` o
 * `.`.
 */
export function isValidRefTail(tail: string): boolean {
  if (tail.length === 0 || tail.length > 255) return false
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(tail)) return false
  if (tail.includes('..') || tail.includes('@{') || tail === '@') return false
  if (tail.endsWith('/') || tail.endsWith('.')) return false
  return tail.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'))
}

/** Etiqueta de un worktree con HEAD suelto: `-detached-<carpeta>` (ninguna rama puede empezar por `-`). */
export function detachedLabel(folderName: string): string {
  const safe = folderName.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[.-]+/, '').slice(0, 60) || 'worktree'
  return `-detached-${safe}`
}

/** `refs/orquesta/backup/<máquina>/<fecha>/<rama>`; null si la rama no vale como ref. */
export function backupRefName(machineKey: string, date: Date, branch: string): string | null {
  if (!MACHINE_KEY_PATTERN.test(machineKey) || !isValidRefTail(branch)) return null
  return `${BACKUP_REF_PREFIX}${machineKey}/${refStamp(date)}/${branch}`
}

export interface ParsedBackupRef {
  ref: string
  machineKey: string
  stamp: string
  date: Date
  branch: string
}

/** Lo contrario de `backupRefName`; null si no es una ref de copia válida. */
export function parseBackupRef(ref: unknown): ParsedBackupRef | null {
  if (typeof ref !== 'string' || ref.length > 400 || !ref.startsWith(BACKUP_REF_PREFIX)) return null
  const rest = ref.slice(BACKUP_REF_PREFIX.length)
  const [machineKey, stamp, ...branchParts] = rest.split('/')
  const branch = branchParts.join('/')
  if (!machineKey || !stamp || !MACHINE_KEY_PATTERN.test(machineKey) || !isValidRefTail(branch)) return null
  const date = stampDate(stamp)
  if (!date) return null
  return { ref, machineKey, stamp, date, branch }
}

export function isBackupRef(ref: unknown): ref is string {
  return parseBackupRef(ref) !== null
}

/** Rama de «Recuperar»: `recuperado/<máquina>-<rama>-<AAAAMMDD-HHMM>` (la rama con `/` pasa a `-`). */
export function restoreBranchName(parsed: Pick<ParsedBackupRef, 'machineKey' | 'branch' | 'date'>): string {
  const branch = parsed.branch.replace(/^-+/, '').replace(/[/]+/g, '-') || 'copia'
  const d = parsed.date.toISOString()
  const when = `${d.slice(0, 4)}${d.slice(5, 7)}${d.slice(8, 10)}-${d.slice(11, 13)}${d.slice(14, 16)}`
  return `recuperado/${parsed.machineKey}-${branch}-${when}`
}

const DAY_MS = 24 * 60 * 60_000
/** Copias más recientes que se guardan por máquina y rama. */
export const RETAIN_LATEST = 5
/** Además, la última de cada uno de estos días anteriores. */
export const RETAIN_DAYS = 7
/** Las copias de ramas que ya no existen se borran pasados estos días. */
export const RETAIN_GONE_BRANCH_DAYS = 30

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/**
 * Qué refs de una máquina sobran: por rama, las 5 últimas y la última de cada uno de los 7 días anteriores; de una rama
 * que ya no existe (`liveBranches`), todas si la más nueva tiene más de 30 días; y nunca más de 100 en total (fuera las
 * más viejas). Devuelve las que hay que borrar (en el mismo push atómico).
 */
export function retainBackupRefs(
  refs: readonly ParsedBackupRef[],
  now: Date,
  liveBranches?: ReadonlySet<string>
): ParsedBackupRef[] {
  const byBranch = new Map<string, ParsedBackupRef[]>()
  for (const ref of refs) {
    const list = byBranch.get(ref.branch) ?? []
    list.push(ref)
    byBranch.set(ref.branch, list)
  }
  const keep: ParsedBackupRef[] = []
  const drop: ParsedBackupRef[] = []
  const today = dayKey(now)
  const previousDays = new Set(
    Array.from({ length: RETAIN_DAYS }, (_, i) => dayKey(new Date(now.getTime() - (i + 1) * DAY_MS)))
  )
  for (const [branch, list] of byBranch) {
    list.sort((a, b) => b.date.getTime() - a.date.getTime())
    const newest = list[0]!
    if (liveBranches && !liveBranches.has(branch) && now.getTime() - newest.date.getTime() > RETAIN_GONE_BRANCH_DAYS * DAY_MS) {
      drop.push(...list)
      continue
    }
    const seenDays = new Set<string>()
    list.forEach((ref, i) => {
      const day = dayKey(ref.date)
      if (i < RETAIN_LATEST) {
        keep.push(ref)
        seenDays.add(day)
      } else if (day !== today && previousDays.has(day) && !seenDays.has(day)) {
        keep.push(ref)
        seenDays.add(day)
      } else {
        drop.push(ref)
      }
    })
  }
  if (keep.length > BACKUP_LIMITS.refsPerMachine) {
    keep.sort((a, b) => b.date.getTime() - a.date.getTime())
    drop.push(...keep.splice(BACKUP_LIMITS.refsPerMachine))
  }
  return drop
}

// ---------- Remotos de GitHub ----------

/** `dueño/repo` de GitHub. */
export const NAME_WITH_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/

export function isNameWithOwner(value: unknown): value is string {
  if (typeof value !== 'string' || !NAME_WITH_OWNER_PATTERN.test(value)) return false
  const repo = value.split('/')[1]!
  return repo !== '.' && repo !== '..'
}

/**
 * El `dueño/repo` de una URL de github.com (https, ssh o la forma scp `git@github.com:dueño/repo.git`); null con
 * cualquier otro host o forma.
 */
export function parseGithubRemote(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 2048) return null
  const text = url.trim()
  let path: string
  const scp = /^[A-Za-z0-9._-]+@github\.com:(.+)$/i.exec(text)
  if (scp) {
    path = scp[1]!
  } else {
    let parsed: URL
    try {
      parsed = new URL(text)
    } catch {
      return null
    }
    if (!['https:', 'ssh:', 'git+ssh:', 'ssh+git:'].includes(parsed.protocol)) return null
    if (parsed.hostname.toLowerCase() !== 'github.com') return null
    if (parsed.protocol === 'https:' && parsed.port !== '' && parsed.port !== '443') return null
    path = decodeURIComponent(parsed.pathname)
  }
  const clean = path.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '')
  return isNameWithOwner(clean) ? clean : null
}

/** URL https canónica (la que se usa para clonar o listar sin clon). */
export function githubHttpsRemote(nameWithOwner: string): string {
  return `https://github.com/${nameWithOwner}.git`
}

// ---------- Secretos ----------

const SECRET_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.ppk', '.tfvars', '.kdbx', '.asc', '.gpg']
const SECRET_NAMES = new Set([
  '.npmrc',
  '.pypirc',
  '.netrc',
  '_netrc',
  '.git-credentials',
  '.pgpass',
  '.htpasswd',
  '.boto',
  '.s3cfg',
  '.dockercfg',
  'kubeconfig',
  'accesstokens.json',
  'azureprofile.json',
  'application_default_credentials.json'
])
/** Carpetas de credenciales de nubes y herramientas: todo lo de dentro. */
const SECRET_DIRS = new Set(['.aws', '.azure', '.gcloud', '.kube', '.docker', '.ssh', '.gnupg'])
const ENV_SAFE_SUFFIXES = ['.example', '.sample', '.template', '.dist']

/**
 * ¿Parece un archivo de secretos por el nombre o la carpeta? (`.env*` salvo las de ejemplo, claves, credenciales de
 * nubes y de paquetes, `*.local.json`, `secrets.*`, estados de Terraform…). Ruta con `/`, relativa al repo.
 */
export function isSecretFileName(path: string): boolean {
  const parts = path.toLowerCase().split('/')
  const name = parts[parts.length - 1] ?? ''
  if (parts.slice(0, -1).some((dir) => SECRET_DIRS.has(dir))) return true
  if (name.startsWith('.env')) return !ENV_SAFE_SUFFIXES.some((suffix) => name.endsWith(suffix))
  if (SECRET_NAMES.has(name)) return true
  if (SECRET_EXTENSIONS.some((ext) => name.endsWith(ext))) return true
  if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(name)) return true
  if (name.endsWith('.json') && (name.includes('credentials') || name.includes('service-account') || name.includes('serviceaccount'))) {
    return true
  }
  if (name.endsWith('.local.json')) return true
  if (/^secrets?\./.test(name)) return true
  if (/\.tfstate(\.|$)/.test(name)) return true
  return false
}

/** Formas de secretos que se buscan dentro de los archivos de texto (con su nombre, para el aviso). */
export const SECRET_CONTENT_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: 'clave privada', pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/ },
  { name: 'AWS', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'GitHub', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: 'GitHub', pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}/ },
  { name: 'Anthropic', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'OpenAI', pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/ },
  { name: 'Slack', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'Google', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Stripe', pattern: /\b[sr]k_live_[0-9A-Za-z]{16,}/ },
  { name: 'GitLab', pattern: /\bglpat-[0-9A-Za-z_-]{20,}/ },
  // `esquema://usuario:clave@host`, salvo las de plantilla (`${PASS}`, `<clave>`, `%s`…).
  { name: 'URL con contraseña', pattern: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/'"`]{1,100}:(?![$<{%*])[^\s@/'"`]{3,200}@[A-Za-z0-9.-]+/i }
]

/** Nombre del primer secreto que aparece en el texto; null si ninguno. */
export function findSecret(text: string): string | null {
  for (const { name, pattern } of SECRET_CONTENT_PATTERNS) if (pattern.test(text)) return name
  return null
}

/** ¿Parece texto? (sin bytes NUL en los primeros 8000, como git). */
export function looksLikeText(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 8000)
  for (let i = 0; i < end; i++) if (bytes[i] === 0) return false
  return true
}

/** Texto corto del estado para la interfaz (tooltip, índice de ajustes). */
export function backupStatusText(status: BackupRepoStatus | null, now: number): string {
  if (!status || !status.enabled) return 'Copia desactivada'
  if (status.state === 'running') return 'Copiando…'
  if (status.state === 'error') return backupProblemText(status.problem)
  if (!status.lastCopyAt) return status.state === 'pending' ? 'Pendiente' : 'Sin copias aún'
  const ago = agoText(now - new Date(status.lastCopyAt).getTime())
  return status.state === 'warning' ? `Copiado ${ago} · con avisos` : `Copiado ${ago}`
}

export function backupProblemText(problem: BackupProblem | undefined): string {
  switch (problem) {
    case 'no-github':
      return 'Conecta GitHub'
    case 'no-remote':
      return 'Sin remoto de GitHub'
    case 'public':
      return 'Repo público: sin copia'
    case 'internal':
      return 'Repo interno: sin copia'
    case 'unknown-visibility':
      return 'No se pudo comprobar el repo'
    case 'no-permission':
      return 'Sin permiso de escritura'
    case 'needs-confirm':
      return 'Falta confirmar'
    case 'rejected':
      return 'Rechazada por GitHub'
    case 'network':
      return 'Sin conexión con GitHub'
    case 'auth':
      return 'Sin sesión en GitHub'
    default:
      return 'Copia fallida'
  }
}

/** «hace 2 min», «hace 3 h», «hace 2 d». */
export function agoText(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000))
  if (min < 1) return 'hace un momento'
  if (min < 60) return `hace ${min} min`
  const h = Math.round(min / 60)
  if (h < 48) return `hace ${h} h`
  return `hace ${Math.round(h / 24)} d`
}
