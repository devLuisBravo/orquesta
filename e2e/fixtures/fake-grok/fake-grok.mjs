// `grok` falso para los tests e2e: sin red, sin credenciales y sin tocar nunca el `~/.grok` real.
// Imita lo que se midió en la CLI real (docs/research/grok-fase0.md): `models`, `login --device-auth`, `logout`,
// `usage <id>`, la pregunta de confianza, los hooks HTTP de `<GROK_HOME>/hooks/orquesta.json` y la salida con Ctrl+Q ×2.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const args = process.argv.slice(2)
const grokHome = process.env.GROK_HOME || null
// Sesión: un archivo marcador en el `GROK_HOME` (sin `GROK_HOME` no hay sesión: nunca se mira el `~/.grok` real).
const sessionMarker = grokHome ? join(grokHome, '.fake-grok-session') : null

// Los tests no pueden leer el canvas de xterm: anotan aquí cada arranque (una línea JSON).
const log = (entry) => {
  if (process.env.FAKE_GROK_LOG) appendFileSync(process.env.FAKE_GROK_LOG, `${JSON.stringify(entry)}\n`)
}

if (args.includes('--version')) {
  console.log('grok 9.9.9 (fake)')
  process.exit(0)
}

if (args[0] === 'models') {
  const loggedIn = sessionMarker !== null && existsSync(sessionMarker)
  console.log(loggedIn ? 'You are logged in with grok.com.' : 'You are not authenticated.')
  console.log('')
  console.log('Default model: grok-fake-fast')
  console.log('Available models:')
  console.log('* grok-fake-fast (default)')
  console.log('- grok-fake-deep')
  process.exit(0)
}

if (args[0] === 'logout') {
  if (sessionMarker) rmSync(sessionMarker, { force: true })
  console.log('Signed out.')
  process.exit(0)
}

if (args[0] === 'usage' && args[1]) {
  console.log(
    JSON.stringify({
      session: {
        inputTokens: 1200,
        outputTokens: 340,
        cachedReadTokens: 800,
        cacheCreationTokens: 0,
        totalTokens: 1540,
        costUsdTicks: 281640000
      }
    })
  )
  process.exit(0)
}

if (args[0] === 'login') {
  // Mismo formato que la CLI real. Con `FAKE_GROK_LOGIN_FILE`, espera a que exista ese archivo (la señal del test);
  // si no, una pausa corta (`FAKE_GROK_LOGIN_DELAY_MS`, 1500 ms por defecto).
  console.log('To sign in, open this URL in your browser:')
  console.log('')
  console.log('  https://accounts.x.ai/oauth2/device?user_code=FAKE-1234')
  console.log('')
  console.log('Confirm this code in your browser:')
  console.log('')
  console.log('  FAKE-1234')
  console.log('')
  console.log('Waiting for authorization...')
  log({ login: 'device', grokHome })
  const signal = process.env.FAKE_GROK_LOGIN_FILE
  if (signal) {
    while (!existsSync(signal)) await new Promise((r) => setTimeout(r, 100))
  } else {
    await new Promise((r) => setTimeout(r, Number(process.env.FAKE_GROK_LOGIN_DELAY_MS ?? 1500)))
  }
  if (grokHome) {
    mkdirSync(grokHome, { recursive: true })
    writeFileSync(sessionMarker, 'e2e')
  }
  console.log('✓ Signed in as fake@example.com')
  process.exit(0)
}

// ── Worktrees ──
// Como la CLI real: `<GROK_HOME>/worktrees/<carpeta padre>-<repo>/<nombre>`, HEAD desacoplado, y un nombre que ya existe
// es un error. `worktree rm <ruta>` (sin `-f`) con `git worktree remove` y sin error si la carpeta ya no está.

const keyPart = (name) =>
  name
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
const repoKey = (repo) => [keyPart(basename(dirname(repo))), keyPart(basename(repo))].filter(Boolean).join('-')

if (args[0] === 'worktree' && args[1] === 'rm' && args[2]) {
  log({ worktreeRm: args[2] })
  if (existsSync(args[2])) {
    try {
      const git = ['rev-parse', '--path-format=absolute', '--git-common-dir']
      const common = execFileSync('git', git, { cwd: args[2], encoding: 'utf8' }).trim()
      execFileSync('git', ['worktree', 'remove', args[2]], { cwd: dirname(common), stdio: 'ignore' })
    } catch {
      console.log(`  kept: ${args[2]}`)
      process.exit(1)
    }
  }
  console.log(`  removed: ${args[2]}`)
  process.exit(0)
}

