// Iconos de Foco (trazo de 1,5 px a 16 px, como `icons.tsx`).

interface IconProps {
  size?: number
}

const svg = (size: number): React.SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true
})

export function CheckSmall({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)} strokeWidth={1.6}>
      <path d="m3.5 8.4 3 3 6-6.6" />
    </svg>
  )
}

export function InfoIcon({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 7.4v3.6M8 5.1v.1" />
    </svg>
  )
}

export function LaterIcon({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <path d="M8 3v8.5M4.5 8.2 8 11.6l3.5-3.4M3.5 13.6h9" />
    </svg>
  )
}

export function AssistIcon({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <path d="M8 1.8c.5 3.2 1.4 4.6 4.6 5.2-3.2.6-4.1 2-4.6 5.2-.5-3.2-1.4-4.6-4.6-5.2C6.6 6.4 7.5 5 8 1.8Z" />
      <path d="M12.6 11.2v3M11.1 12.7h3" />
    </svg>
  )
}

export function BackIcon({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <path d="M6.5 4 2.8 7.7l3.7 3.7M3 7.7h7.2a3.2 3.2 0 0 1 0 6.4H9" />
    </svg>
  )
}

export function DotsH({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)} stroke="none" fill="currentColor">
      <circle cx="3.5" cy="8" r="1.3" />
      <circle cx="8" cy="8" r="1.3" />
      <circle cx="12.5" cy="8" r="1.3" />
    </svg>
  )
}

export function SearchIcon({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <circle cx="7" cy="7" r="4.6" />
      <path d="m10.5 10.5 3.3 3.3" />
    </svg>
  )
}

export function PlusSmall({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  )
}

export function CloseSmall({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <path d="m4 4 8 8M12 4l-8 8" />
    </svg>
  )
}

export function TermIcon({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" />
      <path d="m4.8 6.4 2 1.6-2 1.6M8.6 10h2.6" />
    </svg>
  )
}

export function Chevron({ dir, size = 12 }: IconProps & { dir: 'up' | 'down' | 'right' }): React.JSX.Element {
  const d = dir === 'up' ? 'm4 9.5 4-4 4 4' : dir === 'down' ? 'm4 6.5 4 4 4-4' : 'm6 4 4 4-4 4'
  return (
    <svg {...svg(size)}>
      <path d={d} />
    </svg>
  )
}

export function MicSmall({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <rect x="5.6" y="1.8" width="4.8" height="8" rx="2.4" />
      <path d="M3.4 7.8a4.6 4.6 0 0 0 9.2 0M8 12.4v1.8" />
    </svg>
  )
}
