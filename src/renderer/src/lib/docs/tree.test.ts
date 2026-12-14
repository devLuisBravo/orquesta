import { describe, expect, it } from 'vitest'
import type { DocsRootInfo } from '@shared/docs'
import { ancestorsOf, buildDocsTree, docsFiles, groupDocsRoots } from './tree'

describe('docs tree', () => {
  it('nests folders first and hides images', () => {
    const tree = buildDocsTree([
      { rel: 'z.md', kind: 'file' },
      { rel: 'notas', kind: 'dir' },
      { rel: 'notas/b.md', kind: 'file' },
      { rel: 'notas/x.png', kind: 'file' },
      { rel: 'a.md', kind: 'file' }
    ])
    expect(tree.map((n) => n.name)).toEqual(['notas', 'a.md', 'z.md'])
    expect(tree[0].children.map((n) => n.rel)).toEqual(['notas/b.md'])
    expect(docsFiles([{ rel: 'a.md', kind: 'file' }, { rel: 'd', kind: 'dir' }])).toEqual(['a.md'])
    expect(ancestorsOf('a/b/c.md')).toEqual(['a', 'a/b'])
  })

  it('groups roots: machine only with a folder, repos under their space', () => {
    const base = { exists: true, hasObsidian: false, settings: { dir: null, tellAgents: false, grantAccess: false } }
    const roots: DocsRootInfo[] = [
      { ...base, level: { kind: 'machine' }, key: 'machine', name: 'Este equipo', spaceId: null, dirLabel: null },
      { ...base, level: { kind: 'space', spaceId: 's1' }, key: 'space:s1', name: 'self', spaceId: null, dirLabel: 'docs/' },
      { ...base, level: { kind: 'repo', projectPath: 'C:/r' }, key: 'repo:C:/r', name: 'r', spaceId: 's1', dirLabel: 'docs/' }
    ]
    const groups = groupDocsRoots(roots)
    expect(groups.machine).toBeNull()
    expect(groups.spaces).toHaveLength(1)
    expect(groups.spaces[0].repos.map((r) => r.name)).toEqual(['r'])
  })
})
