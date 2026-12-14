import { describe, expect, it } from 'vitest'
import type { AgentActivity, AgentBackgroundTask } from '@shared/types'
import { goalChange, INITIAL_ACTIVITY, MAIN_ORIGIN, nextActivity, nextWorkSpan, sameWaiting } from './activity'
import type { ActivityInput, ActivityState, HookEventName } from './activity'

const hook = (event: HookEventName, extra: Partial<Extract<ActivityInput, { type: 'hook' }>> = {}): ActivityInput => ({
  type: 'hook',
  event,
  ...extra
})

const at = (activity: AgentActivity, needsInputOrigin: string | null = null): ActivityState => ({
  activity,
  needsInputOrigin: activity === 'needs-input' ? (needsInputOrigin ?? MAIN_ORIGIN) : null,
  goalActive: false,
  waiting: null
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
  it.each<HookEventName>(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure'])(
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

  it('fuera de waiting, idle_prompt y otras notificaciones se ignoran', () => {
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

const SHELL: AgentBackgroundTask = { type: 'shell', description: 'npm run dev' }
const SUB: AgentBackgroundTask = { type: 'subagent', description: 'Revisar tests' }
/** Stop de un Claude Code reciente (con `background_tasks` y `session_crons`). */
const stop = (backgroundTasks: AgentBackgroundTask[] = [], sessionCrons = 0): ActivityInput =>
  hook('Stop', { backgroundTasks, sessionCrons })
const idlePrompt = hook('Notification', { notificationType: 'idle_prompt' })

describe('nextActivity: waiting (trabajo en segundo plano)', () => {
  it('Stop con tareas pendientes → waiting sin aviso, con lo que espera', () => {
    const r = nextActivity(at('working'), stop([SUB, SHELL]))
    expect(r.alert).toBeNull()
    expect(r.state).toEqual({ ...at('waiting'), waiting: { tasks: [SUB, SHELL], crons: 0, goal: false } })
  })

  it('Stop con crons (/loop, ScheduleWakeup) → waiting', () => {
    const r = nextActivity(at('working'), stop([], 2))
    expect(r.alert).toBeNull()
    expect(r.state.waiting).toEqual({ tasks: [], crons: 2, goal: false })
  })

  it('Stop con arrays vacíos → done con aviso', () => {
    expect(nextActivity(at('working'), stop())).toEqual({ state: at('done'), alert: 'done' })
  })

  it('reactivación: UserPromptSubmit → working; Stop sin nada → done con aviso', () => {
    const r = run([hook('UserPromptSubmit'), stop([SUB]), hook('UserPromptSubmit'), hook('PreToolUse'), stop()])
    expect(r.activities).toEqual(['working', 'waiting', 'working', 'working', 'done'])
    expect(r.alerts).toEqual([null, null, null, null, 'done'])
    expect(r.state.waiting).toBeNull()
  })

  it('herramienta propia del principal saca de waiting', () => {
    expect(nextActivity({ ...at('waiting'), waiting: { tasks: [SUB], crons: 0, goal: false } }, hook('PreToolUse')).state).toEqual(
      at('working')
    )
  })

  it('los eventos de subagentes no sacan de waiting', () => {
    const start = nextActivity(at('working'), stop([SUB])).state
    const r = run(
      [
        hook('SubagentStart', { agentId: 'sub-1' }),
        hook('PreToolUse', { agentId: 'sub-1', toolName: 'Read' }),
        hook('PostToolUse', { agentId: 'sub-1' }),
        hook('SubagentStop', { agentId: 'sub-1' }),
        hook('SubagentStop')
      ],
      start
    )
    expect(r.activities).toEqual(['waiting', 'waiting', 'waiting', 'waiting', 'waiting'])
    expect(r.alerts.filter(Boolean)).toEqual([])
    expect(r.state.waiting).toEqual({ tasks: [SUB], crons: 0, goal: false })
  })

  it('otro Stop estando en waiting actualiza lo que espera, sin aviso', () => {
    const r = run([stop([SUB, SHELL]), stop([SHELL])])
    expect(r.activities).toEqual(['waiting', 'waiting'])
    expect(r.alerts).toEqual([null, null])
    expect(r.state.waiting).toEqual({ tasks: [SHELL], crons: 0, goal: false })
  })

  it('needs-input de un subagente manda también desde waiting', () => {
    const r = nextActivity(nextActivity(at('working'), stop([SUB])).state, hook('PermissionRequest', { agentId: 'sub-1' }))
    expect(r.alert).toBe('attention')
    expect(r.state).toEqual(at('needs-input', 'sub-1'))
  })

  it('idle_prompt en waiting → done con aviso', () => {
    const r = run([stop([SHELL]), idlePrompt])
    expect(r.activities).toEqual(['waiting', 'done'])
    expect(r.alerts).toEqual([null, 'done'])
    expect(r.state.waiting).toBeNull()
  })

  it('idle_prompt en waiting con crons pendientes: sigue en waiting (el cron lo despertará)', () => {
    const r = run([stop([], 1), idlePrompt])
    expect(r.activities).toEqual(['waiting', 'waiting'])
    expect(r.alerts).toEqual([null, null])
  })

  it('SessionEnd por clear desde waiting → idle', () => {
    expect(nextActivity(nextActivity(at('working'), stop([SUB])).state, hook('SessionEnd', { reason: 'clear' })).state).toEqual(at('idle'))
  })

  it('StopFailure y salida con error desde waiting → failed', () => {
    const waiting = nextActivity(at('working'), stop([SUB])).state
    expect(nextActivity(waiting, hook('StopFailure'))).toEqual({ state: at('failed'), alert: 'error' })
    expect(nextActivity(waiting, { type: 'exit', exitCode: 1, closedByUs: false }).state).toEqual(at('failed'))
  })
})

describe('nextActivity: fallback sin background_tasks (Claude Code antiguo)', () => {
  it('sin el campo: subagentes en marcha del tracker → waiting', () => {
    const r = nextActivity(at('working'), hook('Stop', { runningSubagents: [SUB] }))
    expect(r.alert).toBeNull()
    expect(r.state.waiting).toEqual({ tasks: [SUB], crons: 0, goal: false })
  })

  it('sin el campo y sin subagentes en marcha → done', () => {
    expect(nextActivity(at('working'), hook('Stop', { runningSubagents: [] }))).toEqual({ state: at('done'), alert: 'done' })
    expect(nextActivity(at('working'), hook('Stop'))).toEqual({ state: at('done'), alert: 'done' })
  })

  it('con el campo (aunque vacío) manda sobre el tracker', () => {
    expect(nextActivity(at('working'), hook('Stop', { backgroundTasks: [], runningSubagents: [SUB] })).state.activity).toBe('done')
  })
})

describe('nextActivity: /goal', () => {
  it('goalChange: activar, borrar (con alias), estado y /clear', () => {
    expect(goalChange('/goal todos los tests pasan')).toBe(true)
    expect(goalChange('  /GOAL  lint limpio ')).toBe(true)
    for (const arg of ['clear', 'stop', 'off', 'reset', 'none', 'CANCEL']) expect(goalChange(`/goal ${arg}`)).toBe(false)
    expect(goalChange('/clear')).toBe(false)
    expect(goalChange('/goal')).toBeNull()
    expect(goalChange('/goals x')).toBeNull()
    expect(goalChange('arregla el /goal')).toBeNull()
    expect(goalChange(null)).toBeNull()
  })

  it('con goal activo, Stop sin tareas → waiting con goal; idle_prompt → done y apaga el goal', () => {
    const r = run([hook('UserPromptSubmit', { prompt: '/goal tests en verde' }), hook('PreToolUse'), stop(), idlePrompt])
    expect(r.activities).toEqual(['working', 'working', 'waiting', 'done'])
    expect(r.alerts).toEqual([null, null, null, 'done'])
    expect(r.state.goalActive).toBe(false)
    expect(nextActivity(r.state, stop()).state.activity).toBe('done')
  })

  it('el goal sigue entre vueltas y se refleja en waiting', () => {
    const r = run([hook('UserPromptSubmit', { prompt: '/goal x' }), stop(), hook('PreToolUse'), stop([SHELL])])
    expect(r.activities).toEqual(['working', 'waiting', 'working', 'waiting'])
    expect(r.state.waiting).toEqual({ tasks: [SHELL], crons: 0, goal: true })
  })

  it('/goal clear apaga el goal (y lo quita de waiting)', () => {
    const r = run([hook('UserPromptSubmit', { prompt: '/goal x' }), stop([SHELL]), hook('UserPromptSubmit', { prompt: '/goal clear' })])
    expect(r.state.goalActive).toBe(false)
    expect(r.state.activity).toBe('working')
    expect(nextActivity(r.state, stop()).state.activity).toBe('done')
  })

  it('SessionEnd por clear apaga el goal', () => {
    const r = run([hook('UserPromptSubmit', { prompt: '/goal x' }), hook('SessionEnd', { reason: 'clear' })])
    expect(r.state).toEqual(at('idle'))
  })

  it('el prompt de un subagente no toca el goal', () => {
    const r = nextActivity(at('working'), hook('UserPromptSubmit', { agentId: 'sub-1', prompt: '/goal x' }))
    expect(r.state.goalActive).toBe(false)
  })
})

describe('sameWaiting', () => {
  it('compara por valor', () => {
    expect(sameWaiting(null, null)).toBe(true)
    expect(sameWaiting(null, { tasks: [], crons: 0, goal: true })).toBe(false)
    expect(sameWaiting({ tasks: [SUB], crons: 1, goal: false }, { tasks: [{ ...SUB }], crons: 1, goal: false })).toBe(true)
    expect(sameWaiting({ tasks: [SUB], crons: 1, goal: false }, { tasks: [SHELL], crons: 1, goal: false })).toBe(false)
    expect(sameWaiting({ tasks: [], crons: 1, goal: false }, { tasks: [], crons: 2, goal: false })).toBe(false)
  })
})

describe('nextWorkSpan', () => {
  const NONE = { workStartedAt: null, workEndedAt: null }
  const OPEN = { workStartedAt: 'A', workEndedAt: null }
  const DONE = { workStartedAt: 'A', workEndedAt: 'B' }

  it('working sin encargo abierto empieza otro; con uno abierto lo conserva', () => {
    expect(nextWorkSpan(NONE, 'working', 'T')).toEqual({ workStartedAt: 'T', workEndedAt: null })
    expect(nextWorkSpan(DONE, 'working', 'T')).toEqual({ workStartedAt: 'T', workEndedAt: null })
    expect(nextWorkSpan(OPEN, 'working', 'T')).toBe(OPEN)
  })

  it('needs-input y waiting conservan el encargo', () => {
    expect(nextWorkSpan(OPEN, 'needs-input', 'T')).toBe(OPEN)
    expect(nextWorkSpan(OPEN, 'waiting', 'T')).toBe(OPEN)
    expect(nextWorkSpan(NONE, 'needs-input', 'T')).toBe(NONE)
  })

  it('done y failed cierran el abierto; sin encargo o ya cerrado no cambian', () => {
    expect(nextWorkSpan(OPEN, 'done', 'T')).toEqual({ workStartedAt: 'A', workEndedAt: 'T' })
    expect(nextWorkSpan(OPEN, 'failed', 'T')).toEqual({ workStartedAt: 'A', workEndedAt: 'T' })
    expect(nextWorkSpan(DONE, 'done', 'T')).toBe(DONE)
    expect(nextWorkSpan(NONE, 'failed', 'T')).toBe(NONE)
  })

  it('idle (/clear) lo borra', () => {
    expect(nextWorkSpan(DONE, 'idle', 'T')).toEqual(NONE)
    expect(nextWorkSpan(OPEN, 'idle', 'T')).toEqual(NONE)
  })
})

describe('nextActivity: peticiones retenidas (PermissionRequest)', () => {
  it('interrupted (rechazo o Esc en la terminal): de needs-input o working a idle, sin aviso; conserva el goal', () => {
    expect(nextActivity(at('needs-input'), { type: 'interrupted' })).toEqual({ state: at('idle'), alert: null })
    expect(nextActivity(at('working'), { type: 'interrupted' })).toEqual({ state: at('idle'), alert: null })
    const goal: ActivityState = { ...at('needs-input'), goalActive: true }
    expect(nextActivity(goal, { type: 'interrupted' }).state).toEqual({ ...at('idle'), goalActive: true })
  })

  it.each<AgentActivity>(['idle', 'done', 'failed', 'waiting'])('interrupted en %s: sin cambios', (activity) => {
    const prev = at(activity)
    expect(nextActivity(prev, { type: 'interrupted' })).toEqual({ state: prev, alert: null })
  })

  it('answered (respondida en la app): needs-input → working; en otro estado, sin cambios', () => {
    expect(nextActivity(at('needs-input', 'sub-1'), { type: 'answered' })).toEqual({ state: at('working'), alert: null })
    for (const activity of ['idle', 'working', 'done', 'waiting'] as const) {
      expect(nextActivity(at(activity), { type: 'answered' }).state).toEqual(at(activity))
    }
  })

  it('PermissionRequest → needs-input con aviso; el permission_prompt de después no repite', () => {
    const { activities, alerts } = run([
      hook('UserPromptSubmit'),
      hook('PermissionRequest'),
      hook('Notification', { notificationType: 'permission_prompt' })
    ])
    expect(activities).toEqual(['working', 'needs-input', 'needs-input'])
    expect(alerts).toEqual([null, 'attention', null])
  })
})
