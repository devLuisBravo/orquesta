import { Terminal } from '@xterm/xterm'
import type { ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import type { AgentDataEvent } from '@shared/types'
import { getApi } from '@renderer/lib/api'
import { setLastTerminalSize, type TerminalSource } from '@renderer/lib/terminalBus'
import { isMacPlatform, matchShortcut } from '@renderer/lib/shortcuts'
import type { ResolvedTheme } from '@renderer/lib/theme'

const RESIZE_DEBOUNCE_MS = 80
/** Pausa entre `cols-1` y `cols` para que el TUI vea dos cambios de tamaño y se redibuje entero. */
const REDRAW_GAP_MS = 60
/**
 * Tras este tiempo oculta, la terminal suelta su contexto WebGL (vuelve al render DOM). Chromium
 * admite unos 16 contextos a la vez: con muchos agentes, solo las que se ven lo tienen.
 */
const WEBGL_RELEASE_MS = 5000

export const TERMINAL_THEME: ITheme = {
  background: '#0b0d12',
  foreground: '#d7dce5',
  cursor: '#c0caf5',
  cursorAccent: '#0b0d12',
  selectionBackground: '#2e3a55',
  black: '#1a1e27',
  red: '#f7768e',
  green: '#9ece6a',
  yellow: '#e0af68',
  blue: '#7aa2f7',
  magenta: '#bb9af7',
  cyan: '#7dcfff',
  white: '#c0caf5',
  brightBlack: '#545c70',
  brightRed: '#ff8fa3',
  brightGreen: '#b3e083',
  brightYellow: '#f0c788',
  brightBlue: '#94b6ff',
  brightMagenta: '#ccb0ff',
  brightCyan: '#a0dcff',
  brightWhite: '#e6ebf5'
}

/** Para el tema claro: fondo igual que `--color-bg` claro y colores ANSI oscurecidos para leerse sobre blanco. */
export const TERMINAL_THEME_LIGHT: ITheme = {
  background: '#fbfbfc',
  foreground: '#1f2430',
  cursor: '#1f2430',
  cursorAccent: '#fbfbfc',
  selectionBackground: '#c9d6f5',
  black: '#1f2430',
  red: '#c0263e',
  green: '#3d7a1a',
  yellow: '#966300',
  blue: '#1f5fd1',
  magenta: '#8a3fc4',
  cyan: '#0e7490',
  white: '#6b7280',
  brightBlack: '#5b6375',
  brightRed: '#d43450',
  brightGreen: '#4a8c22',
  brightYellow: '#ab7400',
  brightBlue: '#3570e0',
  brightMagenta: '#9d52d6',
  brightCyan: '#117f9c',
  brightWhite: '#9ca3af'
}

/** Para el tema intermedio: fondo igual que `--color-bg` intermedio y ANSI tipo GitHub «dark dimmed». */
export const TERMINAL_THEME_DIM: ITheme = {
  background: '#22272e',
  foreground: '#cdd5df',
  cursor: '#6cb6ff',
  cursorAccent: '#22272e',
  selectionBackground: '#3a4a63',
  black: '#545d68',
  red: '#f47067',
  green: '#6bc46d',
  yellow: '#daaa3f',
  blue: '#6cb6ff',
  magenta: '#c39bf5',
  cyan: '#56d4dd',
  white: '#adbac7',
  brightBlack: '#768390',
  brightRed: '#ff938a',
  brightGreen: '#8ddb8c',
  brightYellow: '#eac55f',
  brightBlue: '#96d0ff',
  brightMagenta: '#dcbdfb',
  brightCyan: '#96e6ec',
  brightWhite: '#e6edf3'
}

const TERMINAL_THEMES: Record<ResolvedTheme, ITheme> = {
  dark: TERMINAL_THEME,
  dim: TERMINAL_THEME_DIM,
  light: TERMINAL_THEME_LIGHT
}

/** Terminales vivas, para cambiarles el tema en caliente. */
const controllers = new Set<TerminalController>()
let currentTheme: ITheme = TERMINAL_THEME

/** Aplica el tema a todas las terminales (y a las que se creen después). */
export function setTerminalTheme(theme: ResolvedTheme): void {
  const next = TERMINAL_THEMES[theme]
  if (next === currentTheme) return
  currentTheme = next
  for (const controller of controllers) controller.applyTheme(next)
}

/**
 * Una instancia de xterm por fuente (agente o proceso auxiliar). Vive mientras la fuente exista:
 * cambiar lo que se ve solo cambia `setVisible`, nunca la destruye.
 */
export class TerminalController {
  private readonly term: Terminal
  private readonly fit = new FitAddon()
  private webgl: WebglAddon | null = null
  /** WebGL no disponible en este equipo: no se reintenta. */
  private webglUnsupported = false
  private webglReleaseTimer: ReturnType<typeof setTimeout> | null = null
  private readonly resizeObserver: ResizeObserver
  private readonly unsubscribeData: () => void
  private readonly disposeInput: { dispose(): void }[]

  private visible = false
  private inputEnabled = true
  private disposed = false
  /**
   * Congelado al empezar un cierre pedido por el usuario: se descarta la salida que llegue después.
   * Claude dibuja en la pantalla alternativa; al salir vuelve a la principal (vacía) y ConPTY la limpia,
   * así que sin congelar el terminal quedaría en blanco en vez de mostrar la última pantalla.
   */
  private frozen = false
  /** Hasta que se escribe el snapshot, los eventos se encolan. */
  private ready = false
  private queue: AgentDataEvent[] = []
  private lastSeq = -1
  /** Tras repetir un buffer hay que forzar que el TUI se redibuje (en cuanto el terminal se vea). */
  private needsRedraw = false
  private lastSent: { cols: number; rows: number } | null = null
  private resizeTimer: ReturnType<typeof setTimeout> | null = null
  private redrawTimer: ReturnType<typeof setTimeout> | null = null
  private showFrame: number | null = null
  private focusFrame: number | null = null

  constructor(
    private readonly source: TerminalSource,
    container: HTMLElement
  ) {
    const api = getApi()
    this.term = new Terminal({
      allowProposedApi: true,
      fontFamily: "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.15,
      cursorBlink: true,
      scrollback: 10000,
      theme: currentTheme,
      macOptionIsMeta: true
    })
    controllers.add(this)

    this.term.loadAddon(this.fit)
    this.term.loadAddon(new Unicode11Addon())
    this.term.unicode.activeVersion = '11'
    this.term.loadAddon(
      new WebLinksAddon((event, uri) => {
        event.preventDefault()
        void api.shell.openExternal(uri).catch(() => undefined)
      })
    )

    this.term.open(container)
    // WebGL se carga al hacerse visible (ver `setVisible`).
    this.term.attachCustomKeyEventHandler((event) => this.handleKey(event))

    this.disposeInput = [
      this.term.onData((data) => {
        if (this.inputEnabled) this.source.write(data)
      }),
      this.term.onBinary((data) => {
        if (this.inputEnabled) this.source.write(data)
      })
    ]

    // Primero la suscripción (encolando), luego el snapshot: así no se pierde ni se duplica nada.
    this.unsubscribeData = source.subscribe((event) => this.handleData(event))
    void this.replay()

    this.resizeObserver = new ResizeObserver(() => this.scheduleFit())
    this.resizeObserver.observe(container)
  }

  setVisible(visible: boolean): void {
    const wasHidden = !this.visible
    this.visible = visible
    if (this.disposed || visible === !wasHidden) return
    if (!visible) {
      this.scheduleWebglRelease()
      return
    }
    this.cancelWebglRelease()
    if (!this.webgl) this.loadWebgl()
    // Al mostrar una terminal oculta: siempre fit + resize + repintado (en el siguiente frame, ya con el
    // layout hecho). El repintado también cubre el cambio de render DOM → WebGL.
    if (this.showFrame !== null) cancelAnimationFrame(this.showFrame)
    this.showFrame = requestAnimationFrame(() => {
      this.showFrame = null
      if (this.disposed) return
      // Si xterm se quedó sin medida de celda válida mientras no se veía, `resize` con el mismo tamaño la
      // vuelve a medir (si no, `fit` no propondría nada hasta su IntersectionObserver). No cambia cols/rows
      // ni avisa al PTY.
      this.term.resize(this.term.cols, this.term.rows)
      this.fitAndResize(true)
      this.term.refresh(0, this.term.rows - 1)
    })
  }

  setInputEnabled(enabled: boolean): void {
    this.inputEnabled = enabled
    this.term.options.disableStdin = !enabled
    this.term.options.cursorBlink = enabled
  }

  /** Deja de pintar la salida del agente (definitivo). Ver `frozen`. */
  freeze(): void {
    this.frozen = true
  }

  /** Da el teclado a esta terminal (en el siguiente frame, cuando ya es visible). */
  focus(): void {
    if (this.focusFrame !== null) cancelAnimationFrame(this.focusFrame)
    this.focusFrame = requestAnimationFrame(() => {
      this.focusFrame = null
      if (!this.disposed && this.visible) this.term.focus()
    })
  }

  applyTheme(theme: ITheme): void {
    if (this.disposed) return
    this.term.options.theme = theme
  }

  dispose(): void {
    this.disposed = true
    controllers.delete(this)
    this.resizeObserver.disconnect()
    this.unsubscribeData()
    if (this.resizeTimer) clearTimeout(this.resizeTimer)
    if (this.redrawTimer) clearTimeout(this.redrawTimer)
    if (this.showFrame !== null) cancelAnimationFrame(this.showFrame)
    if (this.focusFrame !== null) cancelAnimationFrame(this.focusFrame)
    this.cancelWebglRelease()
    for (const d of this.disposeInput) d.dispose()
    this.webgl?.dispose()
    this.webgl = null
    this.term.dispose()
  }

  private loadWebgl(): void {
    if (this.webglUnsupported) return
    try {
      const webgl = new WebglAddon()
      // Si se pierde el contexto (p. ej. demasiados WebGL abiertos), xterm vuelve al render DOM.
      // Se vuelve a intentar la próxima vez que la terminal se haga visible.
      webgl.onContextLoss(() => {
        webgl.dispose()
        if (this.webgl === webgl) this.webgl = null
      })
      this.term.loadAddon(webgl)
      this.webgl = webgl
    } catch {
      this.webgl = null
      this.webglUnsupported = true
    }
  }

  private scheduleWebglRelease(): void {
    this.cancelWebglRelease()
    if (!this.webgl) return
    this.webglReleaseTimer = setTimeout(() => {
      this.webglReleaseTimer = null
      if (this.disposed || this.visible) return
      this.webgl?.dispose()
      this.webgl = null
    }, WEBGL_RELEASE_MS)
  }

  private cancelWebglRelease(): void {
    if (this.webglReleaseTimer === null) return
    clearTimeout(this.webglReleaseTimer)
    this.webglReleaseTimer = null
  }

  private async replay(): Promise<void> {
    let snapshot: { data: string; seq: number } = { data: '', seq: -1 }
    try {
      snapshot = await this.source.getBuffer()
    } catch {
      // Sin buffer (agente o proceso ya descartado en main, por ejemplo): se sigue con lo que llegue.
    }
    if (this.disposed) return

    if (snapshot.data) this.term.write(snapshot.data)
    this.lastSeq = snapshot.seq
    this.ready = true
    const pending = this.queue
    this.queue = []
    // Un buffer entero (`reset`) que llegó antes que el snapshot y es más viejo que él ya está dentro.
    for (const event of pending) if (!event.reset || event.seq >= this.lastSeq) this.handleData(event)

    if (snapshot.data) {
      this.needsRedraw = true
      if (this.visible) this.fitAndResize(true)
    }
  }

  private handleData(event: AgentDataEvent): void {
    if (!this.ready) {
      this.queue.push(event)
      return
    }
    if (event.reset) {
      // El anfitrión mandó el buffer entero (se reinició, o este id tiene un buffer nuevo): se pinta desde cero,
      // aunque su `seq` sea menor que el último visto.
      this.lastSeq = event.seq
      if (this.frozen) return
      this.term.reset()
      if (event.data) this.term.write(event.data)
      this.needsRedraw = true
      if (this.visible) this.fitAndResize(true)
      return
    }
    if (event.seq <= this.lastSeq) return
    this.lastSeq = event.seq
    if (this.frozen) return
    this.term.write(event.data)
  }

  private scheduleFit(): void {
    if (this.resizeTimer) clearTimeout(this.resizeTimer)
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null
      this.fitAndResize(false)
    }, RESIZE_DEBOUNCE_MS)
  }

  /** fit → resize de la fuente. Las terminales ocultas no se ajustan. */
  private fitAndResize(force: boolean): void {
    if (!this.visible || this.disposed) return
    const proposed = this.fit.proposeDimensions()
    if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return
    if (proposed.cols < 2 || proposed.rows < 1) return

    this.fit.fit()
    const { cols, rows } = this.term
    if (this.source.kind === 'agent') setLastTerminalSize(cols, rows)
    if (!this.inputEnabled) return

    if (this.needsRedraw && this.ready) {
      // Resize de ida y vuelta para que el TUI de Claude redibuje la pantalla tras repetir el buffer.
      this.needsRedraw = false
      this.source.resize(Math.max(cols - 1, 1), rows)
      if (this.redrawTimer) clearTimeout(this.redrawTimer)
      this.redrawTimer = setTimeout(() => {
        this.redrawTimer = null
        if (this.disposed) return
        this.source.resize(this.term.cols, this.term.rows)
        this.lastSent = { cols: this.term.cols, rows: this.term.rows }
      }, REDRAW_GAP_MS)
      return
    }

    const changed = !this.lastSent || this.lastSent.cols !== cols || this.lastSent.rows !== rows
    if (!force && !changed) return
    this.source.resize(cols, rows)
    this.lastSent = { cols, rows }
  }

  /**
   * Devuelve false para que xterm no procese la tecla.
   * - Shift+Enter → `ESC CR` (Claude Code lo trata como salto de línea). Solo en agentes.
   * - Ctrl+C con selección → copia; sin selección pasa `^C`.
   * - Ctrl+V → pega una sola vez desde el portapapeles de main.
   * - Los atajos de la app (`lib/shortcuts`) no llegan a la terminal: los atiende el listener de `window`.
   */
  private handleKey(event: KeyboardEvent): boolean {
    if (matchShortcut(event, isMacPlatform())) return false
    const api = getApi()
    const ctrlOnly = event.ctrlKey && !event.altKey && !event.metaKey

    const shiftEnter =
      event.key === 'Enter' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey
    if (shiftEnter && this.source.kind === 'agent') {
      if (event.type === 'keydown') {
        event.preventDefault()
        if (this.inputEnabled) this.source.write('\x1b\r')
      }
      return false
    }

    if (ctrlOnly && !event.shiftKey && (event.key === 'c' || event.key === 'C')) {
      if (!this.term.hasSelection()) return true
      if (event.type === 'keydown') {
        event.preventDefault()
        const text = this.term.getSelection()
        this.term.clearSelection()
        void api.clipboard.writeText(text).catch(() => undefined)
      }
      return false
    }

    if (ctrlOnly && !event.shiftKey && (event.key === 'v' || event.key === 'V')) {
      if (event.type === 'keydown') {
        // preventDefault evita el evento `paste` nativo del textarea de xterm (si no, pegaría dos veces).
        event.preventDefault()
        if (this.inputEnabled) {
          void api.clipboard
            .readText()
            .then((text) => {
              if (text && !this.disposed) this.term.paste(text)
            })
            .catch(() => undefined)
        }
      }
      return false
    }

    return true
  }
}
