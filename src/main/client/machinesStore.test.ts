import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as AppStoreModule from '../store/appStore'
import {
  MACHINE_NOT_FOUND_MESSAGE,
  MACHINE_TOKEN_UNREADABLE_MESSAGE,
  MACHINES_FILE,
  MACHINES_SAVE_FAILED_MESSAGE,
  MachinesStore,
  MachineTokenError,
  safeStorageCipher,
  TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE
} from './machinesStore'
import type { NewMachine } from './machinesStore'
import { FakeCipher } from './testing'

// La escritura atómica de verdad, con un interruptor para que falle y la cuenta de llamadas.
const writes = vi.hoisted(() => ({ fail: false, calls: [] as { file: string; mode: number | undefined }[] }))
vi.mock('../store/appStore', async (importOriginal) => {
  const original = await importOriginal<typeof AppStoreModule>()
  return {
    ...original,
    writeFileAtomic: async (file: string, content: string, options: { mode?: number } = {}) => {
      writes.calls.push({ file, mode: options.mode })
      if (writes.fail) throw Object.assign(new Error('disco lleno'), { code: 'ENOSPC' })
      return original.writeFileAtomic(file, content, options)
    }
  }
})

const TOKEN = 'tok_' + 'x'.repeat(39)

let dir: string
let cipher: FakeCipher

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-machines-')))
  cipher = new FakeCipher()
  writes.fail = false
  writes.calls = []
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

function machine(overrides: Partial<NewMachine> = {}): NewMachine {
  return {
    machineId: randomUUID(),
    name: 'vps',
    address: 'vps.tail1234.ts.net',
    port: 47100,
    deviceId: randomUUID(),
    token: TOKEN,
    ...overrides
  }
}

function open(options: { seenSaveIntervalMs?: number; now?: () => number } = {}): Promise<MachinesStore> {
  return MachinesStore.open(dir, { cipher, ...options })
}

function fileText(): string {
  return readFileSync(join(dir, MACHINES_FILE), 'utf8')
}

function fileJson(): { version: number; machines: Record<string, unknown>[]; [key: string]: unknown } {
  return JSON.parse(fileText())
}

describe('MachinesStore: tokens', () => {
  it('guarda el token cifrado (nunca en claro), lo devuelve solo con readToken y la lista no lleva nada de él', async () => {
    const store = await open({ now: () => Date.parse('2026-12-07T10:00:00.000Z') })
    const m = machine()
    const record = await store.add(m)
    expect(record).toEqual({
      machineId: m.machineId,
      name: 'vps',
      address: 'vps.tail1234.ts.net',
      port: 47100,
      deviceId: m.deviceId,
      addedAt: Date.parse('2026-12-07T10:00:00.000Z'),
      lastSeenAt: null,
      disconnectedAt: null,
      collapsed: false,
      hiddenSpaces: [],
      icon: null,
      hostIcon: null
    })
    expect(store.readToken(m.machineId)).toBe(TOKEN)
    // Sin iconos, sin sus claves en el archivo.
    expect(fileJson().machines[0]).not.toHaveProperty('icon')
    expect(fileJson().machines[0]).not.toHaveProperty('hostIcon')

    const text = fileText()
    expect(text).not.toContain(TOKEN)
    const saved = fileJson().machines[0]
    expect(saved['tokenEnc']).toBe(Buffer.from(`fake:${[...TOKEN].reverse().join('')}`).toString('base64'))
    expect(saved['addedAt']).toBe('2026-12-07T10:00:00.000Z')
    for (const view of [store.list(), store.get(m.machineId)]) {
      expect(JSON.stringify(view)).not.toContain(TOKEN)
      expect(JSON.stringify(view)).not.toContain(String(saved['tokenEnc']))
      expect(JSON.stringify(view)).not.toMatch(/token/i)
    }

    // Al volver a abrir, sigue ahí.
    const again = await open()
    expect(again.list()).toEqual([record])
    expect(again.readToken(m.machineId)).toBe(TOKEN)
  })

  it('sin cifrado disponible: no guarda nada (ni en claro) y lo dice', async () => {
    cipher.available = false
    const store = await open()
    expect(store.canStoreTokens()).toBe(false)
    const error = await store.add(machine()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MachineTokenError)
    expect(error).toMatchObject({ reason: 'unavailable', message: TOKEN_ENCRYPTION_UNAVAILABLE_MESSAGE })
    expect(store.list()).toEqual([])
    expect(readdirSync(dir)).toEqual([])
  })

  it('un token que no se puede descifrar (otro usuario u otra máquina): MachineTokenError `unreadable`', async () => {
    const store = await open()
    const m = machine()
    await store.add(m)
    cipher.broken = true
    expect(() => store.readToken(m.machineId)).toThrow(MACHINE_TOKEN_UNREADABLE_MESSAGE)
    expect(() => store.readToken('otra')).toThrow(MACHINE_NOT_FOUND_MESSAGE)
  })

  it('volver a emparejar: token y dirección nuevos; nombre, plegado y spaces ocultos se quedan', async () => {
    const store = await open()
    const m = machine()
    await store.add(m)
    await store.update(m.machineId, { name: 'Mi VPS', collapsed: true, hiddenSpaces: ['s1'], icon: 'nas', hostIcon: 'cloud' })
    await store.setDisconnected(m.machineId, true)
    const again = await store.add({ ...m, token: 'nuevo_' + 'y'.repeat(40), address: '100.64.0.9', port: 47200, name: 'otro nombre' })
    expect(again).toMatchObject({ name: 'Mi VPS', collapsed: true, hiddenSpaces: ['s1'], address: '100.64.0.9', port: 47200, disconnectedAt: null })
    expect(again).toMatchObject({ icon: 'nas', hostIcon: 'cloud' })
    expect(store.list()).toHaveLength(1)
    expect(store.readToken(m.machineId)).toBe('nuevo_' + 'y'.repeat(40))

    await store.setToken(m.machineId, 'otro_' + 'z'.repeat(40))
    expect(store.readToken(m.machineId)).toBe('otro_' + 'z'.repeat(40))
  })

  it('safeStorageCipher: usa safeStorage y en Linux sin llavero (`basic_text`) no cuenta como cifrado', () => {
    const safeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (text: string) => Buffer.from(text.toUpperCase()),
      decryptString: (data: Buffer) => data.toString().toLowerCase(),
      getSelectedStorageBackend: () => 'basic_text'
    }
    expect(safeStorageCipher(safeStorage, 'win32').isAvailable()).toBe(true)
    expect(safeStorageCipher(safeStorage, 'linux').isAvailable()).toBe(false)
    expect(safeStorageCipher({ ...safeStorage, getSelectedStorageBackend: () => 'gnome_libsecret' }, 'linux').isAvailable()).toBe(true)
    expect(safeStorageCipher({ ...safeStorage, isEncryptionAvailable: () => false }, 'win32').isAvailable()).toBe(false)
    const c = safeStorageCipher(safeStorage, 'win32')
    expect(c.decrypt(c.encrypt('abc'))).toBe('abc')
  })
})

