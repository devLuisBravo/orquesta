import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo, Server, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVICE_NAME_INPUT_MAX, PROTOCOL } from '@shared/protocol'
import { auditLogPaths } from '../host/audit'
import { PAIR_RATE_PER_MINUTE } from '../host/pairing'
import { encodeFrame, FrameDecoder, HOST_FRAME_MAX_BYTES } from '../net/framing'
import { directDial } from './dial'
import type { DialFailure, DialResult, TcpDial } from './dial'
import { MachineConnection } from './machineConnection'
import { parseMachineAddress } from './machineAddress'
import {
  cleanDeviceName,
  connectErrorCode,
  normalizePairCodeInput,
  PAIR_BAD_CODE_MESSAGE,
  PAIR_CANCELLED_MESSAGE,
  PAIR_CODE_CHARS_MESSAGE,
  PAIR_CODE_LENGTH_MESSAGE,
  PAIR_RATE_MESSAGE,
  pairClosedMessage,
  pairIncompatibleMessage,
  pairNotOrquestaMessage,
  pairOverTcp,
  pairRejectedMessage,
  pairTimeoutMessage,
  pairUnreachableMessage
} from './pairClient'
import type { PairDeviceInfo, PairOverTcpResult } from './pairClient'
import { startRemoteHost } from './testing'
import type { RemoteHost } from './testing'

let base: string
let cleanups: (() => Promise<unknown> | unknown)[]

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-pair-')))
  cleanups = []
})

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

function device(overrides: Partial<PairDeviceInfo> = {}): PairDeviceInfo {
  return { deviceId: randomUUID(), deviceName: 'Portátil de Ana', kind: 'desktop', ...overrides }
}

async function remoteHost(): Promise<RemoteHost> {
  const host = await startRemoteHost({ userData: join(base, 'remota') })
  cleanups.push(() => host.stop())
  return host
}

function failure(result: PairOverTcpResult): { code: string; message: string } {
  if (result.ok) throw new Error('Se emparejó')
  return { code: result.code, message: result.message }
}

/** Un servidor TCP que hace lo que se le diga con cada conexión (lo que no es Orquesta, o uno roto). */
async function scriptedServer(onConnection: (socket: Socket, received: unknown[]) => void): Promise<number> {
  const server: Server = createServer((socket) => {
    const received: unknown[] = []
    const decoder = new FrameDecoder({ maxBytes: HOST_FRAME_MAX_BYTES })
    socket.on('data', (chunk: Buffer) => {
      try {
        decoder.push(chunk, (message) => received.push(message))
      } catch {
        // Lo que no son marcos, se ignora.
      }
    })
    socket.on('error', () => undefined)
    onConnection(socket, received)
  })
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve))
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.unref()
      })
  )
  return (server.address() as AddressInfo).port
}

/** Responde `message` en cuanto llega algo. */
function answer(message: unknown): Promise<number> {
  return scriptedServer((socket) => socket.once('data', () => socket.write(encodeFrame(message, { maxBytes: 1024 }))))
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve))
  const { port } = server.address() as AddressInfo
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

describe('normalizePairCodeInput', () => {
  it('como en el anfitrión: mayúsculas, sin espacios ni guiones, O→0 e I/L→1', () => {
    expect(normalizePairCodeInput('7kd-9qx')).toEqual({ ok: true, code: '7KD9QX' })
    expect(normalizePairCodeInput(' 7KD 9QX ')).toEqual({ ok: true, code: '7KD9QX' })
    expect(normalizePairCodeInput('ABO-IL1')).toEqual({ ok: true, code: 'AB0111' })
  })

  it('longitud y símbolos: el texto de la interfaz', () => {
    for (const input of ['', '   ', 'ABC12', 'ABC-1234']) expect(normalizePairCodeInput(input)).toEqual({ ok: false, message: PAIR_CODE_LENGTH_MESSAGE })
    for (const input of ['ABC*12', 'ABCU12', 'AB*12', 'ÁBC123']) expect(normalizePairCodeInput(input)).toEqual({ ok: false, message: PAIR_CODE_CHARS_MESSAGE })
    expect(PAIR_CODE_LENGTH_MESSAGE).toBe('El código tiene 6 caracteres.')
  })
})

