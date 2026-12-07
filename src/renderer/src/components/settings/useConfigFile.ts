import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConfigFileRef, ConfigFileSnapshot } from '@shared/config'
import { errorMessage, localMachineId, machineApi } from '@renderer/lib/api'
import { useSettingsStore } from '@renderer/state/settingsStore'

export interface ConfigFileState {
  /** Lo leído de disco y que el editor toma como base; null mientras carga. */
  snap: ConfigFileSnapshot | null
  /** Sube cada vez que cambia la base: úsalo como `key` del editor para reiniciar su borrador. */
  version: number
  error: string | null
  /** Versión nueva en disco que llegó con cambios sin guardar en el editor. */
  external: ConfigFileSnapshot | null
  /** El editor informa de si tiene cambios sin guardar. */
  setDirty(dirty: boolean): void
  /** Vuelve a leer y reinicia el editor (tras guardar, o «Recargar»). */
  reload(): Promise<void>
  /** «Mantener mis cambios»: se descarta el aviso; al guardar, la vista previa usa lo de disco. */
  keepMine(): void
}

interface InnerState {
  snap: ConfigFileSnapshot | null
  version: number
  error: string | null
  external: ConfigFileSnapshot | null
}

/**
 * Lee un archivo de configuración (en la máquina de la vista de ajustes abierta) y lo vuelve a leer cuando main
 * avisa de cambios. Si llega una
 * versión distinta y el editor tiene cambios sin guardar, no la aplica: la deja en `external`.
 * Monta el componente con `key` del archivo para que el estado no se mezcle entre archivos.
 */
export function useConfigFile(projectPath: string, fileRef: ConfigFileRef): ConfigFileState {
  const refKey = JSON.stringify(fileRef)
  const changeTick = useSettingsStore((s) => s.changeTick)
  const machineId = useSettingsStore((s) => s.openFor?.machineId) ?? localMachineId()
  const dirtyRef = useRef(false)
  const [state, setState] = useState<InnerState>({ snap: null, version: 0, error: null, external: null })

  useEffect(() => {
    let cancelled = false
    machineApi(machineId)
      .config.read(projectPath, JSON.parse(refKey) as ConfigFileRef)
      .then((snap) => {
        if (cancelled) return
        setState((prev) => {
          if (prev.snap && prev.snap.hash === snap.hash && prev.snap.exists === snap.exists) {
            return prev.error ? { ...prev, error: null } : prev
          }
          if (prev.snap && dirtyRef.current) return { ...prev, error: null, external: snap }
          return { snap, version: prev.version + 1, error: null, external: null }
        })
      })
      .catch((err: unknown) => {
        if (!cancelled) setState((prev) => ({ ...prev, error: errorMessage(err) }))
      })
    return () => {
      cancelled = true
    }
  }, [machineId, projectPath, refKey, changeTick])

  const setDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty
  }, [])

  const reload = useCallback(async () => {
    try {
      const snap = await machineApi(machineId).config.read(projectPath, JSON.parse(refKey) as ConfigFileRef)
      dirtyRef.current = false
      setState((prev) => ({ snap, version: prev.version + 1, error: null, external: null }))
    } catch (err) {
      setState((prev) => ({ ...prev, error: errorMessage(err) }))
    }
  }, [machineId, projectPath, refKey])

  const keepMine = useCallback(() => setState((prev) => ({ ...prev, external: null })), [])

  return { ...state, setDirty, reload, keepMine }
}
