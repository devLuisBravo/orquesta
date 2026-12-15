// `claude` falso para los tests e2e: sin red, sin credenciales.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)

// Los tests no pueden leer el canvas de xterm: anotan aquí cada arranque interactivo.
const logArgs = () => {
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(args)}\n`)
}

// `fake:orphan`: el proceso que se queda vivo en la consola tras salir el `claude` falso.
if (args[0] === '--fake-orphan') {
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ orphanPid: process.pid })}\n`)
  setTimeout(() => process.exit(0), Number(args[1]) || 8000)
  await new Promise(() => {})
}

if (args.includes('--version')) {
  console.log('9.9.9 (Claude Code)')
  process.exit(0)
}

// Cuentas: con `CLAUDE_CONFIG_DIR` (cuentas añadidas en Orquesta) la sesión es un archivo marcador en esa carpeta;
// sin la variable (la cuenta principal), siempre hay sesión.
const configDir = process.env.CLAUDE_CONFIG_DIR
const sessionMarker = configDir ? join(configDir, '.fake-claude-session') : null

if (args[0] === 'auth' && args[1] === 'status') {
  const loggedIn = sessionMarker === null || existsSync(sessionMarker)
  console.log(
    JSON.stringify(
      loggedIn
        ? { loggedIn: true, authMethod: 'claude.ai', email: 'e2e@example.com', subscriptionType: 'pro' }
        : { loggedIn: false }
    )
  )
  process.exit(loggedIn ? 0 : 1)
}

// URL del inicio de sesión que imprime `auth login` con `FAKE_CLAUDE_LOGIN_URL` (corta, para que la terminal no la parta).
const LOGIN_URL = 'https://claude.ai/oauth/authorize?code=true&state=e2e'

