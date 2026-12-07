import { mkdtempSync, promises as fs, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkHostLock,
  endpointAnswers,
  ensureHostIdentity,
  ensureLocalToken,
  HOST_CONFIG_FILE,
  HOST_LOCK_FILE,
  LOCAL_TOKEN_FILE,
  markHostLockStopping,
  pidAlive,
  readHostLock,
  readLocalToken,
  removeHostLock,
  writeHostLock
} from './hostLock'
import type { HostLock } from './hostLock'
import { listenExclusive, localEndpoint } from './localEndpoint'

let base: string

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-lock-')))
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** Un pid que no existe: muy alto (Windows y Linux reparten pids pequeños). */
const DEAD_PID = 2_000_000_000

function lock(overrides: Partial<HostLock> = {}): HostLock {
  return {
    pid: process.pid,
    version: '9.9.9',
    protocol: 1,
    machineId: '0b0c3f8a-2222-4333-8444-555555555555',
    endpoint: localEndpoint(base),
    tcp: null,
    startedAt: '2026-12-07T10:00:00.000Z',
    ...overrides
  }
}

describe('host.lock', () => {
  it('se escribe, se lee y solo lo borra su pid', async () => {
    expect(await readHostLock(base)).toBeNull()
    await writeHostLock(base, lock())
    expect(await readHostLock(base)).toEqual(lock())
    await removeHostLock(base, process.pid + 1)
    expect(await readHostLock(base)).not.toBeNull()
    await removeHostLock(base, process.pid)
    expect(await readHostLock(base)).toBeNull()
    // Borrar sin lock no falla.
    await removeHostLock(base)
  })

  it('un lock roto no cuenta', async () => {
    writeFileSync(join(base, HOST_LOCK_FILE), '{"pid": "no"}')
    expect(await readHostLock(base)).toBeNull()
    expect(await checkHostLock(base)).toEqual({ state: 'none' })
  })

  it('lock viejo: pid que no existe', async () => {
    expect(pidAlive(DEAD_PID)).toBe(false)
    expect(pidAlive(process.pid)).toBe(true)
    await writeHostLock(base, lock({ pid: DEAD_PID }))
    expect(await checkHostLock(base)).toEqual({ state: 'stale', lock: lock({ pid: DEAD_PID }), reason: 'pid' })
  })

  it('lock viejo: el pid existe (reutilizado) pero el endpoint no contesta; vivo si contesta', async () => {
    await writeHostLock(base, lock())
    expect(await checkHostLock(base)).toMatchObject({ state: 'stale', reason: 'endpoint' })
    if (process.platform !== 'win32') return
    const server = createServer((socket) => socket.destroy())
    await listenExclusive(server, lock().endpoint)
    try {
      expect(await endpointAnswers(lock().endpoint)).toBe(true)
      expect(await checkHostLock(base)).toEqual({ state: 'live', lock: lock() })
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('`buildId` va y vuelve; un lock sin él (anterior al campo) sigue valiendo', async () => {
    await writeHostLock(base, lock({ buildId: '20261207T100000Z-0a1b2c3d' }))
    expect(await readHostLock(base)).toEqual(lock({ buildId: '20261207T100000Z-0a1b2c3d' }))
    // `lock()` no lleva `buildId` ni `stopping`.
    writeFileSync(join(base, HOST_LOCK_FILE), JSON.stringify(lock()))
    expect(await readHostLock(base)).toEqual(lock())
  })

  it('marcar «parando»: solo su pid; con el pid vivo es `stopping` sin mirar el endpoint; muerto, viejo', async () => {
    const endpointAnswers = vi.fn(async () => true)
    expect(await markHostLockStopping(base)).toBe(false) // sin lock
    await writeHostLock(base, lock())
    expect(await markHostLockStopping(base, process.pid + 1)).toBe(false)
    expect(await readHostLock(base)).toEqual(lock())

    expect(await markHostLockStopping(base)).toBe(true)
    expect(await readHostLock(base)).toEqual(lock({ stopping: true }))
    expect(await markHostLockStopping(base)).toBe(true) // idempotente
    expect(await checkHostLock(base, { pidAlive: () => true, endpointAnswers })).toEqual({
      state: 'stopping',
      lock: lock({ stopping: true })
    })
    expect(endpointAnswers).not.toHaveBeenCalled()
    expect(await checkHostLock(base, { pidAlive: () => false, endpointAnswers })).toMatchObject({
      state: 'stale',
      reason: 'pid'
    })
    // Sin la marca, el pid vivo con el endpoint mudo es un lock viejo (pid reutilizado): no hay que esperar.
    await writeHostLock(base, lock())
    expect(await checkHostLock(base, { pidAlive: () => true, endpointAnswers: async () => false })).toMatchObject({
      state: 'stale',
      reason: 'endpoint'
    })
  })
})

describe('local-client.token', () => {
  it('se crea si falta (64 hex), se reutiliza y se rehace si está roto', async () => {
    expect(await readLocalToken(base)).toBeNull()
    const token = await ensureLocalToken(base)
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(readFileSync(join(base, LOCAL_TOKEN_FILE), 'utf8')).toBe(token)
    expect(await ensureLocalToken(base)).toBe(token)
    expect(await readLocalToken(base)).toBe(token)

    writeFileSync(join(base, LOCAL_TOKEN_FILE), 'roto')
    const again = await ensureLocalToken(base)
    expect(again).toMatch(/^[0-9a-f]{64}$/)
    expect(again).not.toBe(token)
  })

  it('dos anfitriones a la vez acaban con el mismo token', async () => {
    const [a, b] = await Promise.all([ensureLocalToken(base), ensureLocalToken(base)])
    expect(a).toBe(b)
    expect(await readLocalToken(base)).toBe(a)
    // Sin temporales olvidados.
    expect((await fs.readdir(base)).sort()).toEqual([LOCAL_TOKEN_FILE])
  })

  it('crea la carpeta de datos si no existe', async () => {
    const dir = join(base, 'nueva', 'userdata')
    expect(await ensureLocalToken(dir)).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('host.json', () => {
  it('se crea con machineId, el nombre del sistema y la escucha apagada; después se reutiliza', async () => {
    const identity = await ensureHostIdentity(base, 'torre')
    expect(identity.machineId).toMatch(/^[0-9a-f-]{36}$/)
    expect(identity.name).toBe('torre')
    expect(JSON.parse(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8'))).toEqual({
      machineId: identity.machineId,
      name: 'torre',
      listen: { enabled: false }
    })
    expect(await ensureHostIdentity(base, 'otro-nombre')).toEqual(identity)
  })

  it('completa lo que falta y conserva el resto de claves', async () => {
    writeFileSync(join(base, HOST_CONFIG_FILE), JSON.stringify({ name: 'Portátil', listen: { enabled: true, port: 47100 }, futuro: 1 }))
    const identity = await ensureHostIdentity(base, 'torre')
    expect(identity.name).toBe('Portátil')
    expect(JSON.parse(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8'))).toEqual({
      name: 'Portátil',
      listen: { enabled: true, port: 47100 },
      futuro: 1,
      machineId: identity.machineId
    })
  })

  it('un host.json roto se rehace; dos a la vez comparten machineId', async () => {
    writeFileSync(join(base, HOST_CONFIG_FILE), '{roto')
    const warned = vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined)
    const fixed = await ensureHostIdentity(base, 'torre')
    expect(warned).toHaveBeenCalledOnce()
    warned.mockRestore()
    expect(fixed.name).toBe('torre')
    const other = join(base, 'otra')
    const [a, b] = await Promise.all([ensureHostIdentity(other, 'x'), ensureHostIdentity(other, 'x')])
    expect(a).toEqual(b)
  })
})
