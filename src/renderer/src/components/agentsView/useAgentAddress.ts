import { useShallow } from 'zustand/react/shallow'
import type { MachineIconId } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { baseName } from '@renderer/lib/format'
import { spaceOfProject } from '@renderer/lib/paths'
import { findAgent, showMachineGroups } from '@renderer/lib/machines'
import type { WhereAddress } from '../ui/Where'

/**
 * Dirección de un agente para `Where`, como en Foco: máquina (solo si hay más de una; la de esta ventana es «Este
 * equipo») › space › repo. Null si el agente ya no está. Primitivos con `useShallow`: solo repinta si cambia algo.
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
      const machine = showMachineGroups(s.machines) ? s.machines.find((m) => m.machineId === agent.machineId) : undefined
      return {
        machine: machine ? (machine.isLocal ? 'Este equipo' : machine.name) : null,
        machineIcon: (machine?.icon ?? null) as MachineIconId | null,
        space: space?.name ?? null,
        repo: baseName(agent.record.projectPath)
      }
    })
  )
  return parts
}
