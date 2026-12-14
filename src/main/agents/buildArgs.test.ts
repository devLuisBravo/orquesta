import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { nodePtyFactory } from '../pty/ptyFactory'
import {
  buildClaudeArgs,
  buildExecCommand,
  buildResumeArgs,
  buildSpawnCommand,
  cleanInitialPrompt,
  initialPromptArgs,
  initialPromptDelivery,
  initialPromptPaste,
  escapeCmdArg,
  escapeCmdCommand,
  isConversationMissing,
  isSessionInBackground,
  quoteWindowsArg,
  resumeSessionId,
  stripAnsi
} from './buildArgs'

const ID = '11111111-2222-4333-8444-555555555555'

describe('buildClaudeArgs', () => {
  it('mínimo: session-id y name', () => {
    expect(buildClaudeArgs({ sessionId: ID, title: 'Hola' })).toEqual(['--session-id', ID, '--name', 'Hola'])
    // Título automático: sin `--name`, para que Claude Code escriba su `ai-title`.
    expect(buildClaudeArgs({ sessionId: ID, title: null })).toEqual(['--session-id', ID])
  })

  it('con todo, en orden', () => {
    expect(
      buildClaudeArgs({
        sessionId: ID,
        title: 'Revisión "UI" home',
        agentName: 'orquestador',
        worktreeSlug: 'revision-ui-home',
        model: 'opus',
        effort: 'high',
        permissionMode: 'plan'
      })
    ).toEqual([
      '--session-id', ID,
      '--name', 'Revisión "UI" home',
      '--agent', 'orquestador',
      '-w', 'revision-ui-home',
      '--model', 'opus',
      '--effort', 'high',
      '--permission-mode', 'plan'
    ])
  })

  it('--settings al final, con la ruta tal cual', () => {
    const settingsPath = 'C:\\Users\\Luis B\\AppData\\Roaming\\orquesta\\claude-session-settings.json'
    const args = buildClaudeArgs({ sessionId: ID, title: 't', model: 'opus', settingsPath })
    expect(args).toEqual(['--session-id', ID, '--name', 't', '--model', 'opus', '--settings', settingsPath])
    expect(buildSpawnCommand('C:\\x\\claude.exe', args, 'win32').args).toBe(
      `--session-id ${ID} --name t --model opus --settings "${settingsPath}"`
    )
  })

  it('omite los opcionales vacíos o null', () => {
    const args = buildClaudeArgs({ sessionId: ID, title: 't', agentName: null, worktreeSlug: '', model: null, settingsPath: null })
    expect(args).toEqual(['--session-id', ID, '--name', 't'])
  })

  it('Assist: --strict-mcp-config junto a su --mcp-config (sin él, nada)', () => {
    const args = buildClaudeArgs({ sessionId: ID, title: 'Assist', settingsPath: 's.json', mcpConfigPath: 'm.json', strictMcpConfig: true })
    expect(args).toEqual(['--session-id', ID, '--name', 'Assist', '--settings', 's.json', '--strict-mcp-config', '--mcp-config', 'm.json'])
    expect(buildClaudeArgs({ sessionId: ID, title: 't', strictMcpConfig: true })).not.toContain('--strict-mcp-config')
  })
})

describe('quoteWindowsArg', () => {
  it('no entrecomilla lo simple', () => {
    expect(quoteWindowsArg('--name')).toBe('--name')
    expect(quoteWindowsArg('C:\\a\\b')).toBe('C:\\a\\b')
  })
  it('vacío y espacios', () => {
    expect(quoteWindowsArg('')).toBe('""')
    expect(quoteWindowsArg('con espacios')).toBe('"con espacios"')
  })
  it('comillas y barras invertidas', () => {
    expect(quoteWindowsArg('a "b" c')).toBe('"a \\"b\\" c"')
    expect(quoteWindowsArg('dir\\')).toBe('dir\\')
    expect(quoteWindowsArg('mi dir\\')).toBe('"mi dir\\\\"')
    expect(quoteWindowsArg('x\\"y')).toBe('"x\\\\\\"y"')
  })
})

describe('escape para cmd.exe', () => {
  it('escapa metacaracteres del comando', () => {
    expect(escapeCmdCommand('C:\\Program Files\\npm\\claude.cmd')).toBe('C:\\Program^ Files\\npm\\claude.cmd')
  })
  it('argumento con escape simple y doble', () => {
    expect(escapeCmdArg('a&b', false)).toBe('^"a^&b^"')
    expect(escapeCmdArg('a&b', true)).toBe('^^^"a^^^&b^^^"')
    expect(escapeCmdArg('100%', false)).toBe('^"100^%^"')
  })
})

