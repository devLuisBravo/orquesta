import { useEffect } from 'react'
import { useFocusStore } from '@renderer/state/focusStore'
import { FocusThread } from './FocusThread'
import { FocusComposer } from './FocusComposer'
import { FocusSheet } from './FocusSheets'
import { deferCurrent } from './FocusCard'
import { useFocusModel } from './useFocusModel'
import { useTurnWatch } from './useTurnWatch'
import { Sky } from '../ui/Sky'
import { assistAgentKey, useAssistHome } from '@renderer/state/assistStore'
import './focus.css'

/**
 * Foco: la pantalla de inicio. Lo que te necesita, de uno en uno y con todo su contexto, en un hilo con la caja abajo.
 * Global (todas las máquinas), sin la columna del «dónde». La ficha nunca se sustituye sola: si el agente deja de
 * necesitarte, lo dice y espera a que pases al siguiente.
 */
export function FocusView(): React.JSX.Element {
  const model = useFocusModel()
  const pickerOpen = useFocusStore((s) => s.pickerOpen)
  const currentKey = useFocusStore((s) => s.currentKey)
  const { queue, pending, current } = model

  // Resumen fresco del turno de lo que se ve: Assist (lo que está haciendo), la ficha y la cola.
  const assistKey = assistAgentKey(useAssistHome())
  const watched = current ? [current.key, ...queue.filter((k) => k !== current.key)] : queue
  useTurnWatch(assistKey ? [assistKey, ...watched] : watched)

  // «Más tarde» solo cuenta mientras sigue pendiente.
  useEffect(() => {
    useFocusStore.getState().prune(pending)
  }, [pending])

  // Sin agente en la ficha (o si ya no existe), entra el primero de la cola. Una vez en la ficha, no se cambia solo.
  const first = queue[0] ?? null
  const missing = currentKey !== null && current === null
  useEffect(() => {
    const focus = useFocusStore.getState()
    if (focus.currentKey === null && first !== null) useFocusStore.setState({ currentKey: first, origin: 'queue' })
    else if (missing) useFocusStore.setState({ currentKey: first, origin: 'queue' })
  }, [first, missing])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (document.querySelector('[aria-modal="true"]')) return
      const focus = useFocusStore.getState()
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        focus.setPickerOpen(!focus.pickerOpen)
        return
      }
      if (e.altKey && !e.ctrlKey && e.key === 'ArrowDown') {
        if (!current) return
        e.preventDefault()
        deferCurrent(current, model)
        return
      }
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (focus.pickerOpen) {
          focus.setPickerOpen(false)
          document.getElementById('fx-ta')?.focus()
        } else if (focus.confirm) focus.confirmNo()
        else if (focus.sheet) focus.setSheet(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [current, model])

  // Un clic fuera del selector «Para» lo cierra.
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const focus = useFocusStore.getState()
      if (!focus.pickerOpen) return
      const target = e.target as Element | null
      if (target?.closest('.fx-pop') || target?.closest('.fx-para')) return
      focus.setPickerOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  return (
    <div className="fx" data-view="focus" data-ui-portal>
      <div className="fx-page">
        <Sky />
        <div className="fx-scroll">
          <div className="fx-col">
            <FocusThread model={model} />
          </div>
        </div>
        {pickerOpen && <div className="fx-scrim" aria-hidden="true" />}
        <FocusComposer model={model} />
      </div>
      <FocusSheet model={model} />
    </div>
  )
}