if (args[0] === 'auth' && args[1] === 'login') {
  // Con `FAKE_CLAUDE_LOGIN_URL`, como el de verdad en otra máquina: imprime la URL del navegador y espera el código
  // que da la página (una línea por la entrada); lo anota en el registro (`{ loginCode }`) y entonces hay sesión.
  // Sin la variable, la sesión queda iniciada al momento.
  if (process.env.FAKE_CLAUDE_LOGIN_URL) {
    if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ login: 'url' })}\n`)
    console.log('Opening browser to sign in...')
    console.log(`If the browser didn't open, visit: ${LOGIN_URL}`)
    process.stdout.write('Paste code here if prompted > ')
    const code = await new Promise((resolve) => createInterface({ input: process.stdin }).once('line', resolve))
    if (process.env.FAKE_CLAUDE_LOG) {
      appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ loginCode: String(code).trim() })}\n`)
    }
  }
  if (sessionMarker) writeFileSync(sessionMarker, 'e2e')
  console.log('Login successful.')
  process.exit(0)
}

if (args[0] === 'auth' && args[1] === 'logout') {
  if (sessionMarker) rmSync(sessionMarker, { force: true })
  console.log('Successfully logged out.')
  process.exit(0)
}

// `claude -p /usage --output-format json`: el uso de la cuenta, local y sin modelo (lo consulta la app al arrancar).
if (args.includes('-p') && args.includes('/usage')) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const at = (hours) => {
    const d = new Date(Date.now() + hours * 3_600_000)
    const h = d.getHours()
    return `${months[d.getMonth()]} ${d.getDate()}, ${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'am' : 'pm'}`
  }
  const result = [
    'You are currently using your subscription to power your Claude Code usage',
    '',
    `Current session: 12% used · resets ${at(3)}`,
    `Current week (all models): 34% used · resets ${at(72)}`
  ].join('\n')
  console.log(
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0, local_command: 'usage', result })
  )
  process.exit(0)
}

// Sesión oculta del dictado local (`src/main/voice/dictation.ts`): la lanza el anfitrión con su token en el entorno.
if (process.env.ORQUESTA_DICTATION_TOKEN) {
  await runDictation()
} else {
  logArgs()
}

/**
 * Dictado en modo `tap` como el de Claude Code, sin micro: con el cuadro vacío, Espacio «graba»; otro Espacio para y
 * escribe `FAKE_CLAUDE_DICTATION_TEXT` (por defecto, `texto dictado de prueba`). Con tres palabras o más lo envía; con
 * menos lo deja en el cuadro (Enter lo envía). Esc cancela y Ctrl+U vacía el cuadro. Enviar es el hook
 * `UserPromptSubmit` del `--settings` (url y cabeceras con sus variables): si responde `block`, o falla (`onFailure`),
 * el texto vuelve al cuadro; si no, «llamaría al modelo» (`{ dictationLeaked }` en el registro). Con
 * `FAKE_CLAUDE_TRUST_DIALOG`, antes pide confiar en la carpeta («No, exit» marcado) hasta que se acepta una vez.
 * Registro (`FAKE_CLAUDE_LOG`): `{ dictation: 'session' | 'start' | 'stop' | 'cancel' | 'blocked', … }`.
 */
async function runDictation() {
  const { readFileSync } = await import('node:fs')
  const settingsAt = args.indexOf('--settings')
  const settings = JSON.parse(readFileSync(args[settingsAt + 1], 'utf8'))
  const hookDef = settings.hooks?.UserPromptSubmit?.[0]?.hooks?.[0] ?? null
  const dlog = (entry) => {
    if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(entry)}\n`)
  }
  const out = (text) => process.stdout.write(text)
  if (process.stdin.isTTY) process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')

  const trustMarker = join(process.cwd(), '.fake-trusted')
  let trusting = Boolean(process.env.FAKE_CLAUDE_TRUST_DIALOG) && !existsSync(trustMarker)
  let trustYes = false
  const drawTrust = () =>
    out(`\r\nIs this a project you created or one you trust?\r\n${trustYes ? '  No, exit\r\n❯ Yes, I trust this folder' : '❯ No, exit\r\n  Yes, I trust this folder'}\r\n`)
  const banner = () => {
    dlog({ dictation: 'session', args, language: settings.language ?? null, voice: settings.voice ?? null })
    out('\r\n ▐▛███▜▌   Claude Code v9.9.9\r\n❯ ')
  }
  if (trusting) drawTrust()
  else banner()

  let box = ''
  let recording = false
  let ctrlC = 0
  const text = process.env.FAKE_CLAUDE_DICTATION_TEXT ?? 'texto dictado de prueba'

  async function submit(prompt) {
    let blocked
    try {
      const headers = { 'Content-Type': 'application/json' }
      for (const [k, v] of Object.entries(hookDef?.headers ?? {})) {
        headers[k] = String(v).replace(/\$\{?([A-Z_][A-Z0-9_]*)\}?/g, (_, name) =>
          (hookDef.allowedEnvVars ?? []).includes(name) ? (process.env[name] ?? '') : ''
        )
      }
      const res = await fetch(hookDef.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ session_id: 'fake-dictation', hook_event_name: 'UserPromptSubmit', cwd: process.cwd(), prompt })
      })
      const body = await res.text()
      if (res.status < 200 || res.status > 299) blocked = hookDef.onFailure === 'block'
      else blocked = body !== '' && JSON.parse(body)?.decision === 'block'
    } catch {
      blocked = hookDef?.onFailure === 'block'
    }
    if (blocked) {
      dlog({ dictation: 'blocked', text: prompt })
      out('\r\nUserPromptSubmit operation blocked by hook\r\n❯ ')
      // Como el de verdad: el texto vuelve al cuadro.
      box = prompt
      out(box)
    } else {
      dlog({ dictationLeaked: prompt })
      out('\r\nMODEL CALLED\r\n❯ ')
      box = ''
    }
  }

  process.stdin.on('data', (chunk) => {
    if (trusting) {
      if (chunk === '\x1b[B' || chunk === '\x1b[A') {
        trustYes = !trustYes
        drawTrust()
      } else if (chunk === '\r') {
        if (!trustYes) {
          out("\r\nClaude Code didn't start because this folder isn't trusted.\r\n")
          process.exit(1)
        }
        writeFileSync(trustMarker, 'yes')
        trusting = false
        banner()
      }
      return
    }
    for (const ch of chunk === '\x1b[B' || chunk === '\x1b[A' ? [chunk] : [...chunk]) {
      if (ch === '\x03') {
        if (++ctrlC >= 2) process.exit(0)
        continue
      }
      ctrlC = 0
      if (ch === ' ' && recording) {
        recording = false
        dlog({ dictation: 'stop', text })
        if (text.trim().split(/\s+/).length >= 3) void submit(text)
        else {
          box = text
          out(`\r\n❯ ${box}`)
        }
      } else if (ch === ' ' && box === '') {
        recording = true
        dlog({ dictation: 'start' })
        out('\r\n● REC · tap to send')
      } else if (ch === '\x1b') {
        if (recording) {
          recording = false
          dlog({ dictation: 'cancel' })
          out('\r\n❯ ')
        }
      } else if (ch === '\x15') {
        box = ''
        out('\r\n❯ ')
      } else if (ch === '\r') {
        if (box !== '') void submit(box)
      } else if (ch >= ' ') {
        box += ch
        out(ch)
      }
    }
  })
  setInterval(() => {}, 1 << 30)
  await new Promise(() => {})
}