describe('MachinesStore: cambios y validación', () => {
  it('renombrar, dirección, plegar, spaces ocultos, desconectar y quitar; avisa tras guardar', async () => {
    const store = await open({ now: () => 1_000 })
    const seen: string[][] = []
    store.onChange((machines) => seen.push(machines.map((m) => m.name)))
    const a = machine({ name: '  ' })
    const b = machine({ name: 'b' })
    await store.add(a)
    await store.add(b)
    // Sin nombre: la dirección.
    expect(store.get(a.machineId)?.name).toBe('vps.tail1234.ts.net')

    expect(await store.update(a.machineId, { name: ' Torre\n', address: 'Torre.Tail1234.ts.net.', port: 47201 })).toMatchObject({
      name: 'Torre',
      address: 'torre.tail1234.ts.net',
      port: 47201
    })
    await store.update(a.machineId, { collapsed: true, hiddenSpaces: ['x', 'x', 'y'] })
    expect(store.get(a.machineId)).toMatchObject({ collapsed: true, hiddenSpaces: ['x', 'y'] })
    await store.setDisconnected(a.machineId, true)
    expect(store.get(a.machineId)?.disconnectedAt).toBe(1_000)
    await store.setDisconnected(a.machineId, false)
    expect(store.get(a.machineId)?.disconnectedAt).toBeNull()

    expect(await store.remove(b.machineId)).toBe(true)
    expect(await store.remove(b.machineId)).toBe(false)
    expect(store.list().map((m) => m.machineId)).toEqual([a.machineId])
    expect(seen.at(-1)).toEqual(['Torre'])

    for (const patch of [{ address: '192.168.1.5' }, { address: 'torre:47100' }, { port: 0 }, { port: 70000 }]) {
      await expect(store.update(a.machineId, patch)).rejects.toThrow()
    }
    await expect(store.update('no-existe', { name: 'x' })).rejects.toThrow(MACHINE_NOT_FOUND_MESSAGE)
  })

  it('no acepta ids ni direcciones raros al añadir', async () => {
    const store = await open()
    for (const bad of [
      { machineId: '../x' },
      { deviceId: 'a b' },
      { address: 'vps:47100' },
      { address: '8.8.8.8' },
      { port: 0 },
      { token: '' }
    ]) {
      await expect(store.add(machine(bad))).rejects.toThrow()
    }
    expect(store.list()).toEqual([])
    // IPv6 sin corchetes sí es una dirección sin puerto.
    expect((await store.add(machine({ address: 'fd7a:115c:a1e0::1' }))).address).toBe('fd7a:115c:a1e0::1')
  })

  it('conserva las claves que no conoce (del archivo y de cada máquina)', async () => {
    const store = await open()
    const m = machine()
    await store.add(m)
    const data = fileJson()
    data['futuro'] = { a: 1 }
    data.machines[0]['icono'] = 'servidor'
    writeFileSync(join(dir, MACHINES_FILE), JSON.stringify(data))

    const again = await open()
    await again.update(m.machineId, { name: 'cambiado' })
    const saved = fileJson()
    expect(saved['futuro']).toEqual({ a: 1 })
    expect(saved.machines[0]).toMatchObject({ icono: 'servidor', name: 'cambiado' })
  })

  it('iconos: el propio de este visor y el último de su dueño; se guardan, se leen y null quita la clave', async () => {
    const store = await open()
    const m = machine()
    await store.add(m)
    const changes: unknown[] = []
    store.onChange((machines) => changes.push(machines[0]))
    expect(await store.update(m.machineId, { icon: 'tower', hostIcon: 'nas' })).toMatchObject({ icon: 'tower', hostIcon: 'nas' })
    expect(changes).toHaveLength(1)
    expect(fileJson().machines[0]).toMatchObject({ icon: 'tower', hostIcon: 'nas' })
    expect((await open()).get(m.machineId)).toMatchObject({ icon: 'tower', hostIcon: 'nas' })

    // Solo lo pedido: el otro se queda.
    await store.update(m.machineId, { icon: null })
    expect(store.get(m.machineId)).toMatchObject({ icon: null, hostIcon: 'nas' })
    expect(fileJson().machines[0]).not.toHaveProperty('icon')
    expect(fileJson().machines[0]).toMatchObject({ hostIcon: 'nas' })
    await store.update(m.machineId, { hostIcon: null })
    expect(fileJson().machines[0]).not.toHaveProperty('hostIcon')
    expect((await open()).get(m.machineId)).toMatchObject({ icon: null, hostIcon: null })
  })

  it('un icono que no es del catálogo no se guarda (y no cambia nada más)', async () => {
    const store = await open()
    const m = machine()
    await store.add(m)
    for (const patch of [{ icon: 'robot' }, { hostIcon: 'robot' }, { icon: 42 }, { name: 'otro', icon: '' }]) {
      await expect(store.update(m.machineId, patch as never)).rejects.toThrow('Ese icono no existe.')
    }
    expect(store.get(m.machineId)).toMatchObject({ name: 'vps', icon: null, hostIcon: null })
  })

  it('iconos raros en el archivo: cuentan como ninguno, sin perder la máquina; se dejan hasta que se cambian', async () => {
    const store = await open()
    const m = machine()
    await store.add(m)
    const data = fileJson()
    data.machines[0]['icon'] = 'robot'
    data.machines[0]['hostIcon'] = { id: 7 }
    writeFileSync(join(dir, MACHINES_FILE), JSON.stringify(data))

    const again = await open()
    expect(again.get(m.machineId)).toMatchObject({ icon: null, hostIcon: null })
    // Otro cambio los deja como estaban (pueden ser de una versión más nueva).
    await again.update(m.machineId, { name: 'cambiado' })
    expect(fileJson().machines[0]).toMatchObject({ name: 'cambiado', icon: 'robot', hostIcon: { id: 7 } })
    // Elegir uno los sustituye; restablecer lo quita del todo.
    await again.update(m.machineId, { icon: 'nas' })
    expect(fileJson().machines[0]).toMatchObject({ icon: 'nas', hostIcon: { id: 7 } })
    await again.update(m.machineId, { icon: null, hostIcon: null })
    expect(fileJson().machines[0]).not.toHaveProperty('icon')
    expect(fileJson().machines[0]).not.toHaveProperty('hostIcon')
    // Un `null` escrito a mano también es «ninguno».
    const nulls = fileJson()
    nulls.machines[0]['icon'] = null
    writeFileSync(join(dir, MACHINES_FILE), JSON.stringify(nulls))
    expect((await open()).get(m.machineId)).toMatchObject({ icon: null })
  })

  it('la máquina de esta ventana plegada: se guarda en el archivo, avisa y se lee al volver a abrir', async () => {
    const store = await open()
    expect(store.localCollapsed()).toBe(false)
    const heard: number[] = []
    store.onChange((machines) => heard.push(machines.length))
    await store.setLocalCollapsed(true)
    expect(store.localCollapsed()).toBe(true)
    expect(fileJson()).toMatchObject({ version: 1, localCollapsed: true, machines: [] })
    expect(heard).toEqual([0])
    // Sin cambio, ni escribe ni avisa.
    await store.setLocalCollapsed(true)
    expect(heard).toHaveLength(1)
    expect((await open()).localCollapsed()).toBe(true)
  })
})

