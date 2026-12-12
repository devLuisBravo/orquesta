import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MachineHealth } from '@shared/health'
import type { MachineInfo } from '@shared/types'
import { alertText, cardRows, HEALTH_TONE_BAR, HEALTH_TONE_TEXT, type HealthTone } from '@renderer/lib/health'
import { placePeek, type PeekSide } from '@renderer/lib/peek'
import { useHealthWatch } from '@renderer/state/healthStore'
import { Tooltip } from '../ui/Tooltip'

/** Barra fina de 0 a 100 (vacía sin dato). */
export function HealthBar({ percent, tone, className = '' }: { percent: number | null; tone: HealthTone; className?: string }): React.JSX.Element {
  return (
    <div className={`h-1 overflow-hidden rounded-full bg-line ${className}`}>
      {percent !== null && (
        <div
          className={`h-full rounded-full ${HEALTH_TONE_BAR[tone]}`}
          style={{ width: `${Math.max(2, Math.min(100, percent))}%` }}
        />
      )}
    </div>
  )
}

interface HealthCardProps {
  machine: MachineInfo
  health: MachineHealth
  anchor: HTMLElement
  side: PeekSide
  panelRef: React.RefObject<HTMLDivElement | null>
  onPointerEnter(): void
  onPointerLeave(): void
  /** Clic en la tarjeta: el detalle. */
  onOpenDetail(): void
}

/**
 * Tarjeta de la salud de una máquina al pasar el ratón por su icono: CPU, GPU, RAM, Disco y Red, cada una con su barra,
 * su cifra y la temperatura donde la hay; debajo, las alertas. Mientras está abierta, las muestras son rápidas. Montarla
 * solo mientras está abierta.
 */
export function HealthCard({
  machine,
  health,
  anchor,
  side,
  panelRef,
  onPointerEnter,
  onPointerLeave,
  onOpenDetail
}: HealthCardProps): React.JSX.Element {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  useHealthWatch(machine.machineId, true)

  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const place = (): void => {
      const next = placePeek(
        anchor.getBoundingClientRect(),
        { width: panel.offsetWidth, height: panel.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        side
      )
      setPosition((prev) => (prev && prev.top === next.top && prev.left === next.left ? prev : next))
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [anchor, side, panelRef])

  const rows = cardRows(health)
  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`Salud de ${machine.name}`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onClick={onOpenDetail}
      className={`floating fixed z-40 flex w-[300px] cursor-pointer flex-col gap-2.5 rounded-md border border-line bg-panel p-3 text-fg ${
        position ? '' : 'invisible'
      }`}
      style={{ top: position?.top ?? 0, left: position?.left ?? 0 }}
    >
      <div className="truncate font-medium">{machine.name}</div>
      <div className="grid grid-cols-[2.5rem_minmax(3rem,1fr)_auto_2.75rem] items-center gap-x-2 gap-y-2 text-[11px]">
        {rows.map((row) => (
          <div key={row.id} className="contents">
            <Tooltip content={row.tip} side="left">
              <span className="text-dim">{row.label}</span>
            </Tooltip>
            <HealthBar percent={row.percent} tone={row.tone} />
            <span className={`text-right whitespace-nowrap tabular-nums ${row.tone === 'ok' ? 'text-muted' : HEALTH_TONE_TEXT[row.tone]}`}>
              {row.value}
            </span>
            <span className="text-right whitespace-nowrap text-dim tabular-nums">{row.extra ?? ''}</span>
          </div>
        ))}
      </div>
      {health.alerts.length > 0 && (
        <ul className="flex flex-col gap-0.5 border-t border-line pt-2 text-[11px]">
          {health.alerts.map((alert) => (
            <li key={alert.key} className={HEALTH_TONE_TEXT[alert.level]}>
              {alertText(alert)}
            </li>
          ))}
        </ul>
      )}
    </div>,
    document.body
  )
}
