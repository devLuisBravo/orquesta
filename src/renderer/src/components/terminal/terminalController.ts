import { Terminal } from '@xterm/xterm'
import type { ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import type { AgentBufferSnapshot, AgentDataEvent, BufferSince, PtySize, TerminalSizeEvent } from '@shared/types'
import { getApi } from '@renderer/lib/api'
import { setLastTerminalSize, type TerminalSource } from '@renderer/lib/terminalBus'
import { focusClaims, TerminalSizing } from '@renderer/lib/terminalSizing'
import { isMacPlatform, matchShortcut } from '@renderer/lib/shortcuts'
import type { ResolvedTheme } from '@renderer/lib/theme'

const RESIZE_DEBOUNCE_MS = 80
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'CapsLock'])
/** Usarla de verdad: reclaman el tamaño (ver `onUserEvent`). */
const CLAIM_EVENTS = new Set(['keydown', 'paste', 'mousedown'])
/** Eventos del usuario en la terminal: los que reclaman y los demás con los que xterm escribe (IME, `keypress`). */
const USER_EVENTS = [...CLAIM_EVENTS, 'keypress', 'input', 'compositionend']
/**
 * Lo que xterm escribe hasta este tiempo después de un evento del usuario es suyo, aunque se esté repitiendo un buffer
 * (el texto de un IME o un Ctrl+V llegan un poco después de su evento).
 */
const USER_INPUT_WINDOW_MS = 250
/** Pausa entre `cols-1` y `cols` para que el TUI vea dos cambios de tamaño y se redibuje entero. */
const REDRAW_GAP_MS = 60
/**
 * Tras este tiempo oculta, la terminal suelta su contexto WebGL (vuelve al render DOM). Chromium
 * admite unos 16 contextos a la vez: con muchos agentes, solo las que se ven lo tienen.
 */
const WEBGL_RELEASE_MS = 5000
/**
 * Filas de historial de xterm. El TUI de Claude repinta sin parar y el histórico útil ya está en el buffer del anfitrión
 * (que se repite al volver a montarla): con 10000, una terminal llena de 140 columnas pasaba de 15 MB.
 */
const SCROLLBACK = 5000

/** Tema oscuro: fondo igual que `--color-bg` (casi negro), texto neutro y ANSI vivos pero sin brillo excesivo. */
export const TERMINAL_THEME: ITheme = {
  background: '#0c0c0f',
  foreground: '#e2e2e8',
  cursor: '#e2e2e8',
  cursorAccent: '#0c0c0f',
  selectionBackground: '#2b3a55',
  black: '#26262c',
  red: '#f7768e',
  green: '#9ece6a',
  yellow: '#e0af68',
  blue: '#7aa2f7',
  magenta: '#bb9af7',
  cyan: '#7dcfff',
  white: '#c8c8d0',
  brightBlack: '#6b6b76',
  brightRed: '#ff8fa3',
  brightGreen: '#b3e083',
  brightYellow: '#f0c788',
  brightBlue: '#94b6ff',
  brightMagenta: '#ccb0ff',
  brightCyan: '#a0dcff',
  brightWhite: '#f3f3f6'
}

/**
 * Para el tema claro: fondo igual que `--color-bg` claro y colores ANSI oscurecidos para leerse sobre blanco (todos con
 * contraste de al menos 4,5:1; «white» y «brightWhite», grises legibles: los TUI los usan como texto atenuado).
 */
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
  white: '#57606a',
  brightBlack: '#5b6375',
  brightRed: '#d43450',
  brightGreen: '#4a8c22',
  brightYellow: '#ab7400',
  brightBlue: '#3570e0',
  brightMagenta: '#9d52d6',
  brightCyan: '#117f9c',
  brightWhite: '#6e7781'
}

