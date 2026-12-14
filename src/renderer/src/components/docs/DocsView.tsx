import { useEffect } from 'react'
import { docsLevelKey } from '@shared/docs'
import type { DocsLevel } from '@shared/docs'
import { machineApi } from '@renderer/lib/api'
import { rootId, useDocsStore } from '@renderer/state/docsStore'
import { DocPane } from './DocPane'
import { DocsSidebar, useDocsMachines } from './DocsSidebar'
import './docs.css'

/** Renovación de la concesión de vigilancia (la de main dura 10 s). */
const WATCH_RENEW_MS = 5000

/** Raíces de una máquina a vigilar: las desplegadas y la de la nota abierta. */
function watchedLevels(machineId: string): DocsLevel[] {
  const s = useDocsStore.getState()
  const out = new Map<string, DocsLevel>()
  for (const root of s.roots[machineId] ?? []) {
    if (root.exists && s.expanded[rootId(machineId, root.key)]) out.set(root.key, root.level)
  }
  if (s.open?.machineId === machineId) out.set(docsLevelKey(s.open.level), s.open.level)
  return [...out.values()]
}

/**
 * Vista «Docs» (Ctrl+4): a la izquierda los niveles de cada máquina con su carpeta; en el centro la nota. Mientras
 * está abierta, vigila las raíces desplegadas (concesión renovada cada 5 s); al cerrarla, nada.
 */
export function DocsView(): React.JSX.Element {
  const machines = useDocsMachines()
  const ids = machines.map((m) => m.machineId).join('\n')

  useEffect(() => {
    const list = ids === '' ? [] : ids.split('\n')
    for (const id of list) void useDocsStore.getState().loadRoots(id)
    const offs = list.map((id) => machineApi(id).docs.onChanged((event) => useDocsStore.getState().onChanged(id, event)))
    const renew = (): void => {
      for (const id of list) void machineApi(id).docs.watch(watchedLevels(id)).catch(() => undefined)
    }
    renew()
    const timer = setInterval(renew, WATCH_RENEW_MS)
    // Al desplegar o abrir algo, que se vigile ya (sin esperar a la siguiente renovación).
    const unsub = useDocsStore.subscribe((s, prev) => {
      if (s.expanded !== prev.expanded || s.open !== prev.open || s.roots !== prev.roots) renew()
    })
    return () => {
      clearInterval(timer)
      unsub()
      for (const off of offs) off()
      for (const id of list) void machineApi(id).docs.watch([]).catch(() => undefined)
    }
  }, [ids])

  return (
    <div className="dx-view absolute inset-0 z-10">
      <DocsSidebar />
      <DocPane />
    </div>
  )
}
