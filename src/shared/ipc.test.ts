import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  CLIENT_EVENT,
  CLIENT_INVOKE,
  EVENT,
  HOST_EVENT,
  HOST_INVOKE,
  HOST_LOCAL_INVOKE,
  HOST_SEND,
  INVOKE,
  MACHINE_IPC,
  SEND,
  type ClientEventChannel,
  type ClientEventContract,
  type ClientInvokeChannel,
  type ClientInvokeContract,
  type EventChannel,
  type EventContract,
  type HostEventChannel,
  type HostEventContract,
  type HostInvokeChannel,
  type HostInvokeContract,
  type HostSendChannel,
  type HostSendContract,
  type InvokeChannel,
  type InvokeContract,
  type SendChannel,
  type SendContract
} from './ipc'
import {
  clientInvokeArgSchemas,
  hostDispatchArgSchemas,
  hostInvokeArgSchemas,
  hostLocalInvokeArgSchemas,
  hostSendArgSchemas,
  invokeArgSchemas,
  sendArgSchemas
} from './schemas'
import { DEFAULT_CLIENT_PREFS, DEFAULT_HOST_SETTINGS } from './types'

/** Comprueba que `host` y `client` no comparten nada y que juntos son exactamente `union`. */
function expectExactPartition(host: Record<string, string>, client: Record<string, string>, union: Record<string, string>): void {
  const hostKeys = Object.keys(host)
  const clientKeys = Object.keys(client)
  const hostChannels = Object.values(host)
  const clientChannels = Object.values(client)

  // Ningún canal (ni su nombre en el contrato) está en los dos lados.
  expect(hostKeys.filter((k) => clientKeys.includes(k))).toEqual([])
  expect(hostChannels.filter((c) => clientChannels.includes(c))).toEqual([])
  // Ningún canal se repite dentro de un lado.
  expect(new Set(hostChannels).size).toBe(hostChannels.length)
  expect(new Set(clientChannels).size).toBe(clientChannels.length)
  // La unión es exactamente el contrato: mismas claves y mismos canales.
  expect(Object.entries(union).sort()).toEqual([...Object.entries(host), ...Object.entries(client)].sort())
}

describe('contrato partido entre anfitrión y visor', () => {
  it('invoke: cada canal en un solo lado y la unión es INVOKE', () => {
    expectExactPartition(HOST_INVOKE, CLIENT_INVOKE, INVOKE)
  })

  it('send: hoy todos son del anfitrión', () => {
    expectExactPartition(HOST_SEND, {}, SEND)
  })

  it('eventos: cada canal en un solo lado y la unión es EVENT', () => {
    expectExactPartition(HOST_EVENT, CLIENT_EVENT, EVENT)
  })

  it('invoke y send no comparten canal (los dos llegan a ipcMain)', () => {
    const invoke = Object.values(INVOKE) as string[]
    expect(Object.values(SEND).filter((c) => invoke.includes(c))).toEqual([])
  })

  it('cada lado valida exactamente sus canales', () => {
    expect(Object.keys(hostInvokeArgSchemas).sort()).toEqual(Object.values(HOST_INVOKE).sort())
    expect(Object.keys(clientInvokeArgSchemas).sort()).toEqual(Object.values(CLIENT_INVOKE).sort())
    expect(Object.keys(invokeArgSchemas).sort()).toEqual(Object.values(INVOKE).sort())
    expect(Object.keys(sendArgSchemas).sort()).toEqual(Object.values(HOST_SEND).sort())
    expect(Object.keys(hostSendArgSchemas).sort()).toEqual(Object.values(HOST_SEND).sort())
    expect(Object.keys(hostLocalInvokeArgSchemas).sort()).toEqual(Object.values(HOST_LOCAL_INVOKE).sort())
    expect(Object.keys(hostDispatchArgSchemas).sort()).toEqual(
      [...Object.values(HOST_INVOKE), ...Object.values(HOST_LOCAL_INVOKE)].sort()
    )
  })

  it('los canales de ámbito `local` no llegan al renderer ni chocan con ningún otro', () => {
    const local = Object.values(HOST_LOCAL_INVOKE) as string[]
    const others = [...Object.values(INVOKE), ...Object.values(SEND), ...Object.values(EVENT)] as string[]
    expect(local.filter((c) => others.includes(c))).toEqual([])
    expect(Object.keys(HOST_LOCAL_INVOKE).filter((k) => k in INVOKE || k in SEND)).toEqual([])
    expect(new Set(local).size).toBe(local.length)
  })

  it('los canales envueltos con machineId no chocan con ningún canal del contrato', () => {
    const wrapped = Object.values(MACHINE_IPC) as string[]
    const all = [
      ...Object.values(INVOKE),
      ...Object.values(SEND),
      ...Object.values(EVENT),
      ...Object.values(HOST_LOCAL_INVOKE)
    ] as string[]
    expect(wrapped.filter((c) => all.includes(c))).toEqual([])
    expect(new Set(wrapped).size).toBe(wrapped.length)
  })

  it('los contratos de tipos cubren exactamente los canales de su lado', () => {
    expectTypeOf<keyof HostInvokeContract>().toEqualTypeOf<HostInvokeChannel>()
    expectTypeOf<keyof ClientInvokeContract>().toEqualTypeOf<ClientInvokeChannel>()
    expectTypeOf<keyof InvokeContract>().toEqualTypeOf<InvokeChannel>()
    expectTypeOf<Extract<HostInvokeChannel, ClientInvokeChannel>>().toEqualTypeOf<never>()

    expectTypeOf<keyof HostSendContract>().toEqualTypeOf<HostSendChannel>()
    expectTypeOf<keyof SendContract>().toEqualTypeOf<SendChannel>()

    expectTypeOf<keyof HostEventContract>().toEqualTypeOf<HostEventChannel>()
    expectTypeOf<keyof ClientEventContract>().toEqualTypeOf<ClientEventChannel>()
    expectTypeOf<keyof EventContract>().toEqualTypeOf<EventChannel>()
    expectTypeOf<Extract<HostEventChannel, ClientEventChannel>>().toEqualTypeOf<never>()
  })
})

describe('ajustes partidos entre visor y anfitrión', () => {
  const clientSet = clientInvokeArgSchemas[CLIENT_INVOKE.clientPrefsSet]
  const hostSet = hostInvokeArgSchemas[HOST_INVOKE.hostSettingsSet]

  it('cada canal acepta sus claves', () => {
    expect(clientSet.safeParse([{ volume: 0.3, theme: 'light' }]).success).toBe(true)
    expect(clientSet.safeParse([DEFAULT_CLIENT_PREFS]).success).toBe(true)
    expect(hostSet.safeParse([{ voiceLanguage: null }]).success).toBe(true)
    expect(hostSet.safeParse([DEFAULT_HOST_SETTINGS]).success).toBe(true)
  })

  it('ninguno acepta claves del otro lado', () => {
    expect(clientSet.safeParse([{ voiceLanguage: 'english' }]).success).toBe(false)
    expect(clientSet.safeParse([{ agentDefaults: DEFAULT_HOST_SETTINGS.agentDefaults }]).success).toBe(false)
    expect(hostSet.safeParse([{ theme: 'light' }]).success).toBe(false)
    expect(hostSet.safeParse([{ soundEnabled: false }]).success).toBe(false)
  })
})
