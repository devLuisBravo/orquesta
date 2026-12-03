// Secciones de los ajustes del proyecto y su estado resumido (para la pestaña ⚙ Ajustes).
import type { ClaudeMdFile, ProjectConfigOverview, SettingsScope } from '@shared/config'

export const SETTINGS_SECTIONS = ['claudeMd', 'limits', 'orchestrator', 'agents', 'hooks', 'skills', 'mcp'] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export const SECTION_LABELS: Record<SettingsSection, string> = {
  claudeMd: 'CLAUDE.md',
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

export function sectionOrDefault(value: string | null | undefined): SettingsSection {
  return isSettingsSection(value) ? value : 'claudeMd'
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
export function mainClaudeMdFile(overview: ProjectConfigOverview | null): ClaudeMdFile {
  const entries = overview?.claudeMd ?? []
  if (entries.some((e) => e.file === 'CLAUDE.md' && e.exists)) return 'CLAUDE.md'
  if (entries.some((e) => e.file === '.claude/CLAUDE.md' && e.exists)) return '.claude/CLAUDE.md'
  return 'CLAUDE.md'
}

export function sectionStatus(section: SettingsSection, o: ProjectConfigOverview): SectionStatus {
  switch (section) {
    case 'claudeMd': {
      const main = o.claudeMd.find((e) => e.file !== 'CLAUDE.local.md' && e.exists)
      const local = o.claudeMd.some((e) => e.file === 'CLAUDE.local.md' && e.exists)
      if (!main && !local) return { text: 'no existe', tone: 'empty' }
      const parts = [main ? `${main.file} ✓` : 'sin CLAUDE.md']
      if (local) parts.push('local ✓')
      return { text: parts.join(' · '), tone: main ? 'ok' : 'empty' }
    }
    case 'limits': {
      const withError = o.settings.find((s) => s.error)
      if (withError) return { text: `error en ${scopeFileName(withError.scope)}`, tone: 'error' }
      const existing = o.settings.filter((s) => s.exists).map((s) => scopeFileName(s.scope))
      if (existing.length === 0) return { text: 'sin settings', tone: 'empty' }
      return { text: existing.join(' · '), tone: 'ok' }
    }
    case 'orchestrator':
      if (!o.orchestrator) return { text: 'no existe', tone: 'empty' }
      if (o.orchestrator.error) return { text: 'con errores', tone: 'error' }
      return { text: `${o.orchestrator.name ?? 'orquestador'} ✓`, tone: 'ok' }
    case 'agents': {
      if (o.agents.length === 0) return { text: 'ninguno', tone: 'empty' }
      const errors = o.agents.filter((a) => a.error).length
      const text = count(o.agents.length, 'agente', 'agentes')
      return errors > 0 ? { text: `${text} · ${errors} con errores`, tone: 'error' } : { text, tone: 'ok' }
    }
    case 'hooks': {
      const active = o.hooks.length
      const disabled = o.disabledHooks.length
      if (active === 0 && disabled === 0) return { text: 'ninguno', tone: 'empty' }
      const parts = [count(active, 'hook', 'hooks')]
      if (disabled > 0) parts.push(count(disabled, 'desactivado', 'desactivados'))
      return { text: parts.join(' · '), tone: 'ok' }
    }
    case 'skills': {
      if (o.skills.length === 0) return { text: 'ninguna', tone: 'empty' }
      const errors = o.skills.filter((s) => s.error).length
      const text = count(o.skills.length, 'skill', 'skills')
      return errors > 0 ? { text: `${text} · ${errors} con errores`, tone: 'error' } : { text, tone: 'ok' }
    }
    case 'mcp':
      if (o.mcp.error) return { text: 'con errores', tone: 'error' }
      if (!o.mcp.exists) return { text: 'no existe', tone: 'empty' }
      return {
        text: count(o.mcp.servers.length, 'servidor', 'servidores'),
        tone: o.mcp.servers.length > 0 ? 'ok' : 'empty'
      }
  }
}