// `--resume <id>` con un id que no existe (contiene «deadbeef»): falla como el Claude real.
const resumeAt = args.indexOf('--resume')
if (resumeAt !== -1 && String(args[resumeAt + 1] ?? '').includes('deadbeef')) {
  console.log(`No conversation found with session ID: ${args[resumeAt + 1]}`)
  process.exit(1)
}

console.log(`FAKE-CLAUDE ARGS ${JSON.stringify(args)}`)
process.stdout.write('> ')

// Hooks como los de Claude Code (al servidor de Orquesta, con su token): para ver estados sin modelo.
const sessionAt = args.indexOf('--session-id')
const sessionId = sessionAt === -1 ? undefined : args[sessionAt + 1]
async function hook(event, body = {}) {
  const port = process.env.ORQUESTA_PORT
  if (!port) return
  try {
    await fetch(`http://127.0.0.1:${port}/hook/${event}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.ORQUESTA_TOKEN ?? ''}`,
        'X-Orquesta-Agent': process.env.ORQUESTA_AGENT_ID ?? ''
      },
      body: JSON.stringify({ session_id: sessionId, hook_event_name: event, cwd: process.cwd(), ...body })
    })
  } catch {
    // Sin servidor de hooks: no pasa nada.
  }
}

const log = (entry) => {
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(entry)}\n`)
}

/**
 * Hook que espera respuesta (`PermissionRequest`), como Claude Code: timeout del cliente de 600 s. Con
 * `closeAfterMs`, corta la conexión antes (lo que hace Claude Code si rechazas en la terminal). Devuelve
 * `{ status, body }` o `{ closed: true }`.
 */
function heldHook(event, body, { closeAfterMs = null } = {}) {
  return new Promise((resolve) => {
    const port = process.env.ORQUESTA_PORT
    if (!port) return resolve({ status: 0, body: '' })
    const req = request(
      {
        host: '127.0.0.1',
        port: Number(port),
        method: 'POST',
        path: `/hook/${event}`,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.ORQUESTA_TOKEN ?? ''}`,
          'X-Orquesta-Agent': process.env.ORQUESTA_AGENT_ID ?? ''
        },
        timeout: 600_000
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
      }
    )
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve({ closed: true }))
    req.end(JSON.stringify({ session_id: sessionId, hook_event_name: event, cwd: process.cwd(), ...body }))
    if (closeAfterMs !== null) setTimeout(() => req.destroy(), closeAfterMs)
  })
}