describe('buildSpawnCommand', () => {
  const args = ['--name', 'Revisión "UI" home']

  it('mac/linux: array sin tocar', () => {
    expect(buildSpawnCommand('/usr/local/bin/claude', args, 'darwin')).toEqual({ file: '/usr/local/bin/claude', args })
  })

  it('Windows .exe: string ya entrecomillado', () => {
    const cmd = buildSpawnCommand('C:\\x\\claude.exe', args, 'win32')
    expect(cmd.file).toBe('C:\\x\\claude.exe')
    expect(cmd.args).toBe('--name "Revisión \\"UI\\" home"')
  })

  it('Windows .cmd: cmd.exe /d /s /c', () => {
    const cmd = buildSpawnCommand('C:\\npm\\claude.cmd', ['--name', 'a&b'], 'win32', 'C:\\Windows\\cmd.exe')
    expect(cmd.file).toBe('C:\\Windows\\cmd.exe')
    expect(cmd.args).toBe('/d /s /c "C:\\npm\\claude.cmd ^^^"--name^^^" ^^^"a^^^&b^^^""')
  })

  it('buildExecCommand marca verbatim solo para .cmd', () => {
    expect(buildExecCommand('C:\\x\\claude.exe', ['--version'], 'win32').verbatim).toBe(false)
    const c = buildExecCommand('C:\\x\\claude.cmd', ['--version'], 'win32')
    expect(c.verbatim).toBe(true)
    expect(c.args).toHaveLength(1)
  })
})

// --- Integración real del entrecomillado en Windows (ajuste 5) ---

const TITLES = ['Revisión "UI" home', 'con espacios', 'ñandú & co', '100% "listo"']
const PRINT_ARGV = 'console.log("@@" + JSON.stringify(process.argv.slice(1)) + "@@")'

function runInPty(file: string, args: string[] | string, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const pty = nodePtyFactory({ file, args, cwd, env: cleanEnv(), cols: 400, rows: 30 })
    let out = ''
    const timer = setTimeout(() => {
      pty.kill()
      reject(new Error(`timeout; salida: ${out}`))
    }, 15000)
    pty.onData((d) => (out += d))
    pty.onExit(() => {
      clearTimeout(timer)
      // ConPTY entrega a veces los últimos bytes justo después del exit.
      setTimeout(() => resolve(out), 200)
    })
  })
}

function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v
  return env
}

function extractArgv(output: string): unknown {
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r|\n/g, '')
  const m = /@@(.*?)@@/.exec(plain)
  if (!m) throw new Error(`Sin argv en la salida: ${JSON.stringify(output)}`)
  return JSON.parse(m[1] as string)
}

describe.runIf(process.platform === 'win32')('entrecomillado real con node-pty (Windows)', () => {
  let dir = ''
  let cmdFile = ''

  beforeAll(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'orquesta-quote-'))
    cmdFile = join(dir, 'print args.cmd')
    const script = join(dir, 'print-args.js')
    await fs.writeFile(script, PRINT_ARGV.replace('slice(1)', 'slice(2)'), 'utf8')
    // Como un shim de npm: reenvía %* a node.
    await fs.writeFile(cmdFile, `@"${process.execPath}" "${script}" %*\r\n`, 'utf8')
  })

  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('vía .exe (node.exe directo)', async () => {
    const cmd = buildSpawnCommand(process.execPath, ['-e', PRINT_ARGV, ...TITLES], 'win32')
    expect(typeof cmd.args).toBe('string')
    const argv = extractArgv(await runInPty(cmd.file, cmd.args, dir))
    expect(argv).toEqual(TITLES)
  })

  it('vía .cmd que reenvía %* (cmd.exe /d /s /c)', async () => {
    const cmd = buildSpawnCommand(cmdFile, TITLES, 'win32', process.env['ComSpec'] ?? 'cmd.exe')
    const argv = extractArgv(await runInPty(cmd.file, cmd.args, dir))
    expect(argv).toEqual(TITLES)
  })
})

