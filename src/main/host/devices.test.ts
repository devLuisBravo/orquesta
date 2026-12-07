import { createHash, timingSafeEqual } from 'node:crypto'
import type * as Crypto from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFileAtomic } from '../store/appStore'
import type * as AppStoreModule from '../store/appStore'
import type { AuditEvent } from './audit'
import {
  DEVICE_NAME_MAX,
  DEVICES_BAD_SUFFIX,
  DEVICES_FILE,
  DeviceRegistry,
  hashToken,
  LAST_SEEN_WRITE_INTERVAL_MS
} from './devices'
import type { DeviceRevokeReason, PairedDevice, RemoteScope } from './devices'

// Los mismos `timingSafeEqual` y `writeFileAtomic`, pero espiables.
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof Crypto>()
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) }
})
vi.mock('../store/appStore', async (importOriginal) => {
  const actual = await importOriginal<typeof AppStoreModule>()
  return { ...actual, writeFileAtomic: vi.fn(actual.writeFileAtomic) }
})

const T0 = Date.parse('2026-12-07T10:00:00.000Z')

let base: string
let t: number
const now = (): number => t

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-devices-')))
  t = T0
  vi.mocked(writeFileAtomic).mockClear()
  vi.mocked(timingSafeEqual).mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const file = (): string => join(base, DEVICES_FILE)
const readJson = (): { version: number; devices: Record<string, unknown>[]; [k: string]: unknown } =>
  JSON.parse(readFileSync(file(), 'utf8'))
/** Escrituras de `devices.json` (no de su copia `.bad`). */
const writes = (): number => vi.mocked(writeFileAtomic).mock.calls.filter(([path]) => path === file()).length

function load(extra: Parameters<typeof DeviceRegistry.load>[1] = {}): Promise<DeviceRegistry> {
  return DeviceRegistry.load(base, { now, ...extra })
}

const desktop = (deviceId = 'b5c0e2a4-1111-4222-8333-444444444444', name = 'Portátil') => ({
  deviceId,
  name,
  kind: 'desktop' as const
})

describe('emparejar y autenticar', () => {
  it('sin archivo empieza vacío; al emparejar guarda solo el hash del token', async () => {
    const devices = await load()
    expect(devices.list()).toEqual([])
    expect(existsSync(file())).toBe(false)

    const result = await devices.pair({ ...desktop(), tailscale: { node: 'portatil', login: 'yo@example.com' } })
    expect(result.replaced).toBe(false)
    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const expected: PairedDevice = {
      id: 'b5c0e2a4-1111-4222-8333-444444444444',
      name: 'Portátil',
      kind: 'desktop',
      scope: 'full',
      createdAt: new Date(T0).toISOString(),
      lastSeenAt: new Date(T0).toISOString(),
      tailscale: { node: 'portatil', login: 'yo@example.com' }
    }
    expect(result.device).toEqual(expected)
    expect(devices.list()).toEqual([expected])

    const text = readFileSync(file(), 'utf8')
    expect(text).not.toContain(result.token)
    const data = readJson()
    expect(data.version).toBe(1)
    expect(data.devices).toEqual([
      { ...expected, tokenHash: createHash('sha256').update(result.token, 'utf8').digest('hex') }
    ])
    expect(hashToken(result.token)).toBe(data.devices[0]?.['tokenHash'])
  })

  it.skipIf(process.platform === 'win32')('devices.json queda con modo 0600', async () => {
    const devices = await load()
    await devices.pair(desktop())
    expect(statSync(file()).mode & 0o777).toBe(0o600)
  })

  it('autentica con su token (también tras volver a cargar) y con ningún otro', async () => {
    const devices = await load()
    const { token } = await devices.pair(desktop())
    expect(devices.authenticate(token)).toEqual({ device: devices.list()[0], scope: 'full' })
    for (const bad of ['', 'x', `${token}x`, token.slice(1), 'a'.repeat(100_000)]) {
      expect(devices.authenticate(bad)).toBeNull()
    }
    const again = await load()
    expect(again.authenticate(token)?.device.id).toBe('b5c0e2a4-1111-4222-8333-444444444444')
  })

  it('compara con todos los dispositivos en tiempo constante, sin cortar al encontrarlo', async () => {
    const devices = await load()
    const first = await devices.pair(desktop('dev-a'))
    await devices.pair(desktop('dev-b'))
    await devices.pair(desktop('dev-c'))
    const spy = vi.mocked(timingSafeEqual)
    spy.mockClear()
    expect(devices.authenticate(first.token)?.device.id).toBe('dev-a')
    expect(spy).toHaveBeenCalledTimes(3)
    for (const [a, b] of spy.mock.calls) {
      expect((a as Buffer).length).toBe(32)
      expect((b as Buffer).length).toBe(32)
    }
  })

  it('autenticar no escribe nada en disco', async () => {
    const devices = await load()
    const { token } = await devices.pair(desktop())
    const before = writes()
    for (let i = 0; i < 20; i++) devices.authenticate(token)
    devices.authenticate('otro')
    await devices.flush()
    expect(writes()).toBe(before)
  })

  it('limpia y recorta el nombre del dispositivo', async () => {
    const devices = await load()
    const a = await devices.pair(desktop('dev-a', '  Mi\nportátil\u0007  '))
    const b = await devices.pair(desktop('dev-b', 'x'.repeat(500)))
    const c = await devices.pair(desktop('dev-c', '   '))
    expect(a.device.name).toBe('Mi portátil')
    expect(b.device.name).toHaveLength(DEVICE_NAME_MAX)
    expect(c.device.name).toBe('Dispositivo sin nombre')
  })

  it('rechaza ids y tipos no válidos sin escribir nada', async () => {
    const devices = await load()
    await expect(devices.pair(desktop(''))).rejects.toThrow('Identificador de dispositivo no válido.')
    await expect(devices.pair(desktop('../../etc'))).rejects.toThrow('Identificador de dispositivo no válido.')
    await expect(devices.pair(desktop('x'.repeat(65)))).rejects.toThrow('Identificador de dispositivo no válido.')
    await expect(devices.pair({ ...desktop(), kind: 'tv' as unknown as 'desktop' })).rejects.toThrow(
      'Tipo de dispositivo no válido.'
    )
    expect(existsSync(file())).toBe(false)
  })
})

