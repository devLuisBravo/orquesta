// Lectura de la pantalla del `claude` oculto del dictado (`dictation.ts`). Puro.
//
// Comprobado con `claude` 2.1.346 en Windows: el diálogo de confianza de una carpeta nueva trae marcada la opción
// «No, exit» (con Enter, `claude` sale), los textos se pintan con saltos de cursor (`ESC[1C` por cada espacio) y los
// fallos del dictado salen como una línea en el pie. Los textos de los fallos son los de la documentación
// (https://code.claude.com/docs/en/voice-dictation.md#troubleshooting).

import type { DictationErrorCode } from '@shared/dictation'

/* eslint-disable no-control-regex */
const CURSOR_RIGHT = /\x1b\[(\d*)C/g
const CURSOR_TO = /\x1b\[\d+;\d+H/g
const CSI = /\x1b\[[0-9;?<=>]*[ -/]*[@-~]/g
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const OTHER_ESC = /\x1b[=>()][0-9A-Za-z]?/g
/* eslint-enable no-control-regex */

/** Texto legible de un trozo de salida: los saltos de cursor como espacios o saltos de línea, sin el resto de ANSI. */
export function screenText(chunk: string): string {
  return chunk
    .replace(CURSOR_RIGHT, (_, n: string) => ' '.repeat(Math.min(Number(n || 1), 200)))
    .replace(CURSOR_TO, '\n')
    .replace(OSC, '')
    .replace(CSI, '')
    .replace(OTHER_ESC, '')
}

/** Lo que se recuerda de la pantalla para buscar textos partidos entre trozos. */
export const SCREEN_TAIL_CHARS = 4000

/** Añade un trozo al final recordado. */
export function appendTail(tail: string, chunk: string): string {
  const next = tail + screenText(chunk)
  return next.length > SCREEN_TAIL_CHARS ? next.slice(-SCREEN_TAIL_CHARS) : next
}

/** ¿Está el diálogo de confianza de la carpeta en pantalla? */
export function isTrustDialog(text: string): boolean {
  return /trust this folder|one you trust|Do you trust the files/i.test(text)
}

/** Opción marcada del diálogo de confianza (la última `❯` delante de «Yes…» o «No…»), o null. */
export function trustSelection(text: string): 'yes' | 'no' | null {
  let last: 'yes' | 'no' | null = null
  for (const m of text.matchAll(/❯\s*(?:\d+\.\s*)?(Yes|No)\b/g)) last = m[1] === 'Yes' ? 'yes' : 'no'
  return last
}

/** ¿Salió `claude` porque no se confió en la carpeta? */
export function isTrustRefused(text: string): boolean {
  return /didn't start because this folder isn't trusted/i.test(text)
}

/** ¿Pintó ya la cabecera de la sesión (`Claude Code vX.Y.Z`)? */
export function hasBanner(text: string): boolean {
  return /Claude Code v\d/.test(text)
}

/** ¿Dice Claude Code que el dictado no está disponible con esta sesión (sin claude.ai, otro proveedor o política)? */
export function isVoiceUnavailable(text: string): boolean {
  return /needs a Claude subscription|Voice mode needs a Claude\.ai account|isn't available with|Voice mode is disabled by your organization/i.test(
    text
  )
}

/** ¿Se paró sola la grabación (`dictation stopped…`, con lo reconocido en el cuadro sin enviar)? */
export function isDictationStopped(text: string): boolean {
  return /dictation stopped/i.test(text)
}

const ERRORS: readonly [RegExp, DictationErrorCode][] = [
  [/failing repeatedly and has been paused/i, 'paused'],
  [/Couldn't start recording|Microphone access is denied|needs a microphone|working audio recorder|needs SoX|lost the microphone|microphone stopped/i, 'microphone'],
  [/No audio detected/i, 'no-audio'],
  [/No speech detected/i, 'no-speech'],
  [/Voice connection failed|speech service|Voice stream error|WebSocket error|lost the connection/i, 'connection']
]

/** Fallo del dictado en pantalla, si hay alguno. */
export function dictationError(text: string): DictationErrorCode | null {
  for (const [re, code] of ERRORS) if (re.test(text)) return code
  return null
}
