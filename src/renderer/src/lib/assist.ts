// Lógica pura de la interfaz de Assist (`docs/rediseno/04-agentes-y-assist.md` §5): quién es su agente (fuera de las
// listas normales), cuál es su máquina casa, cómo se leen y agrupan sus propuestas, «Assist hizo», niveles y permisos.
import {
  ASSIST_GRANT_NAME_MAX,
  assistActionVerb,
  type AssistAction,
  type AssistActivity,
  type AssistControlAction,
  type AssistGrant,
  type AssistGrantAction,
  type AssistGrantInput,
  type AssistLevel,
  type AssistProposal,
  type AssistState
} from '@shared/assist'
import type { AgentKind } from '@shared/types'

// ── El agente de Assist ──

/** ¿Es el agente de Assist? (registro o agente) */
export function isAssistRecord(record: { kind?: AgentKind | string | null } | null | undefined): boolean {
  return record?.kind === 'assist'
}

/** Los agentes sin el de Assist: sale de todas las listas normales (Terminales, Agentes, Foco, contadores). */
export function withoutAssist<T extends { record: { kind?: AgentKind | string | null } }>(agents: readonly T[]): T[] {
  return agents.filter((a) => !isAssistRecord(a.record))
}

/** Los registros (historial) sin los de Assist. */
export function withoutAssistRecords<T extends { kind?: AgentKind | string | null }>(records: readonly T[]): T[] {
  return records.filter((r) => !isAssistRecord(r))
}

/**
 * Lo mismo para cualquier lista con o sin `record` (agentes vivos o registros del historial): para `forAttention`,
 * que sirve a las dos.
 */
export function notAssistItem(item: object): boolean {
  const record = 'record' in item ? (item as { record?: { kind?: unknown } }).record : (item as { kind?: unknown })
  return record?.kind !== 'assist'
}

// ── Máquina casa ──

/** La máquina casa: la que tiene Assist activado (en el orden dado; la primera si hubiera más de una). */
export function homeMachineId(states: Readonly<Record<string, AssistState | undefined>>, order: readonly string[]): string | null {
  for (const id of order) if (states[id]?.config.enabled) return id
  for (const [id, state] of Object.entries(states)) if (state?.config.enabled) return id
  return null
}

/** Al elegir una casa nueva, en qué máquinas hay que apagarlo (todas las que lo tienen activado y no son la nueva). */
export function homesToDisable(states: Readonly<Record<string, AssistState | undefined>>, nextHome: string): string[] {
  return Object.entries(states)
    .filter(([id, state]) => id !== nextHome && state?.config.enabled)
    .map(([id]) => id)
}

/** «Assist puede usar esta ventana para…»: marca o desmarca una máquina (sin repetir, en el orden de siempre). */
export function toggleAssistMachine(list: readonly string[] | undefined, machineId: string, on: boolean): string[] {
  const current = list ?? []
  if (on) return current.includes(machineId) ? [...current] : [...current, machineId]
  return current.filter((id) => id !== machineId)
}

// ── Niveles ──

export const ASSIST_LEVEL_LABEL: Record<AssistLevel, string> = {
  watch: 'Solo mira',
  propose: 'Propone',
  act: 'Actúa en lo que le dejes'
}

export const ASSIST_LEVEL_HELP: Record<AssistLevel, string> = {
  watch: 'Ve tus agentes, responde preguntas y resume. No hace nada.',
  propose: 'Todo lo que quiera hacer te llega como una propuesta en Foco, y tú decides con un clic.',
  act: 'Hace solo lo que cubren los permisos que le des; lo demás te lo propone. Siempre puedes deshacer o pausarlo.'
}

/** Lo que vale en cualquier nivel. */
export const ASSIST_RULES_NOTE = 'Las reglas de permisos de tus agentes nunca las escribe solo: te enseña el cambio y tú lo apruebas.'

// ── Propuestas ──

/** Nombre corto del objetivo de una acción («web-tests», «web», «`Bash(npm test)`»). */
export function actionObject(action: AssistAction): string {
  switch (action.kind) {
    case 'send':
    case 'answer':
    case 'control':
      return action.target.title
    case 'new':
      return lastPart(action.repo)
    case 'rule':
      return action.rule
  }
}

