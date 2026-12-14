// Iconos de los componentes compartidos (trazo de 1,5 px a 16 px, como `icons.tsx`).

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

export function CloseSmall({ size = 16 }: IconProps): React.JSX.Element {
  return (
    <svg {...svg(size)}>
      <path d="m4 4 8 8M12 4l-8 8" />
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
