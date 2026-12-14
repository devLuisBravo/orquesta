import { describe, expect, it } from 'vitest'
import { DEFAULT_ASSIST_CONFIG, type AssistAction, type AssistActivity, type AssistProposal, type AssistState } from '@shared/assist'
import {
  actionDetail,
  actionTitle,
  actionWhere,
  activityText,
  allowWithRule,
  canEditAction,
  canUndo,
  grantExpiryText,
  grantInputFrom,
  grantScopeText,
  grantWhatText,
  groupDoLabel,
  groupProposals,
  groupTitle,
  homeMachineId,
  homesToDisable,
  isAssistRecord,
  notAssistItem,
  pendingProposals,
  proposalEdit,
  toggleAssistMachine,
  withoutAssist,
  withoutAssistRecords,
  workingText,
  type GrantDraft
} from './assist'

const target = (title: string) => ({ machineId: 'm1', machine: 'torre', agentId: title, title, where: 'torre › self › web · main' })

function proposal(id: string, action: AssistAction, state: AssistProposal['state'] = 'pending'): AssistProposal {
  return { id, n: Number(id.replace(/\D/g, '')) || 1, createdAt: '2026-12-15T10:00:00Z', action, state, result: null, decidedAt: null }
}

function stateWith(enabled: boolean, proposals: AssistProposal[] = []): AssistState {
  return { config: { ...DEFAULT_ASSIST_CONFIG, enabled }, agentId: null, day: null, needsTrust: false, proposals, activity: [] }
}

describe('el agente de Assist sale de las listas', () => {
  it('reconoce el registro y lo quita de agentes e historial', () => {
    const agents = [{ record: { kind: 'claude' as const } }, { record: { kind: 'assist' as const } }]
    expect(isAssistRecord({ kind: 'assist' })).toBe(true)
    expect(isAssistRecord(null)).toBe(false)
    expect(withoutAssist(agents)).toHaveLength(1)
    expect(withoutAssistRecords([{ kind: 'assist' as const }, { kind: 'orchestrator' as const }])).toEqual([{ kind: 'orchestrator' }])
  })

  it('notAssistItem sirve para agentes y para registros', () => {
    expect(notAssistItem({ machineId: 'a', record: { kind: 'assist' } })).toBe(false)
    expect(notAssistItem({ machineId: 'a', kind: 'assist' })).toBe(false)
    expect(notAssistItem({ machineId: 'a', record: { kind: 'claude' } })).toBe(true)
    expect(notAssistItem({ machineId: 'a' })).toBe(true)
  })
})

describe('máquina casa', () => {
  it('la que lo tiene activado, en el orden dado', () => {
    const states = { a: stateWith(false), b: stateWith(true), c: stateWith(true) }
    expect(homeMachineId(states, ['c', 'b'])).toBe('c')
    expect(homeMachineId(states, ['a'])).toBe('b')
    expect(homeMachineId({ a: stateWith(false) }, ['a'])).toBeNull()
  })

  it('al cambiar de casa se apaga en las demás', () => {
    expect(homesToDisable({ a: stateWith(true), b: stateWith(false), c: stateWith(true) }, 'b')).toEqual(['a', 'c'])
  })

  it('marca y desmarca máquinas de la ventana sin repetir', () => {
    expect(toggleAssistMachine(undefined, 'a', true)).toEqual(['a'])
    expect(toggleAssistMachine(['a'], 'a', true)).toEqual(['a'])
    expect(toggleAssistMachine(['a', 'b'], 'a', false)).toEqual(['b'])
  })
})

describe('propuestas', () => {
  it('verbo, objetivo y dirección', () => {
    const resume: AssistAction = { kind: 'control', target: target('web-tests'), action: 'resume', name: null }
    expect(actionTitle(resume)).toBe('Reanudar web-tests')
    expect(actionWhere(resume)).toBe('torre › self › web · main')
    const create: AssistAction = {
      kind: 'new',
      machineId: 'm1',
      machine: 'torre',
      repo: 'self › web',
      where: 'torre › self › web',
      task: 'Arregla el login',
      name: null,
      ai: null,
      model: null,
      worktree: null
    }
    expect(actionTitle(create)).toBe('Crear agente en web')
    expect(actionDetail(create)).toBe('Arregla el login')
    const rule: AssistAction = {
      kind: 'rule',
      machineId: 'm1',
      machine: 'torre',
      level: { kind: 'repo', projectPath: 'C:/x' },
      levelName: 'repo web',
      rule: 'Bash(npm test)',
      reason: 'lo pidieron 3 agentes'
    }
    expect(actionTitle(rule)).toBe('Permitir siempre Bash(npm test)')
    expect(actionWhere(rule)).toBe('repo web · torre')
    expect(canEditAction(create)).toBe(true)
    expect(canEditAction(rule)).toBe(false)
  })

  it('agrupa las iguales y deja aparte las distintas', () => {
    const allow = (id: string, who: string): AssistProposal =>
      proposal(id, {
        kind: 'answer',
        target: target(who),
        requestId: 'r',
        requestTitle: '`npm test`',
        answer: 'allow',
        option: null,
        text: null
      })
    const list = [
      allow('p1', 'a'),
      proposal('p2', { kind: 'control', target: target('b'), action: 'sleep', name: null }),
      allow('p3', 'c'),
      allow('p4', 'd'),
      proposal('p5', { kind: 'control', target: target('e'), action: 'resume', name: null })
    ]
    const groups = groupProposals(list)
    expect(groups.map((g) => g.items.map((p) => p.id))).toEqual([['p1', 'p3', 'p4'], ['p2'], ['p5']])
    expect(groupTitle(groups[0])).toBe('Permitir `npm test` a 3 agentes')
    expect(groupDoLabel(groups[0])).toBe('Permitir los 3')
    expect(groupTitle(groups[1])).toBe('Dormir b')
    expect(groupDoLabel(groups[1])).toBe('Hacer')
  })

  it('solo las pendientes', () => {
    const s = stateWith(true, [
      proposal('p1', { kind: 'control', target: target('a'), action: 'sleep', name: null }),
      proposal('p2', { kind: 'control', target: target('a'), action: 'sleep', name: null }, 'done')
    ])
    expect(pendingProposals(s).map((p) => p.id)).toEqual(['p1'])
    expect(pendingProposals(null)).toEqual([])
  })

  it('la edición solo lleva lo que cambió', () => {
    const send: AssistAction = { kind: 'send', target: target('a'), text: 'hola' }
    expect(proposalEdit(send, { text: 'hola' })).toBeNull()
    expect(proposalEdit(send, { text: ' adiós ' })).toEqual({ text: 'adiós' })
    const create: AssistAction = {
      kind: 'new',
      machineId: 'm1',
      machine: 'torre',
      repo: 'web',
      where: 'torre › web',
      task: 't',
      name: 'x',
      ai: null,
      model: null,
      worktree: null
    }
    expect(proposalEdit(create, { task: 't', name: '' })).toEqual({ name: null })
    expect(proposalEdit(create, { task: 'u', name: 'x' })).toEqual({ task: 'u' })
  })
})

