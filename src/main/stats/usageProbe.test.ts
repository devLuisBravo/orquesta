import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  parseResetTime,
  parseUsageOutput,
  parseUsageText,
  probeUsage,
  RESET_GRACE_MS,
  USAGE_ARGS,
  USAGE_INTERVAL_MS,
  UsagePoller
} from './usageProbe'
import type { UsageWindows } from './usageProbe'

// 3 dic 2026, 20:00 en Madrid (UTC+1).
const NOW = Date.UTC(2026, 11, 3, 19, 0)
const sec = (ms: number): number => Math.floor(ms / 1000)

const SAMPLE = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  'Current session: 5% used · resets Dec 4, 12:40am (Europe/Madrid)',
  'Current week (all models): 71% used · resets Dec 4, 11am (Europe/Madrid)',
  'Current week (Fable): 69% used · resets Dec 4, 11am (Europe/Madrid)',
  '',
  "What's contributing to your usage?"
].join('\n')

describe('parseResetTime', () => {
  it('fecha, hora con minutos y zona IANA', () => {
    expect(parseResetTime('Dec 4, 12:40am (Europe/Madrid)', NOW)).toBe(sec(Date.UTC(2026, 11, 3, 23, 40)))
  })

  it('hora sin minutos', () => {
    expect(parseResetTime('Dec 4, 11am (Europe/Madrid)', NOW)).toBe(sec(Date.UTC(2026, 11, 4, 10, 0)))
    expect(parseResetTime('Dec 4, 12pm (UTC)', NOW)).toBe(sec(Date.UTC(2026, 11, 4, 12, 0)))
  })

  it('sin fecha: hoy si aún no ha pasado, si no mañana', () => {
    expect(parseResetTime('11pm (Europe/Madrid)', NOW)).toBe(sec(Date.UTC(2026, 11, 3, 22, 0)))
    expect(parseResetTime('9am (Europe/Madrid)', NOW)).toBe(sec(Date.UTC(2026, 11, 4, 8, 0)))
  })

  it('año inferido: la fecha más cercana en el futuro', () => {
    expect(parseResetTime('Jan 2, 3am (UTC)', NOW)).toBe(sec(Date.UTC(2027, 0, 2, 3, 0)))
  })

  it('verano: aplica el desfase de esa fecha', () => {
    const july = Date.UTC(2026, 6, 1, 8, 0)
    expect(parseResetTime('Jul 1, 2pm (Europe/Madrid)', july)).toBe(sec(Date.UTC(2026, 6, 1, 12, 0)))
    expect(parseResetTime('Jul 1, 2pm (America/New_York)', july)).toBe(sec(Date.UTC(2026, 6, 1, 18, 0)))
  })

  it('sin zona: hora local', () => {
    const expected = new Date(2026, 11, 4, 15, 30).getTime()
    expect(parseResetTime('Dec 4, 3:30pm', NOW)).toBe(sec(expected))
  })

  it('24 h y «at»', () => {
    expect(parseResetTime('Dec 4 at 15:00 (UTC)', NOW)).toBe(sec(Date.UTC(2026, 11, 4, 15, 0)))
  })

  it('ilegible → null', () => {
    expect(parseResetTime('soon', NOW)).toBeNull()
    expect(parseResetTime('Dec 4, 13pm (UTC)', NOW)).toBeNull()
    expect(parseResetTime('Dec 4, 3pm (Not/AZone)', NOW)).toBeNull()
    expect(parseResetTime('Foo 4, 3pm', NOW)).toBeNull()
  })
})

describe('parseUsageText', () => {
  it('sesión → 5 h y semana (todos los modelos) → 7 d; ignora otras semanas', () => {
    expect(parseUsageText(SAMPLE, NOW)).toEqual({
      fiveHour: { usedPercentage: 5, resetsAt: sec(Date.UTC(2026, 11, 3, 23, 40)) },
      sevenDay: { usedPercentage: 71, resetsAt: sec(Date.UTC(2026, 11, 4, 10, 0)) }
    })
  })

  it('línea ausente o ilegible → esa ventana null', () => {
    const text = 'Current session: 5% used · resets whenever\nCurrent week (all models): 10% used · resets Dec 5, 1am (UTC)'
    const result = parseUsageText(text, NOW)
    expect(result?.fiveHour).toBeNull()
    expect(result?.sevenDay?.usedPercentage).toBe(10)
  })

  it('nada reconocible → null', () => {
    expect(parseUsageText('You are using an API key', NOW)).toBeNull()
    expect(parseUsageText('', NOW)).toBeNull()
  })
})

describe('parseUsageOutput', () => {
  it('lee solo `result`', () => {
    const out = JSON.stringify({ type: 'result', is_error: false, result: SAMPLE, credential_expires_at: 123 })
    expect(parseUsageOutput(out, NOW)?.sevenDay?.usedPercentage).toBe(71)
  })

  it('error o sin JSON → null', () => {
    expect(parseUsageOutput(JSON.stringify({ is_error: true, result: SAMPLE }), NOW)).toBeNull()
    expect(parseUsageOutput('no json', NOW)).toBeNull()
    expect(parseUsageOutput('{roto', NOW)).toBeNull()
  })
})

describe('probeUsage', () => {
  it('lanza claude con los argumentos, cwd y timeout', async () => {
    const capture = vi.fn().mockResolvedValue(JSON.stringify({ result: SAMPLE }))
    const result = await probeUsage('/bin/claude', { PATH: '/bin' }, '/data/usage-probe', {
      platform: 'linux',
      capture,
      now: () => NOW
    })
    expect(result?.fiveHour?.usedPercentage).toBe(5)
    expect(capture).toHaveBeenCalledWith('/bin/claude', USAGE_ARGS, expect.objectContaining({ cwd: '/data/usage-probe' }))
  })

  it('fallo → null', async () => {
    const capture = vi.fn().mockRejectedValue(new Error('x'))
    expect(await probeUsage('/bin/claude', {}, '/tmp', { platform: 'linux', capture })).toBeNull()
  })
})

