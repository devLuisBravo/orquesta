// Secciones de los ajustes de un nivel (repo, space o máquina) y su estado resumido (para el índice y la pestaña
// ⚙ Ajustes). Con ajustes por IA en el anfitrión, en grupos: «Común» (lo que leen todas) y uno por cada IA que tengas.
import { LEVEL_CLAUDE_MD_FILES, type ConfigLevelKind } from '@shared/cascade'
import type { AgentFileSummary, ClaudeMdFile, ConfigOverview, SettingsScope } from '@shared/config'
import { DEFAULT_PROVIDER, PROVIDER_INFO, PROVIDERS, providersReading, type ProviderId, type SettingsSurface } from '@shared/providers'

export const SETTINGS_SECTIONS = [
  'claudeMd',
  'newAgents',
  'account',
  'limits',
  'orchestrator',
  'agents',
  'hooks',
  'skills',
  'mcp',
  'instructions',
  'grokNewAgents',
  'grokAgents',
  'backup',
  'docs'
] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export const SECTION_LABELS: Record<SettingsSection, string> = {
  instructions: 'Instrucciones',
  claudeMd: 'CLAUDE.md',
  newAgents: 'Nuevos agentes',
  account: 'Cuenta',
  limits: 'Límites y modelo',
  orchestrator: 'Orquestador',
  agents: 'Agentes',
  hooks: 'Hooks',
  skills: 'Skills',
  mcp: 'MCP',
  grokNewAgents: 'Nuevos agentes',
  grokAgents: 'Subagentes',
  backup: 'Copia en GitHub',
  docs: 'Docs'
}

/** Nombre en el índice: en los grupos por IA, los agentes de `.claude/agents` son «Subagentes» (como los de Grok). */
export function sectionLabel(section: SettingsSection, grouped: boolean): string {
  return grouped && section === 'agents' ? 'Subagentes' : SECTION_LABELS[section]
}

export function isSettingsSection(value: string | null | undefined): value is SettingsSection {
  return typeof value === 'string' && (SETTINGS_SECTIONS as readonly string[]).includes(value)
}

export interface LevelSectionOptions {
  /** El anfitrión tiene ajustes por nivel (`CAP_CONFIG_LEVELS`). */
  levels: boolean
  /** Es la máquina de esta ventana (las cuentas son suyas). */
  local: boolean
  /** El anfitrión tiene ajustes por IA (`CAP_PROVIDER_SETTINGS`): grupos «Común» y por IA. */
  providerSettings?: boolean
  /** Las IAs que tienes en esa máquina (`settingsProviders`); vacío o sin él, Claude. */
  providers?: readonly ProviderId[]
  /** El anfitrión tiene la copia en GitHub (`CAP_BACKUP`): «Copia en GitHub» al final del primer grupo, solo en un repo. */
  backup?: boolean
  /** El anfitrión tiene docs por nivel (`CAP_DOCS`): «Docs» al final del primer grupo, en cada nivel. */
  docs?: boolean
}

/** Un grupo del índice: `common`, el de una IA o, sin ajustes por IA, `null` (una sola lista, sin título). */
export interface SectionGroup {
  id: 'common' | ProviderId | null
  sections: SettingsSection[]
}

const LEGACY_SECTIONS: readonly SettingsSection[] = ['claudeMd', 'limits', 'orchestrator', 'agents', 'hooks', 'skills', 'mcp']
const LEVELS_SECTIONS: readonly SettingsSection[] = [
  'claudeMd',
  'newAgents',
  'account',
  'limits',
  'orchestrator',
  'agents',
  'hooks',
  'skills',
  'mcp'
]
const COMMON_SECTIONS: readonly SettingsSection[] = ['instructions', 'account', 'skills', 'mcp', 'hooks']
const PROVIDER_SECTIONS: Readonly<Record<ProviderId, readonly SettingsSection[]>> = {
  claude: ['claudeMd', 'newAgents', 'limits', 'orchestrator', 'agents'],
  grok: ['grokNewAgents', 'grokAgents']
}

/**
 * ¿Existe esa sección en ese nivel? «Límites y modelo» es el settings del repo; «Cuenta», solo en esta máquina; los
 * subagentes de Grok, solo en un repo (Grok no los busca más arriba).
 */
function inLevel(id: SettingsSection, kind: ConfigLevelKind, local: boolean): boolean {
  if (id === 'limits' || id === 'grokAgents') return kind === 'repo'
  if (id === 'account') return local
  return true
}

/**
 * Las secciones de un nivel, en grupos. Sin ajustes por nivel (anfitrión antiguo), las del repo de siempre. Con ellos
 * y sin ajustes por IA, las de siempre con «Nuevos agentes» y «Cuenta». Con ajustes por IA: «Común» (Instrucciones,
 * Cuenta, Skills, MCP y Hooks) y debajo un grupo por cada IA que tengas, en el orden de `PROVIDERS`.
 */