describe('Assist hizo', () => {
  const activity = (patch: Partial<AssistActivity>): AssistActivity => ({
    id: 'a1',
    at: '2026-12-15T10:00:00Z',
    action: { kind: 'control', target: target('web-tests'), action: 'sleep', name: null },
    by: { kind: 'grant', grantId: 'g', grantName: 'dormir' },
    ok: true,
    result: null,
    undo: { kind: 'control', target: target('web-tests'), action: 'resume' },
    undone: false,
    ...patch
  })

  it('una línea por acción y deshacer solo si se puede', () => {
    expect(activityText(activity({}))).toBe('Dormir web-tests · torre › self › web · main')
    expect(canUndo(activity({}))).toBe(true)
    expect(canUndo(activity({ undone: true }))).toBe(false)
    expect(canUndo(activity({ undo: null }))).toBe(false)
    expect(canUndo(activity({ ok: false }))).toBe(false)
  })
})

describe('permisos', () => {
  const draft: GrantDraft = {
    name: 'Dormir y reanudar',
    action: 'control',
    controls: ['sleep', 'resume'],
    machineId: 'm1',
    machineName: 'torre',
    spaceId: null,
    spaceName: 'self',
    repo: '',
    maxNew: '',
    expiresHours: 0
  }

  it('crea el permiso con su ámbito y caducidad', () => {
    const r = grantInputFrom({ ...draft, expiresHours: 1 }, 0)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.grant.scope).toEqual({ machineId: 'm1', machineName: 'torre', spaceId: null, spaceName: null, repo: null })
    expect(r.grant.expiresAt).toBe(new Date(3_600_000).toISOString())
    expect(grantWhatText(r.grant)).toBe('Manejar agentes (dormir, reanudar)')
  })

  it('pide nombre y al menos una acción de control', () => {
    expect(grantInputFrom({ ...draft, name: ' ' }, 0).ok).toBe(false)
    expect(grantInputFrom({ ...draft, controls: [] }, 0).ok).toBe(false)
    expect(grantInputFrom({ ...draft, action: 'new', controls: [], maxNew: '0' }, 0).ok).toBe(false)
    const r = grantInputFrom({ ...draft, action: 'new', maxNew: '2', spaceId: 's', repo: 'web' }, 0)
    expect(r.ok && r.grant.controls).toEqual([])
    expect(r.ok && grantWhatText(r.grant)).toBe('Crear agentes (máx. 2)')
    expect(r.ok && grantScopeText(r.grant.scope)).toBe('torre › self › web')
  })

  it('caducidad en llano', () => {
    expect(grantExpiryText(null, 0)).toBe('no caduca')
    expect(grantExpiryText(new Date(0).toISOString(), 10)).toBe('caducó')
    expect(grantExpiryText(new Date(2026, 11, 20, 18, 5).toISOString(), 0)).toBe('caduca el 20/12 a las 18:05')
  })
})

describe('reglas', () => {
  it('añade la regla a permissions.allow sin repetir y conserva lo que hay', () => {
    expect(allowWithRule({}, 'Bash(npm test)')).toEqual(['Bash(npm test)'])
    expect(allowWithRule({ permissions: { allow: ['Read', 3] } }, 'Bash(npm test)')).toEqual(['Read', 'Bash(npm test)'])
    expect(allowWithRule({ permissions: { allow: ['Bash(npm test)'] } }, 'Bash(npm test)')).toBeNull()
  })
})

describe('mientras trabaja', () => {
  it('dice qué hace en llano', () => {
    expect(workingText('done', 'agents')).toBeNull()
    expect(workingText('working', null)).toBe('Assist está mirando…')
    expect(workingText('working', 'mcp__orquesta__agents')).toBe('Assist está mirando tus agentes…')
    expect(workingText('working', 'mcp__orquesta__agent_wait')).toBe('Assist espera a un agente…')
  })
})
