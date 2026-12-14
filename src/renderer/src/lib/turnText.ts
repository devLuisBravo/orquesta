// Frases de la ficha de Foco a partir del resumen del turno (`TurnDigest`, `@shared/turn`): «Pediste», «Hizo» (en una
// línea y en hechos), «Ahora» y «Falló», y cada paso de la línea de tiempo. El anfitrión manda datos; aquí, el español.
import type { TimelineEntry, TurnDigest, TurnFailure } from '@shared/turn'
import { parseAgentMessage } from '@shared/agentLinks'
import { plural } from './focus'

/** «4 archivos · 2 subagentes · tests en verde»; null si el turno aún no hizo nada que contar. */
export function didSummary(d: TurnDigest): string | null {
  const parts: string[] = []
  if (d.filesTotal > 0) parts.push(plural(d.filesTotal, 'archivo', 'archivos'))
  if (d.subagents.total > 0) parts.push(plural(d.subagents.total, 'subagente', 'subagentes'))
  if (d.tests) parts.push(testsText(d.tests))
  else if (d.commands.failed > 0) parts.push(plural(d.commands.failed, 'comando falló', 'comandos fallaron'))
  else if (d.commands.total > 0) parts.push(plural(d.commands.total, 'comando', 'comandos'))
  if (d.git?.pr) parts.push(`PR #${d.git.pr.number}`)
  else if (d.git && d.git.commits > 0) parts.push(plural(d.git.commits, 'commit', 'commits'))
  if (parts.length === 0 && d.reads > 0) parts.push(`leyó ${plural(d.reads, 'archivo', 'archivos')}`)
  if (parts.length === 0) return null
  const text = parts.join(' · ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function testsText(t: NonNullable<TurnDigest['tests']>): string {
  if (t.outcome === 'passed') return t.passed !== null ? `tests en verde (${t.passed})` : 'tests en verde'
  if (t.outcome === 'failed') return t.failed !== null ? `${plural(t.failed, 'test falla', 'tests fallan')}` : 'tests en rojo'
  return 'tests ejecutados'
}

const CHANGE_VERB = { created: 'Creó', edited: 'Editó', deleted: 'Borró', unknown: 'Tocó' } as const

/** Los hechos de «Hizo» (en «Más»): archivos, comandos, tests, subagentes y git. */
export function didFacts(d: TurnDigest): string[] {
  const facts: string[] = []
  for (const change of ['created', 'edited', 'deleted', 'unknown'] as const) {
    const files = d.files.filter((f) => f.change === change)
    if (files.length === 0) continue
    const names = files.slice(0, 4).map((f) => f.path)
    const more = files.length > 4 ? ` y ${files.length - 4} más` : ''
    facts.push(`${CHANGE_VERB[change]} ${names.join(', ')}${more}`)
  }
  if (d.filesTotal > d.files.length) facts.push(`${d.filesTotal - d.files.length} archivos más`)
  for (const c of d.commands.recent) {
    const outcome = c.outcome === 'failed' ? ` (falló${c.exitCode !== null ? `, código ${c.exitCode}` : ''})` : c.outcome === 'running' ? ' (en curso)' : ''
    facts.push(`Ejecutó ${c.text}${outcome}`)
  }
  if (d.tests) {
    const counts = [
      d.tests.passed !== null ? `${d.tests.passed} pasan` : null,
      d.tests.failed !== null ? `${d.tests.failed} fallan` : null
    ].filter(Boolean)
    facts.push(`${d.tests.command}: ${counts.length > 0 ? counts.join(', ') : testsText(d.tests)}`)
  }
  if (d.subagents.items.length > 0) {
    facts.push(`Subagentes: ${d.subagents.items.map((s) => (s.description ? `«${s.type}» (${s.description})` : `«${s.type}»`)).join('; ')}`)
  }
  if (d.git?.pr) facts.push(`Abrió la PR #${d.git.pr.number}`)
  else if (d.git && d.git.commits > 0) facts.push(`${plural(d.git.commits, 'commit', 'commits')}${d.git.pushed ? ', subidos' : ''}`)
  return facts
}

const API_ERRORS: Record<string, string> = {
  rate_limit: 'Llegó al límite de uso de la API',
  rate_limit_error: 'Llegó al límite de uso de la API',
  overloaded: 'La API está saturada',
  overloaded_error: 'La API está saturada',
  authentication_failed: 'Falló la autenticación de su cuenta',
  authentication_error: 'Falló la autenticación de su cuenta',
  billing_error: 'Problema de facturación en su cuenta',
  invalid_request: 'La API rechazó la petición',
  invalid_request_error: 'La API rechazó la petición',
  server_error: 'Error del servidor de la API',
  api_error: 'Error del servidor de la API'
}

/** «Falló»: una línea en español. */
export function failureText(f: TurnFailure): string {
  switch (f.kind) {
    case 'api':
      return API_ERRORS[f.text] ?? `Error de la API: ${f.text}`
    case 'command':
      return `Falló el comando ${f.text}${f.exitCode != null ? ` (código ${f.exitCode})` : ''}`
    case 'interrupted':
      return 'Se interrumpió'
    case 'process':
      return f.text || 'Su proceso se cerró con un error'
  }
}

const ACTION_TEXT: Record<TimelineEntry['action'], string> = {
  prompt: 'Le pediste',
  say: 'Dijo',
  read: 'Leyó',
  search: 'Buscó',
  edit: 'Editó',
  create: 'Creó',
  delete: 'Borró',
  run: 'Ejecutó',
  test: 'Pasó los tests',
  'subagent-start': 'Lanzó el subagente',
  'subagent-end': 'Terminó el subagente',
  web: 'Consultó la web',
  mcp: 'Usó',
  skill: 'Usó la skill',
  ask: 'Te preguntó',
  plan: 'Propuso un plan',
  permission: 'Pidió permiso para',
  interrupt: 'Se interrumpió',
  compact: 'Compactó el contexto',
  error: 'Error',
  end: 'Terminó'
}

/** Un paso de la línea de tiempo: «Leyó 6 archivos», «Ejecutó npm test (falló)». */
export function timelineText(e: TimelineEntry): string {
  // Un mensaje de otro agente (llega con la cabecera de Orquesta): «De api-auth».
  const fromAgent = e.action === 'prompt' && e.target ? parseAgentMessage(e.target) : null
  if (fromAgent) {
    const text = fromAgent.text.trim()
    return text ? `De ${fromAgent.from}: ${text}` : `De ${fromAgent.from}`
  }
  let text = ACTION_TEXT[e.action]
  if (e.count && e.count > 1 && (e.action === 'read' || e.action === 'search')) {
    text += e.action === 'read' ? ` ${e.count} archivos` : ` ${e.count} veces`
  } else if (e.target) {
    text += ` ${e.target}`
  }
  if (e.lines) text += ` (+${e.lines.added} −${e.lines.removed})`
  if (e.outcome === 'failed') text += ' (falló)'
  if (e.detail && (e.action === 'say' || e.action === 'error')) text += `: ${e.detail}`
  return text
}

/** «14:05» de un ISO; '' si no se puede leer. */
export function timeOf(iso: string | null): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
