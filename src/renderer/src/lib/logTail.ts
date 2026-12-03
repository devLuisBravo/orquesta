// Últimas líneas de la salida de un proceso, limpias, para el mini-log de la tarjeta de un servidor.

/** Misma expresión que `stripAnsi` de main: CSI, OSC y escapes de un carácter. */
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\x00-\x08\x0b-\x1f\x7f]/g

export const LOG_TAIL_LINES = 6
/** Tope de la línea a medias (una barra de progreso sin salto de línea no crece sin límite). */
const MAX_PARTIAL = 4000

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '')
}

export interface LogTail {
  /** Líneas completas ya limpias, como mucho `max`. */
  lines: string[]
  /** Lo que va tras el último salto de línea, sin limpiar (puede cortar un código ANSI a medias). */
  partial: string
}

export const EMPTY_TAIL: LogTail = { lines: [], partial: '' }

/** Limpia una línea: sin ANSI; con `\r`, se queda lo último que se pintó; sin controles ni espacios al final. */
export function cleanLine(raw: string): string {
  const noAnsi = stripAnsi(raw).replace(/\r+$/, '')
  const lastReturn = noAnsi.lastIndexOf('\r')
  const visible = lastReturn === -1 ? noAnsi : noAnsi.slice(lastReturn + 1)
  return visible.replace(/\t/g, '  ').replace(CONTROL_RE, '').trimEnd()
}

/**
 * ConPTY (Windows) a veces cambia de línea moviendo el cursor (`ESC[fila;colH`, `ESC[nE`) en vez de
 * con `\n`. Sin esto, al quitar los códigos ANSI se juntarían dos líneas en una.
 */
// eslint-disable-next-line no-control-regex
const CURSOR_LINE_RE =/\x1b\[\d*(?:;\d*)?[Hf]|\x1b\[\d*E/g

/** Añade un trozo de salida. Las líneas vacías se descartan. */
export function appendLog(tail: LogTail, chunk: string, max = LOG_TAIL_LINES): LogTail {
  const pieces = (tail.partial + chunk).replace(CURSOR_LINE_RE, '\n').split('\n')
  let partial = pieces.pop() ?? ''
  if (partial.length > MAX_PARTIAL) partial = partial.slice(-MAX_PARTIAL)
  if (pieces.length === 0) return { lines: tail.lines, partial }
  const fresh = pieces.map(cleanLine).filter((line) => line !== '')
  const lines = fresh.length === 0 ? tail.lines : [...tail.lines, ...fresh].slice(-max)
  return { lines, partial }
}

/** Lo que se ve: las líneas completas y la que va a medias (si tiene texto), las últimas `max`. */
export function visibleLines(tail: LogTail, max = LOG_TAIL_LINES): string[] {
  const current = cleanLine(tail.partial)
  return (current === '' ? tail.lines : [...tail.lines, current]).slice(-max)
}
