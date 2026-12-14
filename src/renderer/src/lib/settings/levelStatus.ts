// Estado de cada sección de un nivel en el índice, con lo heredado: «2 propios · 3 heredados». Puro.
import { CASCADE_SECTIONS, type CascadeSection, type CascadeView } from '@shared/cascade'
import type { ConfigOverview } from '@shared/config'
import { levelDefaultsStatus } from '../levelDefaults'
import { inheritedOrchestrators, inheritedState, usedInheritedCount } from './inherited'
import { sectionStatus, type SectionStatus, type SettingsSection } from './sections'

function isCascadeSection(section: SettingsSection): section is SettingsSection & CascadeSection {
  return (CASCADE_SECTIONS as readonly string[]).includes(section)
}

/** Heredados de una sección que llegan a los agentes; undefined si la sección no hereda. */
export function inheritedCountOf(section: SettingsSection, cascade: CascadeView | null): number | undefined {
  if (!cascade) return undefined
  if (section === 'claudeMd') return cascade.claudeMd.length
  if (section === 'instructions') return cascade.agentsMd?.length ?? 0
  if (section === 'orchestrator') return inheritedOrchestrators(cascade).filter((i) => inheritedState(i) === 'used').length
  if (isCascadeSection(section)) return usedInheritedCount(cascade, section)
  return undefined
}

/**
 * Estado de una sección: de los archivos del nivel y lo heredado; «Nuevos agentes», de la cascada; «Cuenta», el texto
 * que se le pase. null mientras falta lo que necesita.
 */
export function levelSectionStatus(
  section: SettingsSection,
  overview: ConfigOverview | null,
  cascade: CascadeView | null,
  accountText: string | null = null,
  /** Estado de «Copia en GitHub» (lo da `useBackupStatus`). */
  backupStatus: SectionStatus | null = null
): SectionStatus | null {
  if (section === 'backup') return backupStatus
  if (section === 'docs') return null
  if (section === 'newAgents') return cascade ? { text: levelDefaultsStatus(cascade.agentDefaults), tone: 'ok' } : null
  if (section === 'account') return accountText ? { text: accountText, tone: 'ok' } : null
  // Los de Grok van en `orquesta.json`, no en la cascada: el índice no dice nada de ellos.
  if (section === 'grokNewAgents') return null
  if (!overview) return null
  return sectionStatus(section, overview, { inherited: inheritedCountOf(section, cascade) })
}
