import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import type { TailscaleStatus } from '@shared/types'
import {
  createMachineDialer,
  dial,
  DIAL_FALLBACK_DELAY_MS,
  dialBlockedMessage,
  dialHostKey,
  hasTailscaleAlternatives,
  tailscaleAlternatives
} from './dial'
import type { DialConnect, DialResult, DialTimers } from './dial'

const V4 = '100.64.0.7'
const V6 = 'fd7a:115c:a1e0::7'
const NAME = 'torre.tail1234.ts.net'
const PORT = 47100
const BLOCKED_WITH_V6 =
  'Este equipo bloquea la conexión a Tailscale. Suele ser una VPN como Cloudflare WARP; también se ha probado la IPv6.'

/** Un socket de mentira: conecta o falla cuando lo dice el test. */
class FakeSocket extends EventEmitter {
  destroyed = false
  readonly write = vi.fn(() => true)

  constructor(readonly host: string) {
    super()
  }

  destroy(): this {
    if (this.destroyed) return this
    this.destroyed = true
    queueMicrotask(() => this.emit('close'))
    return this
  }

  succeed(): void {
    this.emit('connect')
  }

  fail(code: string): void {
    this.emit('error', Object.assign(new Error(code), { code }))
    this.destroy()
  }
}

function fakeNet() {
  const sockets: FakeSocket[] = []
  const connect = vi.fn<DialConnect>((target) => {
    const socket = new FakeSocket(target.host)
    sockets.push(socket)
    return socket as unknown as Socket
  })
  return {
    connect,
    sockets,
    hosts: () => sockets.map((s) => s.host),
    /** El último intento a `host`. */
    socket: (host: string): FakeSocket => {
      const found = sockets.filter((s) => s.host === host).at(-1)
      if (!found) throw new Error(`No se marcó ${host}`)
      return found
    },
    written: () => sockets.flatMap((s) => s.write.mock.calls)
  }
}

/** Reloj a mano: los temporizadores solo corren con `advance`. */
class ManualTimers implements DialTimers {
  now = 0
  private nextId = 1
  private readonly pending = new Map<number, { at: number; callback: () => void }>()

  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.nextId++
    this.pending.set(id, { at: this.now + ms, callback })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number)
  }

  advance(ms: number): void {
    const target = this.now + ms
    for (;;) {
      const due = [...this.pending].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      this.pending.delete(due[0])
      this.now = due[1].at
      due[1].callback()
    }
    this.now = target
  }
}

