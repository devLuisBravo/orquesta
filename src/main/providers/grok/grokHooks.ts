// Hooks de Grok hacia Orquesta: el archivo `<GROK_HOME>/hooks/orquesta.json` y la correspondencia de cada evento de
// Grok con los eventos de actividad de Orquesta (`agents/activity.ts`). Puro salvo `hooksFileContent`.
//
// Grok no admite cabeceras en los hooks `http`: el token y el agente van en la URL con `${ORQUESTA_TOKEN}` y
// `${ORQUESTA_AGENT_ID}`, que interpola al hacer la petición (comprobado en la fase 0). El servidor de hooks exige el
// token, responde 204 vacío y nunca decide nada.

import { parseHookPayload, truncate } from '../../hooks/payload'
import { HOOK_TIMEOUT_S } from '../../hooks/sessionSettings'
import { HOOK_HOST } from '../../hooks/hookServer'
import type { ProviderHookAction } from '../types'

/** Eventos que se piden a Grok (los que no sirven a Orquesta, como `PreCompact`, no se piden). */
export const GROK_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionDenied',
  'Notification',
  'Stop',
  'StopFailure',
  'StopCancelled',
  'SubagentStart',
  'SubagentStop',
  'SessionEnd'
] as const

/** Nombre del archivo de hooks de Orquesta dentro de `<GROK_HOME>/hooks/`. */
export const GROK_HOOKS_FILE = 'orquesta.json'

/** URL de un evento, con las variables que Grok rellena al hacer la petición (nunca el token en claro). */
export function grokHookUrl(event: string): string {
  return `http://${HOOK_HOST}:\${ORQUESTA_PORT}/hook/\${ORQUESTA_TOKEN}/\${ORQUESTA_AGENT_ID}/${event}`
}

/** Contenido de `<GROK_HOME>/hooks/orquesta.json`. Sin secretos: todo sale del entorno del agente. */
export function hooksFileContent(): string {
  const hooks: Record<string, unknown> = {}
  for (const event of GROK_HOOK_EVENTS) {
    hooks[event] = [{ hooks: [{ type: 'http', url: grokHookUrl(event), timeout: HOOK_TIMEOUT_S }] }]
  }
  return `${JSON.stringify({ hooks }, null, 2)}\n`
}

// ── Correspondencia ──

const MAX_ID = 128
const MAX_SUMMARY = 120
const MAX_DETAIL = 80

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Un campo que Grok manda en snake y en camel (`session_id` y `sessionId`): el primero que sea texto. */
function text(o: Record<string, unknown>, snake: string, camel: string, max = 4096): string | null {
  for (const key of [snake, camel]) {
    const v = o[key]
    if (typeof v === 'string' && v.trim() !== '' && v.length <= max) return v.trim()
  }
  return null
}

function firstLine(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const line = value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '')
  return line ? truncate(line, MAX_DETAIL) : null
}

function baseName(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const parts = value.trim().split(/[\\/]+/).filter(Boolean)
  return parts.length > 0 ? (parts[parts.length - 1] as string) : null
}

/** Una línea de lo que hace una herramienta de Grok (`write hola.txt`, `run_terminal_command npm test`…). */
export function grokToolSummary(toolName: string, input: unknown): string {
  const o = isRecord(input) ? input : {}
  const detail =
    firstLine(o['command']) ??
    baseName(o['path'] ?? o['file_path'] ?? o['filePath'] ?? o['target_file']) ??
    firstLine(o['description']) ??
    firstLine(o['pattern']) ??
    firstLine(o['query'])
  return truncate(detail ? `${toolName} ${detail}` : toolName, MAX_SUMMARY)
}

/** Lo que se lee del cuerpo de un hook de Grok (las dos grafías). */
interface GrokFields {
  sessionId: string | null
  promptId: string | null
  reason: string | null
  subagentId: string | null
  subagentType: string | null
  toolName: string | null
  toolInput: unknown
  notificationType: string | null
}

function fields(o: Record<string, unknown>): GrokFields {
  return {
    sessionId: text(o, 'session_id', 'sessionId', MAX_ID),
    promptId: text(o, 'prompt_id', 'promptId', MAX_ID),
    reason: text(o, 'reason', 'reason', 200),
    subagentId: text(o, 'subagent_id', 'subagentId', MAX_ID),
    subagentType: text(o, 'subagent_type', 'subagentType', 200),
    toolName: text(o, 'tool_name', 'toolName', 200),
    toolInput: o['tool_input'] ?? o['toolInput'],
    notificationType: text(o, 'notification_type', 'notificationType', 200)
  }
}

const IGNORE: ProviderHookAction = { kind: 'ignore' }

