/** Lo mínimo de un store (zustand o similar) para esperar a que cumpla una condición. */
export interface Subscribable<S> {
  getState(): S
  subscribe(listener: (state: S) => void): () => void
}

/**
 * Espera a que el estado cumpla `done`: resuelve `true` en cuanto lo cumple (también si ya lo cumplía) y
 * `false` si pasa `timeoutMs` sin cumplirlo. Siempre se desuscribe.
 */
export function waitForState<S>(store: Subscribable<S>, done: (state: S) => boolean, timeoutMs: number): Promise<boolean> {
  if (done(store.getState())) return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unsubscribe()
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    const unsubscribe = store.subscribe((state) => {
      if (done(state)) finish(true)
    })
    // Por si cambió entre la primera comprobación y la suscripción.
    if (done(store.getState())) finish(true)
  })
}
