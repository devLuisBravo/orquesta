// Lo que guarda el visor de esta instalación en `<userData>/client.json`: sus preferencias (tema, sonido, volumen y
// aviso de versiones), su `deviceId`, el «Perfil» de quien lo usa (el alias; sin la clave, sin alias) y las marcas de
// lo que ya se le enseñó (el aviso de «tus agentes siguen» al cerrar con trabajo vivo y el de «Arrancar con el
// sistema» a quien actualiza).
//
// Al abrirlo se sabe si es una instalación nueva (ni `client.json` ni `orquesta.json`), una actualización desde una
// versión sin `client.json` (solo `orquesta.json`) o un visor que ya tenía el suyo (`installKind`).
//
// Migración: la primera vez (sin `client.json`) se copian las preferencias del `orquesta.json` de siempre. Solo se
// lee: su dueño es el anfitrión, y las preferencias se quedan también allí para poder volver a una versión anterior.
// Un `client.json` que no se entiende se aparta (`client.json.corrupt-<fecha>`) y se empieza como la primera vez.
//
// Escritura atómica y en cola (una no adelanta a otra). Las claves que no conoce (de una versión más nueva) se
// conservan. No usa Electron.

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ClientPrefsSchema, ProfileAliasSchema } from '@shared/schemas'
import type { ClientPrefs, ClientProfile } from '@shared/types'
import { DEFAULT_CLIENT_PREFS, DEFAULT_CLIENT_PROFILE } from '@shared/types'
import { normalizeClientPrefs, STORE_FILE, writeFileAtomic } from '../store/appStore'

export const CLIENT_FILE = 'client.json'
export const CLIENT_FILE_VERSION = 1
const SAVE_DEBOUNCE_MS = 200

/** Lo que ya se le enseñó a quien usa este visor. */
export interface ClientMarks {
  /** Ya se avisó, al cerrar la ventana con trabajo vivo, de que los agentes siguen en segundo plano. */
  backgroundNoticeShown: boolean
  /** Ya contestó (o decidió en Ajustes) a «Arrancar con el sistema»: el aviso no vuelve a salir. */
  autostartOfferAnswered: boolean
}

export const DEFAULT_CLIENT_MARKS: ClientMarks = { backgroundNoticeShown: false, autostartOfferAnswered: false }

/**
 * De dónde viene este visor: `new` (primera vez en esta carpeta de datos), `upgrade` (venía de una versión sin
 * `client.json`: había `orquesta.json`) o `existing` (ya tenía su `client.json`).
 */
export type InstallKind = 'new' | 'upgrade' | 'existing'

const DeviceIdSchema = z.uuid()

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

function normalizeMarks(raw: unknown): ClientMarks {
  const src = asRecord(raw) ?? {}
  return {
    backgroundNoticeShown: src['backgroundNoticeShown'] === true,
    autostartOfferAnswered: src['autostartOfferAnswered'] === true
  }
}

/** El perfil guardado; un alias que no valga (largo, saltos de línea) se olvida. */
function normalizeProfile(raw: unknown): ClientProfile {
  const alias = ProfileAliasSchema.safeParse(asRecord(raw)?.['alias'] ?? null)
  return { alias: alias.success ? alias.data : null }
}

function timestampForFile(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

/** `base` con las claves definidas de `patch` (las `undefined` no borran nada). */
function withPatch<T extends object>(base: T, patch: Partial<T>): T {
  const next = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) Object.assign(next, { [k]: v })
  }
  return next
}

