// Logo de la herramienta de una cuenta o un agente: recursos oficiales sin modificar, en `assets/` (cada marca pide
// usar su logo tal cual). Un proveedor sin logo en archivo lleva un monograma neutro.
import type { AccountProvider } from '@shared/types'
// Chispa de Claude («Claude Spark - Clay» del kit de prensa de Anthropic), tal cual.
import claudeSparkUrl from '@renderer/assets/claude-spark.svg'
// Icono de Grok tal como lo sirve grok.com (`/images/favicon.svg`), sin modificar.
import grokIconUrl from '@renderer/assets/grok-icon.svg'

/** Recurso de cada proveedor con logo en archivo; los demás van con un monograma en SVG. */
const PROVIDER_LOGOS: Readonly<Partial<Record<AccountProvider, string>>> = {
  claude: claudeSparkUrl,
  grok: grokIconUrl
}

/** Letra del monograma provisional de los proveedores sin logo en archivo. */
const PROVIDER_MONOGRAMS: Readonly<Partial<Record<AccountProvider, string>>> = {}

/**
 * Logo del proveedor de una cuenta, cuadrado. Decorativo por defecto (el nombre de la cuenta ya va al lado); con
 * `label`, lleva ese texto alternativo.
 */
export function ProviderLogo({
  provider,
  size = 14,
  className = '',
  label
}: {
  provider: AccountProvider
  /** Lado en px (por defecto 14). */
  size?: number
  className?: string
  /** Texto alternativo; sin él, decorativo. */
  label?: string
}): React.JSX.Element | null {
  const src = Object.hasOwn(PROVIDER_LOGOS, provider) ? PROVIDER_LOGOS[provider] : undefined
  if (src) {
    return (
      <img
        src={src}
        width={size}
        height={size}
        alt={label ?? ''}
        aria-hidden={label ? undefined : true}
        draggable={false}
        className={`shrink-0 select-none ${className}`}
      />
    )
  }
  const letter = Object.hasOwn(PROVIDER_MONOGRAMS, provider) ? PROVIDER_MONOGRAMS[provider] : undefined
  if (!letter) return null
  // Monograma neutro: la letra en un cuadrado redondeado, del color del texto de alrededor.
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`shrink-0 select-none ${className}`}
    >
      <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <text
        x="8"
        y="11.6"
        textAnchor="middle"
        fontSize="10"
        fontWeight="700"
        fontFamily="ui-sans-serif, system-ui, sans-serif"
        fill="currentColor"
      >
        {letter}
      </text>
    </svg>
  )
}
