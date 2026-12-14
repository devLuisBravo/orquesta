import { describe, expect, it } from 'vitest'
import { agentDefaultsView, type AgentDefaultsView } from '@shared/cascade'
import { DEFAULT_AGENT_DEFAULTS } from '@shared/types'
import {
  defaultsValueText,
  dialogLaunchFields,
  dialogUnsendable,
  editLevelDraft,
  isEmptyChange,
  levelDefaultsStatus,
  levelDraftChange,
  levelDraftFromView,
  levelFieldState,
  lockedByFile,
  originText,
  resetLevelField,
  saveAsDefaultChanges
} from './levelDefaults'

const repo = { kind: 'repo', projectPath: '/p' } as const
const space = { kind: 'space', spaceId: 's1' } as const

describe('«Nuevos agentes» de un nivel', () => {
  const view = agentDefaultsView(
    space,
    { machine: { model: 'sonnet' }, space: { effort: 'low' }, repo: { summary: false } },
    'self'
  )

  it('lo resuelto, con lo propio marcado', () => {
    const draft = levelDraftFromView(view)
    expect(draft.form.model).toBe('sonnet')
    expect(draft.form.effort).toBe('low')
    expect(draft.own).toEqual(['effort'])
  })

  it('cada campo: propio con ↺ o heredado con su origen', () => {
    const draft = levelDraftFromView(view)
    expect(levelFieldState(view, draft, 'effort')).toMatchObject({ own: true, locked: false, origin: null })
    expect(levelFieldState(view, draft, 'effort').resetTip).toBe('Usar el heredado: el de Claude Code (de serie)')
    expect(levelFieldState(view, draft, 'model')).toEqual({
      own: false,
      locked: false,
      origin: 'de la máquina',
      resetTip: null,
      lockedTip: null
    })
  })

  it('editar fija el campo aquí; ↺ lo devuelve al heredado; se guarda solo lo cambiado', () => {
    let draft = levelDraftFromView(view)
    expect(isEmptyChange(levelDraftChange(view, draft))).toBe(true)
    draft = editLevelDraft(view, draft, { model: 'haiku' })
    expect(draft.own).toEqual(['model', 'effort'])
    expect(levelDraftChange(view, draft)).toEqual({ set: { model: 'haiku' }, unset: [] })
    draft = resetLevelField(view, draft, 'effort')
    expect(draft.form.effort).toBe('')
    expect(levelDraftChange(view, draft)).toEqual({ set: { model: 'haiku' }, unset: ['effort'] })
  })

  it('en la máquina, ↺ = el de serie, y solo si es distinto', () => {
    const machine = agentDefaultsView({ kind: 'machine' }, { machine: { model: 'sonnet' } })
    const draft = levelDraftFromView(machine)
    expect(levelFieldState(machine, draft, 'model').resetTip).toBe('Usar el de serie: el de Claude Code (de serie)')
    expect(levelDefaultsStatus(machine)).toBe('sonnet · el de Claude Code')
  })

  it('estado en el índice', () => {
    expect(levelDefaultsStatus(view)).toBe('1 propio')
    expect(levelDefaultsStatus(agentDefaultsView(repo, {}))).toBe('todo heredado')
  })
})

describe('lo que fija un settings.json', () => {
  it('el del repo bloquea el campo en el repo y no se guarda encima', () => {
    const view = agentDefaultsView(repo, { machine: { model: 'sonnet' }, repoFile: { model: 'haiku' } })
    expect(lockedByFile(view, 'model')).toBe(true)
    const draft = levelDraftFromView(view)
    const state = levelFieldState(view, draft, 'model')
    expect(state).toMatchObject({ locked: true, origin: 'del settings del repo' })
    expect(state.lockedTip).toContain('.claude/settings.json del repo')
    expect(editLevelDraft(view, draft, { model: 'opus' })).toBe(draft)
  })

  it('orígenes de settings de la máquina y del space (aún fuera del contrato) y desconocidos', () => {
    expect(originText('machineFile', null)).toBe('del settings de la máquina')
    expect(originText('spaceFile', 'self')).toBe('del settings del space self')
    expect(originText('otro-nuevo', null)).toBe('heredado')
    // Visto desde la máquina, el settings de la máquina manda; desde el repo, no.
    const fromFile = (level: AgentDefaultsView['level']): AgentDefaultsView => {
      const view = agentDefaultsView(level, { machine: { model: 'sonnet' } })
      return { ...view, origin: { ...view.origin, model: 'machineFile' as never } }
    }
    expect(lockedByFile(fromFile({ kind: 'machine' }), 'model')).toBe(true)
    expect(lockedByFile(fromFile(repo), 'model')).toBe(false)
  })
})

describe('diálogo de nuevo agente con la cascada', () => {
  const resolved = { model: 'opus', effort: 'high', permissionMode: null, orchestrate: true } as const

  it('manda solo lo cambiado a mano', () => {
    expect(dialogLaunchFields(resolved, resolved)).toEqual({})
    expect(dialogLaunchFields(resolved, { ...resolved, model: 'haiku', orchestrate: false })).toEqual({
      model: 'haiku',
      orchestrate: false
    })
    expect(dialogLaunchFields(resolved, { ...resolved, permissionMode: 'plan' })).toEqual({ permissionMode: 'plan' })
  })

  it('«el de Claude Code» sobre un valor de la cascada no se puede mandar', () => {
    expect(dialogUnsendable(resolved, { ...resolved, model: null })).toBe(true)
    expect(dialogLaunchFields(resolved, { ...resolved, model: null })).toEqual({})
    expect(dialogUnsendable(resolved, resolved)).toBe(false)
  })

  it('«Usar como predeterminado» guarda cada campo en el nivel del que salía', () => {
    const view = agentDefaultsView(
      repo,
      { machine: { effort: 'medium' }, space: { model: 'sonnet' }, repo: { isolation: 'never' } },
      'self'
    )
    const saves = saveAsDefaultChanges(
      view,
      { model: 'haiku', effort: 'low', permissionMode: 'plan', isolation: 'always' },
      space
    )
    expect(saves).toEqual([
      { level: space, change: { set: { model: 'haiku' }, unset: [] } },
      { level: { kind: 'machine' }, change: { set: { effort: 'low', permissionMode: 'plan' }, unset: [] } },
      { level: repo, change: { set: { isolation: 'always' }, unset: [] } }
    ])
  })

  it('lo que fija el settings del repo no se guarda', () => {
    const view = agentDefaultsView(repo, { repoFile: { model: 'haiku' } })
    expect(saveAsDefaultChanges(view, { ...DEFAULT_AGENT_DEFAULTS, model: 'opus' }, null)).toEqual([])
  })
})

describe('valores en pocas palabras', () => {
  it('textos', () => {
    expect(defaultsValueText('model', null)).toBe('el de Claude Code')
    expect(defaultsValueText('effort', 'high')).toBe('alto')
    expect(defaultsValueText('isolation', 'never')).toBe('nunca')
    expect(defaultsValueText('summary', false)).toBe('no')
    expect(defaultsValueText('maxConcurrentSubagents', null)).toBe('sin límite propio')
    expect(defaultsValueText('linksEnabled', false)).toBe('no')
    expect(defaultsValueText('linksSend', 'visible')).toBe('a todos los que ven')
    expect(defaultsValueText('linksMaxDepth', 2)).toBe('2')
  })
})
