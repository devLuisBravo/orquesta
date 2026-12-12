import { HEALTH_HISTORY_MS } from '@shared/health'
import type { HealthPoint, MachineHealth } from '@shared/health'
import type { MachineInfo } from '@shared/types'
import {
  alertLevel,
  alertText,
  formatBytes,
  formatLinkSpeed,
  formatPercent,
  formatRate,
  formatTemp,
  formatUsedOfTotal,
  HEALTH_TONE_TEXT,
  NET_KIND_LABEL,
  NO_VALUE,
  netScale,
  percentOf,
  sparkPath
} from '@renderer/lib/health'
import { useHealthWatch, useMachineHealth } from '@renderer/state/healthStore'
import { buttonClass, Modal, modalBody } from '../dialogs/Modal'
import { HealthBar } from './HealthCard'

const CHART_WIDTH = 160
const CHART_HEIGHT = 40
/** Dos muestras más separadas que esto no se unen en la gráfica (el muestreo lento es de 30 s). */
const CHART_GAP_MS = 75_000

interface Series {
  value: (point: HealthPoint) => number | null
  className: string
}

/** Mini gráfica de los últimos minutos: una línea por serie, sin ejes (el valor de ahora va en la cabecera). */
function Sparkline({
  label,
  value,
  history,
  now,
  max,
  series
}: {
  label: string
  value: React.ReactNode
  history: readonly HealthPoint[]
  now: number
  max: number
  series: Series[]
}): React.JSX.Element {
  const options = { from: now - HEALTH_HISTORY_MS, to: now, width: CHART_WIDTH, height: CHART_HEIGHT, max, gapMs: CHART_GAP_MS }
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      <figcaption className="flex items-baseline gap-2 text-[11px]">
        <span className="text-dim">{label}</span>
        <span className="ml-auto truncate tabular-nums text-muted">{value}</span>
      </figcaption>
      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        preserveAspectRatio="none"
        className="h-10 w-full rounded-sm border-b border-line bg-raised/40"
        aria-hidden="true"
      >
        {series.map((s, i) => (
          <path
            key={i}
            d={sparkPath(
              history.map((p) => ({ at: p.at, value: s.value(p) })),
              options
            )}
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className={s.className}
          />
        ))}
      </svg>
    </figure>
  )
}

/** Un bloque del detalle: título y filas «nombre · valor». */
function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-[10px] font-medium tracking-wider text-dim uppercase">{title}</h3>
      {children}
    </section>
  )
}

