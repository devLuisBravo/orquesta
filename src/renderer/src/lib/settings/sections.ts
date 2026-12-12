// Secciones de los ajustes de Claude Code de un nivel (repo, space o máquina) y su estado resumido (para el índice y la
// pestaña ⚙ Ajustes).
import { LEVEL_CLAUDE_MD_FILES, type ConfigLevelKind } from '@shared/cascade'
import type { ClaudeMdFile, ConfigOverview, SettingsScope } from '@shared/config'

export const SETTINGS_SECTIONS = [
  'claudeMd',
  'newAgents',
  'account',
  'limits',
  'orchestrator',
  'agents',
  'hooks',
  'skills',
  'mcp'
] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export const SECTION_LABELS: Record<SettingsSection, string> = {
  claudeMd: 'CLAUDE.md',
  newAgents: 'Nuevos agentes',
  account: 'Cuenta',
  limits: 'Límites y modelo',
  orchestrator: 'Orquestador',
  agents: 'Agentes',
  hooks: 'Hooks',
  skills: 'Skills',
  mcp: 'MCP'
}

export function isSettingsSection(value: string | null | undefined): value is SettingsSection {
  return typeof value === 'string' && (SETTINGS_SECTIONS as readonly string[]).includes(value)
}

/**
 * Las secciones de un nivel. Sin ajustes por nivel (anfitrión antiguo), las del repo de siempre. Con ellos:
 * - «Nuevos agentes» en los tres niveles; en el space y la máquina sustituye a «Límites y modelo» (que es el settings
 *   del repo);
 * - «Cuenta», solo en esta máquina (las cuentas son suyas).
 */
export function levelSections(kind: ConfigLevelKind, opts: { levels: boolean; local: boolean }): SettingsSection[] {
  if (!opts.levels) return ['claudeMd', 'limits', 'orchestrator', 'agents', 'hooks', 'skills', 'mcp']
  return SETTINGS_SECTIONS.filter((id) => {
    if (id === 'limits') return kind === 'repo'
    if (id === 'account') return opts.local
    return true
  })
}

/** La sección pedida si existe en ese nivel; si no, la primera. */
export function sectionOrDefault(
  value: string | null | undefined,
  available: readonly SettingsSection[] = SETTINGS_SECTIONS
): SettingsSection {
  return isSettingsSection(value) && available.includes(value) ? value : (available[0] ?? 'claudeMd')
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

/** Estado de una sección que sale de los archivos del nivel (no «Nuevos agentes» ni «Cuenta»: van aparte). */
export function sectionStatus(section: SettingsSection, o: ConfigOverview, extra: SectionExtra = {}): SectionStatus {
  switch (section) {
    case 'claudeMd': {
      const main = o.claudeMd.find((e) => e.file !== 'CLAUDE.local.md' && e.exists)
      const local = o.claudeMd.some((e) => e.file === 'CLAUDE.local.md' && e.exists)
      if (!main && !local) return withInherited({ text: 'no existe', tone: 'empty' }, extra.inherited)
      const parts = [main ? `${main.file} ✓` : 'sin CLAUDE.md']
      if (local) parts.push('local ✓')
      return withInherited({ text: parts.join(' · '), tone: main ? 'ok' : 'empty' }, extra.inherited)
    }
    case 'newAgents':
    case 'account':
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
    case 'agents': {
      if (o.agents.length === 0) return withInherited({ text: 'ninguno', tone: 'empty' }, extra.inherited)
      const errors = o.agents.filter((a) => a.error).length
      const text = count(o.agents.length, extra.inherited ? 'propio' : 'agente', extra.inherited ? 'propios' : 'agentes')
      return withInherited(
        errors > 0 ? { text: `${text} · ${errors} con errores`, tone: 'error' } : { text, tone: 'ok' },
        extra.inherited
      )
    }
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
