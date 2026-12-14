// Estado de la copia en GitHub de un repo: lo pide al anfitrión de su máquina y sigue `backup:changed`. Solo con
// `CAP_BACKUP` en ese anfitrión (si no, null y no pide nada).
import { useCallback, useEffect, useState } from 'react'
import type { BackupRepoStatus } from '@shared/backup'
import { hasBackup } from '@shared/protocol'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { backupSummary, sameRepo } from '@renderer/lib/backup'
import type { SectionStatus } from '@renderer/lib/settings/sections'
import { useNow } from '@renderer/lib/clock'
import { useStore } from '@renderer/state/store'

/** ¿Tiene el anfitrión de esa máquina la copia en GitHub? */
export function useHasBackup(machineId: string | null | undefined): boolean {
  return useStore((s) => (machineId ? hasBackup(s.machines.find((m) => m.machineId === machineId)?.hostCaps) : false))
}

export interface BackupStatusState {
  status: BackupRepoStatus | null
  error: string | null
  /** Pone el estado que devolvió una acción (sin esperar al evento). */
  apply(status: BackupRepoStatus): void
  reload(): void
}

export function useBackupStatus(machineId: string | null | undefined, projectPath: string | null | undefined): BackupStatusState {
  const enabled = useHasBackup(machineId)
  const windows = useStore((s) => (machineId ? s.windowsOf(machineId) : false))
  const [tick, setTick] = useState(0)
  // Lo cargado va con la clave de su repo: al cambiar de repo, lo de antes no vale (sin vaciarlo en el efecto).
  const key = enabled && machineId && projectPath ? `${machineId}|${projectPath}|${tick}` : null
  const [loaded, setLoaded] = useState<{ key: string; status: BackupRepoStatus | null; error: string | null } | null>(null)

  useEffect(() => {
    if (!key || !machineId || !projectPath) return
    const api = machineApi(machineId)
    let alive = true
    api.backup
      .status(projectPath)
      .then((value) => alive && setLoaded({ key, status: value, error: null }))
      .catch((err: unknown) => alive && setLoaded({ key, status: null, error: errorMessage(err) }))
    const off = api.backup.onChanged((value) => {
      if (alive && sameRepo(value.projectPath, projectPath, windows)) setLoaded({ key, status: value, error: null })
    })
    return () => {
      alive = false
      off()
    }
  }, [key, machineId, projectPath, windows])

  const current = loaded && loaded.key === key ? loaded : null
  const status = current?.status ?? null
  const error = current?.error ?? null
  const apply = useCallback((value: BackupRepoStatus) => {
    if (key) setLoaded({ key, status: value, error: null })
  }, [key])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  return { status, error, apply, reload }
}

/** Estado de «Copia en GitHub» en el índice de ajustes (null sin la capacidad o mientras carga). */
export function useBackupSectionStatus(machineId: string, projectPath: string | null): SectionStatus | null {
  const { status } = useBackupStatus(machineId, projectPath)
  const now = useNow()
  if (!status) return null
  const { text, tone } = backupSummary(status, now)
  return { text, tone: tone === 'error' ? 'error' : tone === 'ok' || tone === 'warn' ? 'ok' : 'empty' }
}
