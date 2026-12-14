import { useShallow } from 'zustand/react/shallow'
import type { MachineIconId } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { baseName } from '@renderer/lib/format'
import { spaceOfProject } from '@renderer/lib/paths'
import { findAgent } from '@renderer/lib/machines'
import type { WhereAddress } from '../ui/Where'

/**
 * Dirección de un agente para `Where`, como en Foco: máquina › space › repo. Null si el agente ya no está. Primitivos con `useShallow`: solo repinta si cambia algo.
 */
export function useAgentAddress(agentId: string): WhereAddress | null {
  const parts = useStore(
    useShallow((s) => {
      const agent = findAgent(s.agents, agentId)
      if (!agent) return null
      const space = spaceOfProject(
        s.spaces.filter((sp) => sp.machineId === agent.machineId),
        agent.record.projectPath,
        s.windowsOf(agent.machineId)
      )
      const machine = s.machines.find((m) => m.machineId === agent.machineId)
      return {
        machine: machine?.name ?? null,
        machineIcon: (machine?.icon ?? null) as MachineIconId | null,
        space: space?.name ?? null,
        repo: baseName(agent.record.projectPath)
      }
    })
  )
  return parts
}