/** `tool_input` de prueba para una herramienta. */
function toolInputFor(tool, arg) {
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return { command: arg || 'npm test', description: 'Prueba' }
    case 'Write':
      return { file_path: join(process.cwd(), arg || 'a.txt'), content: 'hola\n' }
    case 'Edit':
      return { file_path: join(process.cwd(), arg || 'a.txt'), old_string: 'hola', new_string: 'adiós' }
    case 'Read':
      return { file_path: join(process.cwd(), arg || 'README.md') }
    default:
      return { value: arg }
  }
}

const QUESTION_INPUT = {
  questions: [
    {
      question: '¿Prefieres A o B?',
      header: 'Elección',
      options: [
        { label: 'A', description: 'Elegir la opción A' },
        { label: 'B', description: 'Elegir la opción B' }
      ],
      multiSelect: false
    }
  ]
}

/** Cuándo «contesta en la terminal» `fake:reject` / `fake:approve`. */
const TERMINAL_DELAY_MS = 2500

const PLAN_INPUT = { plan: '# Plan: prueba\n\n1. Paso uno\n2. Paso dos\n', planFilePath: join(process.cwd(), 'plan.md') }

/**
 * Pide permiso como Claude Code: `PreToolUse` y luego `PermissionRequest` retenido. Escribe en la terminal (y en
 * el registro, `{ decision }`) lo que decide la app; con `allow`, manda `PostToolUse` y `Stop`.
 * `terminal`: `reject` corta la conexión a los 2,5 s (rechazo en la terminal); `approve` manda `PostToolUse` a
 * los 2,5 s con la conexión abierta (aprobado en la terminal).
 */
async function askPermission(tool, toolInput, terminal = null) {
  await hook('UserPromptSubmit', { prompt: 'trabajo' })
  await hook('PreToolUse', { tool_name: tool, tool_input: toolInput, tool_use_id: 'toolu_fake' })
  if (terminal === 'approve') {
    const post = () => hook('PostToolUse', { tool_name: tool, tool_input: toolInput, tool_use_id: 'toolu_fake' })
    setTimeout(() => void post(), TERMINAL_DELAY_MS)
  }
  const reply = await heldHook(
    'PermissionRequest',
    { tool_name: tool, tool_input: toolInput, permission_suggestions: [] },
    { closeAfterMs: terminal === 'reject' ? TERMINAL_DELAY_MS : null }
  )
  let decision = null
  if (reply.status === 200) {
    try {
      decision = JSON.parse(reply.body)?.hookSpecificOutput?.decision ?? null
    } catch {
      decision = null
    }
  }
  log({ decision, status: reply.status ?? null, closed: reply.closed === true })
  console.log(decision ? `fake: decisión ${JSON.stringify(decision)}` : 'fake: sin decisión')
  process.stdout.write('> ')
  if (decision?.behavior === 'allow') {
    await hook('PostToolUse', { tool_name: tool, tool_input: decision.updatedInput ?? toolInput, tool_use_id: 'toolu_fake' })
    await hook('Stop', { last_assistant_message: 'Hecho.', background_tasks: [] })
  }
}

/**
 * Órdenes para los tests (se escriben como un prompt): `fake:exit` (sale solo), `fake:orphan <ms>` (sale y deja un
 * hijo vivo en su consola), `fake:working`, `fake:done <mensaje>`,
 * `fake:needs`, `fake:waiting` y `fake:error`. Mandan los hooks que mandaría Claude Code. Peticiones que se
 * responden desde la app: `fake:permission <herramienta> <arg>`, `fake:question`, `fake:plan`, y
 * `fake:reject|approve <herramienta> <arg>` (se rechaza o se aprueba en la «terminal»).
 */
