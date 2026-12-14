import { describe, expect, it } from 'vitest'
import type { AgentSpawnDetail } from '@shared/types'
import {
  askedLabel,
  cascadeCloseLabel,
  createdByChip,
  EMPTY_LINK_SEEN,
  linksSeeOptions,
  linksValueText,
  linkThreadLines,
  liveChildren,
  nestUnderParents,
  parentKeyOf,
  spawnAiText,
  spawnAllowResponse,
  spawnDraftErrors,
  spawnDraftOf
} from './agentLinks'

const by = (agentId: string, machineId = 'm1') => ({ agentId, machineId, depth: 1 })

describe('linksSeeOptions', () => {
  it('offers «Todos los equipos» only at the machine level', () => {
    expect(linksSeeOptions('machine', 'repo').map((o) => o.value)).toEqual(['repo', 'space', 'machine', 'all'])
    expect(linksSeeOptions('space', 'repo').map((o) => o.value)).toEqual(['repo', 'space', 'machine'])
    expect(linksSeeOptions('repo', 'space').map((o) => o.value)).toEqual(['repo', 'space', 'machine'])
  })

  it('shows an inherited «all» disabled below the machine level', () => {
    const all = linksSeeOptions('repo', 'all').find((o) => o.value === 'all')
    expect(all).toEqual({ value: 'all', label: 'Todos los equipos (solo leer)', disabled: true })
  })
})

describe('linksValueText', () => {
  it('says each value in a few words', () => {
    expect(linksValueText('linksEnabled', true)).toBe('sí')
    expect(linksValueText('linksSee', 'space')).toBe('su space')
    expect(linksValueText('linksSpawn', 'ask')).toBe('preguntándote')
    expect(linksValueText('linksMaxAgents', 4)).toBe('4')
    expect(linksValueText('model', 'opus')).toBeNull()
  })
})

describe('createdByChip', () => {
  const titles: Record<string, string> = { 'm1|p': 'api-auth' }
  const titleOf = (key: string): string | null => titles[key] ?? null

  it('is null for an agent the user created', () => {
    expect(createdByChip({}, titleOf)).toBeNull()
  })

  it('names the parent and leads to it when it is known', () => {
    expect(createdByChip({ createdBy: by('p') }, titleOf)).toEqual({
      label: 'creado por api-auth',
      name: 'api-auth',
      parentKey: 'm1|p'
    })
  })

  it('falls back when the parent is gone', () => {
    expect(createdByChip({ createdBy: by('x') }, titleOf)).toEqual({
      label: 'creado por otro agente',
      name: null,
      parentKey: null
    })
  })

  it('uses the parent machine in the key', () => {
    expect(parentKeyOf({ createdBy: by('p', 'm2') })).toBe('m2|p')
  })
})

describe('nestUnderParents', () => {
  it('puts children right under their parent, indented, keeping sibling order', () => {
    const parents: Record<string, string> = { c1: 'a', c2: 'a', g1: 'c1' }
    const out = nestUnderParents(['c1', 'a', 'b', 'c2', 'g1'], (id) => parents[id] ?? null)
    expect(out.ids).toEqual(['a', 'c1', 'g1', 'c2', 'b'])
    expect(out.depth).toEqual({ c1: 1, g1: 2, c2: 1 })
  })

  it('leaves a child whose parent is elsewhere in place', () => {
    const out = nestUnderParents(['a', 'c'], (id) => (id === 'c' ? 'other' : null))
    expect(out).toEqual({ ids: ['a', 'c'], depth: {} })
  })

  it('survives a cycle', () => {
    const out = nestUnderParents(['a', 'b'], (id) => (id === 'a' ? 'b' : 'a'))
    expect(out.ids.sort()).toEqual(['a', 'b'])
  })
})

describe('liveChildren', () => {
  const agent = (id: string, status: string, createdBy?: ReturnType<typeof by>, machineId = 'm1') => ({
    machineId,
    record: { id, title: id, createdBy },
    runtime: { status }
  })

  it('returns the running agents it created on its own machine', () => {
    const agents = [
      agent('p', 'running'),
      agent('c1', 'running', by('p')),
      agent('c2', 'closed', by('p')),
      agent('c3', 'running', by('q')),
      agent('c4', 'running', by('p', 'm1'), 'm2')
    ]
    expect(liveChildren(agents, 'm1|p').map((a) => a.record.id)).toEqual(['c1'])
  })

  it('words the checkbox', () => {
    expect(cascadeCloseLabel(1)).toBe('Cerrar también el agente que creó')
    expect(cascadeCloseLabel(3)).toBe('Cerrar también los 3 agentes que creó')
  })
})

