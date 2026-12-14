import { AGENT_COLORS, type AgentColor, type AgentRecord } from '@shared/types'
import type { ResolvedTheme } from './theme'

/**
 * Tono de cada color propio de agente (glifo de Foco, tintes, barras y bordes; nunca un punto redondo). Ocho tonos que
 * se distinguen entre sí y de los de estado (naranja te necesita, rojo error, verde listo) y del azul del acento, en
 * oscuro y en claro, con contraste para líneas finas. Las claves son las guardadas; algunas ya no nombran su tono
 * (`lime` es arena, `coral` plata, `indigo` morado): la etiqueta visible es la de `AGENT_COLOR_LABEL`.
 */
export const AGENT_COLOR_HEX: Record<AgentColor, string> = {
  violet: '#b48aff',
  teal: '#2bd0a8',
  pink: '#ff6fd0',
  yellow: '#f2e04a',
  cyan: '#40e0f0',
  lime: '#d6bf8f',
  coral: '#c4c8d4',
  indigo: '#c14bff'
}

/** Los mismos colores, más oscuros, para que se lean sobre el fondo del tema claro. */
export const AGENT_COLOR_HEX_LIGHT: Record<AgentColor, string> = {
  violet: '#6e56d8',
  teal: '#00a07a',
  pink: '#c2268f',
  yellow: '#7d6f00',
  cyan: '#1a6a8a',
  lime: '#8b6d3f',
  coral: '#5f6675',
  indigo: '#9b2bd9'
}

export function agentPalette(theme: ResolvedTheme): Record<AgentColor, string> {
  return theme === 'light' ? AGENT_COLOR_HEX_LIGHT : AGENT_COLOR_HEX
}

/** Color del agente según el tema activo (variable CSS que fija `connectTheme`). */
export function agentColorVar(color: AgentColor): string {
  return `var(--agent-${color}, ${AGENT_COLOR_HEX[color]})`
}

/** El color del agente con opacidad, para fondos y bordes suaves (sigue al tema). */
export function agentColorMix(color: AgentColor, alpha: number): string {
  const pct = Math.round(Math.max(0, Math.min(1, alpha)) * 100)
  return `color-mix(in srgb, ${agentColorVar(color)} ${pct}%, transparent)`
}

/**
 * Cada color, un canal: el del agente es el relleno (tinte de fondo, `.agent-tint` de `styles.css`) y el contorno es
 * solo del estado. Este es el de te necesita, error y listo (`outline` de su estado): su color al 80 %, en 2 px (1 de
 * borde y 1 por fuera) en tarjetas, paneles y la vista «Agentes». Los demás estados, borde neutro.
 */
export function stateOutlineColor(outline: string): string {
  return `color-mix(in srgb, ${outline} 80%, transparent)`
}

export const AGENT_COLOR_LABEL: Record<AgentColor, string> = {
  violet: 'Lavanda',
  teal: 'Verde azulado',
  pink: 'Rosa',
  yellow: 'Amarillo',
  cyan: 'Cian',
  lime: 'Arena',
  coral: 'Plata',
  indigo: 'Morado'
}

/** Hash FNV-1a de 32 bits: estable entre sesiones y plataformas. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Color propio del agente; los registros sin color reciben uno estable derivado de su id. */
export function agentColor(record: Pick<AgentRecord, 'id' | 'color'>): AgentColor {
  return record.color ?? AGENT_COLORS[hash(record.id) % AGENT_COLORS.length]
}

export function agentColorHex(record: Pick<AgentRecord, 'id' | 'color'>): string {
  return AGENT_COLOR_HEX[agentColor(record)]
}

/** Los colores de `pool` que menos aparecen en `used` (todos, si `used` está vacío). */
function leastUsed(pool: readonly AgentColor[], used: Iterable<AgentColor>): AgentColor[] {
  const counts = new Map<AgentColor, number>(pool.map((c) => [c, 0]))
  for (const color of used) {
    const n = counts.get(color)
    if (n !== undefined) counts.set(color, n + 1)
  }
  const min = Math.min(...pool.map((c) => counts.get(c) ?? 0))
  return pool.filter((c) => (counts.get(c) ?? 0) === min)
}

/**
 * Color de un agente nuevo: aleatorio entre los que no lleva ningún agente vivo (`used`); si están todos en uso,
 * entre los menos usados. De esos, mejor los que tampoco están en `secondary` (p. ej. los agentes cerrados que aún
 * se ven en la lista del proyecto), pero un vivo siempre pesa más que cualquier número de cerrados. `random` es
 * inyectable para los tests.
 */
export function pickNewAgentColor(
  used: Iterable<AgentColor>,
  random: () => number = Math.random,
  secondary: Iterable<AgentColor> = []
): AgentColor {
  const candidates = leastUsed(leastUsed(AGENT_COLORS, used), secondary)
  return candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))]
}

/** `#rrggbb` con opacidad, para fondos y bordes suaves. */
export function withAlpha(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16)
  const a = Math.max(0, Math.min(1, alpha))
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}
