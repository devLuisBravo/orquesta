import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { waitForState, type Subscribable } from './waitFor'

function fakeStore<S>(initial: S): Subscribable<S> & { set(next: S): void; listeners(): number } {
  let state = initial
  const listeners = new Set<(s: S) => void>()
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      state = next
      for (const l of [...listeners]) l(state)
    },
    listeners: () => listeners.size
  }
}

describe('waitForState', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('resuelve true al momento si ya se cumple, sin suscribirse', async () => {
    const store = fakeStore({ alive: false })
    await expect(waitForState(store, (s) => !s.alive, 1000)).resolves.toBe(true)
    expect(store.listeners()).toBe(0)
  })

  it('resuelve true cuando el estado pasa a cumplirlo y se desuscribe', async () => {
    const store = fakeStore({ alive: true })
    const waiting = waitForState(store, (s) => !s.alive, 1000)
    store.set({ alive: true })
    expect(store.listeners()).toBe(1)
    store.set({ alive: false })
    await expect(waiting).resolves.toBe(true)
    expect(store.listeners()).toBe(0)
  })

  it('resuelve false al agotar el tiempo y se desuscribe', async () => {
    const store = fakeStore({ alive: true })
    const waiting = waitForState(store, (s) => !s.alive, 1000)
    vi.advanceTimersByTime(999)
    expect(store.listeners()).toBe(1)
    vi.advanceTimersByTime(1)
    await expect(waiting).resolves.toBe(false)
    expect(store.listeners()).toBe(0)
    store.set({ alive: false })
  })
})
