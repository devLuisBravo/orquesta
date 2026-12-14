// Chips de las IAs que leen una sección común (logo o inicial), con sus diferencias en el tooltip; y el título de un
// grupo del índice de secciones («Común» o el de una IA, con su logo).
import type { SectionGroup, SectionReader, SettingsSection } from '@renderer/lib/settings/sections'
import { sectionGroupTitle } from '@renderer/lib/settings/sections'
import { ProviderLogo } from '../ui/ProviderLogo'
import { Tooltip } from '../ui/Tooltip'

export function ProviderChips({
  readers,
  decorative = false
}: {
  readers: readonly SectionReader[]
  /** Dentro de un botón (el índice): solo el tooltip, sin nombre accesible que se sume al del botón. */
  decorative?: boolean
}): React.JSX.Element | null {
  if (readers.length === 0) return null
  return (
    <span className="flex shrink-0 items-center gap-1">
      {readers.map((r) => (
        <Tooltip key={r.provider} content={r.tip} maxWidth={320}>
          <span
            className="inline-flex text-dim"
            aria-label={decorative ? undefined : r.tip}
            aria-hidden={decorative ? true : undefined}
            role={decorative ? undefined : 'img'}
          >
            <ProviderLogo provider={r.provider} size={12} />
          </span>
        </Tooltip>
      ))}
    </span>
  )
}

/** Lo avanzado (con jerga: hooks, MCP), al final de su grupo y bajo «Avanzado». */
const ADVANCED: readonly SettingsSection[] = ['hooks', 'mcp']

/** Las secciones de un grupo con lo avanzado al final; `advancedFrom`: el índice de la primera avanzada (o -1). */
export function splitAdvanced(sections: readonly SettingsSection[]): { sections: SettingsSection[]; advancedFrom: number } {
  const basic = sections.filter((id) => !ADVANCED.includes(id))
  const advanced = sections.filter((id) => ADVANCED.includes(id))
  return { sections: [...basic, ...advanced], advancedFrom: advanced.length > 0 ? basic.length : -1 }
}

/** Separador «Avanzado» dentro de la lista de un grupo (no es una opción: sin rol para los lectores). */
export function AdvancedLabel(): React.JSX.Element {
  return (
    <li role="presentation" className="px-3 pt-2.5 pb-1 text-[12px] leading-4 text-dim">
      Avanzado
    </li>
  )
}

/** Título de un grupo del índice; nada sin grupos. */
export function SectionGroupTitle({ id }: { id: SectionGroup['id'] }): React.JSX.Element | null {
  const title = sectionGroupTitle(id)
  if (!title) return null
  return (
    <span className="flex items-center gap-1.5 px-3 pt-3 pb-1.5 text-[12px] leading-4 font-semibold text-dim">
      {id !== null && id !== 'common' && <ProviderLogo provider={id} size={12} />}
      {title}
    </span>
  )
}
