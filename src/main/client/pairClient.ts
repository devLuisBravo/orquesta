// Emparejar este visor con otra máquina con el código que muestra esa máquina: una conexión TCP (Tailscale) de un
// solo uso que manda `pair` y espera `paired` (el token de este dispositivo, que el anfitrión entrega una sola vez)
// o `fail`. Después, quien llama guarda el token (`machinesStore.ts`) y conecta con `hello` (`remoteMachine.ts`).
//
// - El código se normaliza como en el anfitrión (`host/pairing.ts`): mayúsculas, sin espacios ni guiones, `O`→`0` e
//   `I`/`L`→`1`. Tiene que quedar en 6 símbolos del alfabeto Crockford; si no, ni se conecta.
// - Errores con tipo y con su texto para la interfaz. El anfitrión responde lo mismo a un código incorrecto,
//   caducado o anulado (a propósito: no se puede saber cuál), así que aquí hay un solo mensaje para todos.
// - Tiempos: 10 s para conectar (Tailscale puede tardar en abrir el camino) y 15 s para la respuesta (el anfitrión
//   pregunta a Tailscale quién es este equipo y guarda el dispositivo antes de contestar).
// - El TCP se abre con `dial` (`dial.ts`: con las otras direcciones de Tailscale de esa máquina, si quien llama se lo
//   da). Si no conecta por ninguna y alguna la bloqueó este equipo (VPN como Cloudflare WARP), el error lo dice.
//   La dirección del resultado es siempre la escrita, aunque haya conectado por otra.
// - El token solo va en el resultado: nunca a logs ni a errores.
//
// No usa Electron.

import type { Socket } from 'node:net'
import { DEVICE_ID_PATTERN, DEVICE_NAME_INPUT_MAX, MIN_PROTOCOL, PROTOCOL } from '@shared/protocol'
import type { ClientKind, PairMessage } from '@shared/protocol'
import { normalizePairCode, PAIR_CODE_ALPHABET, PAIR_CODE_LENGTH } from '../host/pairing'
import { CLIENT_FRAME_MAX_BYTES, encodeFrame, FrameDecoder } from '../net/framing'
import { dialBlockedMessage, directDial } from './dial'
import type { DialResult, TcpDial } from './dial'
import { parseMachineAddress } from './machineAddress'
import type { MachineAddress } from './machineAddress'

export const PAIR_CONNECT_TIMEOUT_MS = 10_000
export const PAIR_RESPONSE_TIMEOUT_MS = 15_000
/** La respuesta a `pair` es pequeña: algo más grande no es Orquesta (y no se guarda en memoria). */
const PAIR_RESPONSE_MAX_BYTES = 64 * 1024
/** `machineId` del anfitrión (un UUID en la práctica): letras, números, `_` y `-`, hasta 64. */
export const MACHINE_ID_PATTERN = DEVICE_ID_PATTERN
const TOKEN_PATTERN = /^[\x21-\x7e]{16,256}$/
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

export type PairErrorCode =
  /** La dirección no se entiende (texto de `parseMachineAddress`). */
  | 'invalid-address'
  /** El código no tiene la forma de un código (no se llegó a conectar). */
  | 'invalid-code'
  /** El anfitrión no lo aceptó: incorrecto, caducado o anulado. */
  | 'bad-code'
  /** Demasiados intentos desde este equipo. */
  | 'rate'
  /** No se pudo conectar (nadie escucha, sin ruta, no contesta al conectar). */
  | 'unreachable'
  /** No se pudo conectar porque este equipo lo bloquea (`EACCES`/`EPERM`: VPN como Cloudflare WARP, cortafuegos). */
  | 'blocked'
  /** El nombre no se resuelve. */
  | 'not-found'
  /** Conectó, pero no respondió a tiempo. */
  | 'timeout'
  /** Conectó, pero cortó sin responder. */
  | 'closed'
  /** Lo que responde no habla este protocolo. */
  | 'not-orquesta'
  /** Versiones de Orquesta que no se entienden. */
  | 'incompatible'
  /** Otro rechazo del anfitrión (con su motivo). */
  | 'rejected'
  /** Lo canceló quien llamó (`signal`). */
  | 'cancelled'

