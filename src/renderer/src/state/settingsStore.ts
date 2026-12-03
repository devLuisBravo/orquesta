// Estado de los ajustes del proyecto (Fase 4). Lo amplía ui-settings; ui-panes solo lee `openFor`.
import { create } from 'zustand'

export interface SettingsState {
  /** Proyecto cuyos ajustes se ven en el centro; null = el centro muestra las terminales. */
  openFor: string | null
  /** Sección abierta (la define ui-settings). */
  section: string | null
  open(projectPath: string, section?: string | null): void
  close(): void
}

export const useSettingsStore = create<SettingsState>((set) => ({
  openFor: null,
  section: null,
  open: (projectPath, section = null) => set({ openFor: projectPath, section }),
  close: () => set({ openFor: null, section: null })
}))
