import { useState } from 'react'
import type { MachineInfo } from '@shared/types'
import { HEALTH_TONE_LABEL, HEALTH_TONE_TEXT, healthTone } from '@renderer/lib/health'
import { isMachineOffline } from '@renderer/lib/machines'
import type { PeekSide } from '@renderer/lib/peek'
import { useHoverPeek } from '@renderer/lib/useHoverPeek'
import { useMachineHealth } from '@renderer/state/healthStore'
import { PulseIcon } from '../icons'
import { HealthCard } from './HealthCard'
import { HealthModal } from './HealthModal'

/**
 * Icono de la salud de una máquina (columna izquierda): gris tenue si todo va bien, ámbar o rojo con una alerta. Al
 * pasar el ratón, la tarjeta con CPU, GPU, RAM, disco y red; con un clic, el detalle. Sin datos (versión antigua o aún
 * sin muestra) o sin conexión, no se pinta.
 */
export function HealthIndicator({ machine, side = 'right' }: { machine: MachineInfo; side?: PeekSide }): React.JSX.Element | null {
  const state = useMachineHealth(machine.machineId)
  const peek = useHoverPeek<string>()
  const [detail, setDetail] = useState(false)
  if (!state || isMachineOffline(machine)) return null
  const tone = healthTone(state.current)
  const openDetail = (): void => {
    peek.hide()
    setDetail(true)
  }
  return (
    <>
      <button
        type="button"
        aria-label={`Salud de ${machine.name}: ${HEALTH_TONE_LABEL[tone]}`}
        aria-haspopup="dialog"
        onMouseEnter={(e) => peek.hoverIn(machine.machineId, e.currentTarget)}
        onMouseLeave={peek.hoverOut}
        onClick={openDetail}
        className={`flex size-5 shrink-0 items-center justify-center rounded hover:bg-raised ${
          tone === 'ok' ? 'text-dim/70 hover:text-fg' : HEALTH_TONE_TEXT[tone]
        }`}
      >
        <PulseIcon className="size-3.5" />
      </button>
      {peek.open && (
        <HealthCard
          machine={machine}
          health={state.current}
          anchor={peek.open.trigger}
          side={side}
          panelRef={peek.panelRef}
          onPointerEnter={peek.cancelClose}
          onPointerLeave={peek.hoverOut}
          onOpenDetail={openDetail}
        />
      )}
      {detail && <HealthModal machine={machine} onClose={() => setDetail(false)} />}
    </>
  )
}
