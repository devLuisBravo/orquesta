import { useEffect, useRef } from 'react'
import '@xterm/xterm/css/xterm.css'
import { terminalSource, type TerminalSourceKind } from '@renderer/lib/terminalBus'
import { TerminalController } from './terminalController'

interface TerminalViewProps {
  /** Agente (`agents`) o proceso auxiliar: servidor o tarea de bienvenida (`procs`). */
  kind: TerminalSourceKind
  id: string
  visible: boolean
  /** Vivo = acepta teclado y resize. Cerrado = solo lectura, sigue legible. */
  alive: boolean
  /** El usuario ha pedido cerrarlo: se congela la última pantalla (solo agentes). */
  closing?: boolean
  /** Por defecto ocupa todo su contenedor (apilada con las demás); `inline` va en el flujo normal. */
  inline?: boolean
  /** Rectángulo dentro del contenedor (posición absoluta); sin él, ocupa todo el contenedor. */
  rect?: React.CSSProperties
  /** Al pasar a true, la terminal recibe el teclado. */
  focused?: boolean
  /** Clic o foco dentro de la terminal (p. ej. para dar el foco a su panel). */
  onActivate?(): void
}

/**
 * Una por fuente, mientras su vista la tenga montada (en el centro, las de los paneles y unas pocas recientes). Oculta,
 * no recibe salida y al volver pide lo que falta (ver `TerminalController`). Las ocultas quedan invisibles y
 * fuera de la pantalla, con su tamaño: xterm pausa su render (su IntersectionObserver deja de verlas) y
 * sigue pudiendo medir. Con solo `visibility: hidden` las seguía viendo y repintaba toda su salida; con
 * `display: none` el render DOM (el de las que soltaron WebGL) no puede cachear el ancho de los
 * caracteres y cada repintado forzoso (xterm repinta la selección en cada scroll) sale más caro.
 * Al volver, el controlador mide, ajusta y repinta (ver `TerminalController.setVisible`). Mientras están
 * ocultas no se ajustan, así que el PTY nunca recibe un tamaño 0.
 */
export function TerminalView({
  kind,
  id,
  visible,
  alive,
  closing = false,
  inline = false,
  rect,
  focused = false,
  onActivate
}: TerminalViewProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const controllerRef = useRef<TerminalController | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const controller = new TerminalController(terminalSource(kind, id), container)
    controllerRef.current = controller
    return () => {
      controller.dispose()
      controllerRef.current = null
    }
  }, [kind, id])

  useEffect(() => {
    controllerRef.current?.setInputEnabled(alive)
  }, [alive, kind, id])

  useEffect(() => {
    if (closing) controllerRef.current?.freeze()
  }, [closing, kind, id])

  useEffect(() => {
    controllerRef.current?.setVisible(visible)
  }, [visible, kind, id])

  useEffect(() => {
    if (focused && visible) controllerRef.current?.focus()
  }, [focused, visible, kind, id])

  if (inline) {
    return (
      <div className="h-full w-full py-2 pr-1 pl-3">
        <div ref={containerRef} className="h-full w-full" />
      </div>
    )
  }

  return (
    <div
      className={`absolute ${rect ? '' : 'inset-0'} py-1.5 pr-1 pl-2.5 ${
        visible ? 'visible z-10' : 'pointer-events-none invisible z-0 -translate-x-[200vw]'
      }`}
      style={rect}
      aria-hidden={!visible}
      onMouseDown={onActivate}
      onFocus={onActivate}
    >
      <div ref={containerRef} className="h-full w-full" />
    </div>
  )
}