const worktreeAt = args.findIndex((a) => a === '-w' || a === '--worktree')
if (worktreeAt !== -1) {
  const name = args[worktreeAt + 1]
  const refAt = args.findIndex((a) => a === '--worktree-ref' || a === '--ref')
  const ref = refAt !== -1 ? args[refAt + 1] : null
  if (!grokHome || !name) {
    console.log('Error: fake-grok necesita GROK_HOME y un nombre para -w')
    process.exit(1)
  }
  const dir = join(grokHome, 'worktrees', repoKey(process.cwd()), name)
  if (existsSync(dir)) {
    console.log(`Error: couldn't create worktree: A worktree named '${name}' already exists at ${dir}.`)
    process.exit(1)
  }
  mkdirSync(dirname(dir), { recursive: true })
  execFileSync('git', ['worktree', 'add', '-q', '--detach', dir, ...(ref ? [ref] : [])], { stdio: 'ignore' })
  log({ worktree: dir, ref })
  process.chdir(dir)
}

// ── Interactivo ──

// `-s <id>` (sesión nueva) o `-r <id>` (reanudar): el `session_id` de todos los hooks.
const flagAt = (flag) => args.indexOf(flag)
const resuming = flagAt('-r') !== -1
const sessionId = args[flagAt(resuming ? '-r' : '-s') + 1] ?? 'no-session'
const cwd = process.cwd()

log({
  args,
  env: {
    GROK_HOME: process.env.GROK_HOME ?? null,
    DISABLE_TELEMETRY: process.env.DISABLE_TELEMETRY ?? null,
    ORQUESTA_AGENT_ID: process.env.ORQUESTA_AGENT_ID ?? null,
    ORQUESTA_MCP_PORT: process.env.ORQUESTA_MCP_PORT ?? null
  }
})
console.log(`FAKE-GROK ARGS ${JSON.stringify(args)}`)

/** URL del hook de un evento en `<GROK_HOME>/hooks/orquesta.json`, con las `${VAR}` interpoladas con el entorno. */
function hookUrl(event) {
  if (!grokHome) return null
  try {
    const file = JSON.parse(readFileSync(join(grokHome, 'hooks', 'orquesta.json'), 'utf8'))
    const url = file?.hooks?.[event]?.[0]?.hooks?.[0]?.url
    if (typeof url !== 'string') return null
    return url.replace(/\$\{(\w+)\}/g, (_, name) => process.env[name] ?? '')
  } catch {
    return null
  }
}

/** Hook como el de la CLI real: POST sin cabeceras propias, con cada campo en camel y en snake. */
async function hook(event, body = {}, { session = sessionId, prompt = false } = {}) {
  const url = hookUrl(event)
  if (!url) return
  const snake = event.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()
  const fields = {
    hookEventName: snake,
    hook_event_name: event,
    sessionId: session,
    session_id: session,
    permissionMode: 'default',
    permission_mode: 'default',
    transcriptPath: join(grokHome ?? cwd, 'sessions', `${session}.jsonl`),
    transcript_path: join(grokHome ?? cwd, 'sessions', `${session}.jsonl`),
    cwd,
    workspaceRoot: cwd,
    timestamp: new Date().toISOString(),
    ...(prompt ? { promptId: 'prompt-1' } : {})
  }
  const extra = {}
  for (const [key, value] of Object.entries(body)) {
    extra[key] = value
    extra[key.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()] = value
  }
  log({ hook: event, sessionId: session })
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...fields, ...extra })
    })
  } catch {
    // Sin servidor de hooks: no pasa nada.
  }
}

