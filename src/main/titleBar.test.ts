import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  TITLE_BAR_HEIGHT,
  TITLE_BAR_OVERLAY_HEIGHT,
  WINDOW_COLORS,
  hasCustomTitleBar,
  titleBarOverlay,
  windowFrameOptions,
  windowTheme
} from './titleBar'
import type { WindowTheme } from './titleBar'

const read = (relative: string): string => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

/** Un token de un bloque de `styles.css` (`@theme { … }` o `:root[data-theme='light'] { … }`). */
function cssToken(css: string, selector: string, token: string): string | undefined {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) return undefined
  const block = css.slice(start, css.indexOf('}', start))
  return new RegExp(`${token}:\\s*(#[0-9a-f]{6})`, 'i').exec(block)?.[1]
}

const THEME_BLOCKS: Record<WindowTheme, string> = {
  dark: '@theme static',
  dim: ":root[data-theme='dim']",
  light: ":root[data-theme='light']"
}

describe('windowTheme', () => {
  it('los temas fijos se quedan; «sistema» sigue al sistema', () => {
    expect(windowTheme('dark', false)).toBe('dark')
    expect(windowTheme('dim', false)).toBe('dim')
    expect(windowTheme('light', true)).toBe('light')
    expect(windowTheme('system', true)).toBe('dark')
    expect(windowTheme('system', false)).toBe('light')
  })
})

describe('titleBarOverlay', () => {
  it('fondo de la cabecera, símbolos de su texto y su alto sin el borde', () => {
    expect(titleBarOverlay('dark')).toEqual({ color: '#08080a', symbolColor: '#f3f3f6', height: 35 })
    expect(titleBarOverlay('light')).toEqual({ color: '#f1f1f4', symbolColor: '#0d0d10', height: 35 })
    expect(titleBarOverlay('dim')).toEqual({ color: '#1a1a1e', symbolColor: '#ededf1', height: 35 })
  })

  it('el alto es el de la cabecera menos su borde de abajo', () => {
    expect(TITLE_BAR_OVERLAY_HEIGHT).toBe(TITLE_BAR_HEIGHT - 1)
  })
})

describe('windowFrameOptions', () => {
  it('en Windows, sin barra nativa y con los botones nativos encima de la cabecera', () => {
    expect(hasCustomTitleBar('win32')).toBe(true)
    expect(windowFrameOptions('win32', 'light')).toEqual({
      backgroundColor: '#fbfbfc',
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#f1f1f4', symbolColor: '#0d0d10', height: 35 }
    })
  })

  it('en macOS y Linux, la barra nativa de siempre: solo el fondo del tema', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(hasCustomTitleBar(platform)).toBe(false)
      expect(windowFrameOptions(platform, 'dark')).toEqual({ backgroundColor: '#0c0c0f' })
    }
  })
})

describe('coinciden con el renderer', () => {
  const css = read('../renderer/src/styles.css')

  it.each(Object.keys(THEME_BLOCKS) as WindowTheme[])('los colores del tema %s son los de styles.css', (theme) => {
    const selector = THEME_BLOCKS[theme]
    expect(cssToken(css, selector, '--color-bg')).toBe(WINDOW_COLORS[theme].bg)
    expect(cssToken(css, selector, '--color-panel')).toBe(WINDOW_COLORS[theme].panel)
    expect(cssToken(css, selector, '--color-page')).toBe(WINDOW_COLORS[theme].page)
    expect(cssToken(css, selector, '--color-fg')).toBe(WINDOW_COLORS[theme].fg)
  })

  it('la cabecera mide lo mismo (h-9 = 36 px) y es la barra de título', () => {
    const header = /<header\s+className="([^"]*)"/.exec(read('../renderer/src/components/layout/TopBar.tsx'))?.[1] ?? ''
    expect(header.split(/\s+/)).toEqual(expect.arrayContaining(['titlebar', 'h-9', 'bg-page']))
    expect(TITLE_BAR_HEIGHT).toBe(9 * 4)
  })

  it('la franja arrastrable sin interfaz mide lo mismo', () => {
    const start = css.indexOf('#root:empty::before {')
    expect(start).toBeGreaterThan(-1)
    expect(css.slice(start, css.indexOf('}', start))).toContain(`height: ${TITLE_BAR_HEIGHT}px;`)
  })
})