export function levelSectionGroups(kind: ConfigLevelKind, opts: LevelSectionOptions): SectionGroup[] {
  const groups = sectionGroupsWithoutBackup(kind, opts)
  if (opts.backup && kind === 'repo' && groups[0]) groups[0] = { ...groups[0], sections: [...groups[0].sections, 'backup'] }
  if (opts.docs && opts.levels && groups[0]) groups[0] = { ...groups[0], sections: [...groups[0].sections, 'docs'] }
  return groups
}

function sectionGroupsWithoutBackup(kind: ConfigLevelKind, opts: LevelSectionOptions): SectionGroup[] {
  if (!opts.levels) return [{ id: null, sections: [...LEGACY_SECTIONS] }]
  const keep = (ids: readonly SettingsSection[]): SettingsSection[] => ids.filter((id) => inLevel(id, kind, opts.local))
  if (!opts.providerSettings) return [{ id: null, sections: keep(LEVELS_SECTIONS) }]
  const had = PROVIDERS.filter((p) => opts.providers?.includes(p))
  const providers = had.length > 0 ? had : [DEFAULT_PROVIDER]
  const groups: SectionGroup[] = [{ id: 'common', sections: keep(COMMON_SECTIONS) }]
  for (const provider of providers) {
    const sections = keep(PROVIDER_SECTIONS[provider])
    if (sections.length > 0) groups.push({ id: provider, sections })
  }
  return groups
}

/** Las secciones de un nivel, en el orden del índice. */
export function levelSections(kind: ConfigLevelKind, opts: LevelSectionOptions): SettingsSection[] {
  return levelSectionGroups(kind, opts).flatMap((g) => g.sections)
}

/** Lo que lee cada sección común (para sus chips). */
const SECTION_SURFACES: Partial<Record<SettingsSection, SettingsSurface>> = {
  instructions: 'instructions',
  skills: 'skills',
  mcp: 'mcp',
  hooks: 'hooks'
}

/** Un chip de una sección común: una IA que la lee y, si la lee distinto, en qué (para su tooltip). */
export interface SectionReader {
  provider: ProviderId
  tip: string
}

/** Las IAs que tienes y leen esa sección (chips de «Común»); ninguna en las que no son comunes. */
export function sectionReaders(section: SettingsSection, providers: readonly ProviderId[]): SectionReader[] {
  const surface = SECTION_SURFACES[section]
  if (!surface) return []
  return providersReading(surface)
    .filter((p) => providers.includes(p))
    .map((provider) => {
      const info = PROVIDER_INFO[provider]
      const note = info.settingsSurfaces[surface]?.note ?? null
      return { provider, tip: note ? `${info.name}: ${note}` : `Lo lee ${info.name}` }
    })
}

/** Título de un grupo del índice. */
export function sectionGroupTitle(id: SectionGroup['id']): string | null {
  if (id === null) return null
  return id === 'common' ? 'Común' : PROVIDER_INFO[id].name
}

/** La sección pedida si existe en ese nivel; si no, la primera. */
export function sectionOrDefault(
  value: string | null | undefined,
  available: readonly SettingsSection[] = SETTINGS_SECTIONS
): SettingsSection {
  return isSettingsSection(value) && available.includes(value) ? value : (available[0] ?? 'claudeMd')
}

/** «Pasar a AGENTS.md»: el nivel tiene un CLAUDE.md propio (no el puente) que solo lee Claude. */
export function showMigrateNotice(overview: ConfigOverview | null): boolean {
  return overview?.instructions?.canMigrate === true
}

/** El CLAUDE.md del nivel ya solo remite a AGENTS.md (se dice en corto en la pestaña de Claude). */
export function claudeMdIsBridge(overview: ConfigOverview | null): boolean {
  return overview?.instructions?.claudeMdIsBridge === true
}