describe('pairOverTcp con otra máquina de verdad', () => {
  it('código bueno: token, machineId y deviceId; con ese token se conecta; el token no queda en su registro', async () => {
    const host = await remoteHost()
    const me = device()
    // Como lo teclearía alguien: minúsculas y con espacio.
    const code = host.createCode().replace('-', ' ').toLowerCase()
    const result = await pairOverTcp(`127.0.0.1:${host.port}`, code, me)
    if (!result.ok) throw new Error(result.message)
    expect(result).toEqual({
      ok: true,
      token: expect.stringMatching(/^[\w-]{43}$/),
      machineId: host.machineId,
      deviceId: me.deviceId,
      address: { host: '127.0.0.1', port: host.port, kind: 'ipv4', display: `127.0.0.1:${host.port}` }
    })
    expect(result.name).toBeUndefined()
    expect(host.network.listDevices()).toEqual([expect.objectContaining({ id: me.deviceId, name: 'Portátil de Ana', scope: 'full' })])
    expect(host.network.activePairCode()).toBeNull()

    const connection = new MachineConnection({
      endpoint: { host: '127.0.0.1', port: host.port },
      token: result.token,
      client: { kind: 'desktop', version: 'test' }
    })
    cleanups.push(() => connection.close())
    connection.start()
    expect(await connection.ready()).toMatchObject({ machineId: host.machineId, scope: 'full' })

    await host.stop()
    expect(readFileSync(auditLogPaths(join(base, 'remota')).file, 'utf8')).not.toContain(result.token)
  })

  it('código malo o caducado: siempre el mismo mensaje; pasado el límite de intentos, `rate`', async () => {
    const host = await remoteHost()
    const good = host.createCode()
    const wrong = good.startsWith('AAA') ? 'BBB-BBB' : 'AAA-AAA'
    for (let i = 0; i < PAIR_RATE_PER_MINUTE; i++) {
      expect(failure(await pairOverTcp(`127.0.0.1:${host.port}`, wrong, device()))).toEqual({
        code: 'bad-code',
        message: PAIR_BAD_CODE_MESSAGE
      })
    }
    // A los 5 fallos el código se anula; uno nuevo y bueno tampoco pasa: demasiados intentos desde este origen.
    expect(host.network.activePairCode()).toBeNull()
    const fresh = host.createCode()
    expect(failure(await pairOverTcp(`127.0.0.1:${host.port}`, fresh, device()))).toEqual({ code: 'rate', message: PAIR_RATE_MESSAGE })
    expect(host.network.listDevices()).toEqual([])
    expect(PAIR_BAD_CODE_MESSAGE).toBe('Código incorrecto o caducado. Pide uno nuevo en la otra máquina.')
  })

  it('sin código activo (caducado o anulado): el mismo `bad-code`', async () => {
    const host = await remoteHost()
    host.createCode()
    host.network.cancelPairCode()
    expect(failure(await pairOverTcp(`127.0.0.1:${host.port}`, 'ABC-123', device())).code).toBe('bad-code')
  })

  it('el nombre de este equipo va limpio y con el tope del protocolo', async () => {
    const host = await remoteHost()
    const me = device({ deviceName: `  Mi\u0007 portátil ${'x'.repeat(200)}` })
    const result = await pairOverTcp(`127.0.0.1:${host.port}`, host.createCode(), me)
    expect(result.ok).toBe(true)
    const [paired] = host.network.listDevices()
    expect(paired.name.length).toBeLessThanOrEqual(DEVICE_NAME_INPUT_MAX)
    expect(paired.name.startsWith('Mi  portátil')).toBe(true)
    expect(cleanDeviceName(' \u0000 ')).toBe('')
  })
})

