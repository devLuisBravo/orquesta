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
}

/**
 * Se monta una vez por fuente y no se desmonta al cambiar lo que se ve: las ocultas quedan apiladas
 * con `visibility: hidden` (conservan su tamaño, así xterm puede medir al volver).
 */
export function TerminalView({
  kind,
  id,
  visible,
  alive,
  closing = false,
  inline = false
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

  if (inline) {
    return (
      <div className="h-full w-full py-2 pr-1 pl-3">
        <div ref={containerRef} className="h-full w-full" />
      </div>
    )
  }

  return (
    <div
      className={`absolute inset-0 py-2 pr-1 pl-3 ${visible ? 'visible z-10' : 'pointer-events-none invisible z-0'}`}
      aria-hidden={!visible}
    >
      <div ref={containerRef} className="h-full w-full" />
    </div>
  )
}