describe('UsagePoller', () => {
  const windows: UsageWindows = { fiveHour: { usedPercentage: 1, resetsAt: sec(NOW) + 3600 }, sevenDay: null }
  const ONE = 'one'
  const TWO = 'two'

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  function setup(
    opts: {
      accounts?: () => string[]
      lastStatus?: (accountId: string) => number | null
      resets?: (accountId: string) => number[]
    } = {}
  ) {
    const probe = vi.fn(async (_accountId: string) => windows as UsageWindows | null)
    const apply = vi.fn()
    const poller = new UsagePoller({
      accounts: opts.accounts ?? (() => [ONE]),
      probe,
      apply,
      lastStatusLineMs: opts.lastStatus ?? (() => null),
      knownResets: opts.resets ?? (() => [])
    })
    return { probe, apply, poller }
  }

  it('consulta al arrancar y cada 5 min', async () => {
    const { probe, apply, poller } = setup()
    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith(ONE, windows)
    await vi.advanceTimersByTimeAsync(USAGE_INTERVAL_MS)
    expect(probe).toHaveBeenCalledTimes(2)
    poller.stop()
  })

  it('no consulta si la status line trajo límites hace poco', async () => {
    let last: number | null = null
    const { probe, poller } = setup({ lastStatus: () => last })
    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(probe).toHaveBeenCalledTimes(1)
    last = Date.now() + USAGE_INTERVAL_MS - 1000
    await vi.advanceTimersByTimeAsync(USAGE_INTERVAL_MS)
    expect(probe).toHaveBeenCalledTimes(1)
    poller.stop()
  })

  it('consulta poco después de un reset conocido, aunque la status line sea reciente', async () => {
    const resetSec = sec(NOW) + 60
    const { probe, poller } = setup({ lastStatus: () => Date.now(), resets: () => [resetSec] })
    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(probe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000 + RESET_GRACE_MS)
    expect(probe).toHaveBeenCalledTimes(2)
    poller.stop()
  })

  it('sin solapes y fallos silenciosos', async () => {
    let resolve: (v: UsageWindows | null) => void = () => {}
    const probe = vi.fn(() => new Promise<UsageWindows | null>((r) => (resolve = r)))
    const apply = vi.fn()
    const poller = new UsagePoller({ accounts: () => [ONE], probe, apply, lastStatusLineMs: () => null, knownResets: () => [] })
    poller.start()
    poller.start()
    await vi.advanceTimersByTimeAsync(USAGE_INTERVAL_MS * 2)
    expect(probe).toHaveBeenCalledTimes(1)
    resolve(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(apply).not.toHaveBeenCalled()
    poller.stop()
  })

  it('varias cuentas: de una en una (nunca dos consultas a la vez), cada una con lo suyo', async () => {
    let active = 0
    let maxActive = 0
    const order: string[] = []
    const probe = vi.fn(async (accountId: string) => {
      active++
      maxActive = Math.max(maxActive, active)
      order.push(accountId)
      await new Promise((r) => setTimeout(r, 1000))
      active--
      return { ...windows, sevenDay: { usedPercentage: accountId === ONE ? 10 : 20, resetsAt: sec(NOW) + 86_400 } }
    })
    const apply = vi.fn()
    const poller = new UsagePoller({ accounts: () => [ONE, TWO], probe, apply, lastStatusLineMs: () => null, knownResets: () => [] })
    poller.start()
    await vi.advanceTimersByTimeAsync(2500)
    expect(order).toEqual([ONE, TWO])
    expect(maxActive).toBe(1)
    expect(apply.mock.calls.map(([id, w]) => [id, (w as UsageWindows).sevenDay?.usedPercentage])).toEqual([
      [ONE, 10],
      [TWO, 20]
    ])
    poller.stop()
  })

  it('frescura por cuenta: se salta la que tiene status line reciente y consulta la otra', async () => {
    const { probe, poller } = setup({
      accounts: () => [ONE, TWO],
      lastStatus: (accountId) => (accountId === ONE ? Date.now() : null)
    })
    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(probe.mock.calls.map(([id]) => id)).toEqual([ONE, TWO]) // al arrancar, todas
    probe.mockClear()
    await vi.advanceTimersByTimeAsync(USAGE_INTERVAL_MS)
    expect(probe.mock.calls.map(([id]) => id)).toEqual([TWO])
    poller.stop()
  })

  it('reset por cuenta: tras el reset de una solo se consulta esa', async () => {
    const resetSec = sec(NOW) + 60
    const { probe, poller } = setup({
      accounts: () => [ONE, TWO],
      resets: (accountId) => (accountId === TWO ? [resetSec] : [])
    })
    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    probe.mockClear()
    await vi.advanceTimersByTimeAsync(60_000 + RESET_GRACE_MS)
    expect(probe.mock.calls.map(([id]) => id)).toEqual([TWO])
    poller.stop()
  })

  it('kick: una cuenta nueva (recién iniciada su sesión) se consulta enseguida; las ya consultadas no', async () => {
    let list = [ONE]
    const { probe, poller } = setup({ accounts: () => list })
    poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(probe).toHaveBeenCalledTimes(1)
    list = [ONE, TWO]
    poller.kick()
    await vi.advanceTimersByTimeAsync(0)
    expect(probe.mock.calls.map(([id]) => id)).toEqual([ONE, TWO])
    poller.stop()
  })
})
