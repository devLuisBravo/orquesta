// Estado de la vista «Agentes» del centro: tarjeta seleccionada, minimodal abierto, borradores de respuesta y filtros.
// Aparte del store principal: escribir en un borrador no recalcula paneles ni repinta nada más que la
// tarjeta (✎) y el cuadro de respuesta. Sobrevive a cambiar de vista; solo en memoria.
import { create } from 'zustand'
import { withDraft, type Drafts } from '@renderer/lib/agentsView'
import { NO_FILTER, type AgentFilter } from '@renderer/lib/agentsList'

interface AgentsViewState {
  /** Tarjeta seleccionada (la del foco del teclado); null o una que ya no está = la primera. */
  selectedId: string | null
  /** Agente del minimodal abierto (va ligado a ese id, cambie lo que cambie su tarjeta); null si no hay. */
  openId: string | null
  /** Borrador de respuesta de cada agente: se conserva al cerrar el minimodal y al cambiar de vista. */
  drafts: Drafts
  /** Filtros y búsqueda (solo se ven y se aplican con muchos agentes). */
  filter: AgentFilter
  select(agentId: string | null): void
  /** Abre el minimodal de ese agente (y lo selecciona). Solo hay uno abierto. */
  open(agentId: string): void
  close(): void
  /** Clic en una tarjeta: abre su minimodal o, si ya era el abierto, lo cierra. */
  toggle(agentId: string): void
  setDraft(agentId: string, text: string): void
  setFilter(patch: Partial<AgentFilter>): void
  clearFilter(): void
}

export const useAgentsViewStore = create<AgentsViewState>()((set) => ({
  selectedId: null,
  openId: null,
  drafts: {},
  filter: NO_FILTER,
  select: (agentId) => set((s) => (s.selectedId === agentId ? s : { selectedId: agentId })),
  open: (agentId) => set({ openId: agentId, selectedId: agentId }),
  close: () => set((s) => (s.openId === null ? s : { openId: null })),
  toggle: (agentId) =>
    set((s) => (s.openId === agentId ? { openId: null } : { openId: agentId, selectedId: agentId })),
  setDraft: (agentId, text) =>
    set((s) => {
      const drafts = withDraft(s.drafts, agentId, text)
      return drafts === s.drafts ? s : { drafts }
    }),
  setFilter: (patch) => set((s) => ({ filter: { ...s.filter, ...patch } })),
  clearFilter: () => set({ filter: NO_FILTER })
}))
