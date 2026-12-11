import { mkdtempSync, promises as fs, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MACHINE_ICON_INVALID_MESSAGE } from '@shared/machineIcons'
import {
  checkHostLock,
  endpointAnswers,
  ensureHostIdentity,
  ensureLocalToken,
  HOST_CONFIG_FILE,
  HOST_LOCK_FILE,
  LOCAL_TOKEN_FILE,
  markHostLockStopping,
  parseAutostart,
  parseListenConfig,
  pidAlive,
  readAutostart,
  readHostLock,
  readListenConfig,
  readLocalToken,
  removeHostLock,
  updateAutostart,
  updateListenConfig,
  updateMachineIcon,
  updateMachineName,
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

describe('host.json: escucha por Tailscale', () => {
  const hostJson = (): unknown => JSON.parse(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8'))

  it('apagada y en el 47100 por defecto; solo `enabled: true` la activa y un puerto raro vale lo de siempre', () => {
    expect(parseListenConfig(undefined)).toEqual({ enabled: false, port: 47100 })
    expect(parseListenConfig({ enabled: 'true', port: 47101 })).toEqual({ enabled: false, port: 47101 })
    expect(parseListenConfig({ enabled: true, port: 0 })).toEqual({ enabled: true, port: 0 })
    for (const port of [-1, 65536, 1.5, '47100', null]) {
      expect(parseListenConfig({ enabled: true, port })).toEqual({ enabled: true, port: 47100 })
    }
  })

  it('sin host.json o sin `listen`: la de por defecto', async () => {
    expect(await readListenConfig(base)).toEqual({ enabled: false, port: 47100 })
    await ensureHostIdentity(base, 'torre')
    expect(await readListenConfig(base)).toEqual({ enabled: false, port: 47100 })
  })

  it('cambiar la escucha solo toca lo pedido y conserva las claves que no conoce (fuera y dentro de `listen`)', async () => {
    writeFileSync(
      join(base, HOST_CONFIG_FILE),
      JSON.stringify({ machineId: 'm-1', name: 'torre', listen: { enabled: false, futuro: 'x' }, otra: [1] })
    )
    expect(await updateListenConfig(base, { enabled: true })).toEqual({ enabled: true, port: 47100 })
    expect(hostJson()).toEqual({ machineId: 'm-1', name: 'torre', listen: { enabled: true, futuro: 'x' }, otra: [1] })
    expect(await updateListenConfig(base, { port: 0 })).toEqual({ enabled: true, port: 0 })
    expect(await updateListenConfig(base, {})).toEqual({ enabled: true, port: 0 })
    expect(hostJson()).toEqual({ machineId: 'm-1', name: 'torre', listen: { enabled: true, futuro: 'x', port: 0 }, otra: [1] })
    expect(await readListenConfig(base)).toEqual({ enabled: true, port: 0 })
  })

  it('un puerto fuera de rango no se guarda; un host.json roto no se pisa (perdería la identidad)', async () => {
    await ensureHostIdentity(base, 'torre')
    await expect(updateListenConfig(base, { port: 70000 })).rejects.toThrow('Puerto no válido.')
    writeFileSync(join(base, HOST_CONFIG_FILE), '{roto')
    await expect(updateListenConfig(base, { enabled: true })).rejects.toThrow(/no se entiende/)
    expect(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8')).toBe('{roto')
    expect(await readListenConfig(base)).toEqual({ enabled: false, port: 47100 })
  })
})

describe('host.json: arranque con el sistema', () => {
  const hostJson = (): unknown => JSON.parse(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8'))

  it('solo un booleano decide; lo demás (o nada) es sin decidir', () => {
    expect(parseAutostart(undefined)).toEqual({ enabled: null })
    expect(parseAutostart({})).toEqual({ enabled: null })
    expect(parseAutostart({ enabled: 'true' })).toEqual({ enabled: null })
    expect(parseAutostart({ enabled: true })).toEqual({ enabled: true })
    expect(parseAutostart({ enabled: false })).toEqual({ enabled: false })
  })

  it('sin host.json o sin `autostart`: sin decidir', async () => {
    expect(await readAutostart(base)).toEqual({ enabled: null })
    await ensureHostIdentity(base, 'torre')
    expect(await readAutostart(base)).toEqual({ enabled: null })
  })

  it('guardarlo conserva el resto de host.json y lo desconocido de `autostart`', async () => {
    writeFileSync(
      join(base, HOST_CONFIG_FILE),
      JSON.stringify({ machineId: 'm-1', listen: { enabled: true, port: 0 }, autostart: { futuro: 1 }, otra: [1] })
    )
    expect(await updateAutostart(base, true)).toEqual({ enabled: true })
    expect(hostJson()).toEqual({
      machineId: 'm-1',
      listen: { enabled: true, port: 0 },
      autostart: { futuro: 1, enabled: true },
      otra: [1]
    })
    expect(await updateAutostart(base, false)).toEqual({ enabled: false })
    expect(await readAutostart(base)).toEqual({ enabled: false })
  })

  it('a la vez que la escucha: ninguno pisa al otro', async () => {
    await ensureHostIdentity(base, 'torre')
    await Promise.all([updateListenConfig(base, { enabled: true }), updateAutostart(base, true)])
    expect(await readListenConfig(base)).toEqual({ enabled: true, port: 47100 })
    expect(await readAutostart(base)).toEqual({ enabled: true })
  })

  it('un host.json roto no se pisa', async () => {
    writeFileSync(join(base, HOST_CONFIG_FILE), '{roto')
    await expect(updateAutostart(base, true)).rejects.toThrow(/no se entiende/)
    expect(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8')).toBe('{roto')
  })
})

describe('host.json: nombre de la máquina', () => {
  const hostJson = (): unknown => JSON.parse(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8'))
  const ID = '5f8a2c1e-9b7d-4e3f-a1c2-0d9e8f7a6b5c'

  it('cambiarlo conserva el resto de host.json (también lo desconocido) y lo deja sin espacios a los lados', async () => {
    writeFileSync(
      join(base, HOST_CONFIG_FILE),
      JSON.stringify({ machineId: ID, name: 'torre', listen: { enabled: true, port: 0 }, otra: [1] })
    )
    expect(await updateMachineName(base, ID, '  Torre del salón  ')).toEqual({ machineId: ID, name: 'Torre del salón' })
    expect(hostJson()).toEqual({ machineId: ID, name: 'Torre del salón', listen: { enabled: true, port: 0 }, otra: [1] })
    // El arranque lo vuelve a leer tal cual.
    expect(await ensureHostIdentity(base, 'otro')).toEqual({ machineId: ID, name: 'Torre del salón' })
  })

  it('vacío, demasiado largo o con saltos de línea no se guarda', async () => {
    await ensureHostIdentity(base, 'torre')
    const before = readFileSync(join(base, HOST_CONFIG_FILE), 'utf8')
    await expect(updateMachineName(base, ID, '   ')).rejects.toThrow('Escribe un nombre para este equipo.')
    await expect(updateMachineName(base, ID, 'x'.repeat(201))).rejects.toThrow('El nombre es demasiado largo.')
    await expect(updateMachineName(base, ID, 'a\nb')).rejects.toThrow(/saltos de línea/)
    expect(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8')).toBe(before)
  })

  it('sin `machineId` en host.json (lo borró alguien), se escribe el de esta máquina: no se pierde la identidad', async () => {
    writeFileSync(join(base, HOST_CONFIG_FILE), JSON.stringify({ listen: { enabled: false } }))
    expect(await updateMachineName(base, ID, 'Torre')).toEqual({ machineId: ID, name: 'Torre' })
    expect(hostJson()).toEqual({ listen: { enabled: false }, machineId: ID, name: 'Torre' })
  })

  it('a la vez que la escucha y el arranque (la misma cola): ninguno pisa a los otros', async () => {
    const { machineId } = await ensureHostIdentity(base, 'torre')
    await Promise.all([
      updateListenConfig(base, { enabled: true }),
      updateMachineName(base, machineId, 'Torre'),
      updateAutostart(base, true)
    ])
    expect(await readListenConfig(base)).toEqual({ enabled: true, port: 47100 })
    expect(await readAutostart(base)).toEqual({ enabled: true })
    expect(await ensureHostIdentity(base, 'otro')).toEqual({ machineId, name: 'Torre' })
  })

  it('un host.json roto no se pisa', async () => {
    writeFileSync(join(base, HOST_CONFIG_FILE), '{roto')
    await expect(updateMachineName(base, ID, 'Torre')).rejects.toThrow(/no se entiende/)
    expect(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8')).toBe('{roto')
  })
})

describe('host.json: icono de la máquina', () => {
  const hostJson = (): unknown => JSON.parse(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8'))
  const ID = '5f8a2c1e-9b7d-4e3f-a1c2-0d9e8f7a6b5c'

  it('sin la clave, ninguno (va el de su tipo): no se escribe al crear host.json', async () => {
    const identity = await ensureHostIdentity(base, 'torre')
    expect(identity).not.toHaveProperty('icon')
    expect(hostJson()).not.toHaveProperty('icon')
  })

  it('elegirlo conserva el resto de host.json (también lo desconocido) y el arranque lo vuelve a leer', async () => {
    writeFileSync(
      join(base, HOST_CONFIG_FILE),
      JSON.stringify({ machineId: ID, name: 'Torre', listen: { enabled: true, port: 0 }, otra: [1] })
    )
    expect(await updateMachineIcon(base, ID, 'nas')).toEqual({ machineId: ID, icon: 'nas' })
    expect(hostJson()).toEqual({ machineId: ID, name: 'Torre', listen: { enabled: true, port: 0 }, otra: [1], icon: 'nas' })
    expect(await ensureHostIdentity(base, 'otro')).toEqual({ machineId: ID, name: 'Torre', icon: 'nas' })
    // Otro encima: en su sitio.
    expect(await updateMachineIcon(base, ID, 'tower')).toEqual({ machineId: ID, icon: 'tower' })
    expect(Object.keys(hostJson() as object)).toEqual(['machineId', 'name', 'listen', 'otra', 'icon'])
  })

  it('restablecer (null) quita la clave y deja lo demás', async () => {
    writeFileSync(join(base, HOST_CONFIG_FILE), JSON.stringify({ machineId: ID, name: 'Torre', icon: 'nas', otra: true }))
    expect(await updateMachineIcon(base, ID, null)).toEqual({ machineId: ID, icon: null })
    expect(hostJson()).toEqual({ machineId: ID, name: 'Torre', otra: true })
    expect(await ensureHostIdentity(base, 'otro')).toEqual({ machineId: ID, name: 'Torre' })
    // Sin icono que quitar, tampoco rompe nada.
    expect(await updateMachineIcon(base, ID, null)).toEqual({ machineId: ID, icon: null })
  })

  it('un valor raro al leer se ignora sin romper y sin borrarlo (puede ser de una versión más nueva)', async () => {
    for (const raro of ['robot', 42, null, { id: 'nas' }, ['nas'], 'NAS']) {
      writeFileSync(join(base, HOST_CONFIG_FILE), JSON.stringify({ machineId: ID, name: 'Torre', icon: raro }))
      expect(await ensureHostIdentity(base, 'otro')).toEqual({ machineId: ID, name: 'Torre' })
      expect(hostJson()).toEqual({ machineId: ID, name: 'Torre', icon: raro })
    }
    // Cambiar otra cosa (nombre, escucha) tampoco lo toca.
    writeFileSync(join(base, HOST_CONFIG_FILE), JSON.stringify({ machineId: ID, name: 'Torre', icon: 'robot' }))
    await updateMachineName(base, ID, 'Torre 2')
    await updateListenConfig(base, { enabled: true })
    expect(hostJson()).toMatchObject({ name: 'Torre 2', icon: 'robot', listen: { enabled: true } })
    // Al completar lo que falta (sin nombre), se conserva igual.
    writeFileSync(join(base, HOST_CONFIG_FILE), JSON.stringify({ machineId: ID, icon: 'robot' }))
    expect(await ensureHostIdentity(base, 'torre')).toEqual({ machineId: ID, name: 'torre' })
    expect(hostJson()).toMatchObject({ machineId: ID, name: 'torre', icon: 'robot' })
    // Elegir uno lo sustituye.
    await updateMachineIcon(base, ID, 'cloud')
    expect(hostJson()).toMatchObject({ icon: 'cloud' })
  })

  it('un icono que no es del catálogo no se guarda', async () => {
    await ensureHostIdentity(base, 'torre')
    const before = readFileSync(join(base, HOST_CONFIG_FILE), 'utf8')
    for (const raro of ['robot', '', 'Laptop', 7, {}]) {
      await expect(updateMachineIcon(base, ID, raro as never)).rejects.toThrow(MACHINE_ICON_INVALID_MESSAGE)
    }
    expect(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8')).toBe(before)
  })

  it('sin `machineId` en host.json, se escribe el de esta máquina; sin host.json, se crea', async () => {
    writeFileSync(join(base, HOST_CONFIG_FILE), JSON.stringify({ name: 'Torre' }))
    expect(await updateMachineIcon(base, ID, 'board')).toEqual({ machineId: ID, icon: 'board' })
    expect(hostJson()).toEqual({ name: 'Torre', machineId: ID, icon: 'board' })
    const other = join(base, 'nueva')
    expect(await updateMachineIcon(other, ID, 'linux')).toEqual({ machineId: ID, icon: 'linux' })
    expect(JSON.parse(readFileSync(join(other, HOST_CONFIG_FILE), 'utf8'))).toEqual({ machineId: ID, icon: 'linux' })
  })

  it('a la vez que el nombre, la escucha y el arranque (la misma cola): ninguno pisa a los otros', async () => {
    const { machineId } = await ensureHostIdentity(base, 'torre')
    await Promise.all([
      updateMachineIcon(base, machineId, 'mini-pc'),
      updateListenConfig(base, { enabled: true }),
      updateMachineName(base, machineId, 'Torre'),
      updateAutostart(base, true)
    ])
    expect(await readListenConfig(base)).toEqual({ enabled: true, port: 47100 })
    expect(await readAutostart(base)).toEqual({ enabled: true })
    expect(await ensureHostIdentity(base, 'otro')).toEqual({ machineId, name: 'Torre', icon: 'mini-pc' })
  })

  it('un host.json roto no se pisa', async () => {
    writeFileSync(join(base, HOST_CONFIG_FILE), '{roto')
    await expect(updateMachineIcon(base, ID, 'nas')).rejects.toThrow(/no se entiende/)
    expect(readFileSync(join(base, HOST_CONFIG_FILE), 'utf8')).toBe('{roto')
  })
})
