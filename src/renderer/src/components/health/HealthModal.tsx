import { useId, useState } from 'react'
import { HEALTH_HISTORY_MS } from '@shared/health'
import type { HealthLevel, HealthPoint, MachineHealth } from '@shared/health'
import type { MachineInfo } from '@shared/types'
import {
  alertLevel,
  alertText,
  formatAgo,
  formatBytes,
  formatLinkSpeed,
  formatPercent,
  formatRate,
  formatTemp,
  formatUsedOfTotal,
  gaugeAriaLabel,
  healthGauges,
  HEALTH_TONE_BAR,
  HEALTH_TONE_TEXT,
  NET_KIND_LABEL,
  NO_VALUE,
  nearestPoint,
  netScale,
  percentOf,
  sparkArea,
  sparkPath,
  type HealthTone
} from '@renderer/lib/health'
import { useMachineAvailability } from '@renderer/state/availabilityStore'
import { useHealthWatch, useMachineHealth } from '@renderer/state/healthStore'
import { buttonClass, Modal, modalBody } from '../dialogs/Modal'
import { Tooltip } from '../ui/Tooltip'
import { AvailabilityDetails } from './AvailabilitySection'
import {
  CHART_GAP_MS,
  Figure,
  Gauge,
  GaugeNote,
  HealthBar,
  METRIC_COLORS,
  metricColor,
  NetRate,
  Swatch,
  useWidth,
  type MetricId
} from './HealthCard'

/** Alerta arriba del detalle: una píldora en el color de su nivel. */
const ALERT_CHIP: Record<HealthLevel, string> = {
  warn: 'border-warn/40 bg-warn/10 text-warn',
  critical: 'border-danger/40 bg-danger/10 text-danger'
}

const CHART_HEIGHT = 84
/** Margen de arriba del trazo: una línea al 100 % no se corta. */
const CHART_TOP = 4

interface ChartSeries {
  value: (point: HealthPoint) => number | null
  /** A trazos y sin relleno (la subida de la red). */
  dashed?: boolean
}

/**
 * Gráfica de los últimos 10 minutos: línea de 2 px con relleno suave debajo, en el color de la métrica. Sin rejilla:
 * el tope a trazos y la base. Con el ratón encima, una guía vertical en la muestra más cercana (la comparten todas).
 */
function Chart({
  history,
  from,
  to,
  max,
  color,
  series,
  hovered,
  onHover
}: {
  history: readonly HealthPoint[]
  from: number
  to: number
  max: number
  color: string
  series: ChartSeries[]
  hovered: HealthPoint | null
  onHover(at: number | null): void
}): React.JSX.Element {
  const [ref, width] = useWidth()
  const gradient = `hm-fill-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const plotHeight = CHART_HEIGHT - CHART_TOP - 1
  const options = { from, to, width, height: plotHeight, max, gapMs: CHART_GAP_MS }
  const xOf = (at: number): number => ((at - from) / Math.max(1, to - from)) * width
  const yOf = (value: number): number =>
    plotHeight - (Math.min(Math.max(value, 0), max) / Math.max(max, Number.EPSILON)) * plotHeight
  // El punto de ahora: la última muestra (si es de esta ventana).
  const last = history.length > 0 ? (history[history.length - 1] as HealthPoint) : null
  const marker = hovered ?? (last && last.at >= from ? last : null)
  return (
    <div
      ref={ref}
      className="relative min-w-0"
      style={{ height: CHART_HEIGHT, color }}
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        onHover(from + ((e.clientX - rect.left) / Math.max(1, rect.width)) * (to - from))
      }}
      onPointerLeave={() => onHover(null)}
    >
      {width > 0 && (
        <svg width={width} height={CHART_HEIGHT} className="absolute inset-0 block overflow-visible" aria-hidden="true">
          <defs>
            <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity="0.32" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <line
            x1="0"
            x2={width}
            y1={CHART_TOP - 0.5}
            y2={CHART_TOP - 0.5}
            stroke="var(--color-line)"
            strokeDasharray="2 4"
          />
          <line x1="0" x2={width} y1={CHART_HEIGHT - 0.5} y2={CHART_HEIGHT - 0.5} stroke="var(--color-line)" />
          <g transform={`translate(0 ${CHART_TOP})`}>
            {series.map((s, i) => {
              const points = history.map((p) => ({ at: p.at, value: s.value(p) }))
              return (
                <g key={i}>
                  {!s.dashed && <path d={sparkArea(points, options)} fill={`url(#${gradient})`} />}
                  <path
                    d={sparkPath(points, options)}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={s.dashed ? 1.5 : 2}
                    strokeDasharray={s.dashed ? '4 3' : undefined}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              )
            })}
            {hovered && (
              <line
                x1={xOf(hovered.at)}
                x2={xOf(hovered.at)}
                y1={-CHART_TOP}
                y2={plotHeight}
                stroke="var(--color-dim)"
                strokeWidth={1}
              />
            )}
            {marker &&
              series.map((s, i) => {
                const value = s.value(marker)
                if (value === null) return null
                return (
                  <circle
                    key={i}
                    cx={xOf(marker.at)}
                    cy={yOf(value)}
                    r={s.dashed ? 2.5 : 3.5}
                    fill="currentColor"
                    stroke="var(--color-panel)"
                    strokeWidth={2}
                  />
                )
              })}
          </g>
        </svg>
      )}
    </div>
  )
}