export interface PairDeviceInfo {
  /** `deviceId` de `client.json`: volver a emparejar con el mismo sustituye el token anterior. */
  deviceId: string
  /** Cómo se verá este equipo en la lista de dispositivos de la otra máquina. */
  deviceName: string
  kind: ClientKind
}

export interface PairSuccess {
  ok: true
  token: string
  machineId: string
  deviceId: string
  /** Nombre de la máquina, si el anfitrión lo dice en `paired` (hoy no: llega en el primer `welcome`). */
  name?: string
  /** La dirección ya interpretada (para guardarla). */
  address: MachineAddress
}

export interface PairFailure {
  ok: false
  code: PairErrorCode
  /** En español, para mostrarlo. */
  message: string
}

export type PairOverTcpResult = PairSuccess | PairFailure

export interface PairOverTcpOptions {
  connectTimeoutMs?: number
  responseTimeoutMs?: number
  /** Para cancelar (cerrar el asistente): el resultado es `cancelled`. */
  signal?: AbortSignal
  /** Cómo se abre el TCP (`MachineDialer.dial`, con alternativas y memoria). Por defecto, la dirección tal cual. */
  dial?: TcpDial
}

export const PAIR_CODE_LENGTH_MESSAGE = `El código tiene ${PAIR_CODE_LENGTH} caracteres.`
export const PAIR_CODE_CHARS_MESSAGE = 'El código solo lleva letras y números, tal como lo muestra la otra máquina.'
export const PAIR_BAD_CODE_MESSAGE = 'Código incorrecto o caducado. Pide uno nuevo en la otra máquina.'
export const PAIR_RATE_MESSAGE =
  'Demasiados intentos desde este equipo. Espera unos minutos y pide un código nuevo en la otra máquina.'
export const PAIR_CANCELLED_MESSAGE = 'Emparejamiento cancelado.'

export function pairUnreachableMessage(address: string): string {
  return (
    `No se pudo llegar a ${address}. Comprueba que Orquesta está abierto allí, que «Permitir conexiones por ` +
    'Tailscale» está activado y que las dos máquinas están en tu red de Tailscale.'
  )
}

export function pairNotFoundMessage(host: string): string {
  return `No se encuentra «${host}». Revisa el nombre y que Tailscale esté conectado en este equipo.`
}

export function pairTimeoutMessage(address: string): string {
  return (
    `${address} no respondió a tiempo. Vuelve a intentarlo; si sigue igual, comprueba que esa dirección y ese ` +
    'puerto son los de Orquesta en la otra máquina.'
  )
}

export function pairClosedMessage(address: string): string {
  return (
    `${address} cortó la conexión sin responder. Comprueba que las dos máquinas están en tu red de Tailscale y que ` +
    'esa dirección y ese puerto son los de Orquesta.'
  )
}

export function pairNotOrquestaMessage(address: string): string {
  return `En ${address} responde algo que no es Orquesta. Revisa la dirección y el puerto.`
}

export function pairIncompatibleMessage(address: string): string {
  return `${address} tiene una versión de Orquesta que no se entiende con esta. Actualiza Orquesta en las dos máquinas.`
}

export function pairRejectedMessage(address: string, reason: string): string {
  return `${address} no aceptó el emparejamiento: ${reason}`
}

/**
 * Lo que teclea el usuario, en la forma canónica del anfitrión (`7kd-9qx` o `7KD 9QX` → `7KD9QX`; `O`→`0`,
 * `I`/`L`→`1`), o el motivo por el que no puede ser un código.
 */
