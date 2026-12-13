// Disponibilidad de las máquinas (`machine:availability`): la última lectura de cada una. Como la salud: cada máquina de
// la lista se escucha desde que aparece y, al conectarse, se pide lo que ya tiene (`availability:get`). Una máquina con
// una versión antigua no tiene el canal, y una que no es Windows no tiene lectura: no se guarda nada y la interfaz no
// enseña la sección. Se lee poco (cada 15 min o al cambiar algo).

import { create } from 'zustand'
import { parseMachineAvailability } from '@shared/availability'
import type { MachineAvailability, PowerChange } from '@shared/availability'
import type { MachineInfo } from '@shared/types'
import { machineApi } from '@renderer/lib/api'
import { useStore } from './store'

interface AvailabilityState {
  byMachine: Record<string, MachineAvailability>
}

export const useAvailabilityStore = create<AvailabilityState>(() => ({ byMachine: {} }))

/** La disponibilidad de una máquina; null sin datos (versión antigua, no Windows o aún sin leer). */
export function useMachineAvailability(machineId: string): MachineAvailability | null {
  return useAvailabilityStore((s) => s.byMachine[machineId] ?? null)
}

function apply(machineId: string, value: MachineAvailability): void {
  useAvailabilityStore.setState((state) => {
    const previous = state.byMachine[machineId]
    // Una lectura más vieja que la que hay (llegó tarde por `get`) no la sustituye.
    if (previous && previous.at > value.at) return state
    return { byMachine: { ...state.byMachine, [machineId]: value } }
  })
}

/** Lo que ya tiene la máquina (al conectarse). Sin el canal (versión antigua), nada. */
async function seed(machineId: string): Promise<void> {
  try {
    const value = parseMachineAvailability(await machineApi(machineId).availability.get())
    if (value) apply(machineId, value)
  } catch {
    // Versión antigua («Canal desconocido») o sin conexión: sin sección.
  }
}

/** Aplica el perfil oficina con el plan que se enseñó; lanza con el mensaje del anfitrión si no pudo. */
export async function applyOfficeProfile(machineId: string, plan: PowerChange[]): Promise<void> {
  const value = parseMachineAvailability(await machineApi(machineId).availability.applyOffice(plan))
  if (value) apply(machineId, value)
}

/** Vuelve a la energía de antes del perfil con el plan que se enseñó; lanza si no pudo. */
export async function restorePowerProfile(machineId: string, plan: PowerChange[]): Promise<void> {
  const value = parseMachineAvailability(await machineApi(machineId).availability.restore(plan))
  if (value) apply(machineId, value)
}

/** Escucha la disponibilidad de cada máquina de la lista. Devuelve la baja. */
export function connectAvailability(): () => void {
  const listening = new Map<string, () => void>()
  const online = new Set<string>()

  const sync = (machines: readonly MachineInfo[]): void => {
    for (const machine of machines) {
      const id = machine.machineId
      if (!listening.has(id)) {
        try {
          listening.set(
            id,
            machineApi(id).availability.onChange((payload) => {
              const value = parseMachineAvailability(payload)
              if (value) apply(id, value)
            })
          )
        } catch {
          // Sin preload: nada que escuchar.
        }
      }
      if (machine.status === 'online' && !online.has(id)) {
        online.add(id)
        void seed(id)
      } else if (machine.status !== 'online') {
        online.delete(id)
      }
    }
    for (const [id, off] of listening) {
      if (machines.some((m) => m.machineId === id)) continue
      off()
      listening.delete(id)
      online.delete(id)
      useAvailabilityStore.setState((state) => {
        const byMachine = { ...state.byMachine }
        delete byMachine[id]
        return { byMachine }
      })
    }
  }

  sync(useStore.getState().machines)
  const unsubscribe = useStore.subscribe((state, previous) => {
    if (state.machines !== previous.machines) sync(state.machines)
  })
  return () => {
    unsubscribe()
    for (const off of listening.values()) off()
    listening.clear()
  }
}