async function fakeCommand(name, rest) {
  const [tool = 'Bash', ...args] = rest.split(/\s+/).filter(Boolean)
  switch (name) {
    case 'exit':
      // Sale solo, como `/exit` en Claude Code (nadie lo cierra desde Orquesta).
      return process.exit(0)
    case 'orphan': {
      // Deja un proceso vivo en la misma consola durante `<ms>` (por defecto 8 s) y sale; el proceso anota su PID.
      // Con `start /b` desde un `cmd` intermedio: un hijo directo de Node iría en su job y moriría con él.
      const ms = Number(tool) > 0 ? Number(tool) : 8000
      const line = `"start "" /b "${process.execPath}" "${fileURLToPath(import.meta.url)}" --fake-orphan ${ms}"`
      spawn('cmd.exe', ['/d', '/s', '/c', line], { stdio: 'ignore', windowsVerbatimArguments: true })
      setTimeout(() => process.exit(0), 1000)
      return
    }
    case 'permission':
      return askPermission(tool, toolInputFor(tool, args.join(' ')))
    case 'question':
      return askPermission('AskUserQuestion', QUESTION_INPUT)
    case 'plan':
      return askPermission('ExitPlanMode', PLAN_INPUT)
    case 'reject':
      return askPermission(tool, toolInputFor(tool, args.join(' ')), 'reject')
    case 'approve':
      return askPermission(tool, toolInputFor(tool, args.join(' ')), 'approve')
    case 'working':
      return hook('UserPromptSubmit', { prompt: rest || 'trabajo' })
    case 'done':
      await hook('UserPromptSubmit', { prompt: 'trabajo' })
      return hook('Stop', { last_assistant_message: rest || 'Hecho.', background_tasks: [] })
    case 'needs':
      await hook('UserPromptSubmit', { prompt: 'trabajo' })
      return hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })
    case 'waiting':
      await hook('UserPromptSubmit', { prompt: 'trabajo' })
      return hook('Stop', {
        last_assistant_message: rest || 'Sigo en segundo plano.',
        background_tasks: [{ type: 'subagent', description: 'Revisar los tests' }]
      })
    case 'error':
      await hook('UserPromptSubmit', { prompt: 'trabajo' })
      return hook('StopFailure', { error: 'rate_limit' })
    case 'turn':
      return fakeTurn(rest || 'Arregla el login')
    case 'title':
      return fakeTitle(rest || 'Cambios de UI en Foco y Terminales')
    case 'mcp':
      return fakeMcp(tool, args.join(' '))
  }
}

/**
 * `fake:title [título]`: como Claude Code, escribe en su transcript un `ai-title` (solo si la sesión no tiene `--name`;
 * con nombre, el de verdad no lo genera) y acaba un turno (`UserPromptSubmit` y `Stop` con `transcript_path`). Con
 * `CLAUDE_CONFIG_DIR` (nunca en el `~/.claude` real). Contenido inventado.
 */
