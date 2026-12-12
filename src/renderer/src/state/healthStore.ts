// Salud de las máquinas (`machine:health`): la última muestra y la gráfica de cada una. Cada máquina de la lista se
// escucha desde que aparece; al conectarse, se pide lo que ya tiene (`health:get`: última muestra y gráfica). Una
// máquina con una versión antigua no tiene el canal: no se guarda nada y la interfaz no enseña el indicador.
//
// Las muestras llegan cada 30 s; mientras la tarjeta o el detalle de una máquina están abiertos (`useHealthWatch`),
// cada pocos segundos.

import { useEffect } from 'react'
import { create } from 'zustand'
import { HEALTH_WATCH_RENEW_MS, healthPointOf, parseHealthSnapshot, parseMachineHealth } from '@shared/health'
import type { HealthPoint, MachineHealth } from '@shared/health'
import type { MachineInfo } from '@shared/types'
import { machineApi } from '@renderer/lib/api'
import { appendHealthPoint } from '@renderer/lib/health'
import { useStore } from './store'

export interface MachineHealthState {
  current: MachineHealth
  history: HealthPoint[]
}

interface HealthState {
  byMachine: Record<string, MachineHealthState>
}

export const useHealthStore = create<HealthState>(() => ({ byMachine: {} }))

/** La salud de una máquina; null sin datos (versión antigua o aún sin muestra). */
export function useMachineHealth(machineId: string): MachineHealthState | null {
  return useHealthStore((s) => s.byMachine[machineId] ?? null)
}

function applySample(machineId: string, sample: MachineHealth): void {
  useHealthStore.setState((state) => {
    const previous = state.byMachine[machineId]
    // Una muestra más vieja que la que hay (llegó tarde por `get`) no la sustituye.
    if (previous && previous.current.at > sample.at) return state
    const history = appendHealthPoint(previous?.history ?? [], healthPointOf(sample))
    return { byMachine: { ...state.byMachine, [machineId]: { current: sample, history } } }
  })
}

/** Lo que ya tiene la máquina (al conectarse). Sin el canal (versión antigua), nada. */
async function seed(machineId: string): Promise<void> {
  try {
    const snapshot = parseHealthSnapshot(await machineApi(machineId).health.get())
    if (!snapshot?.current) return
    const current = snapshot.current
    useHealthStore.setState((state) => {
      const previous = state.byMachine[machineId]
      if (previous && previous.current.at >= current.at) return state
      return { byMachine: { ...state.byMachine, [machineId]: { current, history: snapshot.history } } }
    })
  } catch {
    // Versión antigua («Canal desconocido») o sin conexión: sin indicador.
  }
}

/** Escucha la salud de cada máquina de la lista. Devuelve la baja. */
export function connectHealth(): () => void {
  const listening = new Map<string, () => void>()
  const online = new Set<string>()

  const sync = (machines: readonly MachineInfo[]): void => {
    for (const machine of machines) {
      const id = machine.machineId
      if (!listening.has(id)) {
        try {
          listening.set(
            id,
            machineApi(id).health.onSample((payload) => {
              const sample = parseMachineHealth(payload)
              if (sample) applySample(id, sample)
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
      useHealthStore.setState((state) => {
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

/** Mientras `active`, muestras rápidas de esa máquina (renueva el alquiler de `health:watch`). */
export function useHealthWatch(machineId: string, active: boolean): void {
  useEffect(() => {
    if (!active) return
    const watch = (): void => {
      machineApi(machineId)
        .health.watch()
        .catch(() => undefined)
    }
    watch()
    const timer = setInterval(watch, HEALTH_WATCH_RENEW_MS)
    return () => clearInterval(timer)
  }, [machineId, active])
}
