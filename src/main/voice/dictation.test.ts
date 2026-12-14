import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationStatus, DictationTranscript } from '@shared/dictation'
import type { PtyExitEvent, PtyProcess, PtySpawnOptions } from '../pty/ptyFactory'
import { DictationService, isNonClaudeAiMethod, pickDictationAccount } from './dictation'
import type { DictationLaunchResult, DictationTimings } from './dictation'
import { DICTATION_TOKEN_ENV } from './dictationSettings'

class FakePty implements PtyProcess {
  readonly pid = 777
  written: string[] = []
  killed = false
  private data: ((d: string) => void)[] = []
  private exits: ((e: PtyExitEvent) => void)[] = []
  constructor(readonly options: PtySpawnOptions) {}
  onData(l: (d: string) => void) {
    this.data.push(l)
    return { dispose: () => undefined }
  }
  onExit(l: (e: PtyExitEvent) => void) {
    this.exits.push(l)
    return { dispose: () => undefined }
  }
  write(d: string): void {
    this.written.push(d)
  }
  resize(): void {}
  kill(): void {
    this.killed = true
  }
  emit(d: string): void {
    for (const l of this.data) l(d)
  }
  exit(code = 1): void {
    for (const l of this.exits) l({ exitCode: code })
  }
}

const TIMINGS: DictationTimings = {
  readyQuietMs: 100,
  startTimeoutMs: 5_000,
  tapDelayMs: 10,
  submitFallbackMs: 1_000,
  noTextMs: 1_000,
  clearDelayMs: 50,
  restartDelaysMs: [100, 200],
  failureWindowMs: 60_000
}

const BANNER = ' ▐▛███▜▌   Claude Code v2.1.346\r\n❯ \r\n'
const LAUNCH: DictationLaunchResult = {
  ok: true,
  launch: { claudePath: '/fake/claude', env: { PATH: '/bin', ORQUESTA_TOKEN: 'del-padre' }, voiceLanguage: 'spanish' }
}

