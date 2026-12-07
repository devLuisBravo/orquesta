import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CLIENT_PREFS } from '@shared/types'
import { CLIENT_FILE, ClientStore } from './clientStore'

let dir = ''

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orquesta-client-'))
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

async function readClient(): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(join(dir, CLIENT_FILE), 'utf8')) as Record<string, unknown>
}

const ORQUESTA_JSON = {
  version: 1,
  spaces: [],
  agents: [],
  settings: { soundEnabled: false, volume: 0.25, theme: 'light', checkUpdates: false, voiceLanguage: 'english', showCost: true }
}

describe('ClientStore', () => {
  it('la primera vez copia las preferencias de orquesta.json sin tocarlo y crea un deviceId', async () => {
    const original = `${JSON.stringify(ORQUESTA_JSON, null, 2)}\n`
    await fs.writeFile(join(dir, 'orquesta.json'), original, 'utf8')
    const before = await fs.stat(join(dir, 'orquesta.json'))

    const store = await ClientStore.open(dir)
    expect(store.getClientPrefs()).toEqual({ soundEnabled: false, volume: 0.25, theme: 'light', checkUpdates: false })
    expect(store.deviceId).toMatch(/^[0-9a-f-]{36}$/)
    expect(store.getMarks()).toEqual({ backgroundNoticeShown: false, autostartOfferAnswered: false })
    // Había orquesta.json: viene de una versión anterior.
    expect(store.installKind).toBe('upgrade')

    // orquesta.json, intacto (es del anfitrión).
    expect(await fs.readFile(join(dir, 'orquesta.json'), 'utf8')).toBe(original)
    expect((await fs.stat(join(dir, 'orquesta.json'))).mtimeMs).toBe(before.mtimeMs)

    // client.json ya está escrito, sin claves del anfitrión.
    const saved = await readClient()
    expect(saved).toMatchObject({
      version: 1,
      deviceId: store.deviceId,
      marks: { backgroundNoticeShown: false, autostartOfferAnswered: false }
    })
    expect(saved['prefs']).toEqual({ soundEnabled: false, volume: 0.25, theme: 'light', checkUpdates: false })
  })

  it('sin orquesta.json (instalación nueva): preferencias por defecto', async () => {
    const store = await ClientStore.open(dir)
    expect(store.getClientPrefs()).toEqual(DEFAULT_CLIENT_PREFS)
    expect(store.installKind).toBe('new')
    // Al volver a abrirlo ya tiene su client.json.
    expect((await ClientStore.open(dir)).installKind).toBe('existing')
  })

  it('con client.json no vuelve a migrar: un cambio posterior en orquesta.json no cuenta', async () => {
    await fs.writeFile(join(dir, 'orquesta.json'), JSON.stringify(ORQUESTA_JSON), 'utf8')
    const first = await ClientStore.open(dir)
    await fs.writeFile(
      join(dir, 'orquesta.json'),
      JSON.stringify({ ...ORQUESTA_JSON, settings: { ...ORQUESTA_JSON.settings, theme: 'dim' } }),
      'utf8'
    )
    const second = await ClientStore.open(dir)
    expect(second.getClientPrefs().theme).toBe('light')
    expect(second.deviceId).toBe(first.deviceId)
  })

  it('guarda los cambios (atómico, al vaciar la cola) y conserva claves desconocidas', async () => {
    const store = await ClientStore.open(dir)
    const saved = await readClient()
    await fs.writeFile(join(dir, CLIENT_FILE), JSON.stringify({ ...saved, machinesOrder: ['a', 'b'] }), 'utf8')

    const reopened = await ClientStore.open(dir)
    expect(reopened.setClientPrefs({ volume: 0.9, theme: 'dim' })).toEqual({ ...DEFAULT_CLIENT_PREFS, volume: 0.9, theme: 'dim' })
    reopened.markBackgroundNoticeShown()
    reopened.markAutostartOfferAnswered()
    await reopened.flush()

    const after = await readClient()
    expect(after['prefs']).toEqual({ ...DEFAULT_CLIENT_PREFS, volume: 0.9, theme: 'dim' })
    expect(after['marks']).toEqual({ backgroundNoticeShown: true, autostartOfferAnswered: true })
    expect(after['machinesOrder']).toEqual(['a', 'b'])
    expect(after['deviceId']).toBe(store.deviceId)
    // Sin temporales sueltos.
    expect((await fs.readdir(dir)).filter((f) => f.includes('.tmp-'))).toEqual([])

    const third = await ClientStore.open(dir)
    expect(third.getMarks()).toEqual({ backgroundNoticeShown: true, autostartOfferAnswered: true })
  })

  it('rechaza valores que no valen y no cambia nada', async () => {
    const store = await ClientStore.open(dir)
    expect(() => store.setClientPrefs({ volume: 3 })).toThrow()
    expect(store.getClientPrefs()).toEqual(DEFAULT_CLIENT_PREFS)
  })

  it('completa lo que falta o no vale (deviceId, preferencias sueltas) y lo deja guardado', async () => {
    await fs.writeFile(
      join(dir, CLIENT_FILE),
      JSON.stringify({ version: 1, deviceId: 'no-es-uuid', prefs: { theme: 'raro', volume: 0.3 } }),
      'utf8'
    )
    const store = await ClientStore.open(dir)
    expect(store.deviceId).toMatch(/^[0-9a-f-]{36}$/)
    expect(store.getClientPrefs()).toEqual({ ...DEFAULT_CLIENT_PREFS, volume: 0.3 })
    const saved = await readClient()
    expect(saved['deviceId']).toBe(store.deviceId)
    expect(saved['prefs']).toEqual({ ...DEFAULT_CLIENT_PREFS, volume: 0.3 })
  })

  it('un client.json roto se aparta y se empieza como la primera vez', async () => {
    await fs.writeFile(join(dir, 'orquesta.json'), JSON.stringify(ORQUESTA_JSON), 'utf8')
    await fs.writeFile(join(dir, CLIENT_FILE), '{ roto', 'utf8')
    const store = await ClientStore.open(dir, { now: () => new Date('2026-12-07T10:00:00.000Z') })
    expect(store.getClientPrefs().theme).toBe('light')
    const files = await fs.readdir(dir)
    expect(files).toContain('client.json.corrupt-2026-12-07T10-00-00-000Z')
    expect((await readClient())['deviceId']).toBe(store.deviceId)
  })
})
