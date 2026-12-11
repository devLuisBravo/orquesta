// Solo para tests: otra máquina de verdad por TCP en 127.0.0.1 (el servidor del protocolo con su red: códigos,
// dispositivos y registro de seguridad de `host/network.ts`), con Tailscale en memoria y un anfitrión de mentira
// detrás (cada `inv` responde `{ ok: true, value: canal }`). Y un cifrador de tokens de mentira.

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { expect, vi } from 'vitest'
import type { HostEventChannel, IpcResult } from '@shared/ipc'
import type { StreamKind } from '@shared/protocol'
import type { BufferDelta, MachineIconId, TailscaleResult } from '@shared/types'
import type { HostEmit } from '../host/createHost'
import type { HostDispatch, HostSendDispatch } from '../host/dispatch'
import type { HostIdentity } from '../host/hostLock'
import { HostServer } from '../host/hostServer'
import type { HostServerTarget } from '../host/hostServer'
import { HostNetwork } from '../host/network'
import type { TailscaleClient, TailscaleWhois } from '../host/tailscale'
import type { TokenCipher } from './machinesStore'

/** Tailscale en memoria: en marcha con 127.0.0.1 como IP (para escuchar de verdad en loopback). */
export class FakeTailscale implements TailscaleClient {
  result: TailscaleResult = {
    kind: 'running',
    status: {
      backendState: 'Running',
      self: { hostName: 'torre', dnsName: 'torre.prueba.ts.net', tailscaleIPs: ['127.0.0.1'], os: 'windows', online: true },
      peers: [],
      magicDnsSuffix: 'prueba.ts.net',
      tailnetName: 'prueba'
    }
  }

  findCli(): string {
    return 'tailscale-de-prueba'
  }

  async status(): Promise<TailscaleResult> {
    return structuredClone(this.result)
  }

  async whois(): Promise<TailscaleWhois | null> {
    return null
  }

  async login(): Promise<{ kind: 'started' }> {
    return { kind: 'started' }
  }
}

export interface RemoteHostOptions {
  /** Carpeta de datos (dispositivos emparejados, registro de seguridad). */
  userData: string
  /** 0 = uno libre. */
  port?: number
  /** Omitido, uno nuevo. */
  machineId?: string
  name?: string
  /** Icono que eligió su dueño (`icon` de su `host.json`); omitido, ninguno. */
  icon?: MachineIconId
}

export interface RemoteHost {
  machineId: string
  /** La que dice en cada `welcome` (se puede cambiar: los saludos siguientes ya lo dicen). */
  identity: HostIdentity
  port: number
  network: HostNetwork
  server: HostServer
  /** Canales que han llegado (`inv`). */
  calls: string[]
  /** Terminales pedidas (`sub`). */
  streams: string[]
  /** Cuántas veces ha subido el número de visores con saludo aceptado. */
  welcomes: number
  /** Un código nuevo, tal como lo enseña la otra máquina (`ABC-123`). */
  createCode(): string
  /** Manda un evento del anfitrión a sus visores (según su ámbito, como el de verdad). */
  emit(channel: HostEventChannel, payload: unknown): void
  /** Para (cierra la escucha, las conexiones y guarda): el puerto queda libre. */
  stop(): Promise<void>
}

/** Otra máquina escuchando por TCP en 127.0.0.1. Hay que llamar a `stop`. */
export async function startRemoteHost(options: RemoteHostOptions): Promise<RemoteHost> {
  mkdirSync(options.userData, { recursive: true })
  const listeners = new Set<HostEmit>()
  let viewers = 0
  const machineId = options.machineId ?? randomUUID()
  const remote: RemoteHost = {
    machineId,
    identity: { machineId, name: options.name ?? 'torre', ...(options.icon ? { icon: options.icon } : {}) },
    port: 0,
    network: null as unknown as HostNetwork,
    server: null as unknown as HostServer,
    calls: [],
    streams: [],
    welcomes: 0,
    createCode: () => remote.network.createPairCode().display,
    emit: (channel, payload) => {
      for (const listener of [...listeners]) listener(channel, payload as never)
    },
    stop: async () => {
      await remote.network.close()
      await remote.server.close()
    }
  }
  const target: HostServerTarget = {
    dispatch: (async (channel: string): Promise<IpcResult<unknown>> => {
      remote.calls.push(channel)
      return { ok: true, value: channel }
    }) as HostDispatch,
    send: (() => undefined) as HostSendDispatch,
    onEmit: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    streamBuffer: (kind: StreamKind, id: string): BufferDelta => {
      remote.streams.push(`${kind}:${id}`)
      return { data: '', seq: 0, epoch: 'e', reset: true }
    }
  }
  remote.server = new HostServer({
    host: target,
    identity: remote.identity,
    authenticate: () => null,
    describe: async () => ({ platform: 'win32', hostVersion: '9.9.9', claudeVersion: null }),
    timings: { helloTimeoutMs: 2000, closeGraceMs: 200 },
    onViewerCountChange: (count) => {
      if (count > viewers) remote.welcomes++
      viewers = count
    }
  })
  remote.network = await HostNetwork.open({
    userDataDir: options.userData,
    emit: () => undefined,
    server: remote.server,
    setLockTcp: async () => undefined,
    tailscale: new FakeTailscale()
  })
  // Tras parar otro en el mismo puerto, puede tardar un poco en quedar libre.
  await vi.waitFor(
    async () => {
      const info = await remote.network.setListen({ enabled: true, port: options.port ?? 0 })
      if (info.state.kind !== 'listening') throw new Error(`No escucha: ${JSON.stringify(info.state)}`)
      remote.port = info.state.port
    },
    { timeout: 5000, interval: 100 }
  )
  expect(remote.port).toBeGreaterThan(0)
  return remote
}

/** Cifrador de mentira: «cifra» invirtiendo y en base64 con un prefijo (lo justo para no dejar el token tal cual). */
export class FakeCipher implements TokenCipher {
  available = true
  /** Si es true, descifrar falla (otro usuario u otra máquina). */
  broken = false

  isAvailable(): boolean {
    return this.available
  }

  encrypt(plainText: string): Buffer {
    return Buffer.from(`fake:${[...plainText].reverse().join('')}`, 'utf8')
  }

  decrypt(encrypted: Buffer): string {
    if (this.broken) throw new Error('No se puede descifrar')
    const text = encrypted.toString('utf8')
    if (!text.startsWith('fake:')) throw new Error('No es de este cifrador')
    return [...text.slice(5)].reverse().join('')
  }
}