function lastPart(text: string): string {
  const parts = text.split('›').map((p) => p.trim()).filter(Boolean)
  return parts[parts.length - 1] ?? text
}

/** «Reanudar web-tests», «Crear agente en web», «Permitir siempre Bash(npm test)». */
export function actionTitle(action: AssistAction): string {
  return `${assistActionVerb(action)} ${actionObject(action)}`
}

/** La dirección: «torre › self › web · main»; en una regla, su nivel («repo orquesta · torre»). */
export function actionWhere(action: AssistAction): string {
  switch (action.kind) {
    case 'send':
    case 'answer':
    case 'control':
      return action.target.where
    case 'new':
      return action.where
    case 'rule':
      return `${action.levelName} · ${action.machine}`
  }
}

/** Lo de dentro, en una línea: el texto, la tarea, la respuesta, el nombre nuevo o el porqué. null si no hay. */
export function actionDetail(action: AssistAction): string | null {
  switch (action.kind) {
    case 'send':
      return action.text
    case 'new':
      return action.name ? `${action.name}: ${action.task}` : action.task
    case 'answer': {
      const answer =
        action.answer === 'allow' ? 'Permitir' : action.answer === 'deny' ? 'Rechazar' : `«${action.option ?? ''}»`
      return `${action.requestTitle} → ${answer}${action.text ? ` · ${action.text}` : ''}`
    }
    case 'control':
      return action.action === 'rename' && action.name ? `Nuevo nombre: ${action.name}` : null
    case 'rule':
      return action.reason
  }
}

/** Se puede editar antes de hacerla: el texto de un mensaje, o la tarea y el nombre de un agente nuevo. */
export function canEditAction(action: AssistAction): boolean {
  return action.kind === 'send' || action.kind === 'new'
}

/** Propuestas que esperan respuesta, en su orden. */
export function pendingProposals(state: AssistState | null | undefined): AssistProposal[] {
  return state ? state.proposals.filter((p) => p.state === 'pending') : []
}

/** Clave para agrupar: mismo tipo y misma acción (sobre agentes distintos). `new` y `rule` no se agrupan. */
export function proposalGroupKey(proposal: AssistProposal): string {
  const a = proposal.action
  switch (a.kind) {
    case 'send':
      return `send|${a.text}`
    case 'answer':
      return `answer|${a.requestTitle}|${a.answer}|${a.option ?? ''}|${a.text ?? ''}`
    case 'control':
      return `control|${a.action}|${a.name ?? ''}`
    case 'new':
    case 'rule':
      return `${a.kind}|${proposal.id}`
  }
}

export interface ProposalGroup {
  key: string
  items: AssistProposal[]
}

/** Agrupa las propuestas iguales, en el orden de la primera de cada grupo. */
export function groupProposals(proposals: readonly AssistProposal[]): ProposalGroup[] {
  const groups: ProposalGroup[] = []
  const byKey = new Map<string, ProposalGroup>()
  for (const p of proposals) {
    const key = proposalGroupKey(p)
    const group = byKey.get(key)
    if (group) group.items.push(p)
    else {
      const created = { key, items: [p] }
      byKey.set(key, created)
      groups.push(created)
    }
  }
  return groups
}

function agents(n: number): string {
  return n === 1 ? '1 agente' : `${n} agentes`
}

/** Título de un grupo: el de la propuesta si es una; si son varias, «Permitir `npm test` a 3 agentes». */
export function groupTitle(group: ProposalGroup): string {
  const first = group.items[0]
  if (!first) return ''
  const n = group.items.length
  if (n === 1) return actionTitle(first.action)
  const a = first.action
  switch (a.kind) {
    case 'answer':
      if (a.answer === 'allow') return `Permitir ${a.requestTitle} a ${agents(n)}`
      if (a.answer === 'deny') return `Rechazar ${a.requestTitle} a ${agents(n)}`
      return `Responder «${a.option ?? ''}» a ${agents(n)}`
    case 'send':
      return `Escribir a ${agents(n)}`
    default:
      return `${assistActionVerb(a)} ${agents(n)}`
  }
}

