import { describe, expect, it } from 'vitest'
import { AGENT_COLORS } from '@shared/types'
import {
  AGENT_COLOR_HEX,
  AGENT_COLOR_HEX_LIGHT,
  agentColor,
  agentPalette,
  pickNewAgentColor,
  stateOutlineColor,
  withAlpha
} from './agentColors'

/** Colores de estado y acento (styles.css y Foco), oscuro y claro. */
const STATUS_HEX = ['#7aa2f7', '#ff9e3b', '#9ece6a', '#f7768e', '#ffa01f', '#ff5a4f', '#3ccf63', '#74adff']
const STATUS_HEX_LIGHT = ['#2f63d8', '#d35a00', '#2f7d18', '#c8243f', '#bf5200', '#cc1f2f', '#1d7a36', '#0062d1']

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function distance(a: string, b: string): number {
  const [r1, g1, b1] = rgb(a)
  const [r2, g2, b2] = rgb(b)
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2)
}

describe('paleta de agentes', () => {
  it('un tono distinto para cada color', () => {
    const tones = AGENT_COLORS.map((c) => AGENT_COLOR_HEX[c])
    expect(new Set(tones).size).toBe(AGENT_COLORS.length)
    for (const tone of tones) expect(tone).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('se distingue de los colores de estado', () => {
    for (const color of AGENT_COLORS) {
      for (const status of STATUS_HEX) {
        expect(distance(AGENT_COLOR_HEX[color], status), `${color} vs ${status}`).toBeGreaterThan(60)
      }
    }
  })

  it('en claro, también se distinguen entre sí y de los estados', () => {
    for (const a of AGENT_COLORS) {
      for (const status of STATUS_HEX_LIGHT) {
        expect(distance(AGENT_COLOR_HEX_LIGHT[a], status), `${a} vs ${status}`).toBeGreaterThan(55)
      }
      for (const b of AGENT_COLORS) {
        if (a !== b) expect(distance(AGENT_COLOR_HEX_LIGHT[a], AGENT_COLOR_HEX_LIGHT[b]), `${a} vs ${b}`).toBeGreaterThan(55)
      }
    }
  })

  it('los tonos se distinguen entre sí', () => {
    for (const a of AGENT_COLORS) {
      for (const b of AGENT_COLORS) {
        if (a !== b) {
          expect(distance(AGENT_COLOR_HEX[a], AGENT_COLOR_HEX[b]), `${a} vs ${b}`).toBeGreaterThan(60)
        }
      }
    }
  })
})

describe('agentColor', () => {
  it('usa el color guardado', () => {
    expect(agentColor({ id: 'x', color: 'coral' })).toBe('coral')
  })

  it('sin color, deriva uno estable del id', () => {
    const id = '3f2b8c1e-0000-4000-8000-000000000000'
    const color = agentColor({ id })
    expect(AGENT_COLORS).toContain(color)
    expect(agentColor({ id })).toBe(color)
  })

  it('reparte ids distintos entre varios colores', () => {
    const colors = new Set(Array.from({ length: 64 }, (_, i) => agentColor({ id: `agent-${i}` })))
    expect(colors.size).toBeGreaterThan(4)
  })
})

describe('pickNewAgentColor', () => {
  const free = AGENT_COLORS.filter((c) => c !== 'violet' && c !== 'pink')

  it('elige solo entre los libres', () => {
    expect(pickNewAgentColor(['violet', 'pink'], () => 0)).toBe(free[0])
    expect(pickNewAgentColor(['violet', 'pink'], () => 0.999)).toBe(free[free.length - 1])
    for (let i = 0; i < 20; i++) expect(free).toContain(pickNewAgentColor(['violet', 'pink'], () => i / 20))
  })

  it('sin usados, cualquiera según random', () => {
    expect(pickNewAgentColor([], () => 0)).toBe(AGENT_COLORS[0])
    expect(pickNewAgentColor([], () => 0.999)).toBe(AGENT_COLORS[AGENT_COLORS.length - 1])
  })

  it('con todos usados, entre los menos usados', () => {
    const all = [...AGENT_COLORS, ...AGENT_COLORS.filter((c) => c !== 'cyan' && c !== 'lime')]
    expect(pickNewAgentColor(all, () => 0)).toBe('cyan')
    expect(pickNewAgentColor(all, () => 0.999)).toBe('lime')
    expect(pickNewAgentColor(AGENT_COLORS, () => 0)).toBe(AGENT_COLORS[0])
  })

  it('entre los libres, mejor uno que no esté en los secundarios (cerrados)', () => {
    const secondary = AGENT_COLORS.filter((c) => c !== 'violet' && c !== 'coral' && c !== 'indigo')
    for (let i = 0; i < 20; i++) {
      expect(['coral', 'indigo']).toContain(pickNewAgentColor(['violet'], () => i / 20, secondary))
    }
  })

  it('un vivo pesa más que cualquier número de cerrados', () => {
    const secondary = AGENT_COLORS.filter((c) => c !== 'violet').flatMap((c) => [c, c, c])
    for (let i = 0; i < 20; i++) expect(pickNewAgentColor(['violet'], () => i / 20, secondary)).not.toBe('violet')
  })
})

describe('stateOutlineColor', () => {
  it('el color del estado al 80 %', () => {
    const outline = 'var(--color-status-needs-input)'
    expect(stateOutlineColor(outline)).toBe(`color-mix(in srgb, ${outline} 80%, transparent)`)
  })
})

describe('withAlpha', () => {
  it('convierte a rgba', () => {
    expect(withAlpha('#ff8000', 0.5)).toBe('rgba(255, 128, 0, 0.5)')
  })
})

describe('paleta de agentes en el tema claro', () => {
  it('un tono distinto por color y cada uno se distingue del resto', async () => {
    const { AGENT_COLOR_HEX_LIGHT } = await import('./agentColors')
    for (const a of AGENT_COLORS) {
      expect(AGENT_COLOR_HEX_LIGHT[a]).toMatch(/^#[0-9a-f]{6}$/)
      for (const b of AGENT_COLORS) {
        if (a !== b) expect(distance(AGENT_COLOR_HEX_LIGHT[a], AGENT_COLOR_HEX_LIGHT[b]), `${a} vs ${b}`).toBeGreaterThan(60)
      }
    }
  })
})

describe('agentPalette', () => {
  it('el tema intermedio usa la paleta oscura', () => {
    expect(agentPalette('dim')).toBe(AGENT_COLOR_HEX)
    expect(agentPalette('light')).toBe(AGENT_COLOR_HEX_LIGHT)
  })
})