async function fakeTitle(title) {
  const transcript = configDir ? join(configDir, 'projects', 'e2e', `${sessionId}.jsonl`) : null
  if (!transcript) return
  mkdirSync(dirname(transcript), { recursive: true })
  const named = args.includes('--name')
  const lines = [{ type: 'user', sessionId, isSidechain: false, message: { role: 'user', content: 'tema' } }]
  if (!named) lines.push({ type: 'ai-title', aiTitle: title, sessionId })
  appendFileSync(transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  await hook('UserPromptSubmit', { prompt: 'tema', transcript_path: transcript })
  await hook('Stop', { transcript_path: transcript, last_assistant_message: 'Hecho.', background_tasks: [] })
}

/**
 * `fake:mcp <herramienta> [json]`: llama a una herramienta del MCP de Orquesta como el Claude real: la entrada
 * `orquesta` del `--mcp-config`, con sus `${VAR}` expandidas con el entorno. Anota `{ mcp: { tool, error?, result } }`.
 */
async function fakeMcp(tool, json) {
  const { readFileSync } = await import('node:fs')
  const at = args.indexOf('--mcp-config')
  let entry
  try {
    entry = at === -1 ? null : JSON.parse(readFileSync(args[at + 1], 'utf8'))?.mcpServers?.orquesta ?? null
  } catch {
    entry = null
  }
  if (!entry) return log({ mcp: { tool, error: 'no-config' } })
  const expand = (v) => String(v).replace(/\$\{(\w+)\}/g, (_, name) => process.env[name] ?? '')
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  for (const [k, v] of Object.entries(entry.headers ?? {})) headers[k] = expand(v)
  const body =
    tool === 'list'
      ? { jsonrpc: '2.0', id: 1, method: 'tools/list' }
      : { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: json ? JSON.parse(json) : {} } }
  try {
    const res = await fetch(expand(entry.url), { method: 'POST', headers, body: JSON.stringify(body) })
    const out = await res.json().catch(() => null)
    const text = out?.result?.content?.[0]?.text
    const result = tool === 'list' ? (out?.result?.tools ?? []).map((t) => t.name) : text ? parseText(text) : out
    log({ mcp: { tool, status: res.status, isError: out?.result?.isError === true, result } })
  } catch (error) {
    log({ mcp: { tool, error: String(error) } })
  }
  process.stdout.write('> ')
}

/**
 * `fake:turn [prompt]`: un turno entero como los de Claude Code, con `prompt_id`: edita un archivo, corre los tests y
 * fallan (`PostToolUseFailure` con «Exit code 1») y acaba. Con `CLAUDE_CONFIG_DIR` (nunca en el `~/.claude` real)
 * escribe antes su transcript mínimo en `<CLAUDE_CONFIG_DIR>/projects/e2e/<sesión>.jsonl`. Contenido inventado.
 */
