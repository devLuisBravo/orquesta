// Iconos de los ajustes del proyecto (mismo estilo que components/icons.tsx).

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

export function PencilIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M10.5 2.5l3 3L6 13H3v-3l7.5-7.5z" />
    </svg>
  )
}

export function TrashIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" />
    </svg>
  )
}

export function PauseIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M6 3.5v9M10 3.5v9" />
    </svg>
  )
}

export function PlayIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M5 3.5l7 4.5-7 4.5z" />
    </svg>
  )
}

export function ArrowLeftIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M13 8H3M7 4L3 8l4 4" />
    </svg>
  )
}

export function FileIcon({ className }: IconProps): React.JSX.Element {
  return (
    <svg {...base} className={className}>
      <path d="M4 2h5l3 3v9H4zM9 2v3h3" />
    </svg>
  )
}