function Facts({ items }: { items: [string, React.ReactNode][] }): React.JSX.Element {
  return (
    <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1">
      {items.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-dim">{name}</dt>
          <dd className="min-w-0 truncate tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Una fila con barra: nombre, barra y cifra. */
function MeterRow({
  name,
  percent,
  text,
  tone
}: {
  name: string
  percent: number | null
  text: string
  tone: 'ok' | 'warn' | 'critical'
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-[7.5rem_1fr_auto] items-center gap-x-3">
      <span className="truncate text-dim">{name}</span>
      <HealthBar percent={percent} tone={tone} />
      <span className={`whitespace-nowrap tabular-nums ${tone === 'ok' ? 'text-muted' : HEALTH_TONE_TEXT[tone]}`}>{text}</span>
    </div>
  )
}

function Detail({ health }: { health: MachineHealth }): React.JSX.Element {
  const { cpu, gpus, memory, disks, net, alerts } = health
  const cpuTone = alertLevel(alerts, 'cpu-temp') ?? 'ok'
  return (
    <>
      <Section title="CPU">
        <Facts
          items={[
            ['Modelo', cpu.model ?? NO_VALUE],
            ['Hilos', cpu.cores ?? NO_VALUE],
            ['Uso', formatPercent(cpu.usage)],
            ['Temperatura', <span className={cpuTone === 'ok' ? '' : HEALTH_TONE_TEXT[cpuTone]}>{formatTemp(cpu.temp)}</span>]
          ]}
        />
      </Section>

      <Section title={gpus.length > 1 ? 'Gráficas' : 'Gráfica'}>
        {gpus.length === 0 ? (
          <p className="text-dim">{NO_VALUE}</p>
        ) : (
          gpus.map((gpu, i) => {
            const tone = alertLevel(alerts, 'gpu-temp', gpu.name) ?? 'ok'
            return (
              <div key={`${gpu.name}-${i}`} className="flex flex-col gap-1">
                <div className="truncate">{gpu.name}</div>
                <Facts
                  items={[
                    ['Uso', gpu.sleeping && gpu.usage === 0 ? 'En reposo' : formatPercent(gpu.usage)],
                    [
                      'Temperatura',
                      <span className={tone === 'ok' ? '' : HEALTH_TONE_TEXT[tone]}>
                        {gpu.temp === null && gpu.sleeping ? 'En reposo' : formatTemp(gpu.temp)}
                      </span>
                    ],
                    ['Memoria', formatUsedOfTotal(gpu.memUsed, gpu.memTotal)]
                  ]}
                />
              </div>
            )
          })
        )}
      </Section>

      <Section title="Memoria">
        <MeterRow
          name="RAM"
          percent={memory ? percentOf(memory.used, memory.total) : null}
          text={memory ? formatUsedOfTotal(memory.used, memory.total) : NO_VALUE}
          tone={alertLevel(alerts, 'ram') ?? 'ok'}
        />
      </Section>

      <Section title="Discos">
        {disks.length === 0 ? (
          <p className="text-dim">{NO_VALUE}</p>
        ) : (
          disks.map((disk) => (
            <MeterRow
              key={disk.name}
              name={disk.label ? `${disk.name} ${disk.label}` : disk.name}
              percent={percentOf(disk.total - disk.free, disk.total)}
              text={`${formatBytes(disk.free)} libres de ${formatBytes(disk.total)}`}
              tone={alertLevel(alerts, 'disk', disk.name) ?? 'ok'}
            />
          ))
        )}
      </Section>

      <Section title="Red">
        <Facts
          items={[
            ['Adaptador', net.adapter ? net.adapter.name : NO_VALUE],
            ...(net.adapter?.description ? [['Tarjeta', net.adapter.description] as [string, React.ReactNode]] : []),
            ['Tipo', net.adapter?.kind ? NET_KIND_LABEL[net.adapter.kind] : NO_VALUE],
            ['Enlace', formatLinkSpeed(net.adapter?.linkBps ?? null)],
            ['Bajada', formatRate(net.rxRate)],
            ['Subida', formatRate(net.txRate)],
            ['Latencia', net.latencyMs === null ? NO_VALUE : `${net.latencyMs} ms (1.1.1.1)`]
          ]}
        />
      </Section>
    </>
  )
}

/**
 * Detalle de la salud de una máquina (clic en su icono): las alertas, la gráfica de los últimos 10 minutos de CPU, RAM
 * y red, y todo lo medido (todos los discos, cada GPU, el adaptador de red). Mientras está abierto, las muestras son
 * rápidas.
 */
export function HealthModal({ machine, onClose }: { machine: MachineInfo; onClose(): void }): React.JSX.Element | null {
  const state = useMachineHealth(machine.machineId)
  useHealthWatch(machine.machineId, true)
  if (!state) return null
  const { current, history } = state
  const now = current.at
  return (
    <Modal
      title={`Salud de ${machine.name}`}
      subtitle={current.cpu.model ?? undefined}
      tip="Se mide en esa máquina cada 30 s y, con esta ventana o la tarjeta abiertas, cada pocos segundos. Avisa con la temperatura de la CPU o la GPU a 85 °C, la memoria al 90 % y un disco por debajo del 10 % libre."
      onClose={onClose}
      width="w-[560px]"
    >
      <div className={`${modalBody} flex flex-col gap-4 px-4 py-3.5`}>
        {current.alerts.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {current.alerts.map((alert) => (
              <li key={alert.key} className={HEALTH_TONE_TEXT[alert.level]}>
                {alertText(alert)}
              </li>
            ))}
          </ul>
        )}
        <section aria-label="Últimos 10 minutos" className="grid grid-cols-3 gap-3">
          <Sparkline
            label="CPU"
            value={formatPercent(current.cpu.usage)}
            history={history}
            now={now}
            max={100}
            series={[{ value: (p) => p.cpu, className: 'text-accent' }]}
          />
          <Sparkline
            label="RAM"
            value={formatPercent(current.memory ? percentOf(current.memory.used, current.memory.total) : null)}
            history={history}
            now={now}
            max={100}
            series={[{ value: (p) => p.ram, className: 'text-accent' }]}
          />
          <Sparkline
            label="Red"
            value={
              <>
                <span className="text-accent">↓</span> {formatRate(current.net.rxRate)}{' '}
                <span className="text-status-done">↑</span> {formatRate(current.net.txRate)}
              </>
            }
            history={history}
            now={now}
            max={netScale(history)}
            series={[
              { value: (p) => p.rx, className: 'text-accent' },
              { value: (p) => p.tx, className: 'text-status-done' }
            ]}
          />
        </section>
        <Detail health={current} />
      </div>
      <div className="flex shrink-0 justify-end border-t border-line px-4 py-3">
        <button type="button" className={buttonClass.ghost} onClick={onClose} autoFocus>
          Cerrar
        </button>
      </div>
    </Modal>
  )
}
