import { useMemo } from 'react'
import type { WhereAddress } from '../ui/Where'
import { useStore } from '@renderer/state/store'
import { useFocusStore } from '@renderer/state/focusStore'
import { pendingQueue } from '@renderer/lib/pending'
import { withoutAssist, withoutAssistRecords } from '@renderer/lib/assist'
import { agentKey, forAttention, orderMachines, recordKey, visibleSpaces, type ProjectRef } from '@renderer/lib/machines'
import { spaceOfProject } from '@renderer/lib/paths'
import { baseName } from '@renderer/lib/format'
import {
  addressText,
  askKind,
  focusQueue,
  subjectShape,
  shortWhat,
  type FocusShape,
  type FocusSubject
} from '@renderer/lib/focus'
import type { PickerAgent, PickerMachine, PickerRepo } from '@renderer/lib/focusPicker'

/** Dónde vive un agente o un repo: máquina (si hay más de una) › space › repo, y su rama. */
/** Dirección de un repo para `Where`, con su texto plano (avisos y etiquetas accesibles). */
export interface FocusAddress extends WhereAddress {
  text: string
}

export interface FocusModel {
  /** Todos los agentes que pueden ir en la ficha: los de la sesión y los dormidos. */
  subjects: Map<string, FocusSubject>
  /** La cola (claves), con «Más tarde» al final. */
  queue: string[]
  /** Claves pendientes en su orden, sin «Más tarde» (para podar). */
  pending: string[]
  current: FocusSubject | null
  inQueue: boolean
  counts: { working: number; seen: number; asleep: number }
  machines: PickerMachine[]
  multiMachine: boolean
  multiProvider: boolean
  repos: PickerRepo[]
  pickerAgents: PickerAgent[]
  shapeOf(subject: FocusSubject): FocusShape
  addressOf(ref: ProjectRef): FocusAddress
  windowsOf(machineId: string): boolean
}

/** Todo lo que Foco lee del store, ya combinado: la cola, el agente de la ficha, direcciones y el selector «Para». */
export function useFocusModel(): FocusModel {
  const agents = useStore((s) => s.agents)
  const history = useStore((s) => s.history)
  const seenDone = useStore((s) => s.seenDone)
  const machinesInfo = useStore((s) => s.machines)
  const localMachineId = useStore((s) => s.localMachineId)
  const spaces = useStore((s) => s.spaces)
  const projects = useStore((s) => s.projects)
  const appPlatform = useStore((s) => s.appInfo?.platform)
  const later = useFocusStore((s) => s.later)
  const currentKey = useFocusStore((s) => s.currentKey)

  return useMemo(() => {
    const windowsOf = (machineId: string): boolean => useStore.getState().windowsOf(machineId)
    const machines: PickerMachine[] =
      machinesInfo.length > 0
        ? orderMachines(machinesInfo).map((m) => ({
            machineId: m.machineId,
            name: m.isLocal ? 'Este equipo' : m.name,
            isLocal: m.isLocal,
            icon: m.icon
          }))
        : [{ machineId: localMachineId, name: 'Este equipo', isLocal: true, icon: 'desktop' as const }]
    const multiMachine = machines.length > 1
    const shownSpaces = visibleSpaces(spaces, machinesInfo)

    const addressOf = (ref: ProjectRef): FocusAddress => {
      const own = shownSpaces.filter((s) => s.machineId === ref.machineId)
      const space = spaceOfProject(own, ref.path, windowsOf(ref.machineId))
      const info = multiMachine ? machines.find((m) => m.machineId === ref.machineId) : undefined
      const parts = { machine: info?.name ?? null, space: space?.name ?? null, repo: baseName(ref.path) }
      return { ...parts, machineIcon: info?.icon ?? null, text: addressText(parts) }
    }

    const subjects = new Map<string, FocusSubject>()
    // Assist no es una ficha más: tiene su bloque propio.
    for (const a of withoutAssist(agents)) {
      subjects.set(agentKey(a), { key: agentKey(a), machineId: a.machineId, record: a.record, runtime: a.runtime })
    }
    for (const r of withoutAssistRecords(history)) {
      const key = recordKey(r)
      if (r.archivedAt || subjects.has(key)) continue
      subjects.set(key, { key, machineId: r.machineId, record: r, runtime: null })
    }

    const attention = forAttention(agents, machinesInfo, localMachineId)
    const pending = pendingQueue(attention, seenDone).map(agentKey)
    const queue = focusQueue(pending, later)
    const current = currentKey ? (subjects.get(currentKey) ?? null) : null
    const shapeOf = (subject: FocusSubject): FocusShape => subjectShape(subject, seenDone[subject.key])

    const counts = { working: 0, seen: 0, asleep: 0 }
    for (const subject of subjects.values()) {
      const shape = shapeOf(subject)
      if (shape === 'working') counts.working++
      else if (shape === 'seen') counts.seen++
      else if (shape === 'asleep') counts.asleep++
    }

    const repos: PickerRepo[] = []
    const addRepo = (machineId: string, path: string): void => {
      const address = addressOf({ machineId, path })
      repos.push({ machineId, path, name: address.repo, space: address.space })
    }
    for (const p of projects) addRepo(p.machineId, p.path)
    for (const s of subjects.values()) addRepo(s.machineId, s.record.projectPath)

    const pickerAgents: PickerAgent[] = [...subjects.values()]
      // Cerrándose no se elige: está a medio camino.
      .filter((s) => s.runtime?.status !== 'closing')
      .map((s) => ({
        key: s.key,
        machineId: s.machineId,
        projectPath: s.record.projectPath,
        title: s.record.title,
        shape: shapeOf(s),
        what: shortWhat(askKind(s, seenDone[s.key]), s.runtime?.request ?? null, s.runtime?.summary ?? s.runtime?.lastMessage ?? null)
      }))

    const providers = new Set([...subjects.values()].map((s) => s.record.provider ?? 'claude'))

    return {
      subjects,
      queue,
      pending,
      current,
      inQueue: current !== null && queue.includes(current.key),
      counts,
      machines,
      multiMachine,
      multiProvider: providers.size > 1,
      repos,
      pickerAgents,
      shapeOf,
      addressOf,
      windowsOf
    }
    // `appPlatform` cambia `windowsOf` (rutas de esta máquina).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, history, seenDone, machinesInfo, localMachineId, spaces, projects, later, currentKey, appPlatform])
}