/** El botón de un grupo: «Hacer» con una; «Permitir los 3» o «Hacer las 3» con varias. */
export function groupDoLabel(group: ProposalGroup): string {
  const n = group.items.length
  const first = group.items[0]?.action
  if (n <= 1) return first?.kind === 'rule' ? 'Revisar el cambio' : 'Hacer'
  if (first?.kind === 'answer' && first.answer === 'allow') return `Permitir los ${n}`
  return `Hacer las ${n}`
}

/** Edición de una propuesta (lo que se manda en `respond`), o null si no cambió nada. */
export function proposalEdit(
  action: AssistAction,
  draft: { text?: string; task?: string; name?: string }
): { text?: string; task?: string; name?: string | null } | null {
  if (action.kind === 'send') {
    const text = draft.text?.trim() ?? ''
    return text && text !== action.text ? { text } : null
  }
  if (action.kind === 'new') {
    const task = draft.task?.trim() ?? ''
    const name = draft.name?.trim() ?? ''
    const edit: { task?: string; name?: string | null } = {}
    if (task && task !== action.task) edit.task = task
    if (name !== (action.name ?? '')) edit.name = name || null
    return Object.keys(edit).length > 0 ? edit : null
  }
  return null
}

// ── «Assist hizo» ──

/** Una línea: «Reanudó web-tests · torre › self › web» (pasado, como en el hilo). */
export function activityText(activity: AssistActivity): string {
  return `${actionTitle(activity.action)} · ${actionWhere(activity.action)}`
}

/** Por qué lo hizo: «por el permiso “dormir y reanudar”» o «lo aprobaste (n.º 12)». */
export function activityBy(activity: AssistActivity): string {
  return activity.by.kind === 'grant' ? `por el permiso «${activity.by.grantName}»` : 'lo aprobaste'
}

/** Se puede deshacer ahora. */
export function canUndo(activity: AssistActivity): boolean {
  return activity.ok && activity.undo !== null && !activity.undone
}

// ── Permisos (nivel 2) ──

export const GRANT_ACTION_LABEL: Record<AssistGrantAction, string> = {
  send: 'Escribir a agentes',
  new: 'Crear agentes',
  control: 'Manejar agentes'
}

export const CONTROL_LABEL: Record<AssistControlAction, string> = {
  sleep: 'dormir',
  resume: 'reanudar',
  close: 'cerrar',
  seen: 'marcar como visto',
  rename: 'renombrar'
}

/** «Manejar agentes (dormir, reanudar)» o «Crear agentes (máx. 2)». */
export function grantWhatText(grant: Pick<AssistGrant, 'action' | 'controls' | 'maxNew'>): string {
  const base = GRANT_ACTION_LABEL[grant.action]
  if (grant.action === 'control' && grant.controls.length > 0) return `${base} (${grant.controls.map((c) => CONTROL_LABEL[c]).join(', ')})`
  if (grant.action === 'new' && grant.maxNew !== null) return `${base} (máx. ${grant.maxNew})`
  return base
}

/** «torre», «torre › web», «torre › web › api». */
export function grantScopeText(scope: AssistGrant['scope']): string {
  return [scope.machineName, scope.spaceName, scope.repo].filter((p): p is string => !!p).join(' › ')
}

