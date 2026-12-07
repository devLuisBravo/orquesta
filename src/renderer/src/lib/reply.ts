// Responder a un agente sin abrir su terminal: el texto se teclea en su PTY (el mismo `agents.write` que usa
// la terminal) y, tras una pausa corta, Enter. Lógica pura: qué se escribe.

/**
 * Pausa entre el texto y el Enter. Si llegan juntos, Claude Code puede tomar el bloque por un pegado y
 * el Enter como un salto de línea en vez de enviar.
 */
export const REPLY_ENTER_DELAY_MS = 250

/** Enter: envía el prompt. */
export const REPLY_SUBMIT = '\r'

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'

/**
 * Texto listo para enviar: saltos de línea normalizados a `\n`, sin caracteres de control (salvo `\n` y
 * tabulador) y sin espacios en los extremos. null si queda vacío.
 */
export function replyText(text: string): string | null {
  const clean = text
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .trim()
  return clean === '' ? null : clean
}

/**
 * Lo que se escribe en el PTY antes del Enter. Una línea va tal cual, como si se tecleara; con saltos de
 * línea o tabuladores, como un pegado (bracketed paste, que Claude Code activa): así un salto no envía a
 * medias ni un tabulador autocompleta. null si no hay nada que enviar.
 */
export function replyInput(text: string): string | null {
  const clean = replyText(text)
  if (clean === null) return null
  return /[\n\t]/.test(clean) ? `${PASTE_START}${clean}${PASTE_END}` : clean
}