/** Las gráficas de CPU, RAM y red de los últimos 10 minutos, con su cifra grande a la izquierda y su escala. */
function Charts({ current, history }: { current: MachineHealth; history: readonly HealthPoint[] }): React.JSX.Element {
  const [hoverAt, setHoverAt] = useState<number | null>(null)
  const now = current.at
  const from = now - HEALTH_HISTORY_MS
  const hovered = hoverAt === null ? null : nearestPoint(history, hoverAt, CHART_GAP_MS / 2)
  const ramTone: HealthTone = alertLevel(current.alerts, 'ram') ?? 'ok'
  const memory = current.memory
  const cpu = hovered ? hovered.cpu : current.cpu.usage
  const ram = hovered ? hovered.ram : memory ? percentOf(memory.used, memory.total) : null
  const rx = hovered ? hovered.rx : current.net.rxRate
  const tx = hovered ? hovered.tx : current.net.txRate
  const netMax = netScale(history)
  const common = { history, from, to: now, hovered, onHover: setHoverAt }

  const label = (metric: MetricId | null, name: string, tone: HealthTone = 'ok'): React.JSX.Element => (
    <div className="flex items-center gap-1.5 text-[11px] text-muted">
      {metric && <Swatch color={metricColor(metric, tone)} />}
      {name}
    </div>
  )
  const scale = (top: string): React.JSX.Element => (
    <div
      className="flex flex-col justify-between text-right text-[10px] leading-none text-dim tabular-nums"
      style={{ height: CHART_HEIGHT }}
    >
      <span>{top}</span>
      <span>0</span>
    </div>
  )
  const big = 'text-[26px] font-semibold leading-none'

  return (
    <section
      aria-label="Últimos 10 minutos"
      className="grid grid-cols-[8.5rem_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-6"
    >
      <div className="flex flex-col gap-2" role="img" aria-label={`CPU: ${formatPercent(cpu)}`}>
        {label('cpu', 'CPU')}
        <Figure text={formatPercent(cpu)} className={`${big} text-fg`} unitClassName="text-[0.5em]" />
      </div>
      <Chart {...common} max={100} color={metricColor('cpu')} series={[{ value: (p) => p.cpu }]} />
      {scale('100 %')}

      <div className="flex flex-col gap-2" role="img" aria-label={`RAM: ${formatPercent(ram)}`}>
        {label('ram', 'RAM', ramTone)}
        <Figure
          text={formatPercent(ram)}
          className={`${big} ${ramTone === 'ok' || hovered ? 'text-fg' : HEALTH_TONE_TEXT[ramTone]}`}
          unitClassName="text-[0.5em]"
        />
      </div>
      <Chart {...common} max={100} color={metricColor('ram', ramTone)} series={[{ value: (p) => p.ram }]} />
      {scale('100 %')}

      <div
        className="flex flex-col gap-2"
        role="img"
        aria-label={`Red: bajada ${formatRate(rx)}, subida ${formatRate(tx)}`}
      >
        {label(null, 'Red')}
        <div className="flex flex-col gap-2 text-[17px] leading-none">
          <span className="flex items-center gap-1.5">
            <Swatch color={metricColor('net')} />
            <NetRate arrow="↓" rate={rx} />
          </span>
          <span className="flex items-center gap-1.5">
            <Swatch color={metricColor('net')} dashed />
            <NetRate arrow="↑" rate={tx} />
          </span>
        </div>
      </div>
      <Chart
        {...common}
        max={netMax}
        color={metricColor('net')}
        series={[{ value: (p) => p.rx }, { value: (p) => p.tx, dashed: true }]}
      />
      {scale(formatRate(netMax))}

      <div />
      <div className="relative -mt-3.5 flex justify-between text-[10px] text-dim">
        <span>hace 10 min</span>
        <span>ahora</span>
        {hovered && (
          <span
            className="absolute top-0 -translate-x-1/2 rounded bg-hover px-1.5 text-fg tabular-nums"
            style={{ left: `${Math.min(92, Math.max(8, ((hovered.at - from) / HEALTH_HISTORY_MS) * 100))}%` }}
          >
            {formatAgo(now - hovered.at)}
          </span>
        )}
      </div>
      <div />
    </section>
  )
}

