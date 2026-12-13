// Chip de una cuenta: el logo de su herramienta y su nombre. El mismo en el menú del space, en Ajustes → Cuentas, en
// la vista Agentes y al crear un agente.
import type { AccountProvider } from '@shared/types'
import { ProviderLogo } from '../ui/ProviderLogo'
import { Tooltip } from '../ui/Tooltip'

/** Tinte del chip por proveedor: Claude, su color; los demás, neutro (sin color propio todavía). */
const CHIP_TONE: Readonly<Record<AccountProvider, string>> = {
  claude:
    'text-claude bg-claude/7 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-claude)_36%,transparent)]',
  grok: 'text-fg bg-fg/5 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-fg)_28%,transparent)]'
}

/**
 * Chip «[logo] Trabajo»: contorno tenue en el tono de su IA (el de Claude, o neutro), para no confundirlo con el color
 * del agente.
 */
export function AccountChip({
  name,
  provider = 'claude',
  size = 'sm',
  title,
  className = ''
}: {
  name: string
  /** Herramienta de la cuenta (por defecto, Claude Code). */
  provider?: AccountProvider
  size?: 'xs' | 'sm'
  /** Tooltip (p. ej. el correo y el plan). */
  title?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const dims = size === 'xs' ? 'h-3.5 max-w-[84px] gap-[3px] px-1 text-[9.5px]' : 'h-4 max-w-[140px] gap-1 pr-[5px] pl-1 text-[10.5px]'
  return (
    <Tooltip content={title}>
      <span
        className={`inline-flex min-w-0 shrink-0 items-center rounded font-medium whitespace-nowrap ${CHIP_TONE[provider]} ${dims} ${className}`}
      >
        <ProviderLogo provider={provider} size={size === 'xs' ? 9 : 11} />
        <span className="min-w-0 truncate leading-none">{name}</span>
      </span>
    </Tooltip>
  )
}
