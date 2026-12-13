import { PROVIDER_INFO, PROVIDER_LOGIN_HOSTS, type ProviderId } from '@shared/providers'
import type { SetupTask, SetupTaskInfo } from '@shared/types'

export const SETUP_TASK_LABEL: Record<SetupTask, string> = {
  'install-claude': 'Instalar Claude Code',
  login: 'Iniciar sesión en Claude',
  'install-gh': 'Instalar GitHub CLI',
  'gh-login': 'Iniciar sesión en GitHub'
}

/** Clave de una tarea en el store: `install-claude` va sola; cada inicio de sesión, por cuenta (`login:<id>`). */
export function setupTaskKey(info: Pick<SetupTaskInfo, 'task' | 'accountId'>): string {
  return info.accountId ? `${info.task}:${info.accountId}` : info.task
}

/** Clave del inicio de sesión de una cuenta. */
export function loginTaskKey(accountId: string): string {
  return setupTaskKey({ task: 'login', accountId })
}

/**
 * «Iniciar sesión en Claude · Trabajo» (con el nombre de la cuenta, si lo hay). El inicio de sesión de una cuenta de
 * otro proveedor lleva su nombre: «Iniciar sesión en Grok · Trabajo».
 */
export function setupTaskLabel(
  info: Pick<SetupTaskInfo, 'task'>,
  accountName?: string | null,
  provider?: ProviderId | null
): string {
  const label =
    info.task === 'login' && provider && provider !== 'claude'
      ? `Iniciar sesión en ${PROVIDER_INFO[provider].name}`
      : SETUP_TASK_LABEL[info.task]
  return info.task === 'login' && accountName ? `${label} · ${accountName}` : label
}

export function setupStatusText(info: Pick<SetupTaskInfo, 'status' | 'exitCode'>): string {
  if (info.status === 'running') return 'en curso'
  return info.exitCode === 0 || info.exitCode === null ? 'terminado' : `terminó con código ${info.exitCode}`
}

type SetupTasks = Readonly<Record<string, SetupTaskInfo>>

/**
 * Añade o actualiza una tarea. La respuesta de `run`/`login` puede llegar después del aviso de que ya terminó:
 * no se retrocede de `exited` a `running` en la misma tarea. Devuelve el mismo objeto si no cambia nada.
 */
export function upsertTask(tasks: SetupTasks, info: SetupTaskInfo): SetupTasks {
  const key = setupTaskKey(info)
  const prev = tasks[key]
  if (prev && prev.id === info.id && prev.status === 'exited' && info.status === 'running') return tasks
  if (prev && prev.id === info.id && prev.status === info.status && prev.exitCode === info.exitCode) return tasks
  return { ...tasks, [key]: info }
}

// ── Inicio de sesión en otra máquina: la URL se abre en este navegador ──────────────────────────────

/**
 * Dominios de los que se abre sola la URL del inicio de sesión de una cuenta de otra máquina: los de su proveedor en
 * el contrato (`PROVIDER_LOGIN_HOSTS`). `claude auth login` intenta abrir el navegador de la máquina donde corre (que
 * no es la tuya), así que la abre este visor, solo si es https y de uno de esos dominios (o un subdominio): lo que
 * manda otra máquina nunca abre cualquier cosa aquí.
 */
export function loginHosts(provider: ProviderId): readonly string[] {
  const hosts = PROVIDER_LOGIN_HOSTS[provider]
  // El contrato aún no lista los de Claude (su inicio de sesión es por navegador, no por código): hasta que los
  // tenga, los de siempre.
  return hosts.length === 0 && provider === 'claude' ? CLAUDE_BROWSER_LOGIN_HOSTS : hosts
}
const CLAUDE_BROWSER_LOGIN_HOSTS = ['claude.ai', 'claude.com', 'anthropic.com']
/** Lo que se mira de la salida (el final): la URL sale al principio y la pantalla se repinta entera. */
export const LOGIN_OUTPUT_TAIL = 64 * 1024

// eslint-disable-next-line no-control-regex
const OSC8_LINK = /\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)/g
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
const URL_IN_LINE = /https:\/\/[^\s"'<>`]+/g
const URL_CHARS = /^[^\s"'<>`]+$/

/** ¿Es una URL de inicio de sesión que se puede abrir sola aquí? (https y de un dominio de `loginHosts`). */
export function isLoginUrl(url: string, provider: ProviderId = 'claude'): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
  const host = parsed.hostname.toLowerCase()
  return loginHosts(provider).some((h) => host === h || host.endsWith(`.${h}`))
}

/** Sin la puntuación que suele ir pegada detrás de una URL en un texto. */
function trimUrl(url: string): string {
  return url.replace(/[.,;:!?)\]}]+$/, '')
}

/**
 * La última URL de inicio de sesión de la salida de una terminal (enlaces OSC 8 o texto; si la terminal partió la
 * URL en varias líneas, se vuelve a unir), o null. Solo las que valen para `isLoginUrl`.
 */
export function findLoginUrl(output: string, provider: ProviderId = 'claude'): string | null {
  const found: string[] = []
  for (const match of output.matchAll(OSC8_LINK)) if (match[1]) found.push(match[1])
  const lines = output.replace(ANSI, '').split(/\r\n|\r|\n/)
  for (let i = 0; i < lines.length; i++) {
    for (const match of lines[i].matchAll(URL_IN_LINE)) {
      let url = match[0]
      // Llega hasta el final de la línea: puede seguir en las siguientes (la terminal cortó la URL).
      let next = i + 1
      if (match.index + url.length === lines[i].trimEnd().length) {
        while (next < lines.length && URL_CHARS.test(lines[next].trim()) && !lines[next].includes('://')) {
          url += lines[next].trim()
          next++
        }
      }
      found.push(trimUrl(url))
    }
  }
  for (let i = found.length - 1; i >= 0; i--) if (isLoginUrl(found[i], provider)) return found[i]
  return null
}

/** Quita los inicios de sesión de cuentas que ya no existen (sus terminales ya no tienen proceso). */
export function dropOrphanLogins(tasks: SetupTasks, accountIds: ReadonlySet<string>): SetupTasks {
  const orphans = Object.entries(tasks).filter(([, t]) => t.task === 'login' && t.accountId && !accountIds.has(t.accountId))
  if (orphans.length === 0) return tasks
  const next = { ...tasks }
  for (const [key] of orphans) delete next[key]
  return next
}