/** Un bloque pequeño del final: título y líneas. */
function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="section-label">{title}</h3>
      {children}
    </section>
  )
}

/** Lo que no cabe arriba, en pequeño: cada GPU, cada disco y el adaptador de red. */
function Details({ health }: { health: MachineHealth }): React.JSX.Element {
  const { gpus, disks, net, alerts } = health
  const link = formatLinkSpeed(net.adapter?.linkBps ?? null)
  const kind = net.adapter?.kind ? NET_KIND_LABEL[net.adapter.kind] : null
  return (
    <div className="grid grid-cols-3 gap-6 border-t border-line pt-4 text-[11px]">
      <Section title={gpus.length > 1 ? 'Gráficas' : 'Gráfica'}>
        {gpus.length === 0 ? (
          <span className="text-dim">{NO_VALUE}</span>
        ) : (
          gpus.map((gpu, i) => {
            const tone = alertLevel(alerts, 'gpu-temp', gpu.name) ?? 'ok'
            const usage = gpu.sleeping && !gpu.usage ? 'reposo' : formatPercent(gpu.usage)
            const memory = gpu.memTotal ? formatUsedOfTotal(gpu.memUsed, gpu.memTotal) : null
            return (
              <div key={`${gpu.name}-${i}`} className="flex min-w-0 flex-col gap-0.5">
                <Tooltip content={gpu.name}>
                  <span className="truncate text-muted">{gpu.name}</span>
                </Tooltip>
                <span className="truncate text-dim tabular-nums">
                  {usage}
                  {gpu.temp !== null && (
                    <>
                      {' · '}
                      <span className={tone === 'ok' ? '' : `font-semibold ${HEALTH_TONE_TEXT[tone]}`}>
                        {formatTemp(gpu.temp)}
                      </span>
                    </>
                  )}
                  {memory && ` · ${memory}`}
                </span>
              </div>
            )
          })
        )}
      </Section>

      <Section title={disks.length > 1 ? 'Discos' : 'Disco'}>
        {disks.length === 0 ? (
          <span className="text-dim">{NO_VALUE}</span>
        ) : (
          disks.map((disk) => {
            const tone = alertLevel(alerts, 'disk', disk.name) ?? 'ok'
            return (
              <div key={disk.name} className="flex min-w-0 flex-col gap-1">
                <div className="flex items-baseline gap-1.5">
                  <span className="truncate text-muted">{disk.label ? `${disk.name} ${disk.label}` : disk.name}</span>
                  <span
                    className={`ml-auto shrink-0 tabular-nums ${
                      tone === 'ok' ? 'text-dim' : `font-semibold ${HEALTH_TONE_TEXT[tone]}`
                    }`}
                  >
                    {formatBytes(disk.free)} libres
                  </span>
                </div>
                <Tooltip content={`${formatBytes(disk.free)} libres de ${formatBytes(disk.total)}`}>
                  <div>
                    <HealthBar percent={percentOf(disk.total - disk.free, disk.total)} tone={tone} />
                  </div>
                </Tooltip>
              </div>
            )
          })
        )}
      </Section>

      <Section title="Red">
        {net.adapter ? (
          <div className="flex min-w-0 flex-col gap-0.5">
            <Tooltip content={net.adapter.description}>
              <span className="truncate text-muted">
                {net.adapter.name}
                {kind && kind !== net.adapter.name && ` · ${kind}`}
              </span>
            </Tooltip>
            <span className="truncate text-dim tabular-nums">
              {link}
              {net.latencyMs !== null && (
                <Tooltip content="Latencia hasta 1.1.1.1">
                  <span>{` · ${net.latencyMs} ms`}</span>
                </Tooltip>
              )}
            </span>
          </div>
        ) : (
          <span className="text-dim">{NO_VALUE}</span>
        )}
      </Section>
    </div>
  )
}