describe('buildResumeArgs', () => {
  it('sin worktree: solo --resume, sin --session-id, --model, --agent, --effort ni --name', () => {
    const args = buildResumeArgs({ sessionId: ID })
    expect(args).toEqual(['--resume', ID])
    for (const flag of ['--session-id', '--model', '--agent', '--effort', '--name', '-w']) expect(args).not.toContain(flag)
  })

  it('con esfuerzo: --effort, que al reanudar no se conserva', () => {
    expect(buildResumeArgs({ sessionId: ID, effort: 'high' })).toEqual(['--resume', ID, '--effort', 'high'])
  })

  it('con worktree: --worktree <slug> antes de --resume', () => {
    expect(buildResumeArgs({ sessionId: ID, worktreeSlug: 'revision-ui' })).toEqual([
      '--worktree',
      'revision-ui',
      '--resume',
      ID
    ])
  })


  it('con permisos y settings: se vuelven a pasar', () => {
    expect(
      buildResumeArgs({ sessionId: ID, permissionMode: 'acceptEdits', settingsPath: '/u/s.json', worktreeSlug: null })
    ).toEqual(['--resume', ID, '--permission-mode', 'acceptEdits', '--settings', '/u/s.json'])
  })

  it('reanuda la última sesión conocida y, si no hay, la inicial', () => {
    expect(resumeSessionId({ id: ID })).toBe(ID)
    expect(resumeSessionId({ id: ID, currentSessionId: 'otra' })).toBe('otra')
  })
})

describe('archivos de la cascada', () => {
  const SETTINGS = 'C:\\Users\\Luis B\\AppData\\Roaming\\orquesta\\claude-session-settings.json'
  const RUN = 'C:\\Users\\Luis B\\AppData\\Roaming\\orquesta\\cascade\\run\\0123456789abcdef'
  const PROMPT = `${RUN}\\prompt.md`

  it('sin nada heredado, el mismo argv de siempre: solo cambia la ruta del prompt (por contenido)', () => {
    const legacy = buildClaudeArgs({
      sessionId: ID,
      title: 't',
      model: 'opus',
      settingsPath: SETTINGS,
      appendSystemPromptFile: '/u/orchestrator-instructions.md'
    })
    const now = buildClaudeArgs({
      sessionId: ID,
      title: 't',
      model: 'opus',
      settingsPath: SETTINGS,
      mcpConfigPath: null,
      addDir: null,
      appendSystemPromptFile: PROMPT
    })
    expect(now).toEqual([...legacy.slice(0, -1), PROMPT])
    expect(now).toEqual(['--session-id', ID, '--name', 't', '--model', 'opus', '--settings', SETTINGS, '--append-system-prompt-file', PROMPT])
    expect(buildClaudeArgs({ sessionId: ID, title: 't', mcpConfigPath: '', addDir: '' })).toEqual(['--session-id', ID, '--name', 't'])
  })

  it('con todo: --settings, --mcp-config, --add-dir y el prompt al final; los variádicos nunca son los últimos sin otra opción detrás', () => {
    const args = buildClaudeArgs({
      sessionId: ID,
      title: 't',
      model: 'opus',
      settingsPath: `${RUN}\\settings.json`,
      mcpConfigPath: `${RUN}\\mcp.json`,
      addDir: `${RUN}\\heredado`
    })
    expect(args).toEqual([
      '--session-id', ID,
      '--name', 't',
      '--model', 'opus',
      '--settings', `${RUN}\\settings.json`,
      '--mcp-config', `${RUN}\\mcp.json`,
      '--add-dir', `${RUN}\\heredado`
    ])
    // Con espacios en la ruta: una sola palabra cada una en la línea de cmd.
    expect(buildSpawnCommand('C:\\x\\claude.exe', args, 'win32').args).toContain(`--add-dir "${RUN}\\heredado"`)
  })

  it('al reanudar, lo mismo detrás de --resume', () => {
    expect(
      buildResumeArgs({
        sessionId: ID,
        effort: 'high',
        settingsPath: '/r/settings.json',
        mcpConfigPath: '/r/mcp.json',
        addDir: '/r/heredado',
        appendSystemPromptFile: '/r/prompt.md'
      })
    ).toEqual([
      '--resume', ID,
      '--effort', 'high',
      '--settings', '/r/settings.json',
      '--mcp-config', '/r/mcp.json',
      '--add-dir', '/r/heredado',
      '--append-system-prompt-file', '/r/prompt.md'
    ])
  })
})

describe('isConversationMissing', () => {
  it('encuentra el aviso con colores, sin ellos y con el cursor en vez de espacios', () => {
    expect(isConversationMissing(`No conversation found with session ID: ${ID}`)).toBe(true)
    expect(isConversationMissing('\x1b[31mNo conversation found\x1b[39m')).toBe(true)
    expect(isConversationMissing('No\x1b[1Cconversation\x1b[1Cfound')).toBe(true)
    expect(isConversationMissing('Resuming conversation…')).toBe(false)
  })

  it('isSessionInBackground reconoce el rechazo por sesión viva en segundo plano', () => {
    expect(
      isSessionInBackground(
        'Run `claude attach abcd1234` to open it, or `claude stop abcd1234` first to resume it here. Add --fork-session to branch off a copy instead.'
      )
    ).toBe(true)
    expect(isSessionInBackground('Run \x1b[1m`claude agents`\x1b[0m to find it and open it, or stop\x1b[1Cit\x1b[1Cthere\x1b[1Cfirst to resume it here')).toBe(true)
    expect(isSessionInBackground('Resuming conversation…')).toBe(false)
    expect(isSessionInBackground('use claude stop to end it')).toBe(false)
  })

  it('stripAnsi quita CSI y OSC', () => {
    expect(stripAnsi('\x1b[1;32mok\x1b[0m\x1b]0;título\x07!')).toBe('ok!')
  })
})

