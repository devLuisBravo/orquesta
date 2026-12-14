// Cielo de fondo de Foco: una composición grande y determinista (sin mosaico que se repita) con estrellas de varias
// magnitudes y unas pocas figuras de 4 a 7 estrellas, como en una carta celeste. Mismo lenguaje que los glifos de los
// agentes: puntos y líneas finas con los extremos redondeados. Lógica pura: se genera una vez y se pinta en un SVG.

/** Generador pseudoaleatorio con semilla (mulberry32): el mismo cielo en cada arranque y en cada máquina. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Temperatura de una estrella: fría (azulada), neutra o cálida. */
export type StarTone = 'cool' | 'neutral' | 'warm'

export interface SkyStar {
  x: number
  y: number
  r: number
  /** 0–1: brillo relativo (la opacidad final la pone el tema). */
  a: number
  tone: StarTone
  /** Principal: lleva un halo fino. */
  halo: boolean
}

export interface SkySegment {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface SkyFigure {
  stars: SkyStar[]
  /** Tramos entre estrellas, recortados para no tocar los puntos (como en una carta celeste). */
  segments: SkySegment[]
}

export interface Sky {
  width: number
  height: number
  field: SkyStar[]
  figures: SkyFigure[]
}

const TONES: StarTone[] = ['cool', 'neutral', 'neutral', 'warm']

/** Hueco entre el final de una línea y su estrella. */
const GAP = 5

/** Una figura: un trazo de 4–7 estrellas con giros suaves (sin cruces) y, a veces, una rama corta. */
function figure(rand: () => number, cx: number, cy: number): SkyFigure {
  const count = 4 + Math.floor(rand() * 4)
  const stars: SkyStar[] = []
  let x = cx
  let y = cy
  let angle = rand() * Math.PI * 2
  const order: number[] = []
  for (let i = 0; i < count; i++) {
    const main = i === 0 || rand() < 0.3
    stars.push({
      x,
      y,
      r: main ? 1.7 + rand() * 0.6 : 1.1 + rand() * 0.4,
      a: main ? 0.9 : 0.6 + rand() * 0.25,
      tone: TONES[Math.floor(rand() * TONES.length)],
      halo: main
    })
    order.push(i)
    angle += (rand() - 0.5) * 1.6
    const step = 55 + rand() * 75
    x += Math.cos(angle) * step
    y += Math.sin(angle) * step
  }
  const pairs: [number, number][] = order.slice(1).map((i) => [i - 1, i])
  // Una rama corta desde una estrella del medio.
  if (count >= 5 && rand() < 0.5) {
    const from = 1 + Math.floor(rand() * (count - 2))
    const b = Math.atan2(stars[from + 1].y - stars[from].y, stars[from + 1].x - stars[from].x) + (rand() < 0.5 ? 1.3 : -1.3)
    const step = 45 + rand() * 40
    stars.push({
      x: stars[from].x + Math.cos(b) * step,
      y: stars[from].y + Math.sin(b) * step,
      r: 1.1 + rand() * 0.3,
      a: 0.65,
      tone: 'neutral',
      halo: false
    })
    pairs.push([from, stars.length - 1])
  }
  const segments = pairs.map(([i, j]) => {
    const p = stars[i]
    const q = stars[j]
    const len = Math.hypot(q.x - p.x, q.y - p.y) || 1
    const ux = (q.x - p.x) / len
    const uy = (q.y - p.y) / len
    return { x1: p.x + ux * GAP, y1: p.y + uy * GAP, x2: q.x - ux * GAP, y2: q.y - uy * GAP }
  })
  return { stars, segments }
}

/**
 * El cielo: `width`×`height` (se pinta con `slice`, así que cubre cualquier ventana sin repetirse), un campo de
 * estrellas tenues con varias magnitudes y `figures` figuras repartidas por una rejilla con jitter para que no se
 * amontonen.
 */
export function makeSky(seed = 1407, width = 2400, height = 1500, fieldCount = 340, figures = 7): Sky {
  const rand = rng(seed)
  const field: SkyStar[] = []
  for (let i = 0; i < fieldCount; i++) {
    const m = rand()
    // Muchas tenues y pocas brillantes (magnitudes).
    const r = m < 0.75 ? 0.45 + rand() * 0.35 : m < 0.95 ? 0.8 + rand() * 0.4 : 1.2 + rand() * 0.4
    field.push({
      x: rand() * width,
      y: rand() * height,
      r,
      a: m < 0.75 ? 0.25 + rand() * 0.3 : m < 0.95 ? 0.5 + rand() * 0.25 : 0.8,
      tone: TONES[Math.floor(rand() * TONES.length)],
      halo: m >= 0.985
    })
  }
  const cols = 4
  const rows = 2
  const cells: [number, number][] = []
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) cells.push([c, r])
  // Las figuras van en celdas al azar (sin repetir), con margen para que la figura quepa.
  const shuffled = cells.sort(() => rand() - 0.5).slice(0, figures)
  const figs = shuffled.map(([c, r]) =>
    figure(rand, ((c + 0.25 + rand() * 0.5) * width) / cols, ((r + 0.25 + rand() * 0.5) * height) / rows)
  )
  return { width, height, field, figures: figs }
}
