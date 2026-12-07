// Conexiones de la interfaz con el navegador (tema y atajos de teclado) y entre stores.
import { setTerminalTheme } from '@renderer/components/terminal/terminalController'
import { resolveTheme } from '@renderer/lib/theme'
import { agentPalette } from '@renderer/lib/agentColors'
import { allowedWhileTyping, isMacPlatform, isTextField, matchShortcut } from '@renderer/lib/shortcuts'
import { useStore } from './store'
import { useSettingsStore } from './settingsStore'

/**
 * Aplica el tema de los ajustes: `data-theme` en `<html>` (tokens de `styles.css`) y el de las terminales.
 * Con `system`, sigue a `prefers-color-scheme` y a sus cambios.
 */
export function connectTheme(): () => void {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const apply = (): void => {
    const resolved = resolveTheme(useStore.getState().clientPrefs.theme, media.matches)
    const root = document.documentElement
    root.dataset.theme = resolved
    for (const [color, hex] of Object.entries(agentPalette(resolved))) root.style.setProperty(`--agent-${color}`, hex)
    setTerminalTheme(resolved)
    if (useStore.getState().resolvedTheme !== resolved) useStore.setState({ resolvedTheme: resolved })
  }
  apply()
  media.addEventListener('change', apply)
  const unsubscribe = useStore.subscribe((state, prev) => {
    if (state.clientPrefs.theme !== prev.clientPrefs.theme) apply()
  })
  return () => {
    media.removeEventListener('change', apply)
    unsubscribe()
  }
}

/** Hay un diálogo modal abierto: los atajos no actúan por debajo. */
function modalOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null
}

/**
 * Atajos de la app. En fase de captura sobre `window`: llegan antes que la terminal (xterm) y no siguen.
 * Ver `lib/shortcuts`.
 */
export function connectShortcuts(): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    const platform = useStore.getState().appInfo?.platform
    const mac = platform ? platform === 'darwin' : isMacPlatform()
    const action = matchShortcut(event, mac)
    if (!action) return
    // En un campo de texto, la tecla es del campo (sin preventDefault).
    if (!allowedWhileTyping(action) && isTextField(event.target as HTMLElement | null)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat || modalOpen()) return
    useStore.getState().runShortcut(action)
  }
  window.addEventListener('keydown', onKeyDown, true)
  return () => window.removeEventListener('keydown', onKeyDown, true)
}

/** Abrir los ajustes de un proyecto (se ven en el centro, sobre las terminales) vuelve a la vista Terminales. */
export function connectCenterMode(): () => void {
  return useSettingsStore.subscribe((state, prev) => {
    const opened = state.openFor !== null && (state.openFor !== prev.openFor || state.section !== prev.section)
    if (opened) useStore.getState().setCenterMode('terminals')
  })
}
