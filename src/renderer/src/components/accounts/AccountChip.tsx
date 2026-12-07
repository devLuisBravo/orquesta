// Marca de Claude (el ✻ de Claude Code, sin logotipos) y chip de una cuenta: los mismos en el bloque de
// cuentas, en Ajustes → Cuentas, en las tarjetas de los agentes y al crear uno.

/** ✻ en el color de Claude. Decorativa: el nombre de la cuenta va al lado. */
export function ClaudeMark({ className = '' }: { className?: string }): React.JSX.Element {
  return (
    <span aria-hidden className={`shrink-0 leading-none text-claude ${className}`}>
      ✻
    </span>
  )
}

/** ✻ en un círculo (lista de cuentas y asistente). */
export function ClaudeLogo({ size = 28, className = '' }: { size?: number; className?: string }): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-raised font-semibold text-claude shadow-[inset_0_0_0_1px_var(--color-line)] ${className}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.46) }}
    >
      ✻
    </span>
  )
}

/** Chip «✻ Trabajo»: contorno tenue en el color de Claude, para no confundirlo con el color del agente. */
export function AccountChip({
  name,
  size = 'sm',
  title,
  className = ''
}: {
  name: string
  size?: 'xs' | 'sm'
  title?: string
  className?: string
}): React.JSX.Element {
  const dims = size === 'xs' ? 'h-3.5 max-w-[84px] gap-[3px] px-1 text-[9.5px]' : 'h-4 max-w-[140px] gap-[3px] pr-[5px] pl-1 text-[10.5px]'
  return (
    <span
      title={title}
      className={`inline-flex min-w-0 shrink-0 items-center rounded font-medium whitespace-nowrap text-claude bg-claude/7 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-claude)_36%,transparent)] ${dims} ${className}`}
    >
      <span aria-hidden className={size === 'xs' ? 'text-[9px] leading-none' : 'text-[10px] leading-none'}>
        ✻
      </span>
      <span className="min-w-0 truncate leading-none">{name}</span>
    </span>
  )
}