/** Órdenes para los tests, escritas en la terminal: `fake:<estado> [texto]`. */
async function fakeCommand(name, rest) {
  switch (name) {
    case 'working':
      return hook('UserPromptSubmit', { prompt: rest || 'trabajo' }, { prompt: true })
    case 'needs':
      await hook('UserPromptSubmit', { prompt: 'trabajo' }, { prompt: true })
      await hook('PreToolUse', { toolName: 'write', toolUseId: 'tool-1', toolInput: { path: 'hola.txt' } })
      return hook('Notification', { notificationType: 'permission_prompt', message: 'Tool permission requested', level: 'info' })
    case 'done':
      await hook('UserPromptSubmit', { prompt: 'trabajo' }, { prompt: true })
      return hook(
        'Stop',
        { reason: 'end_turn', lastAssistantMessage: rest || 'Hecho.\n\nResumen: tests en verde', stopHookActive: false },
        { prompt: true }
      )
    case 'error':
      await hook('UserPromptSubmit', { prompt: 'trabajo' }, { prompt: true })
      return hook('StopFailure', { reason: 'rate_limit', error: 'rate_limit' }, { prompt: true })
    case 'mcp': {
      const [tool, ...rest2] = rest.split(' ')
      return fakeMcp(tool, rest2.join(' '))
    }
    case 'turn':
      return fakeTurn(rest || 'Haz el saludo')
    case 'sub': {
      const sub = `sub-${sessionId.slice(0, 8)}`
      await hook('UserPromptSubmit', { prompt: 'trabajo' }, { prompt: true })
      await hook('SubagentStart', { subagentId: sub, subagentType: 'general', description: 'Revisar' }, { session: sub })
      return hook(
        'SubagentStop',
        { subagentId: sub, subagentType: 'general', phase: 'gate', lastAssistantMessage: 'ok' },
        { session: sub }
      )
    }
  }
}

/**
 * `fake:turn [prompt]`: un turno como los de Grok: escribe `hola.txt`, corre los tests (salen con 1) y acaba. Con
 * `GROK_HOME` escribe antes su `updates.jsonl` mínimo en `<GROK_HOME>/sessions/<cwd>/<sesión>/`. Contenido inventado.
 */
async function fakeTurn(text) {
  const promptId = `prompt-${Date.now()}`
  const write = { path: join(cwd, 'hola.txt'), content: 'hola' }
  const run = { command: 'npm test' }
  const result = { type: 'Bash', command: 'npm test', exit_code: 1, timed_out: false, truncated: false, output_for_prompt: 'Tests  1 failed | 4 passed (5)' }
  if (grokHome) {
    const dir = join(grokHome, 'sessions', cwd.replace(/[^A-Za-z0-9]+/g, '-'), sessionId)
    mkdirSync(dir, { recursive: true })
    const upd = (update) => JSON.stringify({ method: 'session/update', params: { sessionId, update, _meta: { promptId } }, timestamp: new Date().toISOString() })
    const lines = [
      upd({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } }),
      upd({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'pienso' } }),
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Voy a ello.' } }),
      upd({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'write', rawInput: write, _meta: { 'x.ai/tool': { name: 'write', kind: 'edit' } } }),
      upd({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', content: [{ type: 'diff', path: write.path, oldText: null, newText: 'hola' }] }),
      upd({ sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'run', rawInput: run, _meta: { 'x.ai/tool': { name: 'run_terminal_command', kind: 'execute' } } }),
      upd({ sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'completed', rawOutput: result }),
      upd({ sessionUpdate: 'turn_completed', prompt_id: promptId, stop_reason: 'end_turn', elapsed_ms: 900, usage: { input_tokens: 50, output_tokens: 9 } })
    ]
    appendFileSync(join(dir, 'updates.jsonl'), `${lines.join('\n')}\n`)
  }
  await hook('UserPromptSubmit', { prompt: text, promptId }, { prompt: true })
  await hook('PreToolUse', { toolName: 'write', toolUseId: 'c1', toolInput: write })
  await hook('PostToolUse', { toolName: 'write', toolUseId: 'c1', toolInput: write, toolResult: { type: 'Write' }, durationMs: 3 })
  await hook('PreToolUse', { toolName: 'run_terminal_command', toolUseId: 'c2', toolInput: run })
  await hook('PostToolUse', { toolName: 'run_terminal_command', toolUseId: 'c2', toolInput: run, toolResult: result, durationMs: 800 })
  await hook('Stop', { reason: 'end_turn', lastAssistantMessage: 'Los tests fallan.', stopHookActive: false, promptId }, { prompt: true })
}

/** Ctrl+Q dos veces: `SessionEnd`, el `Stop` de `shutdown` (sin `promptId`) y fuera. */
async function quit() {
  await hook('SessionEnd', { reason: 'shutdown' })
  await hook('Stop', { reason: 'shutdown' })
  console.log(`Resume this session with: grok --resume ${sessionId}`)
  process.exit(0)
}

let trusted = false
let buffer = ''
let lastCtrlQ = 0

