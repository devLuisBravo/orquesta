import { SHAPE_WORD, type FocusShape } from '@renderer/lib/focus'

/**
 * Forma de un estado (16 px): Te necesita, círculo lleno naranja; Error, rombo rojo; Listo, círculo con ✓ verde;
 * Trabajando, círculo con un cuarto relleno (sin color); Visto, punto tenue; Dormido, aro vacío. Nunca solo color.
 */
export function StateShape({ shape, size = 16, label }: { shape: FocusShape; size?: number; label?: boolean }): React.JSX.Element {
  const a11y = label ? { role: 'img', 'aria-label': SHAPE_WORD[shape] } : { 'aria-hidden': true as const }
  const common = { width: size, height: size, viewBox: '0 0 16 16', ...a11y }
  switch (shape) {
    case 'needs':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5" fill="var(--color-needs)" />
        </svg>
      )
    case 'error':
      return (
        <svg {...common}>
          <path d="M8 2.2 13.8 8 8 13.8 2.2 8Z" fill="var(--color-error)" />
        </svg>
      )
    case 'done':
      return (
        <svg {...common} fill="none" stroke="var(--color-done)" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="5.6" />
          <path d="M5.4 8.2 7.2 10l3.4-3.8" />
        </svg>
      )
    case 'working':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.4" fill="none" stroke="currentColor" strokeWidth={1.5} />
          <path d="M8 8V2.6A5.4 5.4 0 0 1 13.4 8Z" fill="currentColor" />
        </svg>
      )
    case 'seen':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="3" fill="var(--color-dim)" />
        </svg>
      )
    case 'asleep':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="4.8" fill="none" stroke="var(--color-dim)" strokeWidth={1.5} />
        </svg>
      )
  }
}
