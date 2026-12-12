// Logo de la herramienta de una cuenta (hoy solo Claude Code). Cada logo es un recurso sin modificar, en `assets/`.
import type { AccountProvider } from '@shared/types'
// Chispa de Claude («Claude Spark - Clay» del kit de prensa de Anthropic), tal cual.
import claudeSparkUrl from '@renderer/assets/claude-spark.svg'

/** Recurso y nombre de cada proveedor. */
const PROVIDER_LOGOS: Readonly<Record<AccountProvider, { src: string; name: string }>> = {
  claude: { src: claudeSparkUrl, name: 'Claude Code' }
}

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
  const logo = Object.hasOwn(PROVIDER_LOGOS, provider) ? PROVIDER_LOGOS[provider] : null
  if (!logo) return null
  return (
    <img
      src={logo.src}
      width={size}
      height={size}
      alt={label ?? ''}
      aria-hidden={label ? undefined : true}
      draggable={false}
      className={`shrink-0 select-none ${className}`}
    />
  )
}
