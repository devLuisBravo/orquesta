// GitHub en la interfaz (bienvenida y Ajustes → General): qué se enseña de la `gh` de una máquina según su estado y sus
// tareas (instalar, iniciar sesión). Nunca hay tokens: solo la cuenta. Sin React ni store. Funciones puras.
import { GITHUB_DEVICE_URL, type GithubDeviceEvent, type GithubStatus } from '@shared/github'
import type { SetupTaskInfo } from '@shared/types'

/**
 * Lo que responde un anfitrión a un canal que no conoce (`UNKNOWN_CHANNEL_MESSAGE` de `main/host/dispatch.ts`): una
 * máquina con una versión de Orquesta sin GitHub.
 */
const UNKNOWN_CHANNEL_ERROR = 'Canal desconocido'

/** ¿El error dice que esa máquina no tiene los canales de GitHub (otra versión de Orquesta)? */
export function isOutdatedError(message: string): boolean {
  return message.startsWith(UNKNOWN_CHANNEL_ERROR)
}

export const GITHUB_OUTDATED_TEXT = 'Actualiza Orquesta en esa máquina'

/** Tamaño con el que nacen las terminales de GitHub (la vista la ajusta al montarse). */
export const GITHUB_TASK_SIZE = { cols: 100, rows: 16 } as const

export type GithubTone = 'ok' | 'warn' | 'error' | 'muted' | 'pending'

/** El botón que toca: conectar (instala si falta y luego inicia sesión), volver a iniciar sesión o reintentar. */
export type GithubButton = 'connect' | 'relogin' | 'retry'

export const GITHUB_BUTTON_LABEL: Readonly<Record<GithubButton, string>> = {
  connect: 'Conectar GitHub',
  relogin: 'Volver a iniciar sesión',
  retry: 'Reintentar'
}

/** Aviso discreto junto al estado: una etiqueta corta y su explicación (tooltip). */
export interface GithubNote {
  label: string
  tip: string
}

export const UNVERIFIED_NOTE: GithubNote = {
  label: 'sin comprobar',
  tip: 'No se pudo comprobar la sesión con GitHub (¿sin red?). Se da por buena hasta la próxima comprobación.'
}

export const ENV_NOTE: GithubNote = {
  label: 'por variable de entorno',
  tip: 'GitHub CLI usa el token de GH_TOKEN o GITHUB_TOKEN de esa máquina. Mientras esté definida, la sesión se cambia allí, no desde Orquesta.'
}

export interface GithubView {
  /** El estado, en una línea. */
  text: string
  tone: GithubTone
  note: GithubNote | null
  /** El botón que se ofrece (null: ninguno). */
  button: GithubButton | null
  /** Hay una tarea en marcha (o lanzándose): el botón se ve deshabilitado con este texto. */
  busy: string | null
  /** Hay una sesión que se puede usar. */
  connected: boolean
}

export interface GithubViewInput {
  status: GithubStatus | null
  /** Por qué falló la última consulta (null si no falló). */
  loadError: string | null
  /** Una máquina remota sin conexión: no se le pregunta. */
  offline: boolean
  installing: boolean
  loggingIn: boolean
}

const view = (text: string, tone: GithubTone, extra: Partial<GithubView> = {}): GithubView => ({
  text,
  tone,
  note: null,
  button: null,
  busy: null,
  connected: false,
  ...extra
})

/**
 * El estado de GitHub en una máquina y qué ofrecer. Sin sesión, «Conectar GitHub» (instala `gh` si falta y luego
 * inicia sesión); con la sesión rechazada, «Volver a iniciar sesión»; si no se pudo comprobar, «Reintentar». Con la
 * sesión de una variable de entorno no se ofrece iniciar sesión (`gh auth login` no la cambiaría). Cerrar sesión no
 * se ofrece nunca.
 */
export function githubView(input: GithubViewInput): GithubView {
  if (input.offline) return view('Sin conexión', 'muted')
  if (input.loadError !== null) {
    if (isOutdatedError(input.loadError)) return view(GITHUB_OUTDATED_TEXT, 'warn')
    return view(input.loadError, 'error', { button: 'retry' })
  }
  if (input.installing) return view('Instalando GitHub CLI…', 'pending', { busy: 'Instalando…' })
  if (input.loggingIn) return view('Iniciando sesión en GitHub…', 'pending', { busy: 'Conectando…' })
  const status = input.status
  if (status === null) return view('Comprobando…', 'pending')
  const env = status.source === 'env'
  if (status.loggedIn) {
    const note = status.problem === 'unverified' ? UNVERIFIED_NOTE : env ? ENV_NOTE : null
    return view(status.login ? `Conectado como @${status.login}` : 'Conectado', 'ok', { note, connected: true })
  }
  switch (status.problem) {
    case 'session-invalid':
      return env
        ? view('Sesión caducada', 'warn', { note: ENV_NOTE })
        : view('Sesión caducada', 'warn', { button: 'relogin' })
    case 'error':
      return view(status.message || 'No se pudo comprobar GitHub.', 'error', { button: 'retry' })
    default:
      return view('Sin conectar', 'muted', { button: 'connect' })
  }
}

/** ¿Se enseña la terminal de una tarea? Mientras corre y, si terminó mal, para leer qué pasó. */
export function showTaskTerminal(task: SetupTaskInfo | null): boolean {
  if (task === null) return false
  return task.status === 'running' || (task.exitCode !== null && task.exitCode !== 0)
}

/** ¿La tarea terminó mal? */
export function taskFailed(task: SetupTaskInfo | null): boolean {
  return task !== null && task.status === 'exited' && task.exitCode !== null && task.exitCode !== 0
}

/** El código y la página del inicio de sesión que está en marcha ahora (los de otro anterior, no). */
export function activeDevice(
  device: GithubDeviceEvent | null,
  login: SetupTaskInfo | null
): { taskId: string; code: string; url: string } | null {
  if (!device?.code || !login || login.status !== 'running' || device.taskId !== login.id) return null
  return { taskId: device.taskId, code: device.code, url: device.url ?? GITHUB_DEVICE_URL }
}
