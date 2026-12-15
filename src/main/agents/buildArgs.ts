// Argumentos de `claude` y línea de comandos por plataforma. Funciones puras.

import type { EffortLevel, PermissionMode } from '@shared/types'

export interface ClaudeArgsInput {
  sessionId: string
  /**
   * `--name` de la sesión; null = sin nombre, para que Claude Code escriba su `ai-title` en el transcript (con
   * `--name` no lo genera) y Orquesta pueda autotitular el agente.
   */
  title: string | null
  /** Valor de `--agent` (orquestador). */
  agentName?: string | null
  /** Nombre del worktree para `-w`. */
  worktreeSlug?: string | null
  model?: string | null
  effort?: EffortLevel | null
  permissionMode?: PermissionMode | null
  /** Settings de sesión de Orquesta (hooks y status line) para `--settings`; con cascada, combinado con lo heredado. */
  settingsPath?: string | null
  /** Servidores MCP heredados (equipo y space) para `--mcp-config`. */
  mcpConfigPath?: string | null
  /** Carpeta con las copias de los agentes y las skills heredados para `--add-dir`. */
  addDir?: string | null
  /** Más carpetas para el mismo `--add-dir` (las de docs con «y darles acceso»). */
  extraDirs?: readonly string[]
  /** Instrucciones de orquestador (y lo heredado) para `--append-system-prompt-file`. */
  appendSystemPromptFile?: string | null
  /** Solo los MCP de `--mcp-config` (Assist: ni los del usuario ni los conectores de claude.ai). */
  strictMcpConfig?: boolean
}

/** Archivos de la cascada: `[--settings] [--mcp-config] [--add-dir] [--append-system-prompt-file]`, en ese orden. */
function pushFileArgs(
  args: string[],
  input: Pick<
    ClaudeArgsInput,
    'settingsPath' | 'mcpConfigPath' | 'addDir' | 'extraDirs' | 'appendSystemPromptFile' | 'strictMcpConfig'
  >
): void {
  if (input.settingsPath) args.push('--settings', input.settingsPath)
  if (input.strictMcpConfig && input.mcpConfigPath) args.push('--strict-mcp-config')
  // `--mcp-config` y `--add-dir` admiten varios valores: siempre van seguidos de otra opción o al final.
  if (input.mcpConfigPath) args.push('--mcp-config', input.mcpConfigPath)
  const dirs = [...(input.addDir ? [input.addDir] : []), ...(input.extraDirs ?? [])]
  if (dirs.length > 0) args.push('--add-dir', ...dirs)
  if (input.appendSystemPromptFile) args.push('--append-system-prompt-file', input.appendSystemPromptFile)
}

/**
 * `--session-id <uuid> [--name <título>] [--agent <n>] [-w <slug>] [--model] [--effort] [--permission-mode]
 * [--settings <ruta>] [--mcp-config <ruta>] [--add-dir <ruta>] [--append-system-prompt-file <ruta>]`
 */
export function buildClaudeArgs(input: ClaudeArgsInput): string[] {
  const args = ['--session-id', input.sessionId]
  if (input.title !== null) args.push('--name', input.title)
  if (input.agentName) args.push('--agent', input.agentName)
  if (input.worktreeSlug) args.push('-w', input.worktreeSlug)
  if (input.model) args.push('--model', input.model)
  if (input.effort) args.push('--effort', input.effort)
  if (input.permissionMode) args.push('--permission-mode', input.permissionMode)
  pushFileArgs(args, input)
  return args
}

export interface ClaudeResumeArgsInput {
  /** `session_id` a reanudar: `record.currentSessionId ?? record.id`. */
  sessionId: string
  /** Solo si el worktree sigue existiendo; si no, se reanuda en la raíz sin `--worktree`. */
  worktreeSlug?: string | null
  permissionMode?: PermissionMode | null
  /** El esfuerzo no se conserva al reanudar (vuelve el de los ajustes de Claude): se pasa otra vez. Probado con 2.1.335. */
  effort?: EffortLevel | null
  /** `--settings`, `--mcp-config` y `--add-dir` no se restauran al reanudar: hay que volver a pasarlos. */
  settingsPath?: string | null
  mcpConfigPath?: string | null
  addDir?: string | null
  extraDirs?: readonly string[]
  /** Se vuelve a pasar: con `--resume` se aplica a partir de la siguiente compactación. */
  appendSystemPromptFile?: string | null
  strictMcpConfig?: boolean
}

