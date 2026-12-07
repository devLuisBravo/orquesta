import { createServer } from 'node:net'
import type { AddressInfo, Server } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOST_INVOKE } from '@shared/ipc'
import type { IpcResult } from '@shared/ipc'
import {
  probeTcp,
  remoteServerUrl,
  SERVER_BAD_TARGET_MESSAGE,
  SERVER_NO_ADDRESS_MESSAGE,
  viewServer
} from './serverView'
import type { ServerViewDeps } from './serverView'

const LOCAL = 'local-id'
const VPS = 'vps-id'
const SERVER = '11111111-2222-4333-8444-555555555555'

function deps(overrides: Partial<ServerViewDeps> = {}, target: IpcResult<unknown> = { ok: true, value: { port: 5173, url: 'http://localhost:5173' } }) {
  const opened: string[] = []
  const invoke = vi.fn(async () => target)
  const d: ServerViewDeps = {
    invoke,
    isLocal: (id) => id === LOCAL,
    address: (id) => (id === VPS ? 'vps.tail1234.ts.net' : null),
    probe: async () => true,
    open: async (url) => {
      opened.push(url)
    },
    ...overrides
  }
  return { d, opened, invoke }
}

describe('remoteServerUrl', () => {
  it('nombre e IPv4 tal cual; IPv6 entre corchetes', () => {
    expect(remoteServerUrl('vps.tail1234.ts.net', 3000)).toBe('http://vps.tail1234.ts.net:3000')
    expect(remoteServerUrl('100.101.102.103', 8080)).toBe('http://100.101.102.103:8080')
    expect(remoteServerUrl('fd7a:115c:a1e0::1', 5173)).toBe('http://[fd7a:115c:a1e0::1]:5173')
  })
})

describe('viewServer', () => {
  it('en esta máquina abre la URL del anfitrión (localhost) sin comprobar nada', async () => {
    const probe = vi.fn(async () => false)
    const { d, opened, invoke } = deps({ probe })
    expect(await viewServer(d, LOCAL, SERVER)).toEqual({ kind: 'opened', url: 'http://localhost:5173' })
    expect(invoke).toHaveBeenCalledWith(LOCAL, HOST_INVOKE.serverOpen, [SERVER])
    expect(opened).toEqual(['http://localhost:5173'])
    expect(probe).not.toHaveBeenCalled()
  })

  it('en esta máquina, una URL que no es de localhost no se abre', async () => {
    const { d, opened } = deps({}, { ok: true, value: { port: 80, url: 'https://ejemplo.com' } })
    await expect(viewServer(d, LOCAL, SERVER)).rejects.toThrow(SERVER_BAD_TARGET_MESSAGE)
    expect(opened).toEqual([])
  })

  it('en otra máquina usa su dirección de Tailscale y abre si responde', async () => {
    const probe = vi.fn(async () => true)
    const { d, opened } = deps({ probe })
    expect(await viewServer(d, VPS, SERVER)).toEqual({ kind: 'opened', url: 'http://vps.tail1234.ts.net:5173' })
    expect(probe).toHaveBeenCalledWith('vps.tail1234.ts.net', 5173)
    expect(opened).toEqual(['http://vps.tail1234.ts.net:5173'])
  })

  it('en otra máquina, si no responde desde aquí, no abre nada y lo dice', async () => {
    const { d, opened } = deps({ probe: async () => false })
    expect(await viewServer(d, VPS, SERVER)).toEqual({
      kind: 'unreachable',
      url: 'http://vps.tail1234.ts.net:5173',
      port: 5173
    })
    expect(opened).toEqual([])
  })

  it('sin dirección conocida, o con un error del anfitrión, lanza', async () => {
    const { d } = deps({ address: () => null })
    await expect(viewServer(d, VPS, SERVER)).rejects.toThrow(SERVER_NO_ADDRESS_MESSAGE)
    const failing = deps({}, { ok: false, error: 'Este servidor aún no tiene puerto.' })
    await expect(viewServer(failing.d, VPS, SERVER)).rejects.toThrow('Este servidor aún no tiene puerto.')
    const bad = deps({}, { ok: true, value: { port: 0, url: 'x' } })
    await expect(viewServer(bad.d, VPS, SERVER)).rejects.toThrow(SERVER_BAD_TARGET_MESSAGE)
  })
})

describe('probeTcp', () => {
  let server: Server | null = null

  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    server = null
  })

  it('true si escucha, false si no', async () => {
    server = createServer((socket) => socket.destroy())
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    expect(await probeTcp('127.0.0.1', port, 1000)).toBe(true)
    await new Promise<void>((resolve) => server?.close(() => resolve()))
    server = null
    expect(await probeTcp('127.0.0.1', port, 1000)).toBe(false)
  })
})
