// GitHub con la CLI oficial (`gh`) de cada máquina: estado de la sesión y datos del inicio de sesión por navegador.
// Sin Node ni DOM. Orquesta nunca lee, copia ni guarda credenciales: aquí solo hay datos públicos de la cuenta
// (el login), nunca tokens ni sus permisos (scopes).

/** El único host que ofrece Orquesta. */
export const GITHUB_HOST = 'github.com'
export type GithubHost = typeof GITHUB_HOST

/** Página del inicio de sesión por dispositivo (donde se escribe el código de un solo uso). */
export const GITHUB_DEVICE_URL = 'https://github.com/login/device'
/** Página de la CLI, para instalarla a mano donde no hay winget. */
export const GITHUB_CLI_URL = 'https://cli.github.com/'

/**
 * Por qué no hay una sesión que funcione (o no se pudo comprobar):
 * - `not-installed`: no se encontró `gh` en esta máquina.
 * - `not-logged-in`: `gh` no tiene ninguna cuenta de github.com.
 * - `session-invalid`: hay cuenta (`login`), pero GitHub rechaza su sesión (caducada o revocada): hay que volver a
 *   iniciarla.
 * - `unverified`: hay cuenta (`login`), pero no se pudo comprobar con GitHub (sin red, GitHub no responde): se da por
 *   buena (`loggedIn: true`) y la interfaz lo avisa.
 * - `error`: `gh` falló o dio algo que no se entiende (`message`).
 */
export const GITHUB_PROBLEMS = ['not-installed', 'not-logged-in', 'session-invalid', 'unverified', 'error'] as const
export type GithubProblem = (typeof GITHUB_PROBLEMS)[number]

/**
 * De dónde saca `gh` la sesión: el almacén de credenciales del sistema, su archivo de configuración (texto plano) o
 * una variable de entorno (`GH_TOKEN`/`GITHUB_TOKEN`; entonces `gh auth login` no se puede usar).
 */
export const GITHUB_SESSION_SOURCES = ['keyring', 'file', 'env'] as const
export type GithubSessionSource = (typeof GITHUB_SESSION_SOURCES)[number]

/** Estado de GitHub en una máquina («Conectado como @login»). */
export interface GithubStatus {
  /** ¿Está la CLI `gh`? */
  installed: boolean
  /** Versión de `gh` (p. ej. `2.106.1`), si se pudo leer. */
  version?: string
  /** ¿Hay una sesión que se pueda usar? true también con `problem: 'unverified'`. */
  loggedIn: boolean
  /** Cuenta activa de github.com (también con la sesión rechazada, para decir cuál). */
  login?: string
  host: GithubHost
  /** De dónde sale la sesión, si se sabe. */
  source?: GithubSessionSource
  problem?: GithubProblem
  /** Detalle para la interfaz, en español. */
  message?: string
}

/** Lo que da `gh auth login --web` para iniciar sesión desde el navegador (cada campo, en cuanto aparece). */
export interface GithubDeviceLogin {
  /** Código de un solo uso (`ABCD-1234`). */
  code: string | null
  /** Página donde se escribe (solo https de github.com). */
  url: string | null
}

/**
 * Logins de GitHub: letras, números y guiones (`_` en las cuentas gestionadas de empresa). Algo más permisivo que
 * GitHub (hay cuentas antiguas que acaban en guion).
 */
export const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
export const GITHUB_LOGIN_MAX = 100

/** Código de un solo uso del inicio de sesión por dispositivo. */
export const GITHUB_DEVICE_CODE_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/

export function isGithubLogin(value: unknown): value is string {
  return typeof value === 'string' && value.length <= GITHUB_LOGIN_MAX && GITHUB_LOGIN_PATTERN.test(value)
}

/**
 * La URL normalizada si es https de github.com (sin usuario, contraseña ni puerto); si no, null. Es lo único que se
 * abre en el navegador desde el inicio de sesión.
 */
export function githubHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.hostname !== GITHUB_HOST) return null
  if (url.username !== '' || url.password !== '' || url.port !== '') return null
  return url.href
}
