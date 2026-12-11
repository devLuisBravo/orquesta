// Canales del visor de las otras máquinas (`machines:*`): solo de nuestra ventana, validados con zod y encaminados a
// `RemoteMachines` (con Electron de mentira).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIENT_INVOKE } from '@shared/ipc'
import type { IpcResult } from '@shared/ipc'

type Handler = (event: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>
const handlers = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>())

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(channel, fn),
    on: () => undefined
  },
  clipboard: {},
  dialog: {},
  nativeTheme: {},
  shell: {}
}))

const { registerMachinesIpc } = await import('./ipc')
const { MACHINES_UNAVAILABLE_MESSAGE } = await import('./client/remoteMachines')

const MACHINE = '22222222-2222-4222-8222-222222222222'
const frame = {}
const window = { isDestroyed: () => false, webContents: { id: 7, mainFrame: frame } }
const fromWindow = { sender: { id: 7 }, senderFrame: frame }

function fakeRemotes() {
  return {
    peers: vi.fn(async () => []),
    pairNew: vi.fn(async (address: string) => ({ machineId: MACHINE, address })),
    repair: vi.fn(async () => ({ machineId: MACHINE })),
    rename: vi.fn(async () => undefined),
    setIcon: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    reconnect: vi.fn(() => undefined),
    remove: vi.fn(async () => {
      throw new Error('Esa máquina ya no está en la lista.')
    }),
    setCollapsed: vi.fn(async () => undefined),
    setHiddenSpaces: vi.fn(async () => undefined)
  }
}

let remotes: ReturnType<typeof fakeRemotes> | null

function call(channel: string, ...args: unknown[]): Promise<IpcResult<unknown>> {
  const handler = handlers.get(channel) as Handler | undefined
  if (!handler) throw new Error(`Sin handler para ${channel}`)
  return handler(fromWindow, ...args)
}

beforeEach(() => {
  handlers.clear()
  remotes = fakeRemotes()
  registerMachinesIpc({ getWindow: () => window as never, remotes: () => remotes as never })
})

describe('canales machines:*', () => {
  it('registra todos los de las otras máquinas', () => {
    const channels = Object.values(CLIENT_INVOKE).filter((c) => c.startsWith('machines:') && c !== CLIENT_INVOKE.machinesList)
    expect([...handlers.keys()].sort()).toEqual(channels.sort())
  })

  it('cada uno va a su acción con sus argumentos', async () => {
    expect(await call(CLIENT_INVOKE.machinesPair, '100.64.0.2:47200', 'abc-123')).toEqual({
      ok: true,
      value: { machineId: MACHINE, address: '100.64.0.2:47200' }
    })
    expect(remotes?.pairNew).toHaveBeenCalledWith('100.64.0.2:47200', 'abc-123')
    await call(CLIENT_INVOKE.machinesRepair, MACHINE, 'ABC123')
    expect(remotes?.repair).toHaveBeenCalledWith(MACHINE, 'ABC123')
    await call(CLIENT_INVOKE.machinesRename, MACHINE, 'Torre')
    expect(remotes?.rename).toHaveBeenCalledWith(MACHINE, 'Torre')
    await call(CLIENT_INVOKE.machinesSetIcon, MACHINE, 'nas')
    await call(CLIENT_INVOKE.machinesSetIcon, MACHINE, null)
    expect(remotes?.setIcon).toHaveBeenNthCalledWith(1, MACHINE, 'nas')
    expect(remotes?.setIcon).toHaveBeenNthCalledWith(2, MACHINE, null)
    await call(CLIENT_INVOKE.machinesDisconnect, MACHINE)
    await call(CLIENT_INVOKE.machinesReconnect, MACHINE)
    expect(remotes?.disconnect).toHaveBeenCalledWith(MACHINE)
    expect(remotes?.reconnect).toHaveBeenCalledWith(MACHINE)
    await call(CLIENT_INVOKE.machinesSetCollapsed, MACHINE, true)
    expect(remotes?.setCollapsed).toHaveBeenCalledWith(MACHINE, true)
    await call(CLIENT_INVOKE.machinesSetHiddenSpaces, MACHINE, ['s1'])
    expect(remotes?.setHiddenSpaces).toHaveBeenCalledWith(MACHINE, ['s1'])
    expect(await call(CLIENT_INVOKE.machinesPeers)).toEqual({ ok: true, value: [] })
  })

  it('el error de la acción llega con su texto', async () => {
    expect(await call(CLIENT_INVOKE.machinesRemove, MACHINE)).toEqual({
      ok: false,
      error: 'Esa máquina ya no está en la lista.'
    })
  })

  it('datos no válidos: no llega nada a las acciones', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const [channel, args] of [
      [CLIENT_INVOKE.machinesRemove, ['../x']],
      [CLIENT_INVOKE.machinesRename, [MACHINE, 'x'.repeat(201)]],
      [CLIENT_INVOKE.machinesSetIcon, [MACHINE, 'robot']],
      [CLIENT_INVOKE.machinesSetIcon, [MACHINE]],
      [CLIENT_INVOKE.machinesSetIcon, ['../x', 'nas']],
      [CLIENT_INVOKE.machinesPair, ['a'.repeat(301), 'ABC123']],
      [CLIENT_INVOKE.machinesPair, [42, 'ABC123']],
      [CLIENT_INVOKE.machinesSetCollapsed, [MACHINE, 'sí']],
      [CLIENT_INVOKE.machinesSetHiddenSpaces, [MACHINE, ['']]],
      [CLIENT_INVOKE.machinesDisconnect, [MACHINE, 'de más']]
    ] as const) {
      const result = await call(channel, ...args)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/^Datos no válidos/)
    }
    expect(remotes?.remove).not.toHaveBeenCalled()
    expect(remotes?.rename).not.toHaveBeenCalled()
    expect(remotes?.setIcon).not.toHaveBeenCalled()
    expect(remotes?.pairNew).not.toHaveBeenCalled()
    expect(remotes?.setCollapsed).not.toHaveBeenCalled()
    expect(remotes?.setHiddenSpaces).not.toHaveBeenCalled()
    expect(remotes?.disconnect).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
  })

  it('de otra ventana o marco: rechazado', async () => {
    const handler = handlers.get(CLIENT_INVOKE.machinesRemove) as Handler
    expect(await handler({ sender: { id: 8 }, senderFrame: frame }, MACHINE)).toEqual({ ok: false, error: 'Origen no permitido' })
    expect(await handler({ sender: { id: 7 }, senderFrame: {} }, MACHINE)).toEqual({ ok: false, error: 'Origen no permitido' })
    expect(remotes?.remove).not.toHaveBeenCalled()
  })

  it('sin machines.json legible: lo dice', async () => {
    remotes = null
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await call(CLIENT_INVOKE.machinesPeers)).toEqual({ ok: false, error: MACHINES_UNAVAILABLE_MESSAGE })
  })
})
