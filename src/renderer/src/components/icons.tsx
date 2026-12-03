// Iconos SVG en línea (sin dependencias ni recursos remotos).

interface IconProps {
  className?: string
}

const base = {
  width: 14,
  height: 14,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true
}

export function PlusIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  )
}

export function CloseIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  )
}

export function BellIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3L4 11zM6.5 14a1.5 1.5 0 0 0 3 0" />
    </svg>
  )
}

export function GearIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
    </svg>
  )
}

export function BranchIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <circle cx="5" cy="3.5" r="1.5" />
      <circle cx="5" cy="12.5" r="1.5" />
      <circle cx="11" cy="5.5" r="1.5" />
      <path d="M5 5v6M11 7c0 2.5-6 2-6 4" />
    </svg>
  )
}

export function ChevronIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M6 4l4 4-4 4" />
    </svg>
  )
}

export function FolderIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.5 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7z" />
    </svg>
  )
}

export function RobotIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="3" y="5" width="10" height="8" rx="2" />
      <path d="M8 2.5V5M1.5 8.5v2M14.5 8.5v2" />
      <circle cx="6" cy="9" r="0.6" fill="currentColor" />
      <circle cx="10" cy="9" r="0.6" fill="currentColor" />
    </svg>
  )
}

export function ServerIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2.5" y="2.5" width="11" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="11" height="4.5" rx="1" />
      <path d="M5 4.75h.01M5 11.25h.01" />
    </svg>
  )
}

/** Dividir: abrir al lado. */
export function SplitIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M8 3v10" />
    </svg>
  )
}

export function MaximizeIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />
    </svg>
  )
}

export function RestoreIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5 14 2M6.5 9.5 2 14" />
    </svg>
  )
}

/** Apagar: cerrar el agente (no solo el panel). */
export function PowerIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M8 2v6" />
      <path d="M4.8 4.2a5 5 0 1 0 6.4 0" />
    </svg>
  )
}

export function PencilIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M10.5 3.5l2 2L6 12H4v-2l6.5-6.5zM9.5 4.5l2 2" />
    </svg>
  )
}

/** Tres puntos: «más opciones». */
export function DotsIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M4 8h.01M8 8h.01M12 8h.01" strokeWidth={2.5} />
    </svg>
  )
}

/** Luna: agente dormido (se puede reanudar). */
export function MoonIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z" />
    </svg>
  )
}

/** Papelera: eliminar de Orquesta. */
export function TrashIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5" />
    </svg>
  )
}

/** Bandeja: agentes de todos los proyectos. */
export function InboxIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M2 9l1.8-5.5h8.4L14 9v3.5H2V9zM2 9h3.5l1 1.5h3l1-1.5H14" />
    </svg>
  )
}

export function MicIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="6" y="2" width="4" height="7.5" rx="2" />
      <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5" />
    </svg>
  )
}