export interface SectionStatus {
  text: string
  /** ok = existe y sin errores; empty = no hay nada; error = algún archivo con errores. */
  tone: 'ok' | 'empty' | 'error'
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

export function scopeFileName(scope: SettingsScope): string {
  return scope === 'shared' ? 'settings.json' : 'settings.local.json'
}

/** El CLAUDE.md principal: el que exista (raíz primero); si no hay ninguno, `CLAUDE.md`. */
export function mainClaudeMdFile(overview: ConfigOverview | null): ClaudeMdFile {
  const entries = overview?.claudeMd ?? []
  if (entries.some((e) => e.file === 'CLAUDE.md' && e.exists)) return 'CLAUDE.md'
  if (entries.some((e) => e.file === '.claude/CLAUDE.md' && e.exists)) return '.claude/CLAUDE.md'
  return 'CLAUDE.md'
}

/** ¿Ese nivel tiene ese CLAUDE.md? (fuera del repo, solo `CLAUDE.md`). */
export function levelHasClaudeMd(kind: ConfigLevelKind, file: ClaudeMdFile): boolean {
  return LEVEL_CLAUDE_MD_FILES[kind].includes(file)
}

/** Lo que el índice añade a una sección con lo heredado: «· 3 heredados». */
export interface SectionExtra {
  /** Heredados que llegan a los agentes (sin los sustituidos ni los quitados). */
  inherited?: number
}

function withInherited(status: SectionStatus, inherited: number | undefined, feminine = false): SectionStatus {
  if (!inherited) return status
  const text = feminine ? count(inherited, 'heredada', 'heredadas') : count(inherited, 'heredado', 'heredados')
  return status.tone === 'empty'
    ? { text, tone: 'ok' }
    : { text: `${status.text} · ${text}`, tone: status.tone }
}

function agentsStatus(agents: readonly AgentFileSummary[], inherited: number | undefined): SectionStatus {
  if (agents.length === 0) return withInherited({ text: 'ninguno', tone: 'empty' }, inherited)
  const errors = agents.filter((a) => a.error).length
  const text = count(agents.length, inherited ? 'propio' : 'agente', inherited ? 'propios' : 'agentes')
  return withInherited(
    errors > 0 ? { text: `${text} · ${errors} con errores`, tone: 'error' } : { text, tone: 'ok' },
    inherited
  )
}

/** Estado de una sección que sale de los archivos del nivel (no «Nuevos agentes» ni «Cuenta»: van aparte). */
export function sectionStatus(section: SettingsSection, o: ConfigOverview, extra: SectionExtra = {}): SectionStatus {
  switch (section) {
    case 'instructions': {
      const i = o.instructions
      if (!i) return { text: '…', tone: 'empty' }
      if (i.agentsMd) return withInherited({ text: 'AGENTS.md ✓', tone: 'ok' }, extra.inherited)
      if (i.canMigrate) {
        const inherited = extra.inherited ? ` · ${count(extra.inherited, 'heredado', 'heredados')}` : ''
        return { text: `solo en CLAUDE.md${inherited}`, tone: 'empty' }
      }
      return withInherited({ text: 'no existe', tone: 'empty' }, extra.inherited)
    }
    case 'claudeMd': {
      const main = o.claudeMd.find((e) => e.file !== 'CLAUDE.local.md' && e.exists)
      const local = o.claudeMd.some((e) => e.file === 'CLAUDE.local.md' && e.exists)
      if (!main && !local) return withInherited({ text: 'no existe', tone: 'empty' }, extra.inherited)
      const bridge = main?.file === 'CLAUDE.md' && claudeMdIsBridge(o)
      const parts = [bridge ? 'remite a AGENTS.md' : main ? `${main.file} ✓` : 'sin CLAUDE.md']
      if (local) parts.push('local ✓')
      return withInherited({ text: parts.join(' · '), tone: main ? 'ok' : 'empty' }, extra.inherited)
    }
    case 'newAgents':
    case 'grokNewAgents':
    case 'account':
    case 'backup':
    case 'docs':
      return { text: '…', tone: 'empty' }
    case 'limits': {
      const withError = o.settings.find((s) => s.error)
      if (withError) return { text: `error en ${scopeFileName(withError.scope)}`, tone: 'error' }
      const existing = o.settings.filter((s) => s.exists).map((s) => scopeFileName(s.scope))
      if (existing.length === 0) return { text: 'sin settings', tone: 'empty' }
      return { text: existing.join(' · '), tone: 'ok' }
    }
    case 'orchestrator':
      if (!o.orchestrator) return extra.inherited ? { text: 'heredado', tone: 'ok' } : { text: 'no existe', tone: 'empty' }
      if (o.orchestrator.error) return { text: 'con errores', tone: 'error' }
      return { text: `${o.orchestrator.name ?? 'orquestador'} ✓`, tone: 'ok' }
    case 'agents':
      return agentsStatus(o.agents, extra.inherited)
    case 'grokAgents':
      return agentsStatus(o.grokAgents ?? [], undefined)
    case 'hooks': {
      const active = o.hooks.length
      const disabled = o.disabledHooks.length
      if (active === 0 && disabled === 0) return withInherited({ text: 'ninguno', tone: 'empty' }, extra.inherited)
      const parts = [count(active, 'hook', 'hooks')]
      if (disabled > 0) parts.push(count(disabled, 'desactivado', 'desactivados'))
      return withInherited({ text: parts.join(' · '), tone: 'ok' }, extra.inherited)
    }
    case 'skills': {
      if (o.skills.length === 0) return withInherited({ text: 'ninguna', tone: 'empty' }, extra.inherited, true)
      const errors = o.skills.filter((s) => s.error).length
      const text = count(o.skills.length, extra.inherited ? 'propia' : 'skill', extra.inherited ? 'propias' : 'skills')
      return withInherited(
        errors > 0 ? { text: `${text} · ${errors} con errores`, tone: 'error' } : { text, tone: 'ok' },
        extra.inherited,
        true
      )
    }
    case 'mcp': {
      if (o.mcp.error) return { text: 'con errores', tone: 'error' }
      if (!o.mcp.exists) return withInherited({ text: 'no existe', tone: 'empty' }, extra.inherited)
      return withInherited(
        {
          text: count(o.mcp.servers.length, 'servidor', 'servidores'),
          tone: o.mcp.servers.length > 0 ? 'ok' : 'empty'
        },
        extra.inherited
      )
    }
  }
}
