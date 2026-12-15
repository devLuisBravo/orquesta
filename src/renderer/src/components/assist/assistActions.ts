// Acciones de Assist desde la interfaz: responder propuestas (y las de regla, por el diff en Ajustes), abrir su terminal,
// sus notas (vista Docs) y sus ajustes.
import type { AssistProposal, AssistProposalEdit } from '@shared/assist'
import { machineApi } from '@renderer/lib/api'
import { agentKey as keyOf } from '@renderer/lib/machineKey'
import { allowWithRule } from '@renderer/lib/assist'
import { levelConfigApi, machineLevels } from '@renderer/lib/settings/levels'
import { parseJsonObject } from '@renderer/lib/settings/text'
import { assistCall, useAssistStore } from '@renderer/state/assistStore'
import { openDocsAt } from '@renderer/state/docsStore'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { useStore } from '@renderer/state/store'

/** [Hacer] o [No] de una propuesta (con lo editado, si se editó). */
export async function respondProposal(
  machineId: string,
  proposalId: string,
  decision: 'do' | 'no',
  edit?: AssistProposalEdit
): Promise<boolean> {
  return (await assistCall(machineId, (api) => api.respond(proposalId, decision, edit))) !== null
}

/** Responde igual a varias (un grupo: «Permitir los 3»), una a una: cada una lleva su respuesta. */
export async function respondAll(machineId: string, ids: readonly string[], decision: 'do' | 'no'): Promise<void> {
  for (const id of ids) if (!(await respondProposal(machineId, id, decision))) return
}

/**
 * Propuesta de regla: abre los Ajustes de su nivel con el cambio de `permissions.allow` listo para revisar el diff.
 * Si el usuario lo aplica, se marca hecha (el anfitrión no escribe nada: solo la apunta). Si la regla ya estaba, se
 * marca hecha sin más.
 */
export async function reviewRule(homeId: string, proposal: AssistProposal): Promise<void> {
  const action = proposal.action
  if (action.kind !== 'rule') return
  const store = useStore.getState()
  if (store.appSettingsOpen && !(await store.requestCloseAppSettings())) return
  const machineId = action.machineId
  const levels = machineLevels(store.machines, machineId)
  const level = action.level
  const context = level.kind === 'repo' ? { machineId, path: level.projectPath } : store.selectedProject
  if (level.kind === 'repo') store.selectProject({ machineId, path: level.projectPath })
  store.setCenterMode('terminals')
  useSettingsStore.getState().open({ machineId, level, levels, context })
  try {
    const snap = await levelConfigApi(machineApi(machineId), level, levels).read({ kind: 'settings', scope: 'shared' })
    const parsed = parseJsonObject(snap.content)
    if (!parsed.ok) {
      useAssistStore.setState({ error: `No se pudo leer ${snap.relPath}: ${parsed.error}` })
      return
    }
    const allow = allowWithRule(parsed.value, action.rule)
    if (allow === null) {
      await respondProposal(homeId, proposal.id, 'do')
      return
    }
    const outcome = await useSettingsStore.getState().requestSave(
      level,
      { kind: 'settingsSet', scope: 'shared', changes: [{ path: ['permissions', 'allow'], value: allow }] },
      { title: `Permitir siempre ${action.rule}`, confirmLabel: 'Aplicar la regla' }
    )
    if (outcome === 'applied') await respondProposal(homeId, proposal.id, 'do')
  } catch (err) {
    useAssistStore.setState({ error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Su terminal (capa pro): para aceptar la confianza de la carpeta la primera vez, o para mirar qué hace. Si su
 * conversación de hoy duerme, se reanuda antes (el anfitrión lo hace con los archivos de Assist).
 */
export async function openAssistTerminal(agentKey: string | null): Promise<void> {
  if (!agentKey) return
  const running = (): boolean =>
    useStore.getState().agents.some((a) => keyOf(a) === agentKey && a.runtime.status === 'running')
  if (!running()) await useStore.getState().resumeAgent(agentKey)
  const store = useStore.getState()
  store.activateAgent(agentKey)
  store.setCenterMode('terminals')
}

/** Sus notas: la vista Docs en la raíz «Assist» de su máquina casa. */
export function openAssistNotes(homeId: string): void {
  openDocsAt(homeId, { kind: 'assist' })
}

/** Ajustes › Assist. */
export function openAssistSettings(): void {
  useStore.getState().openAppSettings('assist')
}
