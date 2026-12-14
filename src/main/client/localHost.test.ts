import { describe, expect, it, vi } from 'vitest'
import { HOST_INVOKE, HOST_LOCAL_INVOKE, HOST_SEND } from '@shared/ipc'
import type { IpcResult } from '@shared/ipc'
import { createLocalHost } from './localHost'

const A1 = '0b6f8f9e-4d1c-4a57-9d1e-3f2a6c5b7e01'
const SRV = '7c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
import type { LocalHostConnection } from './localHost'

function setup(result: IpcResult<unknown> = { ok: true, value: 'hecho' }) {
  const invoke = vi.fn(async () => result)
  const send = vi.fn(() => true)
  const connection = { invoke, send } as unknown as LocalHostConnection
  const getBuffer = vi.fn(async (_kind: 'agent' | 'proc', id: string) => ({ data: `buffer de ${id}`, seq: 9 }))
  const release = vi.fn()
  const host = createLocalHost(connection, { getBuffer, release })
  return { host, invoke, send, getBuffer, release }
}

describe('createLocalHost', () => {
  it('los canales del anfitrión van por la conexión tal cual', async () => {
    const { host, invoke } = setup({ ok: true, value: { spaces: [], activeSpaceId: null } })
    await expect(host.dispatch(HOST_INVOKE.spacesList, [])).resolves.toEqual({
      ok: true,
      value: { spaces: [], activeSpaceId: null }
    })
    expect(invoke).toHaveBeenCalledWith(HOST_INVOKE.spacesList, [])
    await host.dispatch(HOST_LOCAL_INVOKE.spacesAddPath, ['C:\\repos'])
    expect(invoke).toHaveBeenLastCalledWith(HOST_LOCAL_INVOKE.spacesAddPath, ['C:\\repos'])
  })

  it('los errores del anfitrión llegan como IpcResult', async () => {
    const { host } = setup({ ok: false, error: 'Ese space no existe.' })
    await expect(host.dispatch(HOST_INVOKE.spacesRemove, ['x'])).resolves.toEqual({ ok: false, error: 'Ese space no existe.' })
  })

  it('send va por la conexión', () => {
    const { host, send } = setup()
    host.send(HOST_SEND.agentWrite, ['a1', 'hola\r'])
    expect(send).toHaveBeenCalledWith(HOST_SEND.agentWrite, ['a1', 'hola\r'])
  })

  it('agent:release y proc:release sueltan la terminal en este visor, sin llegar al anfitrión', () => {
    const { host, send, release } = setup()
    host.send(HOST_SEND.agentRelease, [A1])
    host.send(HOST_SEND.procRelease, [SRV])
    host.send(HOST_SEND.agentRelease, ['no es un id'])
    expect(release.mock.calls).toEqual([
      ['agent', A1],
      ['proc', SRV]
    ])
    expect(send).not.toHaveBeenCalled()
  })

  it('agent:buffer con desde dónde reengancharse se lo pasa al puente', async () => {
    const { host, getBuffer } = setup()
    await host.dispatch(HOST_INVOKE.agentBuffer, [A1, { afterSeq: 4, epoch: 'e1' }])
    expect(getBuffer).toHaveBeenCalledWith('agent', A1, { afterSeq: 4, epoch: 'e1' })
  })

  it('agent:buffer y proc:buffer se suscriben a la terminal en vez de pedirle el buffer al anfitrión', async () => {
    const { host, invoke, getBuffer } = setup()
    await expect(host.dispatch(HOST_INVOKE.agentBuffer, [A1])).resolves.toEqual({
      ok: true,
      value: { data: `buffer de ${A1}`, seq: 9 }
    })
    await expect(host.dispatch(HOST_INVOKE.procBuffer, [SRV])).resolves.toEqual({
      ok: true,
      value: { data: `buffer de ${SRV}`, seq: 9 }
    })
    expect(getBuffer.mock.calls).toEqual([
      ['agent', A1],
      ['proc', SRV]
    ])
    expect(invoke).not.toHaveBeenCalled()
  })

  it('valida el id del buffer y devuelve los fallos de la suscripción como error', async () => {
    const { host, getBuffer } = setup()
    await expect(host.dispatch(HOST_INVOKE.agentBuffer, [42])).resolves.toMatchObject({ ok: false })
    await expect(host.dispatch(HOST_INVOKE.agentBuffer, [])).resolves.toMatchObject({ ok: false })
    expect(getBuffer).not.toHaveBeenCalled()
    getBuffer.mockRejectedValueOnce(new Error('Sin conexión'))
    await expect(host.dispatch(HOST_INVOKE.agentBuffer, [A1])).resolves.toEqual({ ok: false, error: 'Sin conexión' })
  })

  it('al quitar un agente de la sesión deja de seguir su terminal (solo si fue bien)', async () => {
    const ok = setup({ ok: true, value: undefined })
    await ok.host.dispatch(HOST_INVOKE.agentDismiss, [A1])
    expect(ok.release).toHaveBeenCalledWith('agent', A1)
    const failed = setup({ ok: false, error: 'Cierra el agente antes de quitar su pestaña.' })
    await failed.host.dispatch(HOST_INVOKE.agentDismiss, [A1])
    expect(failed.release).not.toHaveBeenCalled()
  })
})
