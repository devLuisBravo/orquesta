// Autotítulo de los agentes: el tema de la sesión en 2 o 3 palabras, sin gastar tokens. La fuente es el `ai-title`
// que Claude Code ya escribe en su transcript o, en Grok, el primer prompt del usuario. Funciones puras.

import type { AgentTitleSource } from './types'

/** Como mucho, dos cambios automáticos: el primer título y un refinamiento tras el segundo mensaje. */
export const AUTO_TITLE_MAX_UPDATES = 2
const MIN_WORDS = 2
const MAX_WORDS = 3
/** Longitud máxima de un título (la de `TitleSchema`). */
const TITLE_MAX = 120

const DEFAULT_TITLE = /^agente\s+\d+$/i

/** ¿Es el «Agente N» que pone la app por defecto? */
export function isDefaultAgentTitle(title: string): boolean {
  return DEFAULT_TITLE.test(title.trim())
}

/**
 * Origen del nombre de un registro. Migración: los anteriores al autotítulo son del usuario salvo los que siguen con
 * el «Agente N» por defecto.
 */
export function titleSourceOf(record: { title: string; titleSource?: AgentTitleSource }): AgentTitleSource {
  return record.titleSource ?? (isDefaultAgentTitle(record.title) ? 'auto' : 'user')
}

/** Origen del título de un agente nuevo: automático si lo pidió la app (`autoTitle`) o es «Agente N». */
export function launchTitleSource(request: { title: string; autoTitle?: boolean }): AgentTitleSource {
  return request.autoTitle === true || isDefaultAgentTitle(request.title) ? 'auto' : 'user'
}

/** Minúsculas y sin tildes, para comparar con las listas. */
function fold(word: string): string {
  return word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

// Nunca cuentan: artículos, preposiciones, conjunciones, pronombres, auxiliares y relleno (español e inglés).
const STOP_WORDS = new Set(
  (
    'el la los las lo un una unos unas al del de a en con sin por para desde hasta hacia sobre entre tras segun ' +
    'contra durante mediante ante bajo y e o u ni pero sino que como cuando donde cual cuales quien mas muy ya tambien ' +
    'no si se su sus mi mis tu tus me te le les nos este esta estos estas ese esa esos esas aquel esto eso todo toda ' +
    'todos todas otro otra otros otras cada mismo misma algo algun alguna nuevo nueva nuevos nuevas ' +
    'es son ser esta estan hay ha han he fue era sera puede pueden debe deben hace ' +
    'the a an of in on at to for from by with without into onto over under about as and or nor but so if then than ' +
    'that this these those it its is are was were be been being has have had do does did can could should would ' +
    'will may might must not no yes via per new some any all each my your our their his her we you they i me us them up out'
  ).split(' ')
)

// Verbos de relleno habituales en encargos y títulos: solo cuentan si no queda otra cosa.
const FILLER_VERBS = new Set(
  (
    'anadir anade agregar agrega crear crea hacer haz arreglar arregla corregir corrige revisar revisa mejorar mejora ' +
    'cambiar cambia actualizar actualiza implementar implementa quitar quita eliminar elimina poner pon probar prueba ' +
    'escribir escribe mirar mira buscar busca ver comprobar comprueba usar usa montar monta preparar prepara ' +
    'investigar investiga analizar analiza explicar explica ayudar ayuda ayudame quiero necesito puedes podrias ' +
    'add adding create creating make making fix fixing review reviewing improve improving update updating change ' +
    'changing implement implementing remove removing set setting test testing write writing check checking use using ' +
    'build building investigate investigating explain explaining help debug debugging refactor refactoring ' +
    'please want need get getting'
  ).split(' ')
)

/** Palabras del texto: letras y dígitos (con guiones o puntos internos: «Node.js», «e2e», «end-to-end»). */
function wordsOf(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+(?:[.'’-][\p{L}\p{N}]+)*/gu) ?? []
}

function capitalize(word: string): string {
  return word.charAt(0).toLocaleUpperCase('es') + word.slice(1)
}

/**
 * Título de 2 o 3 palabras con contenido, en su orden y la primera en mayúscula: «Cambios de UI en Foco y Terminales»
 * → «Cambios UI Foco». Se quitan artículos, preposiciones, conjunciones y verbos de relleno; las siglas y los nombres
 * propios se conservan tal cual. Si solo queda una palabra con contenido, se completa con el verbo que haya; si ni
 * así llegan dos, null (no hay tema todavía).
 */
export function compressTitle(text: string): string | null {
  const words = wordsOf(text.slice(0, 2000)).filter((w) => w.length > 1 || /\p{N}/u.test(w))
  const content = words.filter((w) => !STOP_WORDS.has(fold(w)) && !FILLER_VERBS.has(fold(w)))
  let picked = content.slice(0, MAX_WORDS)
  if (picked.length < MIN_WORDS) {
    // Con lo único que hay: contenido y verbos de relleno, en el orden del texto.
    picked = words.filter((w) => !STOP_WORDS.has(fold(w))).slice(0, MIN_WORDS)
  }
  if (picked.length < MIN_WORDS) return null
  const title = [capitalize(picked[0]), ...picked.slice(1)].join(' ')
  return title.length > TITLE_MAX ? title.slice(0, TITLE_MAX).trimEnd() : title
}

/** Lo que hace falta del registro para decidir. */
export interface AutoTitleState {
  title: string
  titleSource?: AgentTitleSource
  autoTitleCount?: number
}

/**
 * Siguiente título automático, o null si no toca: el nombre es del usuario, ya se refinó una vez, el candidato no
 * tiene tema o no cambia nada. `canRefine`: ya hubo un segundo mensaje (el primer título no lo necesita).
 */
export function nextAutoTitle(
  state: AutoTitleState,
  candidate: string,
  canRefine: boolean
): { title: string; autoTitleCount: number } | null {
  if (titleSourceOf(state) !== 'auto') return null
  const count = state.autoTitleCount ?? 0
  if (count >= AUTO_TITLE_MAX_UPDATES || (count >= 1 && !canRefine)) return null
  const title = compressTitle(candidate)
  if (title === null || title === state.title) return null
  return { title, autoTitleCount: count + 1 }
}
