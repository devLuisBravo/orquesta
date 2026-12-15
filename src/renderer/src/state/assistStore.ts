// Assist en la interfaz: su estado en cada máquina que lo admite (`hasAssist`), la casa (la que lo tiene activado) y
// las llamadas a su anfitrión. El agente de Assist llega por `agent:update` como cualquiera (en `useStore.agents`);
// aquí solo lo de `assist:*`. «Visto» que marca Assist (`assist:seen`) se aplica como si lo marcaras tú.
import { create } from 'zustand'
import type { AssistConfigPatch, AssistState } from '@shared/assist'
import type { MachineApi } from '@shared/ipc'
import { hasAssist } from '@shared/protocol'
import type { MachineInfo } from '@shared/types'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { homeMachineId, homesToDisable } from '@renderer/lib/assist'
import { machineKey, orderMachines } from '@renderer/lib/machines'
import { useStore } from './store'

export interface AssistStoreState {
  /** Estado de Assist en cada máquina conectada que lo admite, por `machineId`. */
  states: Record<string, AssistState>
  /** Error de la última llamada (se ve donde se hizo); null = ninguno. */
  error: string | null
  busy: boolean
  clearError(): void
}

export const useAssistStore = create<AssistStoreState>((set) => ({
  states: {},
  error: null,
  busy: false,
  clearError: () => set({ error: null })
}))

function setState(machineId: string, state: AssistState): void {
  useAssistStore.setState((s) => ({ states: { ...s.states, [machineId]: state } }))
}

/** Las máquinas conectadas que pueden tener Assist, en el orden de la interfaz. */
export function assistCapableMachines(machines: readonly MachineInfo[]): MachineInfo[] {
  return orderMachines(machines).filter((m) => m.status === 'online' && hasAssist(m.hostCaps))
}

/** Máquina casa (la que lo tiene activado), en el orden de la interfaz; null si no está activado en ninguna. */
export function currentHome(): string | null {
  const order = orderMachines(useStore.getState().machines).map((m) => m.machineId)
  return homeMachineId(useAssistStore.getState().states, order)
}

/** La casa y su estado (para los componentes). */
export function useAssistHome(): { machineId: string; state: AssistState } | null {
  const states = useAssistStore((s) => s.states)
  const machines = useStore((s) => s.machines)
  const id = homeMachineId(
    states,
    orderMachines(machines).map((m) => m.machineId)
  )
  return id && states[id] ? { machineId: id, state: states[id] } : null
}

/** La clave (`machineId|id`) del agente de Assist de hoy en la casa; null si aún no hay conversación. */
export function assistAgentKey(home: { machineId: string; state: AssistState } | null): string | null {
  return home?.state.agentId ? machineKey(home.machineId, home.state.agentId) : null
}

/**
 * Una llamada a Assist en esa máquina: guarda el estado que devuelve o, si falla, el error. Devuelve el estado o null.
 */
export async function assistCall(
  machineId: string,
  call: (api: MachineApi['assist']) => Promise<AssistState>
): Promise<AssistState | null> {
  useAssistStore.setState({ busy: true, error: null })
  try {
    const state = await call(machineApi(machineId).assist)
    setState(machineId, state)
    return state
  } catch (err) {
    useAssistStore.setState({ error: errorMessage(err) })
    return null
  } finally {
    useAssistStore.setState({ busy: false })
  }
}

/**
 * Activa Assist en `machineId` con esa configuración. Si estaba activado en otra máquina, antes se apaga allí: un solo
 * Assist por usuario.
 */
export async function enableAssist(machineId: string, patch: AssistConfigPatch): Promise<boolean> {
  for (const other of homesToDisable(useAssistStore.getState().states, machineId)) {
    if (!(await assistCall(other, (api) => api.configure({ enabled: false })))) return false
  }
  return (await assistCall(machineId, (api) => api.configure({ ...patch, enabled: true }))) !== null
}

/** Apaga Assist en su casa. */
export async function disableAssist(): Promise<boolean> {
  const home = currentHome()
  if (!home) return true
  return (await assistCall(home, (api) => api.configure({ enabled: false }))) !== null
}

/**
 * Sigue a Assist en cada máquina conectada que lo admite: su estado al conectar y después por `assist:changed`, y
 * «visto» por `assist:seen`. Devuelve la baja.
 */
export function connectAssist(): () => void {
  const connected = new Map<string, () => void>()

  const attach = (machineId: string): (() => void) => {
    const api = machineApi(machineId).assist
    let alive = true
    const offChanged = api.onChanged((state) => setState(machineId, state))
    const offSeen = api.onSeen(({ agentId }) => useStore.getState().markAgentSeen(machineKey(machineId, agentId)))
    api
      .get()
      .then((state) => {
        if (alive) setState(machineId, state)
      })
      .catch(() => undefined)
    return () => {
      alive = false
      offChanged()
      offSeen()
      useAssistStore.setState((s) => {
        if (!(machineId in s.states)) return {}
        const states = { ...s.states }
        delete states[machineId]
        return { states }
      })
    }
  }

  const sync = (machines: readonly MachineInfo[]): void => {
    const want = new Set(assistCapableMachines(machines).map((m) => m.machineId))
    for (const id of want) if (!connected.has(id)) connected.set(id, attach(id))
    for (const [id, off] of connected) {
      if (!want.has(id)) {
        off()
        connected.delete(id)
      }
    }
  }

  sync(useStore.getState().machines)
  const unsubscribe = useStore.subscribe((state, prev) => {
    if (state.machines !== prev.machines) sync(state.machines)
  })
  return () => {
    unsubscribe()
    for (const off of connected.values()) off()
    connected.clear()
  }
}
