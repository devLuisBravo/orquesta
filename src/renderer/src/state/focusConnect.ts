// Parte de «Todo al día» en Foco: cuenta los turnos que terminan o fallan desde que se abrió la app.
import { agentKey } from '@renderer/lib/machines'
import type { AgentActivity } from '@shared/types'
import { useStore } from './store'
import { useFocusStore } from './focusStore'

export function connectFocusReport(): () => void {
  const last = new Map<string, AgentActivity>()
  const seed = (): void => {
    for (const agent of useStore.getState().agents) last.set(agentKey(agent), agent.runtime.activity)
  }
  seed()
  return useStore.subscribe((state, prev) => {
    if (state.agents === prev.agents) return
    for (const agent of state.agents) {
      const key = agentKey(agent)
      const before = last.get(key)
      const now = agent.runtime.activity
      last.set(key, now)
      if (before === undefined || before === now) continue
      if (now === 'done') useFocusStore.getState().countTurn('finished')
      else if (now === 'failed') useFocusStore.getState().countTurn('failed')
    }
  })
}