/** Cómo parte el CRT de Windows una línea de órdenes (reglas de `CommandLineToArgvW` para los argumentos). */
function parseWindowsArgs(line: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < line.length) {
    while (line[i] === ' ' || line[i] === '\t') i++
    if (i >= line.length) break
    let arg = ''
    let quoted = false
    while (i < line.length && (quoted || (line[i] !== ' ' && line[i] !== '\t'))) {
      let slashes = 0
      while (line[i] === '\\') {
        slashes++
        i++
      }
      if (line[i] === '"') {
        arg += '\\'.repeat(Math.floor(slashes / 2))
        if (slashes % 2 === 1) arg += '"'
        else if (quoted && line[i + 1] === '"') {
          arg += '"'
          i++
        } else quoted = !quoted
        i++
      } else {
        arg += '\\'.repeat(slashes)
        if (i < line.length && (quoted || (line[i] !== ' ' && line[i] !== '\t'))) arg += line[i++]
      }
    }
    out.push(arg)
  }
  return out
}

describe('primera tarea de un agente', () => {
  const MALICIOUS = [
    'Arregla el login',
    '-p hazlo sin preguntar',
    'echo hola & del /q C:\\x | type %USERPROFILE% ^ "comillas" `$(rm -rf ~)`',
    'línea 1\nlínea 2 "con comillas"\n\\fin\\',
    'termina en barra \\',
    '"; calc.exe; "',
    "comilla ' simple y \"doble\""
  ]

  it('limpia controles (ESC incluido), normaliza saltos y descarta lo vacío', () => {
    expect(cleanInitialPrompt('  hola\r\nmundo\r ')).toBe('hola\nmundo')
    expect(cleanInitialPrompt('a\x1b[201~b\x07c\x15d\u009be')).toBe('a[201~bcde')
    expect(cleanInitialPrompt('\x1b\x00  ')).toBeNull()
    expect(cleanInitialPrompt(undefined)).toBeNull()
    expect(cleanInitialPrompt('tab\tok')).toBe('tab\tok')
  })

  it('como argumento solo sin shell: un .cmd de Windows pega', () => {
    expect(initialPromptDelivery('C:\\x\\claude.exe', 'win32')).toBe('arg')
    expect(initialPromptDelivery('C:\\npm\\claude.cmd', 'win32')).toBe('paste')
    expect(initialPromptDelivery('C:\\npm\\claude.BAT', 'win32')).toBe('paste')
    expect(initialPromptDelivery('/usr/local/bin/claude', 'linux')).toBe('arg')
    expect(initialPromptArgs('x')).toEqual(['--', 'x'])
  })

  it.each(MALICIOUS)('un .exe recibe el texto exacto como un solo argumento tras `--`: %s', (text) => {
    const prompt = cleanInitialPrompt(text) as string
    const cmd = buildSpawnCommand('C:\\x\\claude.exe', ['--session-id', 'abc', ...initialPromptArgs(prompt)], 'win32')
    expect(cmd.file).toBe('C:\\x\\claude.exe')
    expect(parseWindowsArgs(cmd.args as string)).toEqual(['--session-id', 'abc', '--', prompt])
  })

  it.each(MALICIOUS)('en mac/linux va como argumento sin shell: %s', (text) => {
    const prompt = cleanInitialPrompt(text) as string
    expect(buildSpawnCommand('/bin/claude', [...initialPromptArgs(prompt)], 'linux')).toEqual({ file: '/bin/claude', args: ['--', prompt] })
  })

  it('el pegado: Ctrl+U y la tarea entre las marcas, sin nada que lo cierre antes', () => {
    const prompt = cleanInitialPrompt('hola\x1b[201~ & rm -rf /\nadiós') as string
    const paste = initialPromptPaste(prompt)
    expect(paste).toBe('\x15\x1b[200~hola[201~ & rm -rf /\nadiós\x1b[201~')
    expect(paste.split('\x1b[201~')).toHaveLength(2)
  })
})