function setup(launch: DictationLaunchResult = LAUNCH) {
  const ptys: FakePty[] = []
  const states: DictationStatus[] = []
  const transcripts: DictationTranscript[] = []
  const killed: number[] = []
  const files: { port: number; voiceLanguage: string | null }[] = []
  let onPrompt: (text: string | null) => void = () => undefined
  const hook = { token: 'secreto', start: vi.fn(async () => 4567), stop: vi.fn(async () => undefined) }
  const resolveLaunch = vi.fn(async () => launch)
  const service = new DictationService({
    userDataDir: '/data',
    platform: 'linux',
    ptyFactory: (options) => {
      const pty = new FakePty(options)
      ptys.push(pty)
      return pty
    },
    resolveLaunch,
    treeKill: async (pid) => {
      killed.push(pid)
    },
    emitState: (s) => states.push(s),
    emitTranscript: (t) => transcripts.push(t),
    timings: TIMINGS,
    createHook: (fn) => {
      onPrompt = fn
      return hook
    },
    writeFiles: async (_dir, input) => {
      files.push(input)
      return { settingsPath: '/data/dictation/settings.json', cwd: '/data/dictation/cwd' }
    }
  })
  const last = (): FakePty => ptys[ptys.length - 1] as FakePty
  /** Arranca (por `prepare`) y deja la sesión lista. */
  async function ready(): Promise<FakePty> {
    service.prepare()
    await vi.advanceTimersByTimeAsync(0)
    last().emit(BANNER)
    await vi.advanceTimersByTimeAsync(TIMINGS.readyQuietMs)
    expect(service.status().phase).toBe('ready')
    last().written = []
    return last()
  }
  return { service, ptys, states, transcripts, killed, files, hook, resolveLaunch, last, ready, prompt: (t: string | null) => onPrompt(t) }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('DictationService: arranque', () => {
  it('perezoso: idle hasta el primer uso; lanza claude con su settings, su carpeta y el token solo en el entorno', async () => {
    const t = setup()
    expect(t.service.status()).toEqual({ phase: 'idle', reason: null, error: null, message: null })
    expect(t.ptys).toHaveLength(0)
    await t.ready()
    const { options } = t.last()
    expect(options.file).toBe('/fake/claude')
    expect(options.args).toEqual(['--settings', '/data/dictation/settings.json', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--disable-slash-commands'])
    expect(options.cwd).toBe('/data/dictation/cwd')
    expect(options.env[DICTATION_TOKEN_ENV]).toBe('secreto')
    // Sin el token de los agentes que pudiera heredar.
    expect(options.env['ORQUESTA_TOKEN']).toBeUndefined()
    expect(t.files).toEqual([{ port: 4567, voiceLanguage: 'spanish' }])
    expect(t.states.map((s) => s.phase)).toEqual(['starting', 'ready'])
  })

  it('acepta el diálogo de confianza de su carpeta: flecha abajo hasta «Yes» y Enter', async () => {
    const t = setup()
    t.service.prepare()
    await vi.advanceTimersByTimeAsync(0)
    const pty = t.last()
    pty.emit('Quick safety check: Is this a project you created or one you trust?\x1b[15;2H❯ No, exit\x1b[16;4HYes, I trust this folder')
    expect(pty.written).toEqual(['\x1b[B'])
    pty.emit('\x1b[15;2H  No, exit\x1b[16;2H❯ Yes, I trust this folder')
    // Espera a que se pinte antes de mirar otra vez.
    expect(pty.written).toEqual(['\x1b[B'])
    await vi.advanceTimersByTimeAsync(TIMINGS.readyQuietMs)
    expect(pty.written).toEqual(['\x1b[B', '\r'])
    pty.emit(BANNER)
    await vi.advanceTimersByTimeAsync(TIMINGS.readyQuietMs)
    expect(t.service.status().phase).toBe('ready')
  })

  it('no disponible sin claude (y lo reintenta en el siguiente uso)', async () => {
    const t = setup({ ok: false, reason: 'no-claude' })
    t.service.tap()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.service.status()).toMatchObject({ phase: 'unavailable', reason: 'no-claude', message: expect.any(String) })
    expect(t.ptys).toHaveLength(0)
    t.service.tap()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.resolveLaunch).toHaveBeenCalledTimes(2)
  })

  it('un tap sin sesión la arranca y graba en cuanto está lista', async () => {
    const t = setup()
    expect(t.service.tap().phase).toBe('starting')
    await vi.advanceTimersByTimeAsync(0)
    t.last().emit(BANNER)
    await vi.advanceTimersByTimeAsync(TIMINGS.readyQuietMs + TIMINGS.tapDelayMs)
    expect(t.service.status().phase).toBe('recording')
    expect(t.last().written).toEqual(['\x15', ' '])
  })

  it('se reinicia si se cae y, si se cae una y otra vez, queda no disponible', async () => {
    const t = setup()
    await t.ready()
    t.last().exit()
    expect(t.service.status().phase).toBe('starting')
    await vi.advanceTimersByTimeAsync(100)
    expect(t.ptys).toHaveLength(2)
    t.last().exit()
    await vi.advanceTimersByTimeAsync(200)
    expect(t.ptys).toHaveLength(3)
    t.last().exit()
    expect(t.service.status()).toMatchObject({ phase: 'unavailable', reason: 'failed' })
  })
})

describe('DictationService: dictar', () => {
  it('tap graba, tap para; el hook entrega el texto, se vacía el cuadro y vuelve a ready', async () => {
    const t = setup()
    const pty = await t.ready()
    t.service.tap()
    await vi.advanceTimersByTimeAsync(TIMINGS.tapDelayMs)
    expect(pty.written).toEqual(['\x15', ' '])
    expect(t.service.tap().phase).toBe('transcribing')
    expect(pty.written).toEqual(['\x15', ' ', ' '])
    t.prompt('arregla el test de login')
    expect(t.transcripts).toEqual([{ id: 1, text: 'arregla el test de login' }])
    expect(t.service.status().phase).toBe('transcribing')
    await vi.advanceTimersByTimeAsync(TIMINGS.clearDelayMs)
    expect(pty.written.at(-1)).toBe('\x15')
    expect(t.service.status()).toEqual({ phase: 'ready', reason: null, error: null, message: null })
    // Sin `\r`: el hook llegó antes.
    expect(pty.written).not.toContain('\r')
  })

  it('frase corta: sin hook tras parar, manda \\r y el hook llega', async () => {
    const t = setup()
    const pty = await t.ready()
    t.service.tap()
    await vi.advanceTimersByTimeAsync(TIMINGS.tapDelayMs)
    t.service.tap()
    await vi.advanceTimersByTimeAsync(TIMINGS.submitFallbackMs)
    expect(pty.written.at(-1)).toBe('\r')
    t.prompt('vale')
    await vi.advanceTimersByTimeAsync(TIMINGS.clearDelayMs)
    expect(t.transcripts).toEqual([{ id: 1, text: 'vale' }])
    expect(t.service.status().phase).toBe('ready')
  })

  it('cuadro vacío: tras el \\r no llega nada, vuelve a ready con «no-text»', async () => {
    const t = setup()
    await t.ready()
    t.service.tap()
    await vi.advanceTimersByTimeAsync(TIMINGS.tapDelayMs)
    t.service.tap()
    await vi.advanceTimersByTimeAsync(TIMINGS.submitFallbackMs + TIMINGS.noTextMs + TIMINGS.clearDelayMs)
    expect(t.transcripts).toEqual([])
    expect(t.service.status()).toMatchObject({ phase: 'ready', error: 'no-text', message: expect.any(String) })
  })

  it('cancel manda Esc, vacía el cuadro y no entrega nada aunque luego llegue el hook', async () => {
    const t = setup()
    const pty = await t.ready()
    t.service.tap()
    await vi.advanceTimersByTimeAsync(TIMINGS.tapDelayMs)
    expect(t.service.cancel().phase).toBe('ready')
    expect(pty.written.at(-1)).toBe('\x1b')
    t.prompt('esto no')
    await vi.advanceTimersByTimeAsync(TIMINGS.clearDelayMs)
    expect(t.transcripts).toEqual([])
    expect(pty.written.at(-1)).toBe('\x15')
  })

  it('un fallo del micro vuelve a ready con el error', async () => {
    const t = setup()
    const pty = await t.ready()
    t.service.tap()
    await vi.advanceTimersByTimeAsync(TIMINGS.tapDelayMs)
    pty.emit("\r\nCouldn't start recording. Check that your microphone is accessible.\r\n")
    await vi.advanceTimersByTimeAsync(TIMINGS.clearDelayMs)
    expect(t.service.status()).toMatchObject({ phase: 'ready', error: 'microphone' })
    // Al volver a grabar, el error se borra.
    t.service.tap()
    expect(t.service.status()).toMatchObject({ phase: 'recording', error: null, message: null })
  })

  it('si la grabación se para sola, se envía lo que haya', async () => {
    const t = setup()
    const pty = await t.ready()
    t.service.tap()
    await vi.advanceTimersByTimeAsync(TIMINGS.tapDelayMs)
    pty.emit('text kept · enter to send · dictation stopped after 1m with no new words')
    expect(t.service.status().phase).toBe('transcribing')
    await vi.advanceTimersByTimeAsync(TIMINGS.tapDelayMs)
    expect(pty.written.at(-1)).toBe('\r')
    expect(pty.written.filter((k) => k === ' ')).toHaveLength(1)
  })

  it('sin claude.ai, la sesión se cierra y queda no disponible', async () => {
    const t = setup()
    const pty = await t.ready()
    t.service.tap()
    pty.emit('/voice needs a Claude subscription')
    expect(t.service.status()).toMatchObject({ phase: 'unavailable', reason: 'not-claude-ai' })
    await vi.advanceTimersByTimeAsync(0)
    expect(t.killed).toEqual([777])
  })

  it('un hook sin dictado en curso no entrega nada', async () => {
    const t = setup()
    await t.ready()
    t.prompt('algo')
    expect(t.transcripts).toEqual([])
  })

  it('cambio de idioma: se rehace al volver a ready', async () => {
    const t = setup()
    await t.ready()
    t.service.tap()
    t.service.refresh()
    expect(t.ptys).toHaveLength(1)
    t.service.tap()
    t.prompt('una frase de prueba')
    await vi.advanceTimersByTimeAsync(TIMINGS.clearDelayMs)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.ptys).toHaveLength(2)
    expect(t.killed).toEqual([777])
  })
})

