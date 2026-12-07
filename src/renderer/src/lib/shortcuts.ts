/**
 * Atajos de teclado de la app. En Windows y Linux van con Ctrl+Mayús (Ctrl+W y Ctrl+N son de la terminal,
 * Claude los usa); en macOS, con Cmd. Ctrl+1…9 y Ctrl+, van sin Mayús. Lógica pura: evento → acción.
 */

export type ShortcutAction =
  | { type: 'new-agent' }
  /** Agente vivo número `index` (0–8) del proyecto, en el orden de las tarjetas. */
  | { type: 'agent-n'; index: number }
  | { type: 'project-settings' }
  | { type: 'close-agent' }
  | { type: 'open-beside' }
  /** Salta al siguiente agente pendiente: te necesita, error, terminado sin ver (y vuelta a empezar). */
  | { type: 'next-pending' }
  /** Alterna el centro entre las terminales y la vista «Agentes». */
  | { type: 'toggle-center' }

export interface KeyLike {
  key: string
  code: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}

function letter(event: KeyLike, char: string): boolean {
  return event.key.toLowerCase() === char || event.code === `Key${char.toUpperCase()}`
}

function digit(event: KeyLike): number | null {
  const match = /^Digit([1-9])$/.exec(event.code) ?? /^([1-9])$/.exec(event.key)
  return match ? Number(match[1]) : null
}

export interface TargetLike {
  tagName?: string
  isContentEditable?: boolean
  classList?: { contains(name: string): boolean }
}

/**
 * El foco está en un campo de texto de la interfaz (no en una terminal: xterm escribe en su propio
 * `textarea.xterm-helper-textarea`).
 */
export function isTextField(target: TargetLike | null | undefined): boolean {
  if (!target) return false
  if (target.classList?.contains('xterm-helper-textarea')) return false
  const tag = target.tagName?.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true
}

/**
 * Mientras se escribe en un campo solo valen Ctrl+, y el cambio de vista (Ctrl+Mayús+A no escribe nada);
 * el resto de teclas son del campo.
 */
export function allowedWhileTyping(action: ShortcutAction): boolean {
  return action.type === 'project-settings' || action.type === 'toggle-center'
}

/** Acción de un `keydown`; null si no es un atajo de la app. */
export function matchShortcut(event: KeyLike, mac: boolean): ShortcutAction | null {
  if (event.altKey) return null
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (!mod) return null

  if (!event.shiftKey) {
    const n = digit(event)
    if (n !== null) return { type: 'agent-n', index: n - 1 }
    if (event.key === ',' || event.code === 'Comma') return { type: 'project-settings' }
  }

  // Cambio de vista: Ctrl+Mayús+A, y en macOS Cmd+Mayús+A (Cmd+A es «seleccionar todo»).
  if (event.shiftKey && letter(event, 'a')) return { type: 'toggle-center' }

  // En macOS, Cmd+N/W/D/J (con o sin Mayús); en el resto, siempre con Mayús (Ctrl+J es salto de línea en
  // el prompt de Claude Code).
  if (!mac && !event.shiftKey) return null
  if (letter(event, 'n')) return { type: 'new-agent' }
  if (letter(event, 'w')) return { type: 'close-agent' }
  if (letter(event, 'd')) return { type: 'open-beside' }
  if (letter(event, 'j')) return { type: 'next-pending' }
  return null
}

export interface ShortcutHelp {
  keys: string
  label: string
}

/** Lista para mostrar en Ajustes de la app → Atajos. */
export function shortcutList(mac: boolean): ShortcutHelp[] {
  const mod = mac ? '⌘' : 'Ctrl+Mayús+'
  const plain = mac ? '⌘' : 'Ctrl+'
  return [
    { keys: `${mod}N`, label: 'Nuevo agente en el repositorio' },
    { keys: `${plain}1…9`, label: 'Ir al agente vivo N del repositorio' },
    { keys: `${plain},`, label: 'Ajustes del proyecto' },
    { keys: `${mod}W`, label: 'Cerrar el agente del panel con foco' },
    { keys: `${mod}D`, label: 'Abrir al lado el agente con foco' },
    { keys: nextPendingKeys(mac), label: 'Siguiente agente que te necesita (o terminado sin ver)' },
    { keys: toggleCenterKeys(mac), label: 'Alternar entre Terminales y Agentes' }
  ]
}

/** Tecla del cambio de vista Terminales | Agentes, para mostrarla en la interfaz. */
export function toggleCenterKeys(mac: boolean): string {
  return mac ? '⌘⇧A' : 'Ctrl+Mayús+A'
}

/** Tecla del atajo «siguiente que me necesita», para mostrarla en la interfaz. */
export function nextPendingKeys(mac: boolean): string {
  return mac ? '⌘J' : 'Ctrl+Mayús+J'
}

/** macOS según el navegador (sin datos de main, p. ej. en una terminal). */
export function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
}
