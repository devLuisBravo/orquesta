// Dictado local: el anfitrión de esta máquina mantiene un `claude` oculto que solo dicta (modo `tap`, con el micro de
// esta máquina) y entrega la transcripción al visor local, que la teclea en un agente de otra máquina. Nunca llega al
// modelo: un hook `UserPromptSubmit` propio de esa sesión la recoge y bloquea el prompt.
// Solo tipos y constantes (lo importa el preload con sandbox).

/**
 * Fase del dictado:
 * - `idle`: sin sesión todavía (arranca con el primer `tap` o con `prepare`).
 * - `starting`: arrancando el `claude` oculto (con un `tap` pendiente, empieza a grabar en cuanto esté listo).
 * - `ready`: listo; un `tap` empieza a grabar.
 * - `recording`: grabando; un `tap` para y envía, `cancel` descarta.
 * - `transcribing`: parado, esperando la transcripción; acaba en `ready` (con transcripción o con `error`).
 * - `unavailable`: no se puede dictar en esta máquina (`reason`). Un `tap` o `prepare` lo vuelve a intentar.
 */
export const DICTATION_PHASES = ['idle', 'starting', 'ready', 'recording', 'transcribing', 'unavailable'] as const
export type DictationPhase = (typeof DICTATION_PHASES)[number]

/**
 * Por qué no se puede dictar:
 * - `no-claude`: no se encontró `claude` en esta máquina.
 * - `claude-outdated`: `claude` es anterior a `DICTATION_MIN_CLAUDE` (sin `onFailure` en los hooks).
 * - `not-logged-in`: ninguna cuenta de Claude con sesión.
 * - `not-claude-ai`: la sesión no es de una cuenta de claude.ai (clave de API, Bedrock…) o Claude Code dice que el
 *   dictado no está disponible para ella.
 * - `failed`: el `claude` oculto no arranca o se cae una y otra vez.
 * - `stopped`: el anfitrión se está cerrando.
 */
export const DICTATION_UNAVAILABLE_REASONS = [
  'no-claude',
  'claude-outdated',
  'not-logged-in',
  'not-claude-ai',
  'failed',
  'stopped'
] as const
export type DictationUnavailableReason = (typeof DICTATION_UNAVAILABLE_REASONS)[number]

/**
 * Lo último que salió mal al dictar (la fase vuelve a `ready`):
 * - `microphone`: no se pudo grabar (sin micro, sin permiso o se perdió).
 * - `no-audio`: se grabó silencio.
 * - `no-speech`: no se reconoció ninguna palabra.
 * - `connection`: falló la conexión con el servicio de transcripción.
 * - `paused`: Claude Code pausó el dictado tras varios fallos seguidos.
 * - `no-text`: se paró y no llegó ningún texto.
 */
export const DICTATION_ERROR_CODES = ['microphone', 'no-audio', 'no-speech', 'connection', 'paused', 'no-text'] as const
export type DictationErrorCode = (typeof DICTATION_ERROR_CODES)[number]

/** Versión mínima de `claude` para el dictado local (`onFailure` en los hooks: v2.1.295). */
export const DICTATION_MIN_CLAUDE = '2.1.295'

export interface DictationStatus {
  phase: DictationPhase
  /** Solo con `phase: 'unavailable'`. */
  reason: DictationUnavailableReason | null
  /** Lo último que salió mal (null al empezar a grabar otra vez). */
  error: DictationErrorCode | null
  /** Texto para la interfaz (español) de `reason` o de `error`; null si no hay nada que contar. */
  message: string | null
}

/** Una transcripción terminada (evento `dictation:transcript`). `id` crece con cada una. */
export interface DictationTranscript {
  id: number
  text: string
}
