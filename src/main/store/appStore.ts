// Persistencia de la app: `orquesta.json` en userData, validado con zod y con escritura atómica.

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { AgentRecordSchema, SpaceSchema } from '@shared/schemas'
import type { AgentRecord, Space, SpacesState } from '@shared/types'

export const STORE_FILE = 'orquesta.json'
const SAVE_DEBOUNCE_MS = 300
const RENAME_RETRIES = 10
const RENAME_RETRY_DELAY_MS = 50

const StoreFileSchema = z.object({
  version: z.literal(1),
  spaces: z.array(SpaceSchema),
  activeSpaceId: z.string().nullable(),
  agents: z.array(AgentRecordSchema)
})

export type StoreData = z.infer<typeof StoreFileSchema>

export function emptyStoreData(): StoreData {
  return { version: 1, spaces: [], activeSpaceId: null, agents: [] }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function isRetryableFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

/** Escribe en un temporal y lo renombra encima. En Windows reintenta si el antivirus o un indexador bloquean el archivo. */
export async function writeFileAtomic(file: string, content: string): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  await fs.writeFile(tmp, content, 'utf8')
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, file)
      return
    } catch (error) {
      if (attempt < RENAME_RETRIES && isRetryableFsError(error)) {
        await sleep(RENAME_RETRY_DELAY_MS * (attempt + 1))
        continue
      }
      await fs.rm(tmp, { force: true }).catch(() => undefined)
      throw error
    }
  }
}

function timestampForFile(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

export class AppStore {
  private data: StoreData = emptyStoreData()
  private saveTimer: NodeJS.Timeout | null = null
  private saving: Promise<void> = Promise.resolve()
  readonly file: string

  constructor(dir: string) {
    this.file = join(dir, STORE_FILE)
  }

  /** Carga el archivo. Si está corrupto, lo aparta como `orquesta.json.corrupt-<fecha>` y empieza vacío. */
  async load(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.data = emptyStoreData()
        return
      }
      throw error
    }

    try {
      this.data = StoreFileSchema.parse(JSON.parse(raw))
    } catch (error) {
      const backup = `${this.file}.corrupt-${timestampForFile(new Date())}`
      console.warn(`[appStore] ${STORE_FILE} no es válido; se copia a ${backup} y se empieza vacío.`, error)
      await fs.copyFile(this.file, backup).catch((e) => console.error('[appStore] No se pudo copiar el archivo corrupto:', e))
      this.data = emptyStoreData()
      return
    }

    // Lo que estaba vivo en la ejecución anterior ya no lo está.
    let changed = false
    for (const agent of this.data.agents) {
      if (agent.lastStatus === 'running' || agent.lastStatus === 'closing') {
        agent.lastStatus = 'closed'
        changed = true
      }
    }
    if (this.data.activeSpaceId && !this.data.spaces.some((s) => s.id === this.data.activeSpaceId)) {
      this.data.activeSpaceId = null
      changed = true
    }
    if (changed) this.scheduleSave()
  }

  getSpacesState(): SpacesState {
    return { spaces: this.data.spaces.map((s) => ({ ...s })), activeSpaceId: this.data.activeSpaceId }
  }

  getSpace(id: string): Space | undefined {
    return this.data.spaces.find((s) => s.id === id)
  }

  getSpaces(): Space[] {
    return this.data.spaces
  }

  addSpace(space: Space): void {
    this.data.spaces.push(space)
    this.scheduleSave()
  }

  removeSpace(id: string): void {
    this.data.spaces = this.data.spaces.filter((s) => s.id !== id)
    if (this.data.activeSpaceId === id) this.data.activeSpaceId = this.data.spaces[0]?.id ?? null
    this.scheduleSave()
  }

  setActiveSpace(id: string | null): void {
    this.data.activeSpaceId = id
    this.scheduleSave()
  }

  getAgents(): AgentRecord[] {
    return this.data.agents
  }

  upsertAgent(record: AgentRecord): void {
    const copy = structuredClone(record)
    const i = this.data.agents.findIndex((a) => a.id === record.id)
    if (i === -1) this.data.agents.push(copy)
    else this.data.agents[i] = copy
    this.scheduleSave()
  }

  scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.save()
    }, SAVE_DEBOUNCE_MS)
  }

  /** Guarda ya lo pendiente (al salir de la app). */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
      await this.save()
    } else {
      await this.saving
    }
  }

  private save(): Promise<void> {
    const content = JSON.stringify(this.data, null, 2)
    // Las escrituras van en cola para que un rename no adelante a otro.
    this.saving = this.saving
      .then(() => writeFileAtomic(this.file, content))
      .catch((error) => console.error('[appStore] No se pudo guardar:', error))
    return this.saving
  }
}
