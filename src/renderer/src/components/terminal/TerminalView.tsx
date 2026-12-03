import { useEffect, useRef } from 'react'
import '@xterm/xterm/css/xterm.css'
import { TerminalController } from './terminalController'

interface TerminalViewProps {
  agentId: string
  visible: boolean
  /** Vivo = acepta teclado y resize. Cerrado = solo lectura, sigue legible. */
  alive: boolean
  /** El usuario ha pedido cerrarlo: se congela la última pantalla. */
  closing: boolean
}

/**
 * Se monta una vez por agente y no se desmonta al cambiar de pestaña: las ocultas quedan
 * apiladas con `visibility: hidden` (conservan su tamaño, así xterm puede medir al volver).
 */
export function TerminalView({ agentId, visible, alive, closing }: TerminalViewProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const controllerRef = useRef<TerminalController | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const controller = new TerminalController(agentId, container)
    controllerRef.current = controller
    return () => {
      controller.dispose()
      controllerRef.current = null
    }
  }, [agentId])

  useEffect(() => {
    controllerRef.current?.setInputEnabled(alive)
  }, [alive, agentId])

  useEffect(() => {
    if (closing) controllerRef.current?.freeze()
  }, [closing, agentId])

  useEffect(() => {
    controllerRef.current?.setVisible(visible)
  }, [visible, agentId])

  return (
    <div
      className={`absolute inset-0 py-2 pl-3 pr-1 ${visible ? 'visible z-10' : 'invisible pointer-events-none z-0'}`}
      aria-hidden={!visible}
    >
      <div ref={containerRef} className="h-full w-full" />
    </div>
  )
}