describe('MachinesStore: archivo', () => {
  it('escritura atómica (0600) sin restos de temporales', async () => {
    const store = await open()
    const m = machine()
    await store.add(m)
    await store.update(m.machineId, { name: 'x' })
    expect(writes.calls.length).toBeGreaterThanOrEqual(2)
    for (const call of writes.calls) expect(call).toEqual({ file: join(dir, MACHINES_FILE), mode: 0o600 })
    expect(readdirSync(dir)).toEqual([MACHINES_FILE])
    expect(JSON.parse(fileText())).toMatchObject({ version: 1, machines: [{ machineId: m.machineId, name: 'x' }] })
  })

  it('si no se puede guardar, lanza y lo deshace en memoria (añadir, cambiar y quitar)', async () => {
    const store = await open()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const kept = machine({ name: 'kept' })
    await store.add(kept)

    writes.fail = true
    await expect(store.add(machine())).rejects.toThrow(MACHINES_SAVE_FAILED_MESSAGE)
    await expect(store.update(kept.machineId, { name: 'nuevo' })).rejects.toThrow(MACHINES_SAVE_FAILED_MESSAGE)
    await expect(store.remove(kept.machineId)).rejects.toThrow(MACHINES_SAVE_FAILED_MESSAGE)
    expect(store.list().map((m) => m.name)).toEqual(['kept'])
    expect(error).toHaveBeenCalled()

    writes.fail = false
    expect((await open()).list().map((m) => m.name)).toEqual(['kept'])
  })

  it('archivo roto: se aparta con otro nombre, se avisa en el log y se empieza sin máquinas', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    for (const content of ['{ no es json', JSON.stringify({ version: 2, machines: [] }), JSON.stringify([1, 2])]) {
      writeFileSync(join(dir, MACHINES_FILE), content)
      const store = await open()
      expect(store.list()).toEqual([])
      const aside = readdirSync(dir).filter((f) => f.startsWith(`${MACHINES_FILE}.corrupt-`))
      expect(aside).toHaveLength(1)
      expect(readFileSync(join(dir, aside[0]), 'utf8')).toBe(content)
      rmSync(join(dir, aside[0]))
      // Y se puede seguir: lo siguiente se guarda bien.
      await store.add(machine())
      expect(fileJson().machines).toHaveLength(1)
      rmSync(join(dir, MACHINES_FILE))
    }
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[machines\] machines\.json .*se aparta como .*corrupt-/))
  })

  it('una máquina rota se descarta (con copia del archivo) y las demás siguen; un BOM no molesta', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const store = await open()
    const good = machine()
    await store.add(good)
    const data = fileJson()
    data.machines.push({ machineId: 'roto', address: 'x' }, { ...data.machines[0] })
    writeFileSync(join(dir, MACHINES_FILE), String.fromCharCode(0xfeff) + JSON.stringify(data))

    const again = await open()
    expect(again.list().map((m) => m.machineId)).toEqual([good.machineId])
    expect(again.readToken(good.machineId)).toBe(TOKEN)
    expect(readdirSync(dir).filter((f) => f.startsWith(`${MACHINES_FILE}.corrupt-`))).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Se descartan 2 máquinas no válidas'))
  })

  it('«visto por última vez»: en memoria al momento, al disco como mucho una vez por intervalo, y con flush', async () => {
    const store = await open({ seenSaveIntervalMs: 100 })
    const m = machine()
    await store.add(m)
    const before = writes.calls.length
    for (let i = 1; i <= 50; i++) store.markSeen(m.machineId, 1_000 + i)
    expect(store.get(m.machineId)?.lastSeenAt).toBe(1_050)
    // Una fecha anterior no la pisa.
    store.markSeen(m.machineId, 10)
    expect(store.get(m.machineId)?.lastSeenAt).toBe(1_050)
    expect(writes.calls.length).toBe(before)
    await vi.waitFor(() => expect(fileJson().machines[0]['lastSeenAt']).toBe(new Date(1_050).toISOString()))
    expect(writes.calls.length).toBe(before + 1)

    store.markSeen(m.machineId, 2_000)
    await store.flush()
    expect(writes.calls.length).toBe(before + 2)
    expect(fileJson().machines[0]['lastSeenAt']).toBe(new Date(2_000).toISOString())
    // Nada pendiente: flush no escribe.
    await store.flush()
    expect(writes.calls.length).toBe(before + 2)
  })
})
