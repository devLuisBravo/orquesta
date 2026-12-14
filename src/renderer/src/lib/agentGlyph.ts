// Glifo de un agente: una constelación de 4 o 5 puntos de una rejilla 3×3, unidos en el orden que sale de su id (el
// UUID del registro: renombrarlo no lo cambia). Determinista (el mismo id, el mismo glifo en cualquier máquina) y
// distinto para ids distintos casi siempre.

/** Hash FNV-1a de 32 bits. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (const ch of text) {
    h ^= ch.charCodeAt(0)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

export interface AgentGlyph {
  /** Celdas de la rejilla 3×3 (0–8), en el orden del trazo; el primero es el punto grande. */
  points: number[]
  /** `d` del trazo en un lienzo de 24×24. */
  path: string
  /** Centros de los puntos en ese lienzo. */
  dots: { x: number; y: number }[]
}

/** Centro de una celda en el lienzo de 24×24. */
function cell(p: number): { x: number; y: number } {
  return { x: 4 + (p % 3) * 8, y: 4 + Math.floor(p / 3) * 8 }
}

export function agentGlyph(id: string): AgentGlyph {
  let k = hash(id)
  const next = (): number => (k = (Math.imul(k, 1103515245) + 12345) >>> 0)
  const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8]
  const count = 4 + (hash(`${id}#`) % 2)
  const points: number[] = []
  for (let i = 0; i < count; i++) points.push(pool.splice(next() % pool.length, 1)[0])
  const dots = points.map(cell)
  return { points, dots, path: `M${dots.map((d) => `${d.x} ${d.y}`).join(' L')}` }
}
