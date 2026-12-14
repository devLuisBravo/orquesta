// Parte de «Todo al día» en Foco: cuenta los turnos que terminan o fallan desde que se abrió la app. Y las líneas sin
// color del hilo de «Agentes que se coordinan»: un agente creó otro o dejó un aviso (`runtime.linkNote`).
import { agentKey, recordKey } from '@renderer/lib/machines'
import { baseName } from '@renderer/lib/format'
import { withoutAssist } from '@renderer/lib/assist'
import { EMPTY_LINK_SEEN, linkThreadLines, type LinkSeen } from '@renderer/lib/agentLinks'
import type { AgentActivity } from '@shared/types'
import { useStore } from './store'
import { useFocusStore } from './focusStore'

export function connectFocusReport(): () => void {
  const offLinks = connectFocusLinks()
  const offReport = connectTurnCounts()
  return () => {
    offLinks()
    offReport()
  }
}

/**
 * Un agente con `createdBy` que aparece («api-auth creó docs-fix · orquesta») y cada aviso nuevo de un agente van al
 * hilo de Foco como una línea sin color. Lo que ya había al abrir (o recargar) no se repite: se da por visto y solo
 * cuenta lo que pasa desde ahora.
 */
function connectFocusLinks(): () => void {
  const since = Date.now()
  const view = (state: ReturnType<typeof useStore.getState>) =>
    withoutAssist(state.agents).map((a) => ({ key: agentKey(a), record: a.record, runtime: a.runtime }))
  const titleOf = (key: string): string | null => {
    const state = useStore.getState()
    return (
      state.agents.find((a) => agentKey(a) === key)?.record.title ??
      state.history.find((r) => recordKey(r) === key)?.title ??
      null
    )
  }
  let seen: LinkSeen = linkThreadLines(view(useStore.getState()), EMPTY_LINK_SEEN, Infinity, titleOf, baseName).seen
  return useStore.subscribe((state, prev) => {
    if (state.agents === prev.agents) return
    const next = linkThreadLines(view(state), seen, since, titleOf, baseName)
    seen = next.seen
    for (const line of next.lines) {
      useFocusStore.getState().note({
        kind: 'info',
        verb: line.name ? '' : line.text,
        name: line.name,
        after: line.name ? line.text : undefined,
        address: line.repo,
        quote: null
      })
    }
  })
}

function connectTurnCounts(): () => void {
  const last = new Map<string, AgentActivity>()
  const seed = (): void => {
    for (const agent of useStore.getState().agents) last.set(agentKey(agent), agent.runtime.activity)
  }
  seed()
  return useStore.subscribe((state, prev) => {
    if (state.agents === prev.agents) return
    for (const agent of withoutAssist(state.agents)) {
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