export function normalizePairCodeInput(input: string): { ok: true; code: string } | { ok: false; message: string } {
  const code = normalizePairCode(typeof input === 'string' ? input : '')
  if (code.length !== PAIR_CODE_LENGTH) {
    // Con símbolos raros y la longitud bien (`AB*123`), mejor decir lo de los símbolos.
    return { ok: false, message: code.length === 0 || /^[0-9A-Z]*$/.test(code) ? PAIR_CODE_LENGTH_MESSAGE : PAIR_CODE_CHARS_MESSAGE }
  }
  if (![...code].every((c) => PAIR_CODE_ALPHABET.includes(c))) return { ok: false, message: PAIR_CODE_CHARS_MESSAGE }
  return { ok: true, code }
}

/** El nombre de este equipo tal como se manda: sin caracteres de control y con el tope del protocolo. */
export function cleanDeviceName(name: string): string {
  return (typeof name === 'string' ? name : '').replace(CONTROL_CHARS, ' ').trim().slice(0, DEVICE_NAME_INPUT_MAX).trim()
}

/** Error de conexión antes de conectar → tipo de fallo. */
export function connectErrorCode(code: string | undefined): Extract<PairErrorCode, 'unreachable' | 'not-found'> {
  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
    case 'EAI_NONAME':
    case 'EAI_FAIL':
    case 'EAI_NODATA':
      return 'not-found'
    default:
      return 'unreachable'
  }
}

/**
 * Empareja con la máquina de `address` usando el código que muestra. Nunca lanza: los problemas van en el
 * resultado. Antes de llamar, comprueba que se podrá guardar el token (`MachinesStore.canStoreTokens`): el código
 * se gasta al aceptarlo.
 */
export async function pairOverTcp(
  address: string | MachineAddress,
  code: string,
  device: PairDeviceInfo,
  options: PairOverTcpOptions = {}
): Promise<PairOverTcpResult> {
  let target: MachineAddress
  if (typeof address === 'string') {
    const parsed = parseMachineAddress(address)
    if (!parsed.ok) return { ok: false, code: 'invalid-address', message: parsed.error }
    target = parsed.address
  } else {
    target = address
  }
  const normalized = normalizePairCodeInput(code)
  if (!normalized.ok) return { ok: false, code: 'invalid-code', message: normalized.message }
  if (typeof device.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(device.deviceId)) {
    // Error de programación (el `deviceId` sale de `client.json`): no se manda nada.
    return { ok: false, code: 'rejected', message: pairRejectedMessage(target.display, 'identificador de este equipo no válido.') }
  }
  if (options.signal?.aborted) return { ok: false, code: 'cancelled', message: PAIR_CANCELLED_MESSAGE }

  const message: PairMessage = {
    t: 'pair',
    protocol: PROTOCOL,
    minProtocol: MIN_PROTOCOL,
    code: normalized.code,
    deviceId: device.deviceId,
    deviceName: cleanDeviceName(device.deviceName),
    kind: device.kind
  }
  return exchange(target, message, options)
}

async function exchange(
  target: MachineAddress,
  request: PairMessage,
  options: PairOverTcpOptions
): Promise<PairOverTcpResult> {
  const connectTimeoutMs = options.connectTimeoutMs ?? PAIR_CONNECT_TIMEOUT_MS
  // Conectar (por la dirección que sea) tiene su tope; cancelar también corta lo que siga marcando.
  const controller = new AbortController()
  const stop = (): void => controller.abort()
  options.signal?.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, connectTimeoutMs)
  let dialed: DialResult
  try {
    dialed = await (options.dial ?? directDial)({ host: target.host, port: target.port }, controller.signal)
  } catch {
    dialed = { ok: false, aborted: false, blocked: false, tried: [], failures: [] }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', stop)
  }
  if (options.signal?.aborted) {
    if (dialed.ok) dialed.socket.destroy()
    return { ok: false, code: 'cancelled', message: PAIR_CANCELLED_MESSAGE }
  }
  if (!dialed.ok) return connectFailure(dialed, target)
  return talk(dialed.socket, target, request, options)
}