/** Para el tema intermedio: fondo igual que `--color-bg` intermedio (grafito) y ANSI tipo GitHub «dark dimmed». */
export const TERMINAL_THEME_DIM: ITheme = {
  background: '#1e1e22',
  foreground: '#e0e0e6',
  cursor: '#6cb6ff',
  cursorAccent: '#1e1e22',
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
 * Una instancia de xterm por fuente (agente o proceso auxiliar), mientras su vista esté montada (`CenterView` monta
 * solo las que se ven y unas pocas recientes).
 *
 * Salida: solo mientras se ve. La primera vez que se muestra pide el buffer entero; al ocultarse suelta la suscripción
 * (y el main deja de seguirla si nadie más la escucha, ver `terminalBus`) y conserva lo pintado; al volver a verse pide
 * solo lo que falta desde su último `seq` (`afterSeq` + `epoch`) o, si ya no está, el buffer entero.
 *
 * Tamaño (`lib/terminalSizing.ts`): con otros visores del mismo PTY (otras ventanas, de este equipo o de otro), lo
 * marca el último que se usó. Esta terminal, si es la dueña, se ajusta a su contenedor y manda su tamaño, como siempre;
 * si no, pone su xterm en el tamaño del PTY y no manda nada hasta que se use (tecla, pegado, clic o foco del usuario;
 * el que le da la app al mostrarla no cuenta).
 * El contenedor lleva `data-cols`, `data-rows`, `data-size-role` (`owner` / `follower`), lo que cabe en él al ajustarse
 * (`data-fit-cols`, `data-fit-rows`) y `data-anchor="bottom"`
 * cuando enseña las filas de abajo (ver `styles.css`).
 */
export class TerminalController {
  private readonly term: Terminal
  private readonly fit = new FitAddon()
  private webgl: WebglAddon | null = null
  /** WebGL no disponible en este equipo: no se reintenta. */
  private webglUnsupported = false
  private webglReleaseTimer: ReturnType<typeof setTimeout> | null = null
  private readonly resizeObserver: ResizeObserver
  /** Suelta la suscripción a su salida y su tamaño; null si no está suscrita (oculta o aún no vista). */
  private detachStream: (() => void) | null = null
  /** Cada suscripción tiene su número: lo que llegue de una anterior se descarta. */
  private generation = 0
  /** Ya pintó un buffer: al volver se pide solo lo que falta. */
  private loaded = false
  /** `epoch` del buffer del que viene `lastSeq`; null si no se sabe (entonces se pide el entero). */
  private epoch: string | null = null
  /** Se ocultó antes de recibir el buffer: se suelta al recibirlo, si sigue oculta. */
  private detachWhenReady = false
  private readonly disposeInput: { dispose(): void }[]
  private readonly sizing = new TerminalSizing()
  /** Aviso de tamaño llegado antes del snapshot: se aplica después de él. */
  private pendingSize: TerminalSizeEvent | null = null
  /**
   * Repeticiones del buffer en curso. Mientras, lo que «escribe» xterm son sus respuestas a las consultas de terminal
   * que hizo el TUI hace tiempo (Claude Code pregunta XTVERSION, DECRQM, `CSI ? u`…): ya las contestó el visor de
   * entonces y llegarían al PTY como si fueran teclas.
   */
  private replaying = 0
  /** `performance.now()` del último evento del usuario en la terminal (ver `USER_INPUT_WINDOW_MS`). */
  private lastUserEvent = Number.NEGATIVE_INFINITY
  /** Dentro de `focus()`: el foco lo da la app, no el usuario (no reclama). */
  private givingFocus = false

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
    private readonly container: HTMLElement
  ) {
    const api = getApi()
    this.term = new Terminal({
      allowProposedApi: true,
      fontFamily: "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.15,
      cursorBlink: true,
      scrollback: SCROLLBACK,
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
      this.term.onData((data) => this.input(data)),
      this.term.onBinary((data) => this.input(data)),
      this.term.onResize(() => this.syncDataset())
    ]
    // Usarla de verdad reclama el tamaño. En captura: antes de que xterm procese la tecla, el pegado o el clic.
    for (const type of USER_EVENTS) container.addEventListener(type, this.onUserEvent, true)
    container.addEventListener('focusin', this.onFocusIn, true)
    this.syncDataset()
    // La salida, al hacerse visible (`setVisible`).

    this.resizeObserver = new ResizeObserver(() => this.scheduleFit())
    this.resizeObserver.observe(container)
  }

  setVisible(visible: boolean): void {
    const wasHidden = !this.visible
    this.visible = visible
    if (this.disposed || visible === !wasHidden) return
    if (!visible) {
      this.scheduleWebglRelease()
      this.pause()
      return
    }
    this.cancelWebglRelease()
    this.detachWhenReady = false
    if (!this.webgl) this.loadWebgl()
    if (!this.detachStream) this.attach()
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
      if (this.disposed || !this.visible) return
      // `focusin` llega dentro de `term.focus()` (síncrono): así `onFocusIn` sabe que es de la app.
      this.givingFocus = true
      try {
        this.term.focus()
      } finally {
        this.givingFocus = false
      }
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
    this.detach()
    for (const type of USER_EVENTS) this.container.removeEventListener(type, this.onUserEvent, true)
    this.container.removeEventListener('focusin', this.onFocusIn, true)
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

  /**
   * Se suscribe a su salida y su tamaño (encolando) y después pide el buffer: así no se pierde ni se duplica nada. Ya
   * pintada, desde su último `seq`. Congelada (cerrándose) y ya pintada, no: se queda la última pantalla.
   */
  private attach(): void {
    if (this.disposed || this.detachStream || (this.frozen && this.loaded)) return
    const generation = ++this.generation
    this.ready = false
    this.queue = []
    this.pendingSize = null
    const offData = this.source.subscribe(
      (event) => {
        if (generation === this.generation) this.handleData(event)
      },
      { follow: false }
    )
    const offSize = this.source.subscribeSize((event) => {
      if (generation === this.generation) this.handleSize(event)
    })
    this.detachStream = () => {
      offData()
      offSize()
    }
    const since: BufferSince | undefined =
      this.loaded && this.lastSeq >= 0 && this.epoch !== null ? { afterSeq: this.lastSeq, epoch: this.epoch } : undefined
    void this.replay(generation, since)
  }

  /** Suelta la suscripción (lo pintado se queda). Lo que llegue de ella después se descarta. */
  private detach(): void {
    this.generation += 1
    this.detachWhenReady = false
    if (!this.detachStream) return
    this.detachStream()
    this.detachStream = null
    this.ready = false
    this.queue = []
    this.pendingSize = null
  }

  /** Oculta: suelta su salida; si aún espera el buffer, al recibirlo. */
  private pause(): void {
    if (!this.detachStream) return
    if (!this.ready) {
      this.detachWhenReady = true
      return
    }
    this.detach()
  }

  private async replay(generation: number, since: BufferSince | undefined): Promise<void> {
    let snapshot: AgentBufferSnapshot = { data: '', seq: -1 }
    let failed = false
    try {
      snapshot = await this.source.getBuffer(since)
    } catch {
      // Sin buffer (agente o proceso ya descartado en main, sin conexión…): se sigue con lo que llegue.
      failed = true
    }
    if (this.disposed || generation !== this.generation) return

    let redraw = false
    if (!this.loaded) {
      // El tamaño antes que la salida: una seguidora la pinta ya con las columnas del PTY.
      this.sizing.open(snapshot.size)
      this.followPty()
      if (snapshot.data) this.writeReplay(snapshot.data)
      this.lastSeq = snapshot.seq
      redraw = snapshot.data !== ''
    } else if (failed) {
      // Al volver sin poder pedir nada: se queda lo pintado.
    } else if (since !== undefined && snapshot.reset === false) {
      // Lo que faltaba, a continuación de lo pintado.
      if (snapshot.data && !this.frozen) this.writeReplay(snapshot.data)
      this.lastSeq = Math.max(this.lastSeq, snapshot.seq)
    } else {
      // El buffer entero (ya no estaba lo que faltaba, o se pidió sin `seq`): desde cero.
      if (!this.frozen) {
        this.term.reset()
        if (snapshot.data) this.writeReplay(snapshot.data)
        redraw = snapshot.data !== ''
      }
      this.lastSeq = snapshot.seq
    }
    if (!failed) this.epoch = snapshot.epoch ?? null
    const reopened = this.loaded
    this.loaded = true
    this.ready = true
    // Al volver, su tamaño puede haberlo marcado otro visor mientras no se veía.
    if (reopened && snapshot.size) this.handleSize({ id: this.source.id, ...snapshot.size })
    const pendingSize = this.pendingSize
    this.pendingSize = null
    if (pendingSize) this.handleSize(pendingSize)
    const pending = this.queue
    this.queue = []
    // Un buffer entero (`reset`) que llegó antes que el snapshot y es más viejo que él ya está dentro.
    for (const event of pending) if (!event.reset || event.seq >= this.lastSeq) this.handleData(event)

    if (redraw) {
      this.needsRedraw = true
      if (this.visible) this.fitAndResize(true)
    }
    if (this.detachWhenReady && !this.visible) this.detach()
  }

  /** Repite un buffer sin mandar al PTY lo que xterm conteste mientras (ver `replaying`). */
  private writeReplay(data: string): void {
    this.replaying += 1
    this.term.write(data, () => {
      this.replaying -= 1
    })
  }

  /**
   * Lo que «escribe» el xterm: teclas, pegados, clics y sus respuestas a las consultas del TUI. Una seguidora no lo
   * manda (al usarla, reclama antes de que xterm procese la tecla): sus respuestas ya las da el xterm de la dueña.
   * Mientras se repite un buffer, solo lo que venga de un evento del usuario.
   */
  private input(data: string): void {
    if (!this.inputEnabled || !this.sizing.isOwner) return
    if (this.replaying > 0 && performance.now() - this.lastUserEvent > USER_INPUT_WINDOW_MS) return
    this.source.write(data)
  }

  /** Evento del usuario dentro de la terminal; tecla, pegado o clic, además, reclaman el tamaño. */
  private readonly onUserEvent = (event: Event): void => {
    this.lastUserEvent = performance.now()
    if (!CLAIM_EVENTS.has(event.type)) return
    if (event instanceof KeyboardEvent && !this.isUseKey(event)) return
    this.claim()
  }

  /**
   * Teclas que no cuentan como usarla: modificadores solos, atajos de la app y Ctrl+C con selección (copiar: reclamar
   * redimensiona, borraría la selección y el Ctrl+C acabaría en el TUI).
   */
  private isUseKey(event: KeyboardEvent): boolean {
    if (MODIFIER_KEYS.has(event.key)) return false
    if (matchShortcut(event, isMacPlatform())) return false
    const copy =
      event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && (event.key === 'c' || event.key === 'C')
    return !(copy && this.term.hasSelection())
  }

  /** El foco dentro de la terminal, solo si la ventana lo tiene y no lo ha dado la app (ver `focusClaims`). */
  private readonly onFocusIn = (): void => {
    if (focusClaims(document.hasFocus(), this.givingFocus)) this.claim()
  }

  /** El usuario usó esta terminal: si otro visor marcaba el tamaño, lo marca ella (como `window-size latest`). */
  private claim(): void {
    if (this.disposed || !this.inputEnabled || !this.visible) return
    const fitted = this.fittedSize()
    if (!fitted) return
    const action = this.sizing.claim(fitted)
    if (!action) return
    this.syncDataset()
    if (action === 'redraw') this.needsRedraw = true
    this.fitAndResize(true)
  }

  /** Aviso del tamaño del PTY (y de quién lo marcó). */
  private handleSize(event: TerminalSizeEvent): void {
    if (this.disposed) return
    if (!this.ready) {
      this.pendingSize = event
      return
    }
    const action = this.sizing.update(event, this.visible ? this.fittedSize() : null)
    if (action === 'follow') {
      // Si estaba a mitad del redibujado de ida y vuelta, que no vuelva a mandar su tamaño.
      if (this.redrawTimer) clearTimeout(this.redrawTimer)
      this.redrawTimer = null
      this.lastSent = null
      this.followPty()
    } else if (action === 'fit') {
      this.lastSent = null
      this.fitAndResize(false)
    }
    this.syncDataset()
  }

  /**
   * Seguidora: su xterm en el tamaño del PTY, también oculta (la salida que le llega ya viene con ese ancho). Vista,
   * además, su encuadre en el contenedor.
   */
  private followPty(): void {
    if (this.sizing.isOwner) return
    const pty = this.sizing.ptySize
    if (pty && (this.term.cols !== pty.cols || this.term.rows !== pty.rows)) this.term.resize(pty.cols, pty.rows)
    if (this.visible) this.syncDataset(this.fittedSize())
  }

  /** Lo que cabe en el contenedor; null si no se puede medir (oculta o sin layout). */
  private fittedSize(): PtySize | null {
    const proposed = this.fit.proposeDimensions()
    if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return null
    if (proposed.cols < 2 || proposed.rows < 1) return null
    return { cols: proposed.cols, rows: proposed.rows }
  }

  /** Tamaño y papel en el contenedor (para el CSS de la seguidora y para los e2e). */
  private syncDataset(fitted: PtySize | null = null): void {
    if (this.disposed) return
    const data = this.container.dataset
    data['cols'] = String(this.term.cols)
    data['rows'] = String(this.term.rows)
    data['sizeRole'] = this.sizing.role
    if (fitted !== null) {
      // Lo que cabe en su contenedor, medido en el último ajuste (los e2e esperan a él tras cambiar la ventana).
      data['fitCols'] = String(fitted.cols)
      data['fitRows'] = String(fitted.rows)
    }
    if (fitted !== null || this.sizing.isOwner) {
      if (this.sizing.anchorBottom(fitted)) data['anchor'] = 'bottom'
      else delete data['anchor']
    }
  }

  private handleData(event: AgentDataEvent): void {
    if (!this.ready) {
      this.queue.push(event)
      return
    }
    if (event.reset) {
      // El anfitrión mandó el buffer entero (se reinició, o este id tiene un buffer nuevo): se pinta desde cero,
      // aunque su `seq` sea menor que el último visto. Su `epoch` no viene: al volver se pedirá el entero.
      this.lastSeq = event.seq
      this.epoch = null
      if (this.frozen) return
      this.term.reset()
      if (event.data) this.writeReplay(event.data)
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

  /**
   * fit → resize de la fuente. Las terminales ocultas no se ajustan. Una seguidora no manda nada: su xterm sigue en
   * el tamaño del PTY (`followPty`).
   */
  private fitAndResize(force: boolean): void {
    if (!this.visible || this.disposed) return
    const fitted = this.fittedSize()
    if (!fitted) return
    if (!this.sizing.isOwner) {
      if (this.source.kind === 'agent') setLastTerminalSize(fitted.cols, fitted.rows)
      this.followPty()
      return
    }

    this.fit.fit()
    const { cols, rows } = this.term
    this.syncDataset(fitted)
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
        if (this.inputEnabled && this.sizing.isOwner) this.source.write('\x1b\r')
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
