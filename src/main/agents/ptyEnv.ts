// Entorno de los PTY (agentes, tareas de la bienvenida, servidores): PATH resuelto, colores y sin las variables de
// Electron, de otra Orquesta ni de una sesión de Claude Code padre. Puro.

import type { Env } from '../env/shellEnv'

/**
 * Marcadores de una sesión de Claude Code padre (si Orquesta se arranca desde una). Si los hereda,
 * el `claude` del agente se cree hijo: desactiva el transcript, hereda el esfuerzo y recibe el token
 * de mensajería del padre. La configuración del usuario (`CLAUDE_CODE_MAX_…`, `ANTHROPIC_*`…) se conserva.
 */
const PARENT_SESSION_VARS = new Set([
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_SSE_PORT'
])
// `ORQUESTA_`: si Orquesta se arranca desde un agente de otra Orquesta, no hereda su token ni su puerto.
const PARENT_SESSION_PREFIXES = ['ELECTRON_', 'CLAUDE_CODE_CHILD_', 'CLAUDE_CODE_MESSAGING_', 'ORQUESTA_']

/** Entorno del PTY: PATH resuelto, colores y sin variables de Electron ni de una sesión de Claude Code padre. */
export function buildPtyEnv(base: Env): Env {
  const env: Env = {}
  for (const [k, v] of Object.entries(base)) {
    const upper = k.toUpperCase()
    if (PARENT_SESSION_VARS.has(upper) || PARENT_SESSION_PREFIXES.some((p) => upper.startsWith(p))) continue
    env[k] = v
  }
  env['TERM'] = 'xterm-256color'
  env['COLORTERM'] = 'truecolor'
  return env
}
