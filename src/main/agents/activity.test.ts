import { describe, expect, it } from 'vitest'
import type { AgentActivity } from '@shared/types'
import { INITIAL_ACTIVITY, MAIN_ORIGIN, nextActivity } from './activity'
import type { ActivityInput, ActivityState, HookEventName } from './activity'

const hook = (event: HookEventName, extra: Partial<Extract<ActivityInput, { type: 'hook' }>> = {}): ActivityInput => ({
  type: 'hook',
  event,
  ...extra
})

const at = (activity: AgentActivity, needsInputOrigin: string | null = null): ActivityState => ({
  activity,
  needsInputOrigin: activity === 'needs-input' ? (needsInputOrigin ?? MAIN_ORIGIN) : null
})

/** Aplica una secuencia y devuelve las actividades y los avisos. */
function run(inputs: ActivityInput[], start: ActivityState = INITIAL_ACTIVITY) {
  let state = start
  const activities: AgentActivity[] = []
  const alerts: (string | null)[] = []
  for (const input of inputs) {
    const r = nextActivity(state, input)
    state = r.state
    activities.push(state.activity)
    alerts.push(r.alert)
  }
  return { state, activities, alerts }
}

describe('nextActivity: tabla de estados', () => {
  it.each<HookEventName>(['UserPromptSubmit', 'PreToolUse', 'PostToolUse'])(
    '%s del principal → working, sin aviso (también desde reposo)',
    (event) => {
      expect(nextActivity(at('idle'), hook(event))).toEqual({ state: at('working'), alert: null })
      expect(nextActivity(at('done'), hook(event)).state.activity).toBe('working')
      expect(nextActivity(at('failed'), hook(event)).state.activity).toBe('working')
    }
  )

  it.each<HookEventName>(['SubagentStart', 'SubagentStop'])('%s mantiene working mientras trabaja', (event) => {
    expect(nextActivity(at('working'), hook(event, { agentId: 'sub-1' }))).toEqual({ state: at('working'), alert: null })
  })

  it.each<[HookEventName, string | null]>([
    ['SubagentStart', 'sub-1'],
    ['SubagentStop', 'sub-1'],
    ['PreToolUse', 'sub-1'],
    ['PostToolUse', 'sub-1']
  ])('desde reposo, %s de un subagente no reabre el trabajo', (event, agentId) => {
    for (const rest of ['idle', 'done', 'failed'] as const) {
      expect(nextActivity(at(rest), hook(event, { agentId }))).toEqual({ state: at(rest), alert: null })
    }
  })

  it('regresión: Stop seguido de un SubagentStop interno (sin SubagentStart) se queda en verde', () => {
    const r = run([
      hook('UserPromptSubmit'),
      hook('PreToolUse', { toolName: 'Write' }),
      hook('PermissionRequest', { toolName: 'Write' }),
      hook('PostToolUse', { toolName: 'Write' }),
      hook('Stop'),
      hook('SubagentStop', { agentId: 'a98c9e8287fc82bf3' })
    ])
    expect(r.activities).toEqual(['working', 'working', 'needs-input', 'working', 'done', 'done'])
    expect(r.alerts.filter(Boolean)).toEqual(['attention', 'done'])
  })

  it.each<[string, ActivityInput]>([
    ['PermissionRequest', hook('PermissionRequest', { toolName: 'Bash' })],
    ['Notification permission_prompt', hook('Notification', { notificationType: 'permission_prompt' })],
    ['Notification elicitation_dialog', hook('Notification', { notificationType: 'elicitation_dialog' })],
    ['Notification elicitation_url_dialog', hook('Notification', { notificationType: 'elicitation_url_dialog' })],
    ['Notification agent_needs_input', hook('Notification', { notificationType: 'agent_needs_input' })],
    ['PreToolUse AskUserQuestion', hook('PreToolUse', { toolName: 'AskUserQuestion' })],
    ['PreToolUse ExitPlanMode', hook('PreToolUse', { toolName: 'ExitPlanMode' })]
  ])('%s → needs-input con aviso attention', (_name, input) => {
    expect(nextActivity(at('working'), input)).toEqual({ state: at('needs-input'), alert: 'attention' })
  })

  it('Stop → done (done); StopFailure → failed (error)', () => {
    expect(nextActivity(at('working'), hook('Stop'))).toEqual({ state: at('done'), alert: 'done' })
    expect(nextActivity(at('working'), hook('StopFailure'))).toEqual({ state: at('failed'), alert: 'error' })
    expect(nextActivity(at('needs-input'), hook('Stop')).state.activity).toBe('done')
  })

  it('SessionEnd: clear → idle; el resto se ignora', () => {
    expect(nextActivity(at('done'), hook('SessionEnd', { reason: 'clear' }))).toEqual({ state: at('idle'), alert: null })
    for (const reason of ['prompt_input_exit', 'logout', 'other', null]) {
      expect(nextActivity(at('done'), hook('SessionEnd', { reason })).state).toEqual(at('done'))
    }
  })

  it('idle_prompt y otras notificaciones se ignoran', () => {
    for (const notificationType of ['idle_prompt', 'auth_success', 'agent_completed', null]) {
      expect(nextActivity(at('done'), hook('Notification', { notificationType }))).toEqual({ state: at('done'), alert: null })
    }
  })

  it('PreToolUse de otras herramientas no pide atención', () => {
    expect(nextActivity(at('working'), hook('PreToolUse', { toolName: 'Bash' })).state.activity).toBe('working')
  })

  it('salida del proceso: código ≠ 0 no pedido → failed (error); 0 o cerrado por nosotros → igual', () => {
    expect(nextActivity(at('working'), { type: 'exit', exitCode: 1, closedByUs: false })).toEqual({
      state: at('failed'),
      alert: 'error'
    })
    expect(nextActivity(at('working'), { type: 'exit', exitCode: null, closedByUs: false }).alert).toBe('error')
    expect(nextActivity(at('working'), { type: 'exit', exitCode: 0, closedByUs: false })).toEqual({ state: at('working'), alert: null })
    expect(nextActivity(at('working'), { type: 'exit', exitCode: 1, closedByUs: true })).toEqual({ state: at('working'), alert: null })
  })
})

