// Lo de las otras máquinas que toca el store de la interfaz: plegar una máquina en la columna (al momento, y se
// guarda en `machines.json`), ocultar spaces, quitar una máquina (también su última foto) y guardar la última foto
// de las conectadas para verla sin conexión la próxima vez que se abra la app.
import type { MachineInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { isSpaceHidden, MACHINE_CACHE_KEY, parseMachineKey } from '@renderer/lib/machines'
import { readMachineCache, saveMachineSnapshot, useStore } from './store'

/** Como mucho una foto de cada máquina conectada en este tiempo (y siempre al cerrar la ventana). */
export const SNAPSHOT_SAVE_MS = 10_000

function patchMachine(machineId: string, patch: Partial<MachineInfo>): void {
  useStore.setState((state) => ({
    machines: state.machines.map((m) => (m.machineId === machineId ? { ...m, ...patch } : m))
  }))
}

/** Pliega o despliega una máquina en la columna izquierda: al momento y guardado (si falla, vuelve como estaba). */
export async function toggleMachineCollapsed(machine: MachineInfo): Promise<void> {
  const collapsed = !machine.collapsed
  patchMachine(machine.machineId, { collapsed })
  try {
    await getApi().machines.setCollapsed(machine.machineId, collapsed)
  } catch (err) {
    patchMachine(machine.machineId, { collapsed: !collapsed })
    useStore.getState().setNotice(`No se pudo guardar: ${errorMessage(err)}`)
  }
}

/** Oculta esos spaces de una remota. Si el activo queda oculto, se deja de mostrar. */
export async function setHiddenSpaces(machineId: string, spaceIds: string[]): Promise<void> {
  await getApi().machines.setHiddenSpaces(machineId, spaceIds)
  const state = useStore.getState()
  const machine = state.machines.find((m) => m.machineId === machineId)
  if (machine?.remote) patchMachine(machineId, { remote: { ...machine.remote, hiddenSpaces: [...new Set(spaceIds)] } })
  const active = state.activeSpaceKey ? parseMachineKey(state.activeSpaceKey) : null
  if (active?.machineId === machineId && isSpaceHidden({ machineId, id: active.id }, useStore.getState().machines)) {
    useStore.setState({ activeSpaceKey: null, projects: [] })
  }
}

/** La última foto guardada de una máquina, fuera (al quitarla de la lista). */
export function forgetMachineSnapshot(machineId: string): void {
  const cache = readMachineCache()
  if (!(machineId in cache)) return
  delete cache[machineId]
  try {
    localStorage.setItem(MACHINE_CACHE_KEY, JSON.stringify(cache))
  } catch {
    // Sin acceso: se queda, y no se usa porque la máquina ya no está en la lista.
  }
}

/** «Quitar» una máquina de la lista (en esa máquina no se toca nada), y su última foto. */
export async function removeMachine(machineId: string): Promise<void> {
  await getApi().machines.remove(machineId)
  forgetMachineSnapshot(machineId)
}

/** Guarda la foto de cada remota conectada. */
function saveOnlineSnapshots(): void {
  for (const machine of useStore.getState().machines) {
    if (!machine.isLocal && machine.status === 'online') saveMachineSnapshot(machine.machineId)
  }
}

/**
 * La última foto de las remotas conectadas, al día: como mucho cada `SNAPSHOT_SAVE_MS` mientras cambian sus spaces,
 * agentes o servidores, y al cerrar la ventana. Así, al abrir la app con una sin conexión, se ve lo último que hubo.
 * (Al perder la conexión ya la guarda el store.) Devuelve la baja.
 */
export function connectMachineSnapshots(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const unsubscribe = useStore.subscribe((state, prev) => {
    if (state.spaces === prev.spaces && state.agents === prev.agents && state.servers === prev.servers) return
    if (timer || !state.machines.some((m) => !m.isLocal && m.status === 'online')) return
    timer = setTimeout(() => {
      timer = null
      saveOnlineSnapshots()
    }, SNAPSHOT_SAVE_MS)
  })
  window.addEventListener('beforeunload', saveOnlineSnapshots)
  return () => {
    if (timer) clearTimeout(timer)
    unsubscribe()
    window.removeEventListener('beforeunload', saveOnlineSnapshots)
  }
}
