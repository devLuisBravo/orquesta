// La bienvenida (a pantalla completa, en lugar de las columnas): se ve mientras no hay ningún space de ninguna
// máquina. Si el usuario la empieza a preparar (elige la carpeta o va a conectar una máquina), sigue a la vista hasta
// que pulsa «Empezar», aunque ya haya spaces: así puede terminar los demás pasos. Los spaces que llegan solos (una
// máquina que conecta al arrancar) la cierran como siempre. Solo en memoria.
import { create } from 'zustand'
import { useStore } from './store'

interface WelcomeState {
  /** La bienvenida sigue abierta hasta «Empezar». */
  held: boolean
  /** Lo hace la propia bienvenida antes de algo que puede añadir spaces. */
  hold(): void
  /** «Empezar». */
  finish(): void
}

export const useWelcomeStore = create<WelcomeState>()((set) => ({
  held: false,
  hold: () => set((s) => (s.held ? s : { held: true })),
  finish: () => set((s) => (s.held ? { held: false } : s))
}))

/** ¿Se ve la bienvenida? (en vez de las columnas y el centro). */
export function useWelcomeVisible(): boolean {
  const empty = useStore((s) => s.initialized && s.spaces.length === 0)
  const held = useWelcomeStore((s) => s.held)
  return empty || held
}
