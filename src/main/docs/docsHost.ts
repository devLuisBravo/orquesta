// Los docs de esta máquina para los canales `docs:*` del anfitrión: raíces, archivos, vigilancia y ajustes por nivel.

import { promises as fs } from 'node:fs'
import { resolve } from 'node:path'
import type { ConfigLevel } from '@shared/cascade'
import type { DocsLevel, DocsLevelSettings, DocsRoots as DocsRootsResult } from '@shared/docs'
import type { DocsLevelSettingsPatch } from '@shared/ipc'
import type { DocsService } from './docsService'
import type { DocsWatcher } from './docsWatcher'
import { MACHINE_DOCS_EXCLUDED_MESSAGE } from './roots'
import type { DocsRoots } from './roots'

export interface DocsHostDeps {
  roots: DocsRoots
  service: DocsService
  watcher: DocsWatcher
  getDocsLevel(level: ConfigLevel): DocsLevelSettings
  setDocsLevel(level: ConfigLevel, patch: Partial<DocsLevelSettings>): DocsLevelSettings
}

export class DocsHost {
  constructor(private readonly deps: DocsHostDeps) {}

  get service(): DocsService {
    return this.deps.service
  }

  async roots(): Promise<DocsRootsResult> {
    return { roots: await this.deps.roots.list() }
  }

  /** Vigila esas raíces (las que tengan carpeta existente) durante la concesión; [] = nada. */
  async watch(levels: readonly DocsLevel[]): Promise<void> {
    const targets = []
    for (const level of levels) {
      try {
        const root = await this.deps.roots.resolve(level)
        if (root.dir === null) continue
        const st = await fs.stat(root.dir).catch(() => null)
        if (st?.isDirectory()) targets.push({ key: root.key, dir: root.dir, skip: root.skip })
      } catch {
        // Un nivel que ya no existe no se vigila.
      }
    }
    await this.deps.watcher.watch(targets)
  }

  /** Carpeta relativa y casillas de un nivel. En el equipo, la carpeta solo se quita (se elige con diálogo o handle). */
  async setLevel(level: ConfigLevel, patch: DocsLevelSettingsPatch): Promise<DocsLevelSettings> {
    const canonical = (await this.deps.roots.canonical(level)) as ConfigLevel
    if (canonical.kind === 'machine' && patch.dir !== undefined && patch.dir !== null) {
      throw new Error('La carpeta del equipo se elige con el explorador de carpetas.')
    }
    // El repo ya es la carpeta de trabajo del agente: «darles acceso» solo vale en space y equipo.
    const clean = canonical.kind === 'repo' ? { ...patch, grantAccess: false } : patch
    return this.deps.setDocsLevel(canonical, clean)
  }

  /** Carpeta absoluta del equipo (del diálogo nativo local o de un handle ya resuelto). */
  async setMachineDir(path: string): Promise<DocsLevelSettings> {
    const dir = resolve(path)
    if (!this.deps.roots.machineDirAllowed(dir)) throw new Error(MACHINE_DOCS_EXCLUDED_MESSAGE)
    const st = await fs.stat(dir).catch(() => null)
    if (!st?.isDirectory()) throw new Error('Esa carpeta no existe.')
    return this.deps.setDocsLevel({ kind: 'machine' }, { dir })
  }

  close(): Promise<void> {
    return this.deps.watcher.close()
  }
}