/**
 * `[--worktree <slug>] --resume <id> [--permission-mode] [--effort] [--settings <ruta>] [--mcp-config <ruta>]
 * [--add-dir <ruta>] [--append-system-prompt-file <ruta>]`.
 * Nunca `--session-id` (reutiliza el mismo id), ni `--model` (se conserva), ni `--agent` o `--name`
 * (no está documentado combinarlos con `--resume`). `--effort` sí: comprobado que funciona y que sin él
 * se pierde.
 */
export function buildResumeArgs(input: ClaudeResumeArgsInput): string[] {
  const args: string[] = []
  if (input.worktreeSlug) args.push('--worktree', input.worktreeSlug)
  args.push('--resume', input.sessionId)
  if (input.permissionMode) args.push('--permission-mode', input.permissionMode)
  if (input.effort) args.push('--effort', input.effort)
  pushFileArgs(args, input)
  return args
}

/** Sesión que se reanuda: la última conocida (tras un `/clear` cambia) o, si no, la inicial (= id del agente). */
export function resumeSessionId(record: { id: string; currentSessionId?: string }): string {
  return record.currentSessionId ?? record.id
}

/** Lo que imprime `claude --resume` si la conversación ya no existe. */
export const NO_CONVERSATION_TEXT = 'No conversation found'

/** Quita secuencias de escape ANSI (CSI y OSC) para buscar texto en la salida del PTY. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '')
}

/**
 * ¿La salida dice que la conversación no existe? Sin ANSI y sin espacios: una TUI puede mover el
 * cursor en vez de escribir los espacios.
 */
export function isConversationMissing(output: string): boolean {
  const compact = (s: string): string => s.replace(/\s+/g, '')
  return compact(stripAnsi(output)).includes(compact(NO_CONVERSATION_TEXT))
}

/**
 * ¿La salida dice que la sesión sigue viva en segundo plano (Claude Code rechaza reanudarla)? Busca las
 * partes estables de «Run `claude attach <id>` … or `claude stop <id>` first … --fork-session» y de la
 * variante «or stop it there first to resume it here». Sin ANSI y sin espacios, como `isConversationMissing`.
 */
export function isSessionInBackground(output: string): boolean {
  const text = stripAnsi(output).replace(/\s+/g, '')
  return (text.includes('claudestop') && text.includes('--fork-session')) || text.includes('stopittherefirst')
}

/**
 * Entrecomillado de un argumento según las reglas de `CommandLineToArgvW` / MSVCRT:
 * las barras invertidas solo son especiales delante de una comilla o del cierre.
 */
export function quoteWindowsArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg
  let out = '"'
  let backslashes = 0
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes++
    } else if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"'
      backslashes = 0
    } else {
      out += '\\'.repeat(backslashes) + ch
      backslashes = 0
    }
  }
  out += '\\'.repeat(backslashes * 2) + '"'
  return out
}

