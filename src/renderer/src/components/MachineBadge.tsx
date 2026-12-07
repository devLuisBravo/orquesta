// Piezas de la interfaz con varias máquinas: el icono por tipo, el punto de estado de la conexión y la etiqueta de
// una máquina. Solo se ven cuando hay más de una (con una, la interfaz queda como siempre).
import type { MachineInfo, MachineKind } from '@shared/types'
import { isMachineOffline, MACHINE_KIND_LABEL, machineTitle } from '@renderer/lib/machines'

interface IconProps {
  className?: string
}

const base = {
  width: 12,
  height: 12,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true
}

function LaptopIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="3" y="3.5" width="10" height="7" rx="1" />
      <path d="M1.5 12.5h13" />
    </svg>
  )
}

function DesktopIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2" y="2.5" width="12" height="8.5" rx="1" />
      <path d="M8 11v2.5M5.5 13.5h5" />
    </svg>
  )
}

function ServerRackIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2.5" y="2.5" width="11" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="11" height="4.5" rx="1" />
      <path d="M5 4.75h.01M5 11.25h.01" />
    </svg>
  )
}

const KIND_ICON: Record<MachineKind, (props: IconProps) => React.JSX.Element> = {
  laptop: LaptopIcon,
  desktop: DesktopIcon,
  server: ServerRackIcon
}

/** Icono por tipo de máquina (sin tipo conocido, el de sobremesa). */
export function MachineKindIcon({ kind, className }: { kind: MachineKind | null; className?: string }): React.JSX.Element {
  const Icon = KIND_ICON[kind ?? 'desktop']
  return (
    <span title={kind ? MACHINE_KIND_LABEL[kind] : undefined} className="inline-flex shrink-0">
      <Icon className={className} />
    </span>
  )
}

/** Punto de 6 px con el estado de la conexión: conectada, conectando o sin conexión (aro). */
export function MachineStatusDot({ machine }: { machine: MachineInfo }): React.JSX.Element {
  const online = machine.status === 'online'
  const connecting = machine.status === 'connecting'
  const cls = online
    ? 'bg-status-done/85'
    : connecting
      ? 'bg-status-working'
      : 'border border-dim'
  return <span className={`inline-block size-1.5 shrink-0 rounded-full ${cls}`} aria-hidden />
}

/** «▭ nombre ·» en 11 px atenuado: la máquina de algo (p. ej. del repo del panel derecho). */
export function MachineLabel({ machine, now }: { machine: MachineInfo; now: number }): React.JSX.Element {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-dim" title={machineTitle(machine, now)}>
      <MachineKindIcon kind={machine.kind} className="size-3" />
      <span className="truncate">{machine.name}</span>
      {isMachineOffline(machine) && <span className="shrink-0 text-[10px]">sin conexión</span>}
    </span>
  )
}