describe('linkThreadLines', () => {
  const since = Date.parse('2026-12-14T10:00:00Z')
  const titleOf = (key: string): string | null => (key === 'm1|p' ? 'api-auth' : null)
  const repoOf = (path: string): string => path.split('/').pop() ?? path
  const child = (createdAt: string) => ({
    key: 'm1|c',
    record: { id: 'c', title: 'docs-fix', projectPath: '/r/orquesta', createdAt, createdBy: by('p') },
    runtime: {}
  })

  it('announces a new agent created by another one, once', () => {
    const first = linkThreadLines([child('2026-12-14T10:05:00Z')], EMPTY_LINK_SEEN, since, titleOf, repoOf)
    expect(first.lines).toEqual([{ name: 'api-auth', text: ' creó docs-fix', repo: 'orquesta' }])
    const again = linkThreadLines([child('2026-12-14T10:05:00Z')], first.seen, since, titleOf, repoOf)
    expect(again.lines).toEqual([])
    expect(again.seen).toBe(first.seen)
  })

  it('does not repeat what happened before a reload', () => {
    const out = linkThreadLines([child('2026-12-14T09:00:00Z')], EMPTY_LINK_SEEN, since, titleOf, repoOf)
    expect(out.lines).toEqual([])
    expect(out.seen.spawned.has('m1|c')).toBe(true)
  })

  it('says each new link note by its time', () => {
    const withNote = (at: string, text = 'api-auth no pudo crear otro agente: límite de 4 en orquesta') => ({
      key: 'm1|p',
      record: { id: 'p', title: 'api-auth', projectPath: '/r/orquesta', createdAt: '2026-12-14T09:00:00Z' },
      runtime: { linkNote: { text, at } }
    })
    const a = linkThreadLines([withNote('2026-12-14T10:01:00Z')], EMPTY_LINK_SEEN, since, titleOf, repoOf)
    expect(a.lines).toEqual([{ name: null, text: 'api-auth no pudo crear otro agente: límite de 4 en orquesta', repo: null }])
    expect(linkThreadLines([withNote('2026-12-14T10:01:00Z')], a.seen, since, titleOf, repoOf).lines).toEqual([])
    expect(linkThreadLines([withNote('2026-12-14T10:02:00Z', 'otra')], a.seen, since, titleOf, repoOf).lines).toHaveLength(1)
    expect(linkThreadLines([withNote('2026-12-14T09:59:00Z')], EMPTY_LINK_SEEN, since, titleOf, repoOf).lines).toEqual([])
  })
})

describe('askedLabel', () => {
  it('says who asked', () => {
    expect(askedLabel(undefined)).toBe('Pediste')
    expect(askedLabel('api-auth')).toBe('Le pidió api-auth')
  })
})

describe('spawn request', () => {
  const detail: AgentSpawnDetail = {
    task: 'Arregla los docs',
    name: 'docs-fix',
    projectPath: '/r/orquesta',
    provider: 'claude',
    accountId: null,
    model: null,
    worktree: true
  }

  it('creates as asked without editing', () => {
    expect(spawnAllowResponse(detail, null)).toEqual({ decision: 'allow' })
    expect(spawnAllowResponse(detail, spawnDraftOf(detail))).toEqual({ decision: 'allow' })
  })

  it('sends only what changed', () => {
    const draft = { task: ' Arregla los docs y el README ', name: '', worktree: false }
    expect(spawnAllowResponse(detail, draft)).toEqual({
      decision: 'allow',
      edit: { task: 'Arregla los docs y el README', name: null, worktree: false }
    })
  })

  it('refuses an empty task', () => {
    const draft = { ...spawnDraftOf(detail), task: '  ' }
    expect(spawnDraftErrors(draft)).toEqual(['La tarea no puede quedar vacía.'])
    expect(spawnAllowResponse(detail, draft)).toBeNull()
  })

  it('words the AI line', () => {
    expect(spawnAiText('Claude', 'Trabajo', 'opus')).toBe('Claude · Trabajo · opus')
    expect(spawnAiText('Grok', null, null)).toBe('Grok · modelo por defecto')
  })
})