describe('ámbitos', () => {
  it('escritorio = full; web, de entrada, view; respond y view se pueden pedir', async () => {
    const devices = await load()
    expect((await devices.pair(desktop('dev-a'))).device.scope).toBe('full')
    expect((await devices.pair({ deviceId: 'dev-b', name: 'Móvil', kind: 'web' })).device.scope).toBe('view')
    const respond = await devices.pair({ deviceId: 'dev-c', name: 'Móvil', kind: 'web', scope: 'respond' })
    expect(devices.authenticate(respond.token)?.scope).toBe('respond')
  })

  it('nunca local: se rechaza al emparejar', async () => {
    const devices = await load()
    for (const scope of ['local', 'admin', '']) {
      await expect(devices.pair({ ...desktop(), scope: scope as RemoteScope })).rejects.toThrow(
        'Un dispositivo remoto no puede tener ese ámbito.'
      )
    }
    expect(devices.list()).toEqual([])
    expect(existsSync(file())).toBe(false)
  })

  it('un dispositivo con ámbito local en el archivo se descarta (con copia .bad)', async () => {
    const devices = await load()
    const good = await devices.pair(desktop('dev-a'))
    const data = readJson()
    data.devices.push({ ...data.devices[0], id: 'dev-x', scope: 'local', tokenHash: hashToken('colado') })
    writeFileSync(file(), JSON.stringify(data))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const again = await load()
    expect(again.list().map((d) => d.id)).toEqual(['dev-a'])
    expect(again.authenticate('colado')).toBeNull()
    expect(again.authenticate(good.token)?.scope).toBe('full')
    expect(warn).toHaveBeenCalled()
    expect(readFileSync(file() + DEVICES_BAD_SUFFIX, 'utf8')).toContain('dev-x')
  })
})