async function fakeTurn(text) {
  const promptId = randomUUID()
  const cwd = process.cwd()
  const file = join(cwd, 'src', 'turno.ts')
  const transcript = configDir ? join(configDir, 'projects', 'e2e', `${sessionId}.jsonl`) : null
  const edit = { file_path: file, old_string: 'a', new_string: 'b' }
  const patch = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-a', '+b', '+c'] }]
  const testOut = 'Exit code 1\nFAIL src/turno.test.ts\n      Tests  1 failed | 4 passed (5)'
  if (transcript) {
    mkdirSync(dirname(transcript), { recursive: true })
    const base = () => ({ sessionId, cwd, isSidechain: false, promptId, timestamp: new Date().toISOString() })
    const lines = [
      { type: 'user', ...base(), message: { role: 'user', content: text } },
      { type: 'assistant', ...base(), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Miro el login.' }], usage: { input_tokens: 30, output_tokens: 7 } } },
      { type: 'assistant', ...base(), message: { id: 'm2', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_e1', name: 'Edit', input: edit }] } },
      { type: 'user', ...base(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_e1', content: 'ok', is_error: false }] }, toolUseResult: { filePath: file, structuredPatch: patch } },
      { type: 'assistant', ...base(), message: { id: 'm3', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_b1', name: 'Bash', input: { command: 'npm test' } }] } },
      { type: 'user', ...base(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_b1', content: testOut, is_error: true }] }, toolUseResult: 'Error: Exit code 1' },
      { type: 'system', subtype: 'turn_duration', durationMs: 1200, isSidechain: false, timestamp: new Date().toISOString() }
    ]
    appendFileSync(transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  const common = { prompt_id: promptId, ...(transcript ? { transcript_path: transcript } : {}) }
  await hook('UserPromptSubmit', { ...common, prompt: text })
  await hook('PreToolUse', { ...common, tool_name: 'Edit', tool_input: edit, tool_use_id: 'toolu_e1' })
  await hook('PostToolUse', { ...common, tool_name: 'Edit', tool_input: edit, tool_use_id: 'toolu_e1', tool_response: { filePath: file, structuredPatch: patch } })
  await hook('PreToolUse', { ...common, tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'toolu_b1' })
  await hook('PostToolUseFailure', { ...common, tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'toolu_b1', error: testOut, is_interrupt: false })
  await hook('Stop', { ...common, last_assistant_message: 'Los tests fallan.', background_tasks: [] })
}

// eslint-disable-next-line no-control-regex
const PASTE_MARKS = /\x1b\[20[01]~/g
// Como la CLI real, que interpreta las secuencias de la terminal (respuestas a sus consultas, foco…) en vez de tomarlas
// por texto, y Ctrl+U, que vacía lo escrito hasta ahí.
// eslint-disable-next-line no-control-regex
const TERMINAL_SEQUENCES = /\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g
const CLEAR_LINE = '\x15'

/** Lo tecleado en una línea, como lo vería la CLI: sin marcas de pegado ni secuencias, y tras el último Ctrl+U. */
function typed(line) {
  const afterClear = line.slice(line.lastIndexOf(CLEAR_LINE) + 1)
  return afterClear.replace(PASTE_MARKS, '').replace(TERMINAL_SEQUENCES, '')
}

// Prompt inicial (`claude … -- "<tarea>"`): como la CLI real, lo envía nada más arrancar (se anota como una entrada).
const dashDash = args.indexOf('--')
if (dashDash !== -1 && args[dashDash + 1] !== undefined) {
  const initial = args[dashDash + 1]
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ input: initial })}\n`)
  console.log(`eco: ${initial}`)
  // Assist (`--strict-mcp-config`): su primer mensaje es una orden del test, como las que le llegan después. Va un poco
  // más tarde: las funciones de abajo aún no están listas en este punto del módulo.
  const order = /^fake:(\w+)\s*(.*)$/s.exec(initial.trim())
  if (args.includes('--strict-mcp-config') && order) setTimeout(() => void fakeCommand(order[1], order[2]), 300)
}

const AGENT_MESSAGE_HEADER = /^\[Orquesta\] Mensaje del agente «[^»]*» \(no es del usuario\):\s*/
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  // Lo recibido, sin las marcas de pegado: los tests lo leen del registro (una línea JSON con `input`).
  const text = typed(line)
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ input: text })}\n`)
  console.log(`eco: ${text}`)
  process.stdout.write('> ')
  // Un mensaje de otro agente (cabecera de Orquesta delante): la orden va detrás, como la leería el modelo.
  const command = /^fake:(\w+)\s*(.*)$/.exec(text.trim().replace(AGENT_MESSAGE_HEADER, ''))
  if (command?.[1] === 'size') printSize()
  else if (command) void fakeCommand(command[1], command[2])
})

/**
 * `fake:size`: el tamaño del PTY ahora mismo. Lo anota en el registro (`{ size: { cols, rows } }`) y pinta una raya
 * que ocupa justo esas columnas, como el recuadro del prompt de Claude Code: en una terminal más estrecha que el PTY
 * se parte en dos líneas.
 */
function printSize() {
  const [cols, rows] = process.stdout.isTTY ? windowSize() : [0, 0]
  log({ size: { cols, rows } })
  console.log(`size: ${cols}x${rows}`)
  if (cols > 0) console.log('─'.repeat(cols))
  process.stdout.write('> ')
}

/**
 * El tamaño de la consola, leído ahora. `getWindowSize()` devuelve el de la última señal de cambio de tamaño, y en
 * Windows Node solo la recibe con la entrada en modo raw (Claude Code la usa; este falso lee por líneas).
 */
function windowSize() {
  const fresh = []
  if (typeof process.stdout._handle?.getWindowSize === 'function' && !process.stdout._handle.getWindowSize(fresh)) {
    return fresh
  }
  return process.stdout.getWindowSize()
}
rl.on('close', () => process.exit(0))
// Mantiene el proceso vivo aunque stdin no emita nada.
setInterval(() => {}, 1 << 30)

/** El texto de un resultado de herramienta: JSON si lo es; si no (un error), tal cual. */
function parseText(text) {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