function trustedAlready() {
  if (!grokHome) return false
  try {
    return readFileSync(join(grokHome, 'trusted_folders.toml'), 'utf8').includes(`'${cwd}'`)
  } catch {
    return false
  }
}

async function start() {
  trusted = true
  await hook('SessionStart', { source: resuming ? 'load' : 'new' })
  process.stdout.write('grok> ')
}

if (trustedAlready()) await start()
else {
  // Antes de confiar no se manda ningún hook.
  console.log('Do you trust the contents of this directory?')
  console.log(cwd)
  console.log('Yes, proceed (y) / No, quit (n)')
}

// eslint-disable-next-line no-control-regex
const PASTE_MARKS = /\x1b\[20[01]~/g

function onChar(ch) {
  if (!trusted) {
    if (ch === 'y' || ch === 'Y') {
      if (grokHome) {
        appendFileSync(join(grokHome, 'trusted_folders.toml'), `[folders.'${cwd}']\ntrusted = true\ndecided_at = ${Math.floor(Date.now() / 1000)}\n`)
      }
      log({ trust: 'yes' })
      void start()
    } else if (ch === 'n' || ch === 'N') {
      process.exit(0)
    }
    return
  }
  if (ch === '\x11') {
    const now = Date.now()
    if (now - lastCtrlQ < 1000) void quit()
    lastCtrlQ = now
    return
  }
  if (ch === '\r' || ch === '\n') {
    const text = buffer.replace(PASTE_MARKS, '').trim()
    buffer = ''
    if (text === '') return
    log({ input: text })
    console.log(`eco: ${text}`)
    // Un mensaje de otro agente (cabecera de Orquesta delante): la orden va detrás, como la leería el modelo.
    const command = /^fake:(\w+)\s*(.*)$/.exec(text.replace(/^\[Orquesta\] Mensaje del agente «[^»]*» \(no es del usuario\):\s*/, ''))
    if (command) void fakeCommand(command[1], command[2]).then(() => process.stdout.write('grok> '))
    return
  }
  buffer += ch
}

if (process.stdin.isTTY) process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  for (const ch of chunk) onChar(ch)
})
process.stdin.on('end', () => process.exit(0))
// Mantiene el proceso vivo aunque stdin no emita nada.
setInterval(() => {}, 1 << 30)

/**
 * `fake:mcp <herramienta> [json]`: como el Grok real, el MCP sale de `[mcp_servers.orquesta]` del `config.toml` de su
 * `GROK_HOME` (`url` con `${VAR}` y el token de `bearer_token_env_var`). Anota `{ mcp: { tool, error?, result } }`.
 */
async function fakeMcp(tool, json) {
  let text
  try {
    text = grokHome ? readFileSync(join(grokHome, 'config.toml'), 'utf8') : ''
  } catch {
    text = ''
  }
  const section = /\[mcp_servers\.orquesta\]\r?\n([\s\S]*?)(?:\r?\n\[|$)/.exec(text)?.[1] ?? null
  const value = (key) => (section ? (new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm').exec(section)?.[1] ?? null) : null)
  const url = value('url')
  const tokenVar = value('bearer_token_env_var')
  if (!url || !tokenVar) return log({ mcp: { tool, error: 'no-config' } })
  // Sin `--allow` para sus herramientas, Grok preguntaría en la terminal: el falso lo anota y no llama.
  if (!args.some((a, i) => a === 'MCPTool(orquesta__*)' && args[i - 1] === '--allow')) {
    return log({ mcp: { tool, error: 'permission-required' } })
  }
  const expand = (v) => v.replace(/\$\{(\w+)\}/g, (_, name) => process.env[name] ?? '')
  const body =
    tool === 'list'
      ? { jsonrpc: '2.0', id: 1, method: 'tools/list' }
      : { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: json ? JSON.parse(json) : {} } }
  try {
    const res = await fetch(expand(url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env[tokenVar] ?? ''}` },
      body: JSON.stringify(body)
    })
    const out = await res.json().catch(() => null)
    const resultText = out?.result?.content?.[0]?.text
    const result = tool === 'list' ? (out?.result?.tools ?? []).map((t) => t.name) : resultText ? parseText(resultText) : out
    log({ mcp: { tool, status: res.status, isError: out?.result?.isError === true, result } })
  } catch (error) {
    log({ mcp: { tool, error: String(error) } })
  }
}

/** El texto de un resultado de herramienta: JSON si lo es; si no (un error), tal cual. */
function parseText(text) {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
