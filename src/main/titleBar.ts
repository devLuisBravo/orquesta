// Barra de título de la ventana. En Windows no hay barra nativa: la cabecera de la app (`TopBar`, clase `.titlebar`
// de `renderer/src/styles.css`) hace de barra de título y los botones nativos de minimizar, maximizar y cerrar van
// encima, a la derecha (Window Controls Overlay de Electron), con el fondo y el texto de la cabecera en cada tema.
// macOS y Linux siguen con la barra nativa. Lógica pura, sin Electron: sus tipos se comprueban donde se usan
// (`new BrowserWindow` y `win.setTitleBarOverlay` en `index.ts`).

import type { AppTheme } from '@shared/types'

/** Alto de la cabecera de la app (`h-9` de `TopBar` y la franja de `#root:empty` en `styles.css`), con su borde. */
export const TITLE_BAR_HEIGHT = 36

/** Alto de los botones nativos: la cabecera sin su borde de abajo (1 px), que sigue entero bajo ellos. */
export const TITLE_BAR_OVERLAY_HEIGHT = TITLE_BAR_HEIGHT - 1

/** El tema que se ve (como `resolveTheme` del renderer). */
export type WindowTheme = 'dark' | 'dim' | 'light'

/** `TitleBarOverlay` de Electron: fondo y símbolos de los botones nativos, y su alto. */
export interface TitleBarOverlayStyle {
  color: string
  symbolColor: string
  height: number
}

/** Lo de `BrowserWindowConstructorOptions` que depende de la plataforma y del tema. */
export interface WindowFrameOptions {
  backgroundColor: string
  titleBarStyle?: 'hidden'
  titleBarOverlay?: TitleBarOverlayStyle
}

/** Los tokens de `renderer/src/styles.css` que usa la ventana: fondo (`--color-bg`), cabecera y su texto. */
export const WINDOW_COLORS: Record<WindowTheme, { bg: string; page: string; panel: string; fg: string }> = {
  dark: { bg: '#0c0c0f', page: '#08080a', panel: '#111114', fg: '#f3f3f6' },
  dim: { bg: '#1e1e22', page: '#1a1a1e', panel: '#252529', fg: '#ededf1' },
  light: { bg: '#fbfbfc', page: '#f1f1f4', panel: '#f1f1f4', fg: '#0d0d10' }
}

/** `system` sigue al sistema (`nativeTheme.shouldUseDarkColors`). */
export function windowTheme(theme: AppTheme, systemDark: boolean): WindowTheme {
  if (theme === 'system') return systemDark ? 'dark' : 'light'
  return theme
}

/** La ventana lleva la barra de título propia: solo en Windows. */
export function hasCustomTitleBar(platform: NodeJS.Platform): boolean {
  return platform === 'win32'
}

/** Botones nativos: fondo de la cabecera, que es el de la página (`--color-page`), y símbolos de su texto (`--color-fg`). */
export function titleBarOverlay(theme: WindowTheme): TitleBarOverlayStyle {
  const colors = WINDOW_COLORS[theme]
  return { color: colors.page, symbolColor: colors.fg, height: TITLE_BAR_OVERLAY_HEIGHT }
}

/** Opciones de `BrowserWindow` que dependen de la plataforma y del tema: fondo y, en Windows, la barra propia. */
export function windowFrameOptions(platform: NodeJS.Platform, theme: WindowTheme): WindowFrameOptions {
  const backgroundColor = WINDOW_COLORS[theme].bg
  if (!hasCustomTitleBar(platform)) return { backgroundColor }
  return { backgroundColor, titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlay(theme) }
}
