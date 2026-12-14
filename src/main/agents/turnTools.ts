// Herramientas de Claude Code y de Grok en el formato común del resumen del turno (`NormalizedTool`). Lo usan los
// adaptadores de hooks y los lectores de la línea de tiempo. Un nombre desconocido es `other` y no rompe nada.

import type { NormalizedTool } from './turnDigest'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, max = 4096): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null
}

function baseName(path: string | null): string | null {
  if (!path) return null
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? null
}

function hostOf(url: string | null): string | null {
  if (!url) return null
  try {
    return new URL(url).host || null
  } catch {
    return null
  }
}

/** Servidor de una herramienta MCP (`mcp__servidor__herramienta`). */
function mcpServer(name: string): string {
  const parts = name.split('__')
  return parts[1] || name
}

/** Herramienta de Claude Code. */
export function claudeTool(name: string, input: unknown): NormalizedTool {
  const o = isRecord(input) ? input : {}
  switch (name) {
    case 'Edit':
    case 'MultiEdit': {
      const path = text(o['file_path'])
      return path ? { kind: 'edit', path } : { kind: 'other', target: null }
    }
    case 'NotebookEdit': {
      const path = text(o['notebook_path']) ?? text(o['file_path'])
      return path ? { kind: 'edit', path } : { kind: 'other', target: null }
    }
    case 'Write': {
      const path = text(o['file_path'])
      return path ? { kind: 'write', path } : { kind: 'other', target: null }
    }
    case 'Bash':
    case 'PowerShell': {
      const command = text(o['command'], 20_000)
      return command ? { kind: 'command', command } : { kind: 'other', target: null }
    }
    case 'Read':
      return { kind: 'read', target: baseName(text(o['file_path'])) }
    case 'Grep':
    case 'Glob':
      return { kind: 'search', target: text(o['pattern'], 160) }
    case 'Agent':
    case 'Task':
      return { kind: 'subagent', target: text(o['subagent_type'], 160) ?? text(o['description'], 160) }
    case 'WebFetch':
      return { kind: 'web', target: hostOf(text(o['url'])) }
    case 'WebSearch':
      return { kind: 'web', target: text(o['query'], 160) }
    case 'Skill':
      return { kind: 'skill', target: text(o['skill'], 160) ?? text(o['name'], 160) }
    case 'AskUserQuestion':
      return { kind: 'ask', target: null }
    case 'ExitPlanMode':
      return { kind: 'plan', target: null }
    default:
      if (name.startsWith('mcp__')) return { kind: 'mcp', target: mcpServer(name) }
      return { kind: 'other', target: name.slice(0, 160) }
  }
}

/** Ruta de una herramienta de Grok (las claves cambian según la herramienta). */
function grokPath(o: Record<string, unknown>): string | null {
  return text(o['path']) ?? text(o['file_path']) ?? text(o['filePath']) ?? text(o['target_file'])
}

/** Herramienta de Grok Build (`docs/research/grok-fase0.md`; los nombres en mayúsculas son los de su sesión). */
export function grokTool(name: string, input: unknown): NormalizedTool {
  const o = isRecord(input) ? input : {}
  switch (name) {
    case 'search_replace':
    case 'SearchReplace':
    case 'edit_file': {
      const path = grokPath(o)
      return path ? { kind: 'edit', path } : { kind: 'other', target: null }
    }
    case 'write':
    case 'Write':
    case 'write_file': {
      const path = grokPath(o)
      return path ? { kind: 'write', path } : { kind: 'other', target: null }
    }
    case 'run_terminal_command':
    case 'Bash': {
      const command = text(o['command'], 20_000)
      return command ? { kind: 'command', command } : { kind: 'other', target: null }
    }
    case 'read_file':
    case 'ReadFile':
      return { kind: 'read', target: baseName(grokPath(o)) }
    case 'grep':
    case 'GrepSearch':
    case 'list_dir':
    case 'ListDir':
      return { kind: 'search', target: text(o['pattern'], 160) ?? text(o['query'], 160) ?? baseName(grokPath(o)) }
    case 'spawn_subagent':
      return { kind: 'subagent', target: text(o['subagent_type'], 160) ?? text(o['subagentType'], 160) ?? text(o['description'], 160) }
    case 'web_fetch':
      return { kind: 'web', target: hostOf(text(o['url'])) }
    case 'web_search':
      return { kind: 'web', target: text(o['query'], 160) }
    case 'search_tool':
    case 'use_tool':
      return { kind: 'mcp', target: text(o['server'], 160) ?? text(o['tool_name'], 160) ?? text(o['name'], 160) }
    default:
      return { kind: 'other', target: name.slice(0, 160) }
  }
}

/** Líneas añadidas y quitadas de un `structuredPatch` (Claude: `Edit`/`Write`); null si no hay uno válido. */
export function patchLines(patch: unknown): { added: number; removed: number } | null {
  if (!Array.isArray(patch)) return null
  let added = 0
  let removed = 0
  let any = false
  for (const hunk of patch) {
    if (!isRecord(hunk) || !Array.isArray(hunk['lines'])) continue
    any = true
    for (const line of hunk['lines']) {
      if (typeof line !== 'string') continue
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
  }
  return any ? { added, removed } : null
}

/** Líneas de un diff por su texto antes y después (Grok: `content[].diff`). Aproximado: líneas que no están en el otro. */
export function textDiffLines(oldText: unknown, newText: unknown): { added: number; removed: number } | null {
  if (typeof newText !== 'string') return null
  const before = typeof oldText === 'string' && oldText !== '' ? oldText.split(/\r?\n/) : []
  const after = newText === '' ? [] : newText.split(/\r?\n/)
  const count = (lines: string[]): Map<string, number> => {
    const m = new Map<string, number>()
    for (const l of lines) m.set(l, (m.get(l) ?? 0) + 1)
    return m
  }
  const b = count(before)
  const a = count(after)
  let added = 0
  let removed = 0
  for (const [line, n] of a) added += Math.max(0, n - (b.get(line) ?? 0))
  for (const [line, n] of b) removed += Math.max(0, n - (a.get(line) ?? 0))
  return { added, removed }
}