/** No conectó por ninguna dirección: bloqueado por este equipo, nombre que no existe o no se llega. */
function connectFailure(result: Extract<DialResult, { ok: false }>, target: MachineAddress): PairFailure {
  const blocked = dialBlockedMessage(result)
  if (blocked) return { ok: false, code: 'blocked', message: blocked }
  const notFound =
    !result.aborted &&
    result.failures.length > 0 &&
    result.failures.every((f) => connectErrorCode(f.code ?? undefined) === 'not-found')
  if (notFound) return { ok: false, code: 'not-found', message: pairNotFoundMessage(target.host) }
  return { ok: false, code: 'unreachable', message: pairUnreachableMessage(target.display) }
}

/** Ya conectado: manda `pair` y espera `paired` o `fail`. */
function talk(
  socket: Socket,
  target: MachineAddress,
  request: PairMessage,
  options: PairOverTcpOptions
): Promise<PairOverTcpResult> {
  const responseTimeoutMs = options.responseTimeoutMs ?? PAIR_RESPONSE_TIMEOUT_MS
  const where = target.display

  return new Promise<PairOverTcpResult>((resolve) => {
    let settled = false
    const decoder = new FrameDecoder({ maxBytes: PAIR_RESPONSE_MAX_BYTES })

    const finish = (result: PairOverTcpResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      socket.destroy()
      resolve(result)
    }
    const failure = (code: PairErrorCode, message: string): void => finish({ ok: false, code, message })
    const onAbort = (): void => failure('cancelled', PAIR_CANCELLED_MESSAGE)
    const timer = setTimeout(() => failure('timeout', pairTimeoutMessage(where)), responseTimeoutMs)
    options.signal?.addEventListener('abort', onAbort, { once: true })

    socket.on('data', (chunk: Buffer) => {
      try {
        decoder.push(chunk, (raw) => {
          const result = interpret(raw, target)
          if (result) finish(result)
        })
      } catch {
        failure('not-orquesta', pairNotOrquestaMessage(where))
      }
    })
    socket.on('error', () => failure('closed', pairClosedMessage(where)))
    socket.on('close', () => failure('closed', pairClosedMessage(where)))
    if (socket.destroyed) {
      failure('closed', pairClosedMessage(where))
      return
    }
    try {
      socket.write(encodeFrame(request, { maxBytes: CLIENT_FRAME_MAX_BYTES }))
    } catch {
      failure('rejected', pairRejectedMessage(where, 'no se pudo mandar la petición.'))
    }
  })
}

/** Un mensaje del anfitrión → resultado, o null si no es la respuesta (se sigue esperando). */
function interpret(raw: unknown, target: MachineAddress): PairOverTcpResult | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const message = raw as Record<string, unknown>
  const where = target.display
  switch (message['t']) {
    case 'paired': {
      const { token, machineId, deviceId, machineName } = message
      if (
        typeof token !== 'string' ||
        !TOKEN_PATTERN.test(token) ||
        typeof machineId !== 'string' ||
        !MACHINE_ID_PATTERN.test(machineId) ||
        typeof deviceId !== 'string' ||
        !DEVICE_ID_PATTERN.test(deviceId)
      ) {
        return { ok: false, code: 'not-orquesta', message: pairNotOrquestaMessage(where) }
      }
      const result: PairSuccess = { ok: true, token, machineId, deviceId, address: target }
      if (typeof machineName === 'string' && machineName.trim() !== '') result.name = machineName.trim()
      return result
    }
    case 'fail': {
      const reason = typeof message['message'] === 'string' ? message['message'] : ''
      switch (message['code']) {
        case 'pair':
          return { ok: false, code: 'bad-code', message: PAIR_BAD_CODE_MESSAGE }
        case 'rate':
          return { ok: false, code: 'rate', message: PAIR_RATE_MESSAGE }
        case 'incompatible':
          return { ok: false, code: 'incompatible', message: pairIncompatibleMessage(where) }
        default:
          return { ok: false, code: 'rejected', message: pairRejectedMessage(where, reason || 'sin motivo.') }
      }
    }
    default:
      return null
  }
}