describe('nextActivity: avisos solo al entrar', () => {
  it('PermissionRequest seguido de Notification permission_prompt: un solo attention', () => {
    const r = run([
      hook('UserPromptSubmit'),
      hook('PermissionRequest'),
      hook('Notification', { notificationType: 'permission_prompt' }),
      hook('PostToolUse'),
      hook('Stop'),
      hook('Stop')
    ])
    expect(r.activities).toEqual(['working', 'needs-input', 'needs-input', 'working', 'done', 'done'])
    expect(r.alerts).toEqual([null, 'attention', null, null, 'done', null])
  })

  it('dos StopFailure seguidos: un solo error', () => {
    expect(run([hook('StopFailure'), hook('StopFailure')]).alerts).toEqual(['error', null])
  })

  it('vuelve a avisar al entrar otra vez', () => {
    const r = run([hook('PermissionRequest'), hook('PostToolUse'), hook('PermissionRequest')])
    expect(r.alerts).toEqual(['attention', null, 'attention'])
  })
})

describe('nextActivity: regla de subagentes', () => {
  it('un evento de subagente no saca de needs-input si lo pidió el principal', () => {
    const r = run([
      hook('PermissionRequest'),
      hook('PreToolUse', { agentId: 'agent-1' }),
      hook('PostToolUse', { agentId: 'agent-1' }),
      hook('SubagentStop', { agentId: 'agent-1' })
    ])
    expect(r.activities).toEqual(['needs-input', 'needs-input', 'needs-input', 'needs-input'])
    expect(r.state.needsInputOrigin).toBe(MAIN_ORIGIN)
  })

  it('el principal sí sale de needs-input con su propio evento', () => {
    expect(run([hook('PermissionRequest'), hook('PostToolUse')]).state.activity).toBe('working')
  })

  it('permiso de un subagente: lo resuelve un evento de ese subagente, no el de otro ni el del principal', () => {
    const r = run([
      hook('PermissionRequest', { agentId: 'agent-1' }),
      hook('PreToolUse', { agentId: 'agent-2' }),
      hook('PostToolUse'),
      hook('PostToolUse', { agentId: 'agent-1' })
    ])
    expect(r.activities).toEqual(['needs-input', 'needs-input', 'needs-input', 'working'])
  })

  it('Stop y StopFailure salen de needs-input siempre', () => {
    expect(nextActivity(at('needs-input', 'agent-1'), hook('Stop')).state.activity).toBe('done')
    expect(nextActivity(at('needs-input'), hook('StopFailure')).state.activity).toBe('failed')
  })

  it('un subagente que pide permiso con el principal ya en needs-input: sin aviso nuevo y se conserva el origen', () => {
    const r = nextActivity(at('needs-input'), hook('PermissionRequest', { agentId: 'agent-1' }))
    expect(r).toEqual({ state: at('needs-input'), alert: null })
  })
})
