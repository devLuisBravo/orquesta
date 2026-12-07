import type { AccountInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { agentAccount } from '@renderer/lib/account'

/** Cuenta (fija) de un agente para su chip; null con una sola cuenta (el chip no aporta nada). */
export function useAgentAccountChip(agentId: string): AccountInfo | null {
  return useStore((s) => {
    if (!s.accounts || s.accounts.accounts.length <= 1) return null
    const agent = s.agents.find((a) => a.record.id === agentId)
    return agent ? agentAccount(s.accounts, agent.record) : null
  })
}
