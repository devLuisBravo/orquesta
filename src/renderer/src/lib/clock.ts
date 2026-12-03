import { useSyncExternalStore } from 'react'

/**
 * Reloj compartido para los tiempos relativos ("trabajando · 4m") y las ventanas de límites vencidas.
 * Un único intervalo para toda la app, que solo corre mientras haya algún componente suscrito.
 */
const TICK_MS = 20_000

let now = Date.now()
let timer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (timer === null) {
    now = Date.now()
    timer = setInterval(() => {
      now = Date.now()
      for (const l of listeners) l()
    }, TICK_MS)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
}

function getSnapshot(): number {
  return now
}

/** Hora actual (ms), actualizada cada 20 s. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, getSnapshot)
}
