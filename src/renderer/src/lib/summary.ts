// Resumen al terminar: la línea «Resumen: …» del agente o, si no la puso, el principio de su último mensaje.
import type { AgentRuntimeState } from '@shared/types'
import { visibleState } from './agentState'

export const SUMMARY_FALLBACK_CHARS = 200

/** Markdown → texto plano de una línea (para el resumen, no para el mensaje completo). */
export function stripMarkdown(text: string): string {
  return (
    text
      // Bloques de código: se quita la valla y se deja el contenido.
      .replace(/^\s*(```|~~~)[^\n]*$/gm, '')
      // Imágenes y enlaces: el texto visible.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // Encabezados, citas, listas y separadores al principio de línea.
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
      .replace(/^\s*(?:[-*_]\s*){3,}$/gm, '')
      // Énfasis y código en línea.
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, '$1$2')
      .replace(/~~(.+?)~~/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1')
      // Tablas: las barras como separadores.
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

/** Recorta a `max` caracteres por un espacio si lo hay cerca, con «…». */
export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const space = cut.lastIndexOf(' ')
  const base = space > max * 0.6 ? cut.slice(0, space) : cut
  return `${base.replace(/[\s.,;:]+$/, '')}…`
}

type SummaryRuntime = Pick<AgentRuntimeState, 'summary' | 'lastMessage'>

/** El resumen que se enseña: `summary` o el principio de `lastMessage` sin markdown; null si no hay nada. */
export function summaryText(runtime: SummaryRuntime): string | null {
  const summary = runtime.summary?.trim()
  if (summary) return stripMarkdown(summary)
  const message = runtime.lastMessage ? stripMarkdown(runtime.lastMessage) : ''
  return message === '' ? null : truncateText(message, SUMMARY_FALLBACK_CHARS)
}

/** Resumen a la vista: solo con el agente terminado (en verde; «esperando» aún no) y algo que decir. */
export function doneSummary(runtime: SummaryRuntime & Pick<AgentRuntimeState, 'status' | 'activity'>): string | null {
  return visibleState(runtime) === 'done' ? summaryText(runtime) : null
}