describe('pairOverTcp: lo que puede fallar antes o fuera del anfitrión', () => {
  it('dirección o código mal escritos: no se conecta', async () => {
    expect(failure(await pairOverTcp('192.168.1.5', 'ABC-123', device())).code).toBe('invalid-address')
    expect(failure(await pairOverTcp('', 'ABC-123', device()))).toEqual({
      code: 'invalid-address',
      message: 'Escribe la dirección o elige un equipo de la lista.'
    })
    expect(failure(await pairOverTcp('127.0.0.1:1', 'ABC', device()))).toEqual({ code: 'invalid-code', message: PAIR_CODE_LENGTH_MESSAGE })
    expect(failure(await pairOverTcp('127.0.0.1:1', 'ABC-12U', device())).code).toBe('invalid-code')
    expect(failure(await pairOverTcp('127.0.0.1:1', 'ABC-123', device({ deviceId: '../x' }))).code).toBe('rejected')
  })

  it('nadie escucha: `unreachable` con el texto que guía', async () => {
    const port = await freePort()
    const address = parseMachineAddress(`127.0.0.1:${port}`)
    if (!address.ok) throw new Error(address.error)
    const result = failure(await pairOverTcp(address.address, 'ABC-123', device()))
    expect(result).toEqual({ code: 'unreachable', message: pairUnreachableMessage(`127.0.0.1:${port}`) })
    expect(result.message).toContain('«Permitir conexiones por Tailscale»')
  })

  it('no termina de conectar: `unreachable` al acabarse el tiempo', async () => {
    // 192.0.2.1 (TEST-NET-1) no se puede escribir (no es de Tailscale), así que se pasa ya interpretada.
    const result = failure(
      await pairOverTcp({ host: '192.0.2.1', port: 47100, kind: 'ipv4', display: '192.0.2.1' }, 'ABC-123', device(), { connectTimeoutMs: 200 })
    )
    expect(result.code).toBe('unreachable')
  })

  it('conecta pero no responde: `timeout`', async () => {
    const port = await scriptedServer(() => undefined)
    const result = await pairOverTcp(`127.0.0.1:${port}`, 'ABC-123', device(), { responseTimeoutMs: 200 })
    expect(failure(result)).toEqual({ code: 'timeout', message: pairTimeoutMessage(`127.0.0.1:${port}`) })
  })

  it('corta sin responder (p. ej., un origen que no es de Tailscale): `closed`', async () => {
    const port = await scriptedServer((socket) => socket.once('data', () => socket.destroy()))
    expect(failure(await pairOverTcp(`127.0.0.1:${port}`, 'ABC-123', device()))).toEqual({
      code: 'closed',
      message: pairClosedMessage(`127.0.0.1:${port}`)
    })
  })

  it('responde algo que no es Orquesta o un `paired` sin forma: `not-orquesta`', async () => {
    const http = await scriptedServer((socket) => socket.once('data', () => socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')))
    expect(failure(await pairOverTcp(`127.0.0.1:${http}`, 'ABC-123', device()))).toEqual({
      code: 'not-orquesta',
      message: pairNotOrquestaMessage(`127.0.0.1:${http}`)
    })
    const bad = await answer({ t: 'paired', token: 'corto', machineId: '../../x', deviceId: 'd' })
    expect(failure(await pairOverTcp(`127.0.0.1:${bad}`, 'ABC-123', device())).code).toBe('not-orquesta')
  })

  it('manda el `pair` del protocolo y entiende `incompatible`, otros `fail` y el nombre si llega', async () => {
    let received: unknown[] = []
    const incompatible = await scriptedServer((socket, got) => {
      received = got
      socket.once('data', () =>
        setTimeout(() => socket.write(encodeFrame({ t: 'fail', code: 'incompatible', message: 'x' }, { maxBytes: 1024 })), 10)
      )
    })
    const me = device()
    expect(failure(await pairOverTcp(`127.0.0.1:${incompatible}`, 'abc-123', me))).toEqual({
      code: 'incompatible',
      message: pairIncompatibleMessage(`127.0.0.1:${incompatible}`)
    })
    expect(received).toEqual([
      { t: 'pair', protocol: PROTOCOL, minProtocol: expect.any(Number), code: 'ABC123', deviceId: me.deviceId, deviceName: 'Portátil de Ana', kind: 'desktop' }
    ])

    const auth = await answer({ t: 'fail', code: 'auth', message: 'Otra cosa.' })
    expect(failure(await pairOverTcp(`127.0.0.1:${auth}`, 'ABC-123', device()))).toEqual({
      code: 'rejected',
      message: pairRejectedMessage(`127.0.0.1:${auth}`, 'Otra cosa.')
    })

    const machineId = randomUUID()
    const named = await answer({ t: 'paired', token: 't'.repeat(43), machineId, deviceId: 'abc', machineName: ' vps ' })
    expect(await pairOverTcp(`127.0.0.1:${named}`, 'ABC-123', device())).toMatchObject({ ok: true, machineId, name: 'vps' })
  })

  it('se puede cancelar mientras espera', async () => {
    const port = await scriptedServer(() => undefined)
    const controller = new AbortController()
    const pending = pairOverTcp(`127.0.0.1:${port}`, 'ABC-123', device(), { signal: controller.signal })
    setTimeout(() => controller.abort(), 50)
    expect(failure(await pending)).toEqual({ code: 'cancelled', message: PAIR_CANCELLED_MESSAGE })
    expect(failure(await pairOverTcp(`127.0.0.1:${port}`, 'ABC-123', device(), { signal: controller.signal })).code).toBe('cancelled')
  })

  it('errores de conexión: un nombre que no se resuelve es `not-found`; el resto, `unreachable`', () => {
    for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME']) expect(connectErrorCode(code)).toBe('not-found')
    for (const code of ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', undefined]) expect(connectErrorCode(code)).toBe('unreachable')
  })
})

describe('pairOverTcp con `dial` (otras direcciones de Tailscale)', () => {
  const V4 = '100.64.0.7'
  const V6 = 'fd7a:115c:a1e0::7'
  const failed = (failures: DialFailure[], tried = failures.map((f) => f.host)): Extract<DialResult, { ok: false }> => ({
    ok: false,
    aborted: false,
    blocked: failures.some((f) => f.code === 'EACCES' || f.code === 'EPERM'),
    tried,
    failures
  })

  it('empareja por el socket que da `dial` (aunque sea otra dirección) y devuelve la dirección escrita', async () => {
    const host = await remoteHost()
    const asked: string[] = []
    const dial: TcpDial = async (target, signal) => {
      asked.push(target.host)
      // La «IPv6» de la torre es el anfitrión de pruebas.
      const result = await directDial({ host: '127.0.0.1', port: host.port }, signal)
      return result.ok ? { ...result, host: V6 } : result
    }
    const result = await pairOverTcp(V4, host.createCode(), device(), { dial })
    expect(result).toMatchObject({ ok: true, machineId: host.machineId, address: { host: V4, port: 47100, kind: 'ipv4' } })
    expect(asked).toEqual([V4])
  })

  it('bloqueada por este equipo (también la IPv6): `blocked`, en una o dos frases', async () => {
    const dial: TcpDial = async () => failed([{ host: V4, code: 'EACCES' }, { host: V6, code: 'ECONNREFUSED' }])
    expect(failure(await pairOverTcp(V4, 'ABC-123', device(), { dial }))).toEqual({
      code: 'blocked',
      message:
        'Este equipo bloquea la conexión a Tailscale. Suele ser una VPN como Cloudflare WARP; también se ha probado la IPv6.'
    })
  })

  it('sin bloqueo: un nombre que no existe es `not-found`; si se probaron sus IPs, `unreachable`', async () => {
    const notFound: TcpDial = async () => failed([{ host: 'torre.tail1234.ts.net', code: 'ENOTFOUND' }])
    expect(failure(await pairOverTcp('torre.tail1234.ts.net', 'ABC-123', device(), { dial: notFound })).code).toBe('not-found')
    const unreachable: TcpDial = async () =>
      failed([
        { host: 'torre.tail1234.ts.net', code: 'ENOTFOUND' },
        { host: V4, code: 'ECONNREFUSED' }
      ])
    expect(failure(await pairOverTcp('torre.tail1234.ts.net', 'ABC-123', device(), { dial: unreachable }))).toEqual({
      code: 'unreachable',
      message: pairUnreachableMessage('torre.tail1234.ts.net')
    })
  })

  it('el tope de conectar aborta `dial`; cancelar también', async () => {
    const hanging: TcpDial = (_target, signal) =>
      new Promise((resolve) => signal.addEventListener('abort', () => resolve({ ...failed([]), aborted: true })))
    expect(failure(await pairOverTcp(V4, 'ABC-123', device(), { dial: hanging, connectTimeoutMs: 50 })).code).toBe('unreachable')
    const controller = new AbortController()
    const pending = pairOverTcp(V4, 'ABC-123', device(), { dial: hanging, signal: controller.signal })
    setTimeout(() => controller.abort(), 20)
    expect(failure(await pending).code).toBe('cancelled')
  })
})