// Metacaracteres de cmd.exe (mismo conjunto que cross-spawn).
const CMD_META = /([()\][%!^"`<>&|;, *?])/g

/** Escapa con `^` el nombre del comando para `cmd.exe /d /s /c`. */
export function escapeCmdCommand(command: string): string {
  return command.replace(CMD_META, '^$1')
}

/**
 * Argumento para `cmd.exe /d /s /c` (algoritmo de cross-spawn): entrecomillado MSVCRT siempre
 * entre comillas y luego todos los metacaracteres escapados con `^`. Las comillas también se
 * escapan, así cmd nunca entra en "modo comillas" y todos los `^` siguen activos.
 * `doubleEscape`: segunda pasada, porque un `.cmd` que reenvía `%*` vuelve a interpretar la línea.
 */
export function escapeCmdArg(arg: string, doubleEscape: boolean): string {
  let s = arg.replace(/(\\*)"/g, '$1$1\\"')
  s = s.replace(/(\\*)$/, '$1$1')
  s = `"${s}"`
  s = s.replace(CMD_META, '^$1')
  if (doubleEscape) s = s.replace(CMD_META, '^$1')
  return s
}

export function isCmdScript(file: string): boolean {
  return /\.(cmd|bat)$/i.test(file)
}

export interface SpawnCommand {
  file: string
  /**
   * Array en mac/linux. En Windows, string ya entrecomillado: node-pty lo concatena tal cual
   * (`argsToCommandLine` no reentrecomilla un string), así no se entrecomilla dos veces.
   */
  args: string[] | string
}

export function buildSpawnCommand(
  bin: string,
  args: string[],
  platform: NodeJS.Platform,
  comspec = 'cmd.exe'
): SpawnCommand {
  if (platform !== 'win32') return { file: bin, args }
  if (isCmdScript(bin)) {
    const inner = [escapeCmdCommand(bin), ...args.map((a) => escapeCmdArg(a, true))].join(' ')
    return { file: comspec, args: `/d /s /c "${inner}"` }
  }
  return { file: bin, args: args.map(quoteWindowsArg).join(' ') }
}

/** Variante para `child_process.execFile` (con `windowsVerbatimArguments` si el resultado lo pide). */
export function buildExecCommand(
  bin: string,
  args: string[],
  platform: NodeJS.Platform,
  comspec = 'cmd.exe'
): { file: string; args: string[]; verbatim: boolean } {
  if (platform === 'win32' && isCmdScript(bin)) {
    const cmd = buildSpawnCommand(bin, args, platform, comspec)
    return { file: cmd.file, args: [cmd.args as string], verbatim: true }
  }
  return { file: bin, args, verbatim: false }
}

// ── Primera tarea de un agente (`LaunchRequest.initialPrompt`) ──

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
/** Ctrl+U: vacía la línea de la CLI (por si una respuesta de la terminal dejó algo escrito) antes de pegar. */
const CLEAR_LINE = '\x15'

/**
 * La tarea lista para la CLI: saltos de línea normalizados a `\n`, sin ningún otro carácter de control (ni ESC: así
 * no puede cerrar un pegado ni colar secuencias) y sin espacios en los extremos. null si queda vacía.
 */
export function cleanInitialPrompt(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null
  const clean = text
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u0080-\u009f]/g, '')
    .trim()
  return clean === '' ? null : clean
}

/**
 * Cómo llega la tarea a la CLI. `arg`: como prompt inicial (`<cli> … -- "<tarea>"`, documentado en Claude Code y en
 * Grok); node-pty lanza el ejecutable sin shell (en Windows, con `quoteWindowsArg`). `paste`: la CLI es un `.cmd`
 * (instalación por npm) y pasaría por `cmd.exe`, donde `&`, `|`, `%`, `^`, `"` o un salto de línea son órdenes: nunca
 * como argumento; se pega en su terminal cuando está lista.
 */
export function initialPromptDelivery(cliPath: string, platform: NodeJS.Platform): 'arg' | 'paste' {
  return platform === 'win32' && isCmdScript(cliPath) ? 'paste' : 'arg'
}

/** Argumentos del prompt inicial: al final y tras `--`, para que una tarea que empiece por `-` no sea una opción. */
export function initialPromptArgs(prompt: string): string[] {
  return ['--', prompt]
}

/**
 * Lo que se escribe de una vez en el PTY para pegar la tarea: Ctrl+U y la tarea como pegado (bracketed paste). La
 * tarea ya viene limpia (sin ESC): no puede cerrar el pegado antes de tiempo. El Enter va aparte, después.
 */
export function initialPromptPaste(prompt: string): string {
  return `${CLEAR_LINE}${PASTE_START}${prompt}${PASTE_END}`
}