/**
 * Evento de Grok → acción sobre el agente. `mainSessionId` es la sesión actual del agente (la de `-s`, o la nueva tras
 * `/clear`). Lo que llega con otra sesión es de un subagente: su `UserPromptSubmit` no lleva `subagentType`, así que
 * no basta con mirar ese campo. Reglas (fase 0):
 * - `SessionStart` de otra sesión sin `subagentType`: `/clear` o `/new` → sesión nueva y reposo;
 * - `Stop` con `reason: "shutdown"` o sin `promptId` (llega al salir) → se ignora;
 * - `Notification`: `permission_prompt` → te necesita (el de un subagente llega con la sesión principal); el resto
 *   (`idle_prompt`, ~60 s después de `Stop`) se ignora;
 * - `StopCancelled` → interrumpido (reposo sin aviso); `PermissionDenied` → interrumpido solo si esperaba al usuario;
 * - `StopFailure` → error; `SessionEnd` → salida (sin cambio: lo decide la salida del PTY);
 * - `PostToolUseFailure` cuenta como `PostToolUse`; `last_assistant_message` de `Stop` → el resumen.
 */
export function mapGrokHook(event: string, body: unknown, mainSessionId: string): ProviderHookAction {
  const o = isRecord(body) ? body : {}
  const f = fields(o)
  const base = parseHookPayload(o)
  const fromSubagent = f.subagentType !== null || (f.sessionId !== null && f.sessionId !== mainSessionId)

  switch (event) {
    case 'SessionStart':
      // No llega para la sesión propia de un subagente. La misma sesión: arranque o reanudación (nada que hacer).
      if (f.subagentType !== null || !base.sessionId || base.sessionId === mainSessionId) return IGNORE
      return {
        kind: 'hook',
        hook: { event: 'SessionEnd', sessionId: base.sessionId, agentId: null, notificationType: null, toolName: null, reason: 'clear' }
      }

    case 'UserPromptSubmit':
      if (fromSubagent) return IGNORE
      return {
        kind: 'hook',
        hook: {
          event: 'UserPromptSubmit',
          sessionId: base.sessionId,
          agentId: null,
          notificationType: null,
          toolName: null,
          reason: null,
          prompt: base.prompt,
          transcriptPath: base.transcriptPath
        }
      }

    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const subagent = fromSubagent ? (f.subagentId ?? f.sessionId) : null
      if (fromSubagent && !subagent) return IGNORE
      return {
        kind: 'hook',
        hook: {
          event: event === 'PreToolUse' ? 'PreToolUse' : 'PostToolUse',
          sessionId: fromSubagent ? null : base.sessionId,
          agentId: subagent,
          agentType: fromSubagent ? f.subagentType : null,
          notificationType: null,
          toolName: f.toolName,
          toolUseId: text(o, 'tool_use_id', 'toolUseId', 200),
          toolSummary: f.toolName ? grokToolSummary(f.toolName, f.toolInput) : null,
          reason: null,
          transcriptPath: fromSubagent ? null : base.transcriptPath
        }
      }
    }

    case 'Notification':
      // El `permission_prompt` de un subagente llega con la sesión principal: el agente te necesita igual.
      if (f.notificationType !== 'permission_prompt') return IGNORE
      return {
        kind: 'hook',
        hook: {
          event: 'Notification',
          sessionId: fromSubagent ? null : base.sessionId,
          agentId: null,
          notificationType: 'permission_prompt',
          toolName: null,
          reason: null
        }
      }

    case 'PermissionDenied':
      return fromSubagent ? IGNORE : { kind: 'denied' }

    case 'StopCancelled':
      return fromSubagent ? IGNORE : { kind: 'interrupted' }

    case 'Stop': {
      if (fromSubagent || f.reason === 'shutdown' || f.promptId === null) return IGNORE
      // Grok manda las dos grafías; si solo viniera la camel, se recorta igual.
      const lastMessage =
        base.lastAssistantMessage ?? parseHookPayload({ last_assistant_message: o['lastAssistantMessage'] }).lastAssistantMessage
      return {
        kind: 'hook',
        hook: {
          event: 'Stop',
          sessionId: base.sessionId,
          agentId: null,
          notificationType: null,
          toolName: null,
          reason: f.reason,
          lastAssistantMessage: lastMessage,
          backgroundTasks: base.backgroundTasks,
          sessionCrons: base.sessionCrons,
          transcriptPath: base.transcriptPath
        }
      }
    }

    case 'StopFailure':
      if (fromSubagent) return IGNORE
      return {
        kind: 'hook',
        hook: { event: 'StopFailure', sessionId: base.sessionId, agentId: null, notificationType: null, toolName: null, reason: f.reason }
      }

    case 'SubagentStart':
    case 'SubagentStop': {
      const subagent = f.subagentId ?? (f.sessionId !== mainSessionId ? f.sessionId : null)
      if (!subagent || !f.subagentType) return IGNORE
      return {
        kind: 'hook',
        hook: {
          event,
          sessionId: null,
          agentId: subagent,
          agentType: f.subagentType,
          notificationType: null,
          toolName: null,
          reason: null,
          lastAssistantMessage: event === 'SubagentStop' ? base.lastAssistantMessage : null
        }
      }
    }

    case 'SessionEnd':
      if (fromSubagent) return IGNORE
      return {
        kind: 'hook',
        hook: { event: 'SessionEnd', sessionId: base.sessionId, agentId: null, notificationType: null, toolName: null, reason: f.reason }
      }

    default:
      return IGNORE
  }
}
