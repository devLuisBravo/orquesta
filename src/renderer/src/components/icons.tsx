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

/** Terminal (vista «Terminales» del centro). */
export function TerminalIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M5 6.5l2 1.5-2 1.5M8.5 10h2.5" />
    </svg>
  )
}

/** Diana (vista «Foco» del centro: lo que te necesita). */
export function FocusIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <circle cx="8" cy="8" r="5.8" />
      <circle cx="8" cy="8" r="2" fill="currentColor" />
    </svg>
  )
}

/** Cuatro tarjetas (vista «Agentes» del centro). */
export function CardsIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2" y="2.5" width="5" height="5" rx="1" />
      <rect x="9" y="2.5" width="5" height="5" rx="1" />
      <rect x="2" y="8.5" width="5" height="5" rx="1" />
      <rect x="9" y="8.5" width="5" height="5" rx="1" />
    </svg>
  )
}

export function GearIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      {/* Rueda dentada de 8 dientes (raíz r=5, punta r=6.5) con el eje en el centro. */}
      <path d="M6.88 3.13L7.04 1.57h1.92l.16 1.56A5 5 0 0 1 10.65 3.76l1.22-.99 1.36 1.36-.99 1.22A5 5 0 0 1 12.87 6.88l1.56.16v1.92l-1.56.16A5 5 0 0 1 12.24 10.65l.99 1.22-1.36 1.36-1.22-.99A5 5 0 0 1 9.12 12.87l-.16 1.56H7.04l-.16-1.56A5 5 0 0 1 5.35 12.24l-1.22.99-1.36-1.36.99-1.22A5 5 0 0 1 3.13 9.12l-1.56-.16V7.04l1.56-.16A5 5 0 0 1 3.76 5.35l-.99-1.22 1.36-1.36 1.22.99A5 5 0 0 1 6.88 3.13z" />
      <circle cx="8" cy="8" r="2" />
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

/** Ventana con una columna a la izquierda: plegar y desplegar la columna izquierda. */
export function PanelLeftIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M6 3v10" />
    </svg>
  )
}

/** Ventana con una columna a la derecha: plegar y desplegar el panel derecho. */
export function PanelRightIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M10 3v10" />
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

/** Candado: sesión y credenciales (cerrar sesión, «Orquesta no las ve»). */
export function LockIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M4 7.5h8v6H4zM5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  )
}

/** Marca de comprobación: hecho. */
export function CheckIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M3.5 8.5l3 3 6-7" />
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

/**
 * Robot simplificado para tamaños pequeños (12-14 px): cabeza, antena y dos ojos, sin orejas. Hueco:
 * contorno con los ojos rellenos.
 */
export function RobotSmallIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2.75" y="6.25" width="10.5" height="7" rx="2.25" />
      <path d="M8 3.25v3" />
      <circle cx="8" cy="2.4" r="1" fill="currentColor" stroke="none" />
      <circle cx="5.75" cy="9.75" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="10.25" cy="9.75" r="1.05" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** El mismo robot macizo: cabeza rellena con los ojos calados. */
export function RobotSolidIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path
        d="M4.5 5.5h7A2.5 2.5 0 0 1 14 8v3.5a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 2 11.5V8a2.5 2.5 0 0 1 2.5-2.5zM4.6 9.75a1.15 1.15 0 1 0 2.3 0a1.15 1.15 0 1 0-2.3 0zM9.1 9.75a1.15 1.15 0 1 0 2.3 0a1.15 1.15 0 1 0-2.3 0z"
        fill="currentColor"
        fillRule="evenodd"
        stroke="none"
      />
      <path d="M8 3.25v2.5" />
      <circle cx="8" cy="2.4" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** Copiar al portapapeles. */
export function CopyIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
    </svg>
  )
}

/** Volver a empezar (otro código, volver a comprobar). */
export function RestartIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M2.75 8a5.25 5.25 0 1 0 1.6-3.77M2.5 2.5v3h3" />
    </svg>
  )
}

/** Un dispositivo de escritorio emparejado (pantalla con pie). */
/** Este equipo (el de esta ventana). */
/** Copia en GitHub (una nube). */
export function CloudIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M4.5 12.25h7a2.75 2.75 0 0 0 .4-5.47A4 4 0 0 0 4.2 7.6 2.33 2.33 0 0 0 4.5 12.25Z" />
    </svg>
  )
}

export function HomeIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M2.75 7.25 8 2.75l5.25 4.5M4.25 6v7.25h7.5V6" />
    </svg>
  )
}

export function MonitorIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="2" y="2.75" width="12" height="8" rx="1.25" />
      <path d="M6 13.5h4M8 10.75v2.75" />
    </svg>
  )
}

/** Un dispositivo web emparejado (navegador). */
export function GlobeIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M2.25 8h11.5M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75M8 2.25C6.4 3.85 5.6 5.75 5.6 8s.8 4.15 2.4 5.75" />
    </svg>
  )
}

/** Desconectar (enchufe suelto). */
export function UnplugIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M6 2.5v2.5M10 2.5v2.5M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0V5zM8 11v2.5M2.5 2.5l11 11" />
    </svg>
  )
}

/** Red (equipos de Tailscale). */
export function NetworkIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <circle cx="8" cy="3.5" r="1.75" />
      <circle cx="3.5" cy="12.5" r="1.75" />
      <circle cx="12.5" cy="12.5" r="1.75" />
      <path d="M7.1 5l-2.7 5.9M8.9 5l2.7 5.9M5.25 12.5h5.5" />
    </svg>
  )
}

/** Dos deslizadores: ajustes generales. */
export function SlidersIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M13.5 4.75H8M8 11.25H2.5" />
      <circle cx="5" cy="4.75" r="2" />
      <circle cx="11" cy="11.25" r="2" />
    </svg>
  )
}

/** Persona: cuentas. */
export function UserIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <circle cx="8" cy="5" r="2.75" />
      <path d="M3 13.5c0-2.6 2.25-4.5 5-4.5s5 1.9 5 4.5" />
    </svg>
  )
}

/** Altavoz con ondas: sonido. */
export function SpeakerIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M2.5 6.25h2.25L8 3.5v9L4.75 9.75H2.5z" />
      <path d="M10.5 6a2.75 2.75 0 0 1 0 4M12.25 4.25a5.25 5.25 0 0 1 0 7.5" />
    </svg>
  )
}

/** Teclado: atajos. */
export function KeyboardIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <rect x="1.75" y="4" width="12.5" height="8" rx="1.5" />
      <path d="M4.25 6.75h.01M6.75 6.75h.01M9.25 6.75h.01M11.75 6.75h.01M5.5 9.5h5" />
    </svg>
  )
}

/** Pulso: salud de una máquina (CPU, memoria, discos y red). */
export function PulseIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M1.5 8.5h2.75l1.5-4 3 7.5 1.75-5 1 1.5h3" />
    </svg>
  )
}
