// Hooks de Claude Code → eventos del resumen del turno (`agents/turnDigest.ts`). Solo prompts y herramientas: las
// fases (te necesita, fin, fallo, interrupción) las deduce `AgentManager` de los eventos de actividad. Lectura
// defensiva: de las salidas solo el final de lo que imprime un comando; nunca contenido de archivos ni diffs (solo se
// cuentan sus líneas).

import { MAX_ASKED } from '@shared/turn'
import type { FileChange } from '@shared/turn'
import type { HookEventName } from '../agents/activity'
import { outputTail, parseExitCode, TEST_OUTPUT_TAIL } from '../agents/turnCommands'
import type { TurnEvent } from '../agents/turnDigest'
import { claudeTool, patchLines } from '../agents/turnTools'
import { summarizeTool } from './payload'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown, max: number): string | null {
  return typeof value === 'string' && value !== '' && value.length <= max ? value : null
}

/** Final de un texto (lo que importa de una salida). */
function tail(value: unknown, max = TEST_OUTPUT_TAIL): string | null {
  if (typeof value !== 'string' || value === '') return null
  return value.length <= max ? value : value.slice(-max)
}

/** Final de la salida de un comando de Claude: `stdout` y, si hay, `stderr` (o la respuesta si es texto). */
function commandOutput(response: unknown): string | null {
  if (typeof response === 'string') return tail(response)
  if (!isRecord(response)) return null
  const out = [response['stdout'], response['stderr']].filter((v): v is string => typeof v === 'string' && v !== '')
  return out.length > 0 ? tail(out.join('\n')) : null
}

/** Evento del turno de un hook de Claude Code; null si no aporta nada. Incluye los de subagentes (`agent_id`). */
export function claudeTurnEvent(event: HookEventName, body: unknown): TurnEvent | null {
  const o = isRecord(body) ? body : {}
  switch (event) {
    case 'UserPromptSubmit': {
      const prompt = typeof o['prompt'] === 'string' ? o['prompt'].slice(0, MAX_ASKED + 1) : null
      if (prompt === null) return null
      return { type: 'prompt', promptId: str(o['prompt_id'], 200), text: prompt }
    }
    case 'PreToolUse': {
      const name = str(o['tool_name'], 200)
      if (!name) return null
      return {
        type: 'tool-start',
        toolUseId: str(o['tool_use_id'], 200),
        tool: claudeTool(name, o['tool_input']),
        summary: summarizeTool(name, o['tool_input'])
      }
    }
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const name = str(o['tool_name'], 200)
      if (!name) return null
      const tool = claudeTool(name, o['tool_input'])
      const response = o['tool_response']
      const failed = event === 'PostToolUseFailure'
      let fileChange: FileChange | null = null
      let lines: { added: number; removed: number } | null = null
      if (!failed && (tool.kind === 'edit' || tool.kind === 'write') && isRecord(response)) {
        if (tool.kind === 'write') fileChange = response['type'] === 'create' ? 'created' : response['type'] === 'update' ? 'edited' : 'unknown'
        lines = patchLines(response['structuredPatch'])
        // Un archivo nuevo puede venir sin parche: sus líneas son las del contenido (solo se cuentan).
        if (!lines && fileChange === 'created' && isRecord(o['tool_input']) && typeof o['tool_input']['content'] === 'string') {
          const content = o['tool_input']['content']
          lines = { added: content === '' ? 0 : content.split(/\r?\n/).length, removed: 0 }
        }
      }
      const error = failed ? (typeof o['error'] === 'string' ? o['error'] : null) : null
      return {
        type: 'tool-end',
        toolUseId: str(o['tool_use_id'], 200),
        tool,
        outcome: failed ? (o['is_interrupt'] === true ? 'interrupted' : 'failed') : 'ok',
        exitCode: failed ? parseExitCode(error) : null,
        output: tool.kind === 'command' ? (failed ? tail(error) : commandOutput(response)) : null,
        fileChange,
        lines
      }
    }
    case 'StopFailure':
      return apiFailure(o)
    default:
      return null
  }
}

/** `StopFailure`: el tipo de error (`rate_limit`, `authentication_failed`…) y su detalle. También vale para Grok. */
export function apiFailure(o: Record<string, unknown>): TurnEvent {
  const code =
    [o['error'], o['errorType'], o['error_type'], o['reason']].find(
      (v): v is string => typeof v === 'string' && /^[a-z_]{1,64}$/.test(v)
    ) ?? 'unknown'
  const raw = [o['error_details'], o['errorDetails'], o['last_assistant_message'], o['lastAssistantMessage']].find(
    (v): v is string => typeof v === 'string' && v.trim() !== ''
  )
  return { type: 'failure', failure: { kind: 'api', text: code, detail: raw ? outputTail(raw) : null } }
}