/** «caduca el 20/12 a las 18:00», «caducó», «no caduca». */
export function grantExpiryText(expiresAt: string | null, now: number): string {
  if (!expiresAt) return 'no caduca'
  const at = Date.parse(expiresAt)
  if (!Number.isFinite(at)) return 'no caduca'
  if (at <= now) return 'caducó'
  const d = new Date(at)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `caduca el ${p(d.getDate())}/${p(d.getMonth() + 1)} a las ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Opciones de caducidad del formulario: horas (0 = no caduca). */
export const GRANT_EXPIRY_HOURS = [0, 1, 8, 24, 24 * 7] as const

export const GRANT_EXPIRY_LABEL: Record<(typeof GRANT_EXPIRY_HOURS)[number], string> = {
  0: 'No caduca',
  1: '1 hora',
  8: '8 horas',
  24: '1 día',
  168: '1 semana'
}

export interface GrantDraft {
  name: string
  action: AssistGrantAction
  controls: AssistControlAction[]
  machineId: string
  machineName: string
  spaceId: string | null
  spaceName: string | null
  repo: string
  maxNew: string
  expiresHours: number
}

/** El permiso listo para `addGrant`, o el motivo por el que aún no se puede crear. */
export function grantInputFrom(draft: GrantDraft, now: number): { ok: true; grant: AssistGrantInput } | { ok: false; error: string } {
  const name = draft.name.trim()
  if (!name) return { ok: false, error: 'Ponle un nombre.' }
  if (name.length > ASSIST_GRANT_NAME_MAX) return { ok: false, error: `El nombre admite ${ASSIST_GRANT_NAME_MAX} caracteres como mucho.` }
  if (!draft.machineId) return { ok: false, error: 'Elige la máquina.' }
  const controls = draft.action === 'control' ? [...new Set(draft.controls)] : []
  if (draft.action === 'control' && controls.length === 0) return { ok: false, error: 'Marca al menos una acción.' }
  let maxNew: number | null = null
  if (draft.action === 'new' && draft.maxNew.trim() !== '') {
    const n = Number(draft.maxNew.trim())
    if (!Number.isInteger(n) || n < 1 || n > 20) return { ok: false, error: 'El tope de agentes va de 1 a 20.' }
    maxNew = n
  }
  const repo = draft.repo.trim()
  return {
    ok: true,
    grant: {
      name,
      action: draft.action,
      controls,
      scope: {
        machineId: draft.machineId,
        machineName: draft.machineName,
        spaceId: draft.spaceId,
        spaceName: draft.spaceId ? draft.spaceName : null,
        repo: repo || null
      },
      maxNew,
      expiresAt: draft.expiresHours > 0 ? new Date(now + draft.expiresHours * 3_600_000).toISOString() : null
    }
  }
}

// ── Reglas (nivel 3) ──

/**
 * La lista `permissions.allow` con la regla añadida (al final, sin repetir), o null si ya estaba. `settings` es el
 * objeto del `.claude/settings.json` del nivel (`{}` si no existe).
 */
export function allowWithRule(settings: Record<string, unknown>, rule: string): string[] | null {
  const permissions = settings.permissions
  const raw =
    typeof permissions === 'object' && permissions !== null && !Array.isArray(permissions)
      ? (permissions as Record<string, unknown>).allow
      : undefined
  const allow = Array.isArray(raw) ? raw.filter((r): r is string => typeof r === 'string') : []
  if (allow.includes(rule)) return null
  return [...allow, rule]
}

// ── Estado mientras trabaja ──

/** Lo que hace ahora, en llano, según su herramienta en curso (`TurnDigest.current`). */
const CURRENT_WORDS: [RegExp, string][] = [
  [/agent_wait/i, 'Assist espera a un agente…'],
  [/agent_send/i, 'Assist escribe a un agente…'],
  [/agent_new/i, 'Assist prepara un agente…'],
  [/agent_answer/i, 'Assist prepara una respuesta…'],
  [/agent_control/i, 'Assist maneja un agente…'],
  [/rule_propose/i, 'Assist redacta una regla…'],
  [/(^|[^a-z])agents([^a-z_]|$)/i, 'Assist está mirando tus agentes…'],
  [/^(Read|Edit|Write|Glob|Grep)\b/i, 'Assist repasa sus notas…']
]

/** «Assist está mirando…», o lo que hace ahora («Assist está mirando tus agentes…»). null si no trabaja. */
export function workingText(activity: string | null | undefined, current: string | null | undefined): string | null {
  if (activity !== 'working') return null
  const now = current?.trim() ?? ''
  for (const [re, text] of CURRENT_WORDS) if (re.test(now)) return text
  return 'Assist está mirando…'
}
