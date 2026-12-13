import type {
  AgentEffort,
  AgentPermissionMode,
  AgentStatus,
  EffortLevel,
  PermissionMode,
  TokenUsage,
  WorktreeBaseModeSource
} from '@shared/types'

/** Última parte de una ruta (acepta `/` y `\`). */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export function isAlive(status: AgentStatus): boolean {
  return status === 'running' || status === 'closing'
}

/** Esfuerzo de un agente de cualquier proveedor (Grok añade `none` y `minimal`). */
export const AGENT_EFFORT_LABELS: Record<AgentEffort, string> = {
  none: 'Ninguno',
  minimal: 'Mínimo',
  low: 'Bajo',
  medium: 'Medio',
  high: 'Alto',
  xhigh: 'Muy alto',
  max: 'Máximo'
}

/** Solo los de Claude Code (sus ajustes y «Nuevos agentes»). */
export const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: AGENT_EFFORT_LABELS.low,
  medium: AGENT_EFFORT_LABELS.medium,
  high: AGENT_EFFORT_LABELS.high,
  xhigh: AGENT_EFFORT_LABELS.xhigh,
  max: AGENT_EFFORT_LABELS.max
}

/** Modo de permisos de un agente de cualquier proveedor (Grok ofrece `bypassPermissions`). */
export const AGENT_PERMISSION_LABELS: Record<AgentPermissionMode, string> = {
  default: 'Manual (pregunta antes de actuar)',
  acceptEdits: 'Aceptar ediciones',
  plan: 'Modo plan (solo planifica)',
  auto: 'Automático',
  dontAsk: 'No preguntar',
  bypassPermissions: 'Sin permisos (lo aprueba todo)'
}

/** Solo los que ofrece la app para Claude Code (`bypassPermissions` no). */
export const PERMISSION_LABELS: Record<PermissionMode, string> = {
  default: AGENT_PERMISSION_LABELS.default,
  acceptEdits: AGENT_PERMISSION_LABELS.acceptEdits,
  plan: AGENT_PERMISSION_LABELS.plan,
  auto: AGENT_PERMISSION_LABELS.auto,
  dontAsk: AGENT_PERMISSION_LABELS.dontAsk
}

export const BASE_SOURCE_LABELS: Record<WorktreeBaseModeSource, string> = {
  'settings.local': '.claude/settings.local.json',
  settings: '.claude/settings.json',
  user: '~/.claude/settings.json',
  default: 'valor por defecto'
}

const LOCALE = 'es-ES'
// Formateadores creados una vez: `toLocaleString` con locale crea uno nuevo en cada llamada (caro al repintar).
const ONE_DECIMAL = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 })
const INTEGER = new Intl.NumberFormat(LOCALE)

/** Tokens que se muestran: entrada + escritura de caché + salida (la lectura de caché va aparte). */
export function visibleTokens(tokens: TokenUsage): number {
  return tokens.input + tokens.cacheCreation + tokens.output
}

/** "850 t", "12,3k t", "1,2M t". Con `unit = 'tokens'`: "87,9k tokens". */
export function formatTokens(count: number, unit = 't'): string {
  if (count < 1000) return `${count} ${unit}`
  if (count < 1_000_000) {
    return `${ONE_DECIMAL.format(count / 1000)}k ${unit}`
  }
  return `${ONE_DECIMAL.format(count / 1_000_000)}M ${unit}`
}

function formatInt(n: number): string {
  return INTEGER.format(n)
}

/** Tooltip con el detalle de tokens. */
export function tokensTooltip(tokens: TokenUsage): string {
  return [
    `Entrada: ${formatInt(tokens.input)}`,
    `Salida: ${formatInt(tokens.output)}`,
    `Caché escrita: ${formatInt(tokens.cacheCreation)}`,
    `Caché leída: ${formatInt(tokens.cacheRead)}`
  ].join('\n')
}

/** Aviso sobre un agente que terminó con error. El mensaje de main manda; el código solo si no hay mensaje. */
export function errorBanner(exitCode: number | null, errorMessage: string | null): string {
  const message = errorMessage?.trim().replace(/[.\s]+$/, '')
  if (message) return `El agente terminó con error: ${message}.`
  return exitCode !== null ? `El agente terminó con error (código ${exitCode}).` : 'El agente terminó con error.'
}

/** "luis@ejemplo.com · max". Sin email, la organización o el método de acceso. */
export function accountLabel(auth: {
  email: string | null
  plan: string | null
  orgName: string | null
  method: string | null
}): string {
  const who = auth.email ?? auth.orgName ?? auth.method ?? 'cuenta desconocida'
  return auth.plan ? `${who} · ${auth.plan}` : who
}

/** Comando oficial de instalación de Claude Code, para quien prefiera hacerlo a mano. */
export function installCommand(platform: string | null | undefined): string {
  return platform === 'win32'
    ? 'irm https://claude.ai/install.ps1 | iex'
    : 'curl -fsSL https://claude.ai/install.sh | bash'
}
