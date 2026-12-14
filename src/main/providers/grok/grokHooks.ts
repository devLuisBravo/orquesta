// Hooks de Grok hacia Orquesta: el archivo `<GROK_HOME>/hooks/orquesta.json` y la correspondencia de cada evento de
// Grok con los eventos de actividad de Orquesta (`agents/activity.ts`). Puro salvo `hooksFileContent`.
//
// Grok no admite cabeceras en los hooks `http`: el token y el agente van en la URL con `${ORQUESTA_TOKEN}` y
// `${ORQUESTA_AGENT_ID}`, que interpola al hacer la petición (comprobado en la fase 0). El servidor de hooks exige el
// token, responde 204 vacío y nunca decide nada.

import { MAX_ASKED } from '@shared/turn'
import type { StepOutcome } from '@shared/turn'
import { TEST_OUTPUT_TAIL } from '../../agents/turnCommands'
import type { TurnEvent } from '../../agents/turnDigest'
import { grokTool } from '../../agents/turnTools'
import { apiFailure } from '../../hooks/claudeTurn'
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

function tail(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null
  return value.length <= TEST_OUTPUT_TAIL ? value : value.slice(-TEST_OUTPUT_TAIL)
}

/**
 * Final de un `PostToolUse` de Grok para el resumen del turno. `toolResult` (o `tool_response`) es el objeto de su
 * herramienta, p. ej. `{ type: "Bash", exit_code, output_for_prompt }`; si pasaba de 128 KiB llega como texto
 * (`toolResultTruncated`). Un código distinto de 0 llega por `PostToolUse`; `PostToolUseFailure` es un fallo al
 * despachar o un error de MCP.
 */
export function grokToolEnd(event: string, o: Record<string, unknown>, toolName: string, input: unknown): TurnEvent {
  const tool = grokTool(toolName, input)
  const result = o['toolResult'] ?? o['tool_result'] ?? o['tool_response']
  let exitCode: number | null = null
  if (isRecord(result)) {
    const code = result['exit_code'] ?? result['exitCode']
    if (typeof code === 'number' && Number.isSafeInteger(code)) exitCode = code
  }
  let output = isRecord(result) ? tail(result['output_for_prompt'] ?? result['output'] ?? result['stdout']) : tail(result)
  let outcome: StepOutcome = 'ok'
  if (event === 'PostToolUseFailure') {
    outcome = o['is_interrupt'] === true || o['isInterrupt'] === true ? 'interrupted' : 'failed'
    output = tail(o['error']) ?? output
  } else if (exitCode !== null && exitCode !== 0) {
    outcome = 'failed'
  } else if (isRecord(result) && result['timed_out'] === true) {
    outcome = 'failed'
  }
  return {
    type: 'tool-end',
    toolUseId: text(o, 'tool_use_id', 'toolUseId', 200),
    tool,
    outcome,
    exitCode,
    output: tool.kind === 'command' ? output : null,
    // Grok no dice si `write` creó o sobrescribió; sus líneas solo salen de la sesión.
    fileChange: tool.kind === 'write' ? 'unknown' : null,
    lines: null
  }
}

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
          transcriptPath: base.transcriptPath,
          turn:
            typeof o['prompt'] === 'string'
              ? { type: 'prompt', promptId: f.promptId, text: (o['prompt'] as string).slice(0, MAX_ASKED + 1) }
              : null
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
          transcriptPath: fromSubagent ? null : base.transcriptPath,
          // Solo lo del principal entra en «Hizo».
          turn:
            fromSubagent || !f.toolName
              ? null
              : event === 'PreToolUse'
                ? {
                    type: 'tool-start',
                    toolUseId: text(o, 'tool_use_id', 'toolUseId', 200),
                    tool: grokTool(f.toolName, f.toolInput),
                    summary: grokToolSummary(f.toolName, f.toolInput)
                  }
                : grokToolEnd(event, o, f.toolName, f.toolInput)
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
        hook: {
          event: 'StopFailure',
          sessionId: base.sessionId,
          agentId: null,
          notificationType: null,
          toolName: null,
          reason: f.reason,
          turn: apiFailure(o)
        }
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