/**
 * Detalle de la salud de una máquina (clic en su icono): las alertas, cuatro anillos grandes (CPU, GPU, RAM y disco),
 * las gráficas de los últimos 10 minutos de CPU, RAM y red, en pequeño cada GPU, cada disco y el adaptador de red y, al
 * final, la disponibilidad (`AvailabilityDetails`). Mientras está abierto, las muestras son rápidas.
 */
export function HealthModal({ machine, onClose }: { machine: MachineInfo; onClose(): void }): React.JSX.Element | null {
  const state = useMachineHealth(machine.machineId)
  const availability = useMachineAvailability(machine.machineId)
  useHealthWatch(machine.machineId, true)
  if (!state) return null
  const { current, history } = state
  return (
    <Modal
      title={`Salud de ${machine.name}`}
      subtitle={current.cpu.model ?? undefined}
      tip="Se mide en esa máquina. Avisa con CPU o GPU a 85 °C, memoria al 90 % o disco con menos del 10 % libre."
      onClose={onClose}
      width="w-[680px]"
    >
      <div className={`${modalBody} ${METRIC_COLORS} flex flex-col gap-7 px-6 pt-5 pb-5`}>
        {current.alerts.length > 0 && (
          <ul className="-mb-2 flex flex-wrap gap-2">
            {current.alerts.map((alert) => (
              <li
                key={alert.key}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] ${ALERT_CHIP[alert.level]}`}
              >
                <span aria-hidden="true" className={`size-1.5 rounded-full ${HEALTH_TONE_BAR[alert.level]}`} />
                {alertText(alert)}
              </li>
            ))}
          </ul>
        )}
        <section aria-label="Ahora" className="grid grid-cols-4 gap-4">
          {healthGauges(current).map((gauge) => (
            <Tooltip key={gauge.id} content={gauge.tip}>
              <div role="img" aria-label={gaugeAriaLabel(gauge)} className="flex min-w-0 flex-col items-center gap-2">
                <Gauge gauge={gauge} size={112} stroke={9} valueClassName="text-[30px]" labelClassName="text-[12px]" />
                <GaugeNote gauge={gauge} withDetail className="max-w-full text-[13px]" />
              </div>
            </Tooltip>
          ))}
        </section>
        <Charts current={current} history={history} />
        <Details health={current} />
        {availability && <AvailabilityDetails machine={machine} availability={availability} />}
      </div>
      <div className="flex shrink-0 justify-end border-t border-line px-4 py-3">
        <button type="button" className={buttonClass.ghost} onClick={onClose} autoFocus>
          Cerrar
        </button>
      </div>
    </Modal>
  )
}
