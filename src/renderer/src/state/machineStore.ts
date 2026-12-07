// Conexión de la ventana con el anfitrión de esta máquina (evento del visor `machineStatus`). Al volver la
// conexión, main recarga la interfaz: aquí solo hace falta saber cuándo se ha perdido.
import { create } from 'zustand'
import { getApi } from '@renderer/lib/api'

interface MachineState {
  /** false: sin conexión con el anfitrión de este equipo (main reintenta). */
  hostOnline: boolean
}

export const useMachineStore = create<MachineState>(() => ({ hostOnline: true }))

export function connectMachineStatus(): () => void {
  return getApi().app.onMachineStatus(({ online }) => useMachineStore.setState({ hostOnline: online }))
}