/** Las preferencias del visor que había en `orquesta.json` (solo lectura); las de por defecto si no hay. */
export async function readLegacyClientPrefs(userDataDir: string): Promise<ClientPrefs> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(join(userDataDir, STORE_FILE), 'utf8'))
    return normalizeClientPrefs(asRecord(raw)?.['settings'])
  } catch {
    return { ...DEFAULT_CLIENT_PREFS }
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

export interface ClientStoreOptions {
  now?: () => Date
}

export class ClientStore {
  private deviceIdValue: string
  private prefs: ClientPrefs
  private profile: ClientProfile
  private marks: ClientMarks
  /** Claves del archivo que este visor no conoce: se escriben tal cual. */
  private readonly extra: Record<string, unknown>
  private saveTimer: NodeJS.Timeout | null = null
  private saving: Promise<void> = Promise.resolve()
  readonly file: string

  /** De dónde viene este visor (ver `InstallKind`), según lo que había al abrirlo. */
  readonly installKind: InstallKind

  private constructor(
    file: string,
    data: {
      deviceId: string
      prefs: ClientPrefs
      profile: ClientProfile
      marks: ClientMarks
      extra: Record<string, unknown>
    },
    installKind: InstallKind
  ) {
    this.file = file
    this.installKind = installKind
    this.deviceIdValue = data.deviceId
    this.prefs = data.prefs
    this.profile = data.profile
    this.marks = data.marks
    this.extra = data.extra
  }

  /** Carga `client.json` (o lo crea migrando de `orquesta.json`) y lo deja guardado si hubo que completarlo. */
  static async open(userDataDir: string, options: ClientStoreOptions = {}): Promise<ClientStore> {
    const now = options.now ?? (() => new Date())
    const file = join(userDataDir, CLIENT_FILE)
    let text: string | null
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      text = null
    }

    let parsed: Record<string, unknown> | null = null
    if (text !== null) {
      try {
        parsed = asRecord(JSON.parse(text))
      } catch {
        parsed = null
      }
      if (!parsed) {
        const aside = `${file}.corrupt-${timestampForFile(now())}`
        console.warn(`[client] client.json no válido; se aparta como ${aside} y se empieza de nuevo.`)
        await fs.rename(file, aside).catch(() => fs.rm(file, { force: true }))
      }
    }

    if (!parsed) {
      await fs.mkdir(userDataDir, { recursive: true })
      const upgrade = await fileExists(join(userDataDir, STORE_FILE))
      const store = new ClientStore(
        file,
        {
          deviceId: randomUUID(),
          prefs: await readLegacyClientPrefs(userDataDir),
          profile: { ...DEFAULT_CLIENT_PROFILE },
          marks: { ...DEFAULT_CLIENT_MARKS },
          extra: {}
        },
        upgrade ? 'upgrade' : 'new'
      )
      await store.saveNow()
      return store
    }

    const {
      version: _version,
      deviceId: rawDeviceId,
      prefs: rawPrefs,
      profile: rawProfile,
      marks: rawMarks,
      ...extra
    } = parsed
    const deviceId = DeviceIdSchema.safeParse(rawDeviceId).success ? (rawDeviceId as string) : randomUUID()
    const prefs = normalizeClientPrefs(rawPrefs)
    // Sin la clave (versiones anteriores), sin alias: no hace falta reescribir el archivo por eso.
    const profile = normalizeProfile(rawProfile)
    const marks = normalizeMarks(rawMarks)
    const store = new ClientStore(file, { deviceId, prefs, profile, marks, extra }, 'existing')
    // Si algo no valía (o faltaba), se deja el archivo completo.
    const complete =
      deviceId === rawDeviceId &&
      JSON.stringify(prefs) === JSON.stringify(rawPrefs) &&
      JSON.stringify(marks) === JSON.stringify(rawMarks)
    if (!complete) await store.saveNow()
    return store
  }

  /** Identifica esta instalación del visor ante los anfitriones (emparejamiento). */
  get deviceId(): string {
    return this.deviceIdValue
  }

  getClientPrefs(): ClientPrefs {
    return { ...this.prefs }
  }

  /** Cambio parcial (ya validado); devuelve las preferencias completas. */
  setClientPrefs(patch: Partial<ClientPrefs>): ClientPrefs {
    this.prefs = ClientPrefsSchema.parse(withPatch(this.prefs, patch))
    this.scheduleSave()
    return this.getClientPrefs()
  }

  /** «Perfil» de Ajustes de la app. */
  getProfile(): ClientProfile {
    return { ...this.profile }
  }

  /** Cambia el alias (recortado; vacío o null lo quita). Lanza con el motivo en español si no vale. */
  setProfileAlias(alias: string | null): ClientProfile {
    this.profile = { ...this.profile, alias: ProfileAliasSchema.parse(alias) }
    this.scheduleSave()
    return this.getProfile()
  }

  getMarks(): ClientMarks {
    return { ...this.marks }
  }

  /** Apunta que ya se enseñó el aviso de «tus agentes siguen en segundo plano». */
  markBackgroundNoticeShown(): void {
    if (this.marks.backgroundNoticeShown) return
    this.marks = { ...this.marks, backgroundNoticeShown: true }
    this.scheduleSave()
  }

  /** Apunta que ya se contestó (o se decidió en Ajustes) a «Arrancar con el sistema». */
  markAutostartOfferAnswered(): void {
    if (this.marks.autostartOfferAnswered) return
    this.marks = { ...this.marks, autostartOfferAnswered: true }
    this.scheduleSave()
  }

  /** Guarda ya lo pendiente (al salir). No lanza. */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
      await this.save()
      return
    }
    await this.saving
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.save()
    }, SAVE_DEBOUNCE_MS)
  }

  private content(): string {
    const data = {
      ...this.extra,
      version: CLIENT_FILE_VERSION,
      deviceId: this.deviceIdValue,
      prefs: this.prefs,
      profile: this.profile,
      marks: this.marks
    }
    return `${JSON.stringify(data, null, 2)}\n`
  }

  /** Como `save`, pero lanza si no se puede escribir (al crear el archivo). */
  private async saveNow(): Promise<void> {
    const content = this.content()
    const next = this.saving.then(() => writeFileAtomic(this.file, content))
    this.saving = next.catch(() => undefined)
    await next
  }

  private save(): Promise<void> {
    const content = this.content()
    this.saving = this.saving
      .then(() => writeFileAtomic(this.file, content))
      .catch((error) => console.error('[client] No se pudo guardar client.json:', error))
    return this.saving
  }
}