/** Deja correr las promesas y microtareas pendientes. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function okResult(result: DialResult): Extract<DialResult, { ok: true }> {
  if (!result.ok) throw new Error('No conectó')
  return result
}

function failResult(result: DialResult): Extract<DialResult, { ok: false }> {
  if (result.ok) throw new Error('Conectó')
  return result
}

const status = (peers: TailscaleStatus['peers']): TailscaleStatus => ({
  backendState: 'Running',
  self: { hostName: 'portatil', dnsName: 'portatil.tail1234.ts.net', tailscaleIPs: ['100.64.0.1'], os: 'windows', online: true },
  peers,
  magicDnsSuffix: 'tail1234.ts.net',
  tailnetName: 'tail1234'
})

const TOWER = {
  id: 'n7',
  hostName: 'Torre',
  dnsName: `${NAME}.`,
  tailscaleIPs: [V4, V6],
  os: 'windows',
  online: true,
  userLogin: 'ana@example.com'
}
const STATUS = status([
  { ...TOWER, id: 'n8', hostName: 'otra', dnsName: 'otra.tail1234.ts.net.', tailscaleIPs: ['100.64.0.8', 'fd7a:115c:a1e0::8'] },
  TOWER
])

describe('dial', () => {
  it('IPv4 con EACCES: prueba la IPv6 enseguida (sin esperar al temporizador) y gana', async () => {
    const net = fakeNet()
    const timers = new ManualTimers()
    const more = vi.fn(async () => [V6])
    const pending = dial({ hosts: [V4], port: PORT, more, connect: net.connect, timers })
    expect(net.hosts()).toEqual([V4])
    expect(net.connect).toHaveBeenCalledWith({ host: V4, port: PORT })

    net.socket(V4).fail('EACCES')
    await flush()
    expect(net.hosts()).toEqual([V4, V6])
    expect(timers.now).toBe(0)
    net.socket(V6).succeed()

    const result = okResult(await pending)
    expect(result.host).toBe(V6)
    expect(result.socket).toBe(net.socket(V6))
    expect(result.failures).toEqual([{ host: V4, code: 'EACCES' }])
    expect(net.socket(V4).destroyed).toBe(true)
    expect(net.socket(V6).destroyed).toBe(false)
    expect(more).toHaveBeenCalledTimes(1)
    // `dial` no manda nada por ningún socket.
    expect(net.written()).toEqual([])
  })

  it('IPv4 que no responde: a los 1,5 s lanza también la IPv6 sin cortar la primera; gana la IPv6 y la IPv4 se destruye sin mandar nada', async () => {
    const net = fakeNet()
    const timers = new ManualTimers()
    const more = vi.fn(async () => [V6])
    const pending = dial({ hosts: [V4], port: PORT, more, connect: net.connect, timers })

    timers.advance(DIAL_FALLBACK_DELAY_MS - 1)
    await flush()
    expect(net.hosts()).toEqual([V4])
    expect(more).not.toHaveBeenCalled()

    timers.advance(1)
    await flush()
    expect(net.hosts()).toEqual([V4, V6])
    expect(net.socket(V4).destroyed).toBe(false)

    net.socket(V6).succeed()
    const result = okResult(await pending)
    expect(result.host).toBe(V6)
    expect(result.failures).toEqual([])
    expect(net.socket(V4).destroyed).toBe(true)
    expect(net.socket(V4).write).not.toHaveBeenCalled()
  })

  it('IPv4 que no responde y luego conecta antes que la IPv6: gana la IPv4 y la IPv6 se destruye', async () => {
    const net = fakeNet()
    const timers = new ManualTimers()
    const pending = dial({ hosts: [V4], port: PORT, more: async () => [V6], connect: net.connect, timers })
    timers.advance(DIAL_FALLBACK_DELAY_MS)
    await flush()
    net.socket(V4).succeed()
    expect(okResult(await pending).host).toBe(V4)
    expect(net.socket(V6).destroyed).toBe(true)
    expect(net.written()).toEqual([])
  })

  it('IPv4 que conecta: ni se buscan ni se prueban las alternativas', async () => {
    const net = fakeNet()
    const timers = new ManualTimers()
    const more = vi.fn(async () => [V6])
    const pending = dial({ hosts: [V4], port: PORT, more, connect: net.connect, timers })
    net.socket(V4).succeed()
    expect(okResult(await pending).host).toBe(V4)
    timers.advance(10 * DIAL_FALLBACK_DELAY_MS)
    await flush()
    expect(net.hosts()).toEqual([V4])
    expect(more).not.toHaveBeenCalled()
    expect(net.socket(V4).destroyed).toBe(false)
  })

  it('fallan las dos y una fue EACCES: `blocked`, con el texto para la interfaz', async () => {
    const net = fakeNet()
    const timers = new ManualTimers()
    const pending = dial({ hosts: [V4], port: PORT, more: async () => [V6], connect: net.connect, timers })
    net.socket(V4).fail('EACCES')
    await flush()
    net.socket(V6).fail('ECONNREFUSED')
    const result = failResult(await pending)
    expect(result).toEqual({
      ok: false,
      aborted: false,
      blocked: true,
      tried: [V4, V6],
      failures: [
        { host: V4, code: 'EACCES' },
        { host: V6, code: 'ECONNREFUSED' }
      ]
    })
    expect(dialBlockedMessage(result)).toBe(BLOCKED_WITH_V6)
  })

  it('IPv4 bloqueada (EPERM) e IPv6 sin respuesta: al abortar quien llama, también es un bloqueo y no queda nada abierto', async () => {
    const net = fakeNet()
    const timers = new ManualTimers()
    const controller = new AbortController()
    const pending = dial({
      hosts: [V4],
      port: PORT,
      more: async () => [V6],
      connect: net.connect,
      timers,
      signal: controller.signal
    })
    net.socket(V4).fail('EPERM')
    await flush()
    expect(net.hosts()).toEqual([V4, V6])
    controller.abort()
    const result = failResult(await pending)
    expect(result).toMatchObject({ aborted: true, blocked: true, tried: [V4, V6] })
    expect(dialBlockedMessage(result)).toBe(BLOCKED_WITH_V6)
    expect(net.sockets.every((s) => s.destroyed)).toBe(true)
  })

  it('fallan todas sin bloqueo: sin texto de bloqueo', async () => {
    const net = fakeNet()
    const pending = dial({ hosts: [V4], port: PORT, more: async () => [V6], connect: net.connect, timers: new ManualTimers() })
    net.socket(V4).fail('ECONNREFUSED')
    await flush()
    net.socket(V6).fail('ECONNREFUSED')
    const result = failResult(await pending)
    expect(result.blocked).toBe(false)
    expect(dialBlockedMessage(result)).toBeNull()
  })

  it('sin alternativas: un solo intento, igual que hoy', async () => {
    const net = fakeNet()
    const timers = new ManualTimers()
    const pending = dial({ hosts: ['127.0.0.1'], port: PORT, connect: net.connect, timers })
    timers.advance(10 * DIAL_FALLBACK_DELAY_MS)
    await flush()
    expect(net.hosts()).toEqual(['127.0.0.1'])
    net.socket('127.0.0.1').fail('ECONNREFUSED')
    expect(failResult(await pending)).toEqual({
      ok: false,
      aborted: false,
      blocked: false,
      tried: ['127.0.0.1'],
      failures: [{ host: '127.0.0.1', code: 'ECONNREFUSED' }]
    })

    // Bloqueada y sin otra que probar: el aviso, sin decir que se probó la IPv6.
    const blocked = dial({ hosts: [V4], port: PORT, connect: net.connect, timers })
    net.socket(V4).fail('EACCES')
    expect(dialBlockedMessage(await blocked)).toBe(
      'Este equipo bloquea la conexión a Tailscale. Suele ser una VPN como Cloudflare WARP.'
    )
  })

  it('si buscar las alternativas falla, se queda con lo que hay', async () => {
    const net = fakeNet()
    const pending = dial({
      hosts: [V4],
      port: PORT,
      more: async () => {
        throw new Error('sin Tailscale')
      },
      connect: net.connect,
      timers: new ManualTimers()
    })
    net.socket(V4).fail('EACCES')
    const result = failResult(await pending)
    expect(result.tried).toEqual([V4])
    expect(result.blocked).toBe(true)
  })

  it('sin repetidas: la IPv6 en cualquier forma, y los nombres sin mayúsculas ni punto final', async () => {
    const net = fakeNet()
    const pending = dial({
      hosts: ['FD7A:115C:A1E0:0:0:0:0:7', `[${V6}]`, 'Torre.Tail1234.TS.net.'],
      port: PORT,
      more: async () => [V6, NAME],
      connect: net.connect,
      timers: new ManualTimers()
    })
    net.socket(V6).fail('ECONNREFUSED')
    await flush()
    net.socket(NAME).fail('ENOTFOUND')
    expect(failResult(await pending).tried).toEqual([V6, NAME])
  })

  it('ya abortada: ni marca', async () => {
    const net = fakeNet()
    const controller = new AbortController()
    controller.abort()
    const result = failResult(await dial({ hosts: [V4], port: PORT, connect: net.connect, signal: controller.signal }))
    expect(result).toMatchObject({ aborted: true, tried: [] })
    expect(net.connect).not.toHaveBeenCalled()
  })
})

describe('createMachineDialer', () => {
  it('saca la IPv6 de `tailscale status`, conecta por ella y la recuerda: la reconexión empieza por la IPv6', async () => {
    const net = fakeNet()
    const lookup = vi.fn(async () => STATUS)
    const dialer = createMachineDialer({ tailscaleStatus: lookup, connect: net.connect, timers: new ManualTimers() })
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)

    const first = dialer.dial({ host: V4, port: PORT }, new AbortController().signal)
    net.socket(V4).fail('EACCES')
    await flush()
    net.socket(V6).succeed()
    expect(okResult(await first).host).toBe(V6)
    expect(dialer.preferred(V4)).toBe(V6)
    expect(info).toHaveBeenCalledTimes(1)

    const second = dialer.dial({ host: V4, port: PORT }, new AbortController().signal)
    expect(net.hosts()).toEqual([V4, V6, V6])
    net.socket(V6).succeed()
    expect(okResult(await second).host).toBe(V6)
    expect(lookup).toHaveBeenCalledTimes(1)
    // Lo mismo de antes: no se vuelve a anotar.
    expect(info).toHaveBeenCalledTimes(1)
    info.mockRestore()
  })

  it('si la recordada falla y vuelve a funcionar la guardada, la olvida', async () => {
    const net = fakeNet()
    const dialer = createMachineDialer({ tailscaleStatus: async () => STATUS, connect: net.connect, timers: new ManualTimers() })
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const first = dialer.dial({ host: V4, port: PORT }, new AbortController().signal)
    net.socket(V4).fail('EACCES')
    await flush()
    net.socket(V6).succeed()
    await first

    const second = dialer.dial({ host: V4, port: PORT }, new AbortController().signal)
    net.socket(V6).fail('ECONNREFUSED')
    // La guardada va justo detrás, sin esperar a nada.
    expect(net.hosts().slice(2)).toEqual([V6, V4])
    net.socket(V4).succeed()
    expect(okResult(await second).host).toBe(V4)
    expect(dialer.preferred(V4)).toBeNull()
    vi.restoreAllMocks()
  })

  it('las alternativas valen un rato: con la IPv6 guardada, la IPv4 sale de la caché', async () => {
    const net = fakeNet()
    let clock = 0
    const lookup = vi.fn(async () => STATUS)
    const dialer = createMachineDialer({
      tailscaleStatus: lookup,
      connect: net.connect,
      timers: new ManualTimers(),
      now: () => clock
    })
    const once = async (): Promise<DialResult> => {
      const pending = dialer.dial({ host: V6, port: PORT }, new AbortController().signal)
      net.socket(V6).fail('ECONNREFUSED')
      await flush()
      net.socket(V4).fail('ECONNREFUSED')
      return pending
    }
    expect(failResult(await once()).tried).toEqual([V6, V4])
    clock = 60_000
    expect(failResult(await once()).tried).toEqual([V6, V4])
    expect(lookup).toHaveBeenCalledTimes(1)
    clock = 10 * 60_000
    await once()
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('por nombre de MagicDNS: si no se resuelve, prueba sus IPs de Tailscale', async () => {
    const net = fakeNet()
    const dialer = createMachineDialer({ tailscaleStatus: async () => STATUS, connect: net.connect, timers: new ManualTimers() })
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const pending = dialer.dial({ host: NAME, port: PORT }, new AbortController().signal)
    net.socket(NAME).fail('ENOTFOUND')
    await flush()
    net.socket(V4).fail('EACCES')
    net.socket(V6).succeed()
    expect(okResult(await pending).host).toBe(V6)
    expect(net.hosts()).toEqual([NAME, V4, V6])
    expect(dialer.preferred(`${NAME}.`)).toBe(V6)
    vi.restoreAllMocks()
  })

  it('loopback (pruebas) o sin Tailscale: sin alternativas, como hoy', async () => {
    const net = fakeNet()
    const lookup = vi.fn(async () => STATUS)
    const dialer = createMachineDialer({ tailscaleStatus: lookup, connect: net.connect, timers: new ManualTimers() })
    const loop = dialer.dial({ host: '127.0.0.1', port: PORT }, new AbortController().signal)
    net.socket('127.0.0.1').fail('ECONNREFUSED')
    expect(failResult(await loop).tried).toEqual(['127.0.0.1'])
    expect(lookup).not.toHaveBeenCalled()

    const offline = createMachineDialer({ tailscaleStatus: async () => null, connect: net.connect, timers: new ManualTimers() })
    const pending = offline.dial({ host: V4, port: PORT }, new AbortController().signal)
    net.socket(V4).fail('EACCES')
    const result = failResult(await pending)
    expect(result.tried).toEqual([V4])
    expect(dialBlockedMessage(result)).toBe(
      'Este equipo bloquea la conexión a Tailscale. Suele ser una VPN como Cloudflare WARP.'
    )
  })
})

describe('tailscaleAlternatives', () => {
  it('por IPv4, por IPv6 (en cualquier forma) y por nombre: las otras IPs de ese peer', () => {
    expect(tailscaleAlternatives(V4, STATUS)).toEqual([V6])
    expect(tailscaleAlternatives('FD7A:115C:A1E0:0:0:0:0:7', STATUS)).toEqual([V4])
    expect(tailscaleAlternatives(NAME, STATUS)).toEqual([V4, V6])
    expect(tailscaleAlternatives('TORRE.tail1234.ts.net.', STATUS)).toEqual([V4, V6])
    // El nombre corto de MagicDNS.
    expect(tailscaleAlternatives('torre', STATUS)).toEqual([V4, V6])
  })

  it('nada si no es de ningún peer', () => {
    expect(tailscaleAlternatives('100.64.0.99', STATUS)).toEqual([])
    expect(tailscaleAlternatives('nadie.tail1234.ts.net', STATUS)).toEqual([])
    expect(tailscaleAlternatives('torre.otra.ts.net', STATUS)).toEqual([])
    expect(tailscaleAlternatives('', STATUS)).toEqual([])
  })

  it('solo IPs de Tailscale', () => {
    const odd = status([{ ...TOWER, tailscaleIPs: [V4, '192.168.1.7', V6] }])
    expect(tailscaleAlternatives(V4, odd)).toEqual([V6])
  })
})

describe('hasTailscaleAlternatives y dialHostKey', () => {
  it('IPs de Tailscale y nombres sí; loopback y localhost no', () => {
    for (const host of [V4, V6, `[${V6}]`, NAME, 'torre']) expect(hasTailscaleAlternatives(host)).toBe(true)
    for (const host of ['127.0.0.1', '::1', 'localhost', '']) expect(hasTailscaleAlternatives(host)).toBe(false)
  })

  it('forma canónica para comparar', () => {
    expect(dialHostKey('FD7A:115C:A1E0:0:0:0:0:7')).toBe(V6)
    expect(dialHostKey(`[${V6}]`)).toBe(V6)
    expect(dialHostKey(' 100.64.0.7 ')).toBe(V4)
    expect(dialHostKey('Torre.Tail1234.TS.net.')).toBe(NAME)
  })
})
