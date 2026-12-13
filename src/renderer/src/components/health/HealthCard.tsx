import { useId, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { HEALTH_HISTORY_MS } from '@shared/health'
import type { HealthPoint, MachineHealth } from '@shared/health'
import type { MachineInfo } from '@shared/types'
import {
  alertText,
  formatPercent,
  formatRate,
  gaugeAriaLabel,
  healthGauges,
  HEALTH_TONE_BAR,
  HEALTH_TONE_TEXT,
  NO_VALUE,
  netScale,
  netSummary,
  sparkArea,
  sparkPath,
  splitUnit,
  type GaugeId,
  type HealthGauge,
  type HealthTone
} from '@renderer/lib/health'
import { placePeek, type PeekSide } from '@renderer/lib/peek'
import { useMachineAvailability } from '@renderer/state/availabilityStore'
import { useHealthWatch, useMachineHealth } from '@renderer/state/healthStore'
import { Tooltip } from '../ui/Tooltip'
import { AvailabilityStrip } from './AvailabilitySection'

/**
 * Color propio de cada métrica (`--hm-*`) en cada tema, con contraste de sobra sobre el panel: CPU azul, GPU verde, RAM
 * violeta, red cian y disco gris (es capacidad, no actividad). Fuera del ámbar y el rojo, que son de las alertas. Va
 * en la raíz de la tarjeta y del detalle.
 */
export const METRIC_COLORS = [
  '[--hm-cpu:#4a9cf1] [--hm-gpu:#65c55b] [--hm-ram:#c399ff] [--hm-net:#73dee9] [--hm-disk:#8f9ab0]',
  '[[data-theme=dim]_&]:[--hm-cpu:#53a3f2] [[data-theme=dim]_&]:[--hm-gpu:#70ca68]',
  '[[data-theme=dim]_&]:[--hm-ram:#d1a9ff] [[data-theme=dim]_&]:[--hm-net:#85e2ed]',
  '[[data-theme=dim]_&]:[--hm-disk:#a0abba]',
  '[[data-theme=light]_&]:[--hm-cpu:#005dca] [[data-theme=light]_&]:[--hm-gpu:#2d8014]',
  '[[data-theme=light]_&]:[--hm-ram:#8d45c1] [[data-theme=light]_&]:[--hm-net:#0097ac]',
  '[[data-theme=light]_&]:[--hm-disk:#6b7588]'
].join(' ')

export type MetricId = GaugeId | 'net'

const TONE_COLOR: Record<Exclude<HealthTone, 'ok'>, string> = {
  warn: 'var(--color-warn)',
  critical: 'var(--color-danger)'
}

/** El color de una métrica; en alerta, el del estado (ámbar o rojo) manda. */
export function metricColor(metric: MetricId, tone: HealthTone = 'ok'): string {
  return tone === 'ok' ? `var(--hm-${metric})` : TONE_COLOR[tone]
}

/** Una cifra grande con su unidad pequeña al lado: «26 %», «102 KB/s». */
export function Figure({
  text,
  className = '',
  unitClassName = ''
}: {
  text: string
  className?: string
  unitClassName?: string
}): React.JSX.Element {
  const { value, unit } = splitUnit(text)
  return (
    <span className={`whitespace-nowrap tabular-nums ${text === NO_VALUE ? 'text-dim' : ''} ${className}`}>
      {value}
      {unit && <span className={`ml-[0.2em] font-normal text-muted ${unitClassName}`}>{unit}</span>}
    </span>
  )
}

/** Barra fina de 0 a 100 (vacía sin dato). */
export function HealthBar({
  percent,
  tone,
  className = ''
}: {
  percent: number | null
  tone: HealthTone
  className?: string
}): React.JSX.Element {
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

/** Fracción del círculo que ocupa el arco: 270°, abierto por abajo (ahí va el nombre). */
const ARC = 0.75

/**
 * Anillo de 270° con el % grande en el centro y el nombre en el hueco de abajo. Sin dato, solo la pista y «—». El arco
 * se mueve con una transición corta, salvo con «reducir movimiento».
 */
export function Gauge({
  gauge,
  size,
  stroke,
  valueClassName,
  labelClassName
}: {
  gauge: HealthGauge
  size: number
  stroke: number
  valueClassName: string
  labelClassName: string
}): React.JSX.Element {
  const r = (size - stroke) / 2
  const c = size / 2
  const percent = gauge.percent === null ? null : Math.min(100, Math.max(0, gauge.percent))
  const circle = {
    cx: c,
    cy: c,
    r,
    fill: 'none',
    strokeWidth: stroke,
    strokeLinecap: 'round' as const,
    pathLength: 100,
    transform: `rotate(135 ${c} ${c})`
  }
  const valueColor = gauge.tone === 'ok' ? 'text-fg' : HEALTH_TONE_TEXT[gauge.tone]
  return (
    <div className="relative shrink-0" style={{ width: size, height: size, color: metricColor(gauge.id, gauge.tone) }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="block" aria-hidden="true">
        <circle {...circle} stroke="var(--color-line)" strokeDasharray={`${ARC * 100} 100`} />
        {percent !== null && percent > 0 && (
          <circle
            {...circle}
            stroke="currentColor"
            className="motion-safe:transition-[stroke-dasharray] motion-safe:duration-500 motion-safe:ease-out"
            style={{ strokeDasharray: `${ARC * percent} 100` }}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center pb-[6%]">
        <Figure
          text={formatPercent(gauge.percent)}
          className={`font-semibold leading-none ${valueColor} ${valueClassName}`}
          unitClassName="text-[0.5em]"
        />
      </div>
      <div className={`absolute inset-x-0 bottom-0 text-center leading-none text-muted ${labelClassName}`}>
        {gauge.label}
      </div>
    </div>
  )
}

/** Lo que va bajo un anillo: la temperatura (en su color si avisa), «reposo» o, en el detalle, la cifra en GB. */
export function GaugeNote({
  gauge,
  withDetail,
  className = ''
}: {
  gauge: HealthGauge
  withDetail: boolean
  className?: string
}): React.JSX.Element {
  const text = gauge.temp ?? (withDetail ? (gauge.detail ?? NO_VALUE) : null)
  const alert = gauge.temp !== null && gauge.tempTone !== 'ok'
  const quiet = text === NO_VALUE || text === 'reposo'
  return (
    <div
      className={`truncate text-center leading-tight whitespace-nowrap tabular-nums ${
        alert ? `font-semibold ${HEALTH_TONE_TEXT[gauge.tempTone]}` : quiet ? 'text-dim' : 'text-muted'
      } ${className}`}
    >
      {text ?? '\u00a0'}
    </div>
  )
}

/** Dos muestras más separadas que esto no se unen en la gráfica (el muestreo lento es de 30 s). */
export const CHART_GAP_MS = 75_000

/** Ancho de un elemento en px (0 hasta medirlo), al día con su tamaño. */
export function useWidth(): [(node: HTMLDivElement | null) => void, number] {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!node) return
    const measure = (): void => setWidth(Math.round(node.clientWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return [setNode, width]
}

const SPARK_HEIGHT = 22
const SPARK_LINE = { fill: 'none', stroke: 'currentColor', strokeLinejoin: 'round', strokeLinecap: 'round' } as const

/** Mini gráfica de la red en la tarjeta (todo el ancho que quede): bajada con relleno y subida a trazos, 10 minutos. */
function NetSpark({ history, now }: { history: readonly HealthPoint[]; now: number }): React.JSX.Element {
  const [ref, width] = useWidth()
  const gradient = `hm-spark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const options = {
    from: now - HEALTH_HISTORY_MS,
    to: now,
    width,
    height: SPARK_HEIGHT - 2,
    max: netScale(history),
    gapMs: CHART_GAP_MS
  }
  const rx = history.map((p) => ({ at: p.at, value: p.rx }))
  const tx = history.map((p) => ({ at: p.at, value: p.tx }))
  return (
    <div ref={ref} className="min-w-12 flex-1" style={{ height: SPARK_HEIGHT, color: metricColor('net') }}>
      {width > 0 && (
        <svg width={width} height={SPARK_HEIGHT} className="block overflow-visible" aria-hidden="true">
          <defs>
            <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity="0.35" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0.03" />
            </linearGradient>
          </defs>
          <line x1="0" x2={width} y1={SPARK_HEIGHT - 0.5} y2={SPARK_HEIGHT - 0.5} stroke="var(--color-line)" />
          <g transform="translate(0 1)">
            <path d={sparkArea(rx, options)} fill={`url(#${gradient})`} />
            <path d={sparkPath(rx, options)} {...SPARK_LINE} strokeWidth={1.5} />
            <path d={sparkPath(tx, options)} {...SPARK_LINE} strokeWidth={1.25} strokeDasharray="2.5 2" />
          </g>
        </svg>
      )}
    </div>
  )
}

/** Muestra de una serie de la gráfica, en su color: línea entera o a trazos (la subida de la red). */
export function Swatch({ color, dashed = false }: { color: string; dashed?: boolean }): React.JSX.Element {
  return (
    <svg width="12" height="6" viewBox="0 0 12 6" className="shrink-0" style={{ color }} aria-hidden="true">
      <line
        x1="1"
        x2="11"
        y1="3"
        y2="3"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={dashed ? '2 3' : undefined}
      />
    </svg>
  )
}

/** Bajada o subida con su cifra grande; la flecha, en el color de la red. */
export function NetRate({
  arrow,
  rate,
  className = ''
}: {
  arrow: '↓' | '↑'
  rate: number | null
  className?: string
}): React.JSX.Element {
  return (
    <span className={`inline-flex items-baseline gap-1 ${className}`}>
      <span aria-hidden="true" style={{ color: metricColor('net') }} className="font-semibold">
        {arrow}
      </span>
      <Figure text={formatRate(rate)} className="font-semibold text-fg" unitClassName="text-[0.75em]" />
    </span>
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
 * Tarjeta de la salud de una máquina al pasar el ratón por su icono: cuatro anillos (CPU, GPU, RAM y disco) con la
 * temperatura debajo y, en una línea, la red con su mini gráfica; debajo, las alertas y, si la hay, la disponibilidad
 * (`AvailabilityStrip`). Mientras está abierta, las muestras son rápidas. Montarla solo mientras está abierta.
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
  const history = useMachineHealth(machine.machineId)?.history ?? []
  const availability = useMachineAvailability(machine.machineId)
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

  const { net } = health
  const netTip = netSummary(net)
  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`Salud de ${machine.name}`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onClick={onOpenDetail}
      className={`floating fixed z-40 flex w-[296px] cursor-pointer flex-col gap-3.5 rounded-lg border border-line bg-panel p-4 pt-3.5 text-fg ${
        position ? '' : 'invisible'
      } ${METRIC_COLORS}`}
      style={{ top: position?.top ?? 0, left: position?.left ?? 0 }}
    >
      <div className="truncate font-medium">{machine.name}</div>
      <div className="grid grid-cols-4 gap-x-2 gap-y-1.5">
        {healthGauges(health).map((gauge) => (
          <Tooltip key={gauge.id} content={gauge.tip} side="bottom">
            <div role="img" aria-label={gaugeAriaLabel(gauge)} className="flex flex-col items-center gap-1">
              <Gauge gauge={gauge} size={56} stroke={5} valueClassName="text-[15px]" labelClassName="text-[10px]" />
              <GaugeNote gauge={gauge} withDetail={false} className="text-[11px]" />
            </div>
          </Tooltip>
        ))}
      </div>
      <Tooltip content={netTip} side="bottom">
        <div
          role="img"
          aria-label={`Red: bajada ${formatRate(net.rxRate)}, subida ${formatRate(net.txRate)}`}
          className="flex items-center gap-3 border-t border-line pt-3 text-[13px]"
        >
          <NetRate arrow="↓" rate={net.rxRate} className="shrink-0" />
          <NetRate arrow="↑" rate={net.txRate} className="shrink-0" />
          <NetSpark history={history} now={health.at} />
        </div>
      </Tooltip>
      {health.alerts.length > 0 && (
        <ul className="-mt-0.5 flex flex-col gap-1 text-[11px]">
          {health.alerts.map((alert) => (
            <li key={alert.key} className={`flex items-center gap-1.5 ${HEALTH_TONE_TEXT[alert.level]}`}>
              <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${HEALTH_TONE_BAR[alert.level]}`} />
              {alertText(alert)}
            </li>
          ))}
        </ul>
      )}
      {availability && <AvailabilityStrip availability={availability} />}
    </div>,
    document.body
  )
}
