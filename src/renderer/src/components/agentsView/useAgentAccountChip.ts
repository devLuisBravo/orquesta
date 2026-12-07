import type { AccountInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { agentAccount } from '@renderer/lib/account'
import { findAgent } from '@renderer/lib/machines'

/**
 * Cuenta (fija) de un agente (por su clave) para su chip; null con una sola cuenta (el chip no aporta nada). Las
 * cuentas son de esta máquina: los agentes de otra no llevan chip.
 */
export function useAgentAccountChip(agentId: string): AccountInfo | null {
  return useStore((s) => {
    if (!s.accounts || s.accounts.accounts.length <= 1) return null
    const agent = findAgent(s.agents, agentId)
    return agent && agent.machineId === s.localMachineId ? agentAccount(s.accounts, agent.record) : null
  })
}