describe('DictationService: cierre', () => {
  it('shutdown mata el árbol, cierra el hook y no reinicia', async () => {
    const t = setup()
    const pty = await t.ready()
    await t.service.shutdown()
    expect(t.killed).toEqual([777])
    expect(pty.killed).toBe(true)
    expect(t.hook.stop).toHaveBeenCalled()
    pty.exit()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.ptys).toHaveLength(1)
    expect(t.service.tap()).toMatchObject({ phase: 'unavailable', reason: 'stopped' })
  })
})

describe('pickDictationAccount', () => {
  const auth = (loggedIn: boolean | null, method: string | null) => ({ loggedIn, method, email: null, plan: null, orgName: null })

  it('la primera con sesión de claude.ai', () => {
    expect(
      pickDictationAccount([
        { id: 'a', auth: auth(false, null) },
        { id: 'b', auth: auth(true, 'api_key') },
        { id: 'c', auth: auth(true, 'claude.ai') }
      ])
    ).toEqual({ ok: true, id: 'c' })
  })

  it('sin ninguna buena: la sin comprobar o el motivo', () => {
    expect(pickDictationAccount([{ id: 'a', auth: null }])).toEqual({ ok: true, id: 'a' })
    expect(pickDictationAccount([{ id: 'a', auth: auth(true, 'api_key') }])).toEqual({ ok: false, reason: 'not-claude-ai' })
    expect(pickDictationAccount([{ id: 'a', auth: auth(false, null) }])).toEqual({ ok: false, reason: 'not-logged-in' })
  })

  it('métodos', () => {
    expect(isNonClaudeAiMethod('claude.ai')).toBe(false)
    expect(isNonClaudeAiMethod(null)).toBe(false)
    expect(isNonClaudeAiMethod('api_key')).toBe(true)
  })
})