describe('re-emparejar y revocar', () => {
  it('re-emparejar conserva el id, sustituye el token y avisa como replaced', async () => {
    const devices = await load()
    const revoked: [string, DeviceRevokeReason][] = []
    devices.onRevoked((device, reason) => revoked.push([device.id, reason]))
    const first = await devices.pair(desktop('dev-a', 'Viejo'))
    t += 3_600_000
    const second = await devices.pair({ ...desktop('dev-a', 'Nuevo'), tailscale: { node: 'n', login: 'l' } })

    expect(second.replaced).toBe(true)
    expect(second.token).not.toBe(first.token)
    expect(revoked).toEqual([['dev-a', 'replaced']])
    expect(devices.authenticate(first.token)).toBeNull()
    expect(devices.authenticate(second.token)?.device.id).toBe('dev-a')
    expect(devices.list()).toEqual([
      {
        id: 'dev-a',
        name: 'Nuevo',
        kind: 'desktop',
        scope: 'full',
        createdAt: new Date(t).toISOString(),
        lastSeenAt: new Date(t).toISOString(),
        tailscale: { node: 'n', login: 'l' }
      }
    ])
    expect(readJson().devices).toHaveLength(1)
  })

  it('revocar lo borra, avisa a los oyentes y el token deja de valer', async () => {
    const devices = await load()
    const a = await devices.pair(desktop('dev-a'))
    const b = await devices.pair(desktop('dev-b'))
    const revoked: [string, DeviceRevokeReason][] = []
    const off = devices.onRevoked((device, reason) => revoked.push([device.id, reason]))

    expect(await devices.revoke('dev-a')).toBe(true)
    expect(revoked).toEqual([['dev-a', 'revoked']])
    expect(devices.authenticate(a.token)).toBeNull()
    expect(devices.authenticate(b.token)?.device.id).toBe('dev-b')
    expect(readJson().devices.map((d) => d['id'])).toEqual(['dev-b'])
    expect((await load()).authenticate(a.token)).toBeNull()

    expect(await devices.revoke('dev-a')).toBe(false)
    off()
    await devices.revoke('dev-b')
    expect(revoked).toHaveLength(1)
  })

  it('un oyente que lanza no impide revocar', async () => {
    const devices = await load()
    const a = await devices.pair(desktop('dev-a'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    devices.onRevoked(() => {
      throw new Error('fallo del oyente')
    })
    const seen: string[] = []
    devices.onRevoked((device) => seen.push(device.id))
    expect(await devices.revoke('dev-a')).toBe(true)
    expect(seen).toEqual(['dev-a'])
    expect(devices.authenticate(a.token)).toBeNull()
    expect(error).toHaveBeenCalled()
  })

  it('si no se puede guardar al emparejar, se deshace y lanza (sin el token en el error)', async () => {
    const devices = await load()
    const old = await devices.pair(desktop('dev-a', 'Viejo'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(Object.assign(new Error('sin permiso'), { code: 'EACCES' }))
    await expect(devices.pair(desktop('dev-a', 'Nuevo'))).rejects.toThrow('No se pudo guardar el dispositivo emparejado.')
    // Vuelve el anterior, con su token.
    expect(devices.list().map((d) => d.name)).toEqual(['Viejo'])
    expect(devices.authenticate(old.token)?.device.id).toBe('dev-a')
    expect(String(error.mock.calls)).toContain('EACCES')

    vi.mocked(writeFileAtomic).mockRejectedValueOnce(Object.assign(new Error('sin permiso'), { code: 'EACCES' }))
    await expect(devices.pair(desktop('dev-b'))).rejects.toThrow()
    expect(devices.get('dev-b')).toBeNull()
  })

  it('si no se puede guardar al revocar, lanza pero sigue revocado y se guarda después', async () => {
    const devices = await load()
    const a = await devices.pair(desktop('dev-a'))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(Object.assign(new Error('ocupado'), { code: 'EBUSY' }))
    await expect(devices.revoke('dev-a')).rejects.toThrow('no se pudo guardar')
    expect(devices.authenticate(a.token)).toBeNull()
    expect(readJson().devices).toHaveLength(1)
    await devices.flush()
    expect(readJson().devices).toHaveLength(0)
  })
})

describe('lastSeenAt', () => {
  it('touch lo actualiza en memoria y escribe como mucho una vez por minuto por dispositivo', async () => {
    const devices = await load({ saveDelayMs: 5 })
    await devices.pair(desktop('dev-a'))
    expect(writes()).toBe(1)

    // Recién emparejado: no hace falta escribir otra vez.
    t += 1000
    devices.touch('dev-a')
    expect(devices.get('dev-a')?.lastSeenAt).toBe(new Date(t).toISOString())
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(writes()).toBe(1)

    t += LAST_SEEN_WRITE_INTERVAL_MS
    devices.touch('dev-a')
    await vi.waitFor(() => expect(writes()).toBe(2))
    expect(readJson().devices[0]?.['lastSeenAt']).toBe(new Date(t).toISOString())

    t += 5000
    devices.touch('dev-a')
    devices.touch('dev-a')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(writes()).toBe(2)

    // Lo pendiente se escribe al cerrar.
    await devices.close()
    expect(writes()).toBe(3)
    expect(readJson().devices[0]?.['lastSeenAt']).toBe(new Date(t).toISOString())
    // Cerrado, ya no cambia.
    devices.touch('dev-a')
    await devices.flush()
    expect(writes()).toBe(3)
  })

  it('touch de un id desconocido no hace nada', async () => {
    const devices = await load({ saveDelayMs: 1 })
    devices.touch('nadie')
    await devices.flush()
    expect(writes()).toBe(0)
  })
})

describe('archivo', () => {
  it('conserva las claves desconocidas del archivo y de cada dispositivo', async () => {
    const devices = await load()
    await devices.pair(desktop('dev-a'))
    const data = readJson()
    data['futuro'] = { algo: 1 }
    data.devices[0] = { ...data.devices[0], nota: 'de otra versión' }
    writeFileSync(file(), JSON.stringify(data, null, 2))

    const again = await load()
    await again.pair(desktop('dev-b'))
    // Re-emparejar también conserva las suyas.
    await again.pair(desktop('dev-a', 'Otra vez'))
    const saved = readJson()
    expect(saved['futuro']).toEqual({ algo: 1 })
    expect(saved.devices.map((d) => [d['id'], d['nota']])).toEqual([
      ['dev-a', 'de otra versión'],
      ['dev-b', undefined]
    ])
  })

  it.each([
    ['JSON roto', '{ "version": 1, "devices": ['],
    ['otra versión', JSON.stringify({ version: 2, devices: [] })],
    ['sin lista', JSON.stringify({ version: 1 })],
    ['no es un objeto', '[]']
  ])('dañado (%s): se anota, copia .bad y sigue sin dispositivos', async (_why, content) => {
    writeFileSync(file(), content)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const devices = await load()
    expect(devices.list()).toEqual([])
    expect(devices.authenticate('lo que sea')).toBeNull()
    expect(warn).toHaveBeenCalled()
    expect(readFileSync(file() + DEVICES_BAD_SUFFIX, 'utf8')).toBe(content)
    // Y se puede seguir emparejando.
    const { token } = await devices.pair(desktop())
    expect((await load()).authenticate(token)).not.toBeNull()
  })

  it('con BOM se lee bien', async () => {
    const devices = await load()
    const { token } = await devices.pair(desktop())
    writeFileSync(file(), `\uFEFF${readFileSync(file(), 'utf8')}`)
    expect((await load()).authenticate(token)).not.toBeNull()
  })

  it('descarta ids repetidos y dispositivos sin hash válido; lo descriptivo roto se rellena', async () => {
    const hash = hashToken('t1')
    const content = JSON.stringify({
      version: 1,
      devices: [
        { id: 'dev-a', name: 7, kind: 'desktop', scope: 'full', tokenHash: hash },
        { id: 'dev-a', name: 'Duplicado', kind: 'desktop', scope: 'full', tokenHash: hashToken('t2') },
        { id: 'dev-b', name: 'Sin hash', kind: 'desktop', scope: 'full', tokenHash: 'abc' },
        { id: 'dev-c', name: 'Sin tipo', scope: 'full', tokenHash: hashToken('t3') }
      ]
    })
    writeFileSync(file(), content)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const devices = await load()
    expect(devices.list()).toEqual([
      {
        id: 'dev-a',
        name: 'Dispositivo sin nombre',
        kind: 'desktop',
        scope: 'full',
        createdAt: new Date(0).toISOString(),
        lastSeenAt: new Date(0).toISOString(),
        tailscale: null
      }
    ])
    expect(devices.authenticate('t1')?.device.id).toBe('dev-a')
    expect(devices.authenticate('t2')).toBeNull()
    expect(warn.mock.calls.join(' ')).toContain('Se descartan 3')
    expect(readFileSync(file() + DEVICES_BAD_SUFFIX, 'utf8')).toBe(content)
  })
})

describe('registro de seguridad', () => {
  it('anota emparejado (con origen) y revocado, sin token ni hash', async () => {
    const events: AuditEvent[] = []
    const devices = await load({ audit: { record: (event) => events.push(event) } })
    const { token } = await devices.pair({ ...desktop('dev-a'), origin: '::ffff:100.64.0.7', tailscale: { node: 'n', login: 'l' } })
    const again = await devices.pair(desktop('dev-a'))
    await devices.revoke('dev-a')
    expect(events).toEqual([
      {
        event: 'paired',
        deviceId: 'dev-a',
        deviceName: 'Portátil',
        kind: 'desktop',
        scope: 'full',
        origin: '100.64.0.7',
        replaced: false,
        tailscale: { node: 'n', login: 'l' }
      },
      {
        event: 'paired',
        deviceId: 'dev-a',
        deviceName: 'Portátil',
        kind: 'desktop',
        scope: 'full',
        origin: null,
        replaced: true,
        tailscale: null
      },
      { event: 'device-revoked', deviceId: 'dev-a', deviceName: 'Portátil' }
    ])
    const dump = JSON.stringify(events)
    for (const secret of [token, hashToken(token), again.token, hashToken(again.token)]) expect(dump).not.toContain(secret)
  })
})
