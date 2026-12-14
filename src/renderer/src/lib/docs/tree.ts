// Árbol de la vista Docs: de la lista plana de main a carpetas anidadas, y las raíces agrupadas por space.

import { docBaseName, docDirOf, isMarkdownRel } from '@shared/docs'
import type { DocsEntry, DocsRootInfo } from '@shared/docs'

export interface DocsNode {
  rel: string
  name: string
  kind: 'dir' | 'file'
  children: DocsNode[]
}

/** Carpetas y `.md` anidados (las imágenes no se listan: se ven dentro de las notas). Carpetas primero. */
export function buildDocsTree(entries: readonly DocsEntry[]): DocsNode[] {
  const root: DocsNode[] = []
  const dirs = new Map<string, DocsNode>()
  const childrenOf = (dir: string): DocsNode[] => (dir === '' ? root : (dirs.get(dir)?.children ?? root))
  for (const e of entries) {
    if (e.kind === 'file' && !isMarkdownRel(e.rel)) continue
    const node: DocsNode = { rel: e.rel, name: docBaseName(e.rel), kind: e.kind, children: [] }
    if (e.kind === 'dir') dirs.set(e.rel, node)
    childrenOf(docDirOf(e.rel)).push(node)
  }
  const sort = (list: DocsNode[]): void => {
    list.sort((a, b) =>
      a.kind !== b.kind ? (a.kind === 'dir' ? -1 : 1) : a.name.localeCompare(b.name, 'es', { sensitivity: 'base', numeric: true })
    )
    for (const n of list) sort(n.children)
  }
  sort(root)
  return root
}

/** Las rutas de todos los archivos (para resolver enlaces). */
export function docsFiles(entries: readonly DocsEntry[]): string[] {
  return entries.filter((e) => e.kind === 'file').map((e) => e.rel)
}

/** Carpetas que contienen `rel` (para desplegarlas al abrir una nota). */
export function ancestorsOf(rel: string): string[] {
  const out: string[] = []
  let dir = docDirOf(rel)
  while (dir !== '') {
    out.unshift(dir)
    dir = docDirOf(dir)
  }
  return out
}

export interface DocsSpaceGroup {
  space: DocsRootInfo
  repos: DocsRootInfo[]
}

export interface DocsRootGroups {
  /** El equipo, solo si tiene carpeta. */
  machine: DocsRootInfo | null
  assist: DocsRootInfo | null
  spaces: DocsSpaceGroup[]
}

/** Raíces de una máquina agrupadas para la barra lateral. */
export function groupDocsRoots(roots: readonly DocsRootInfo[]): DocsRootGroups {
  const machine = roots.find((r) => r.level.kind === 'machine' && r.dirLabel !== null) ?? null
  const assist = roots.find((r) => r.level.kind === 'assist') ?? null
  const spaces: DocsSpaceGroup[] = roots
    .filter((r) => r.level.kind === 'space')
    .map((space) => ({
      space,
      repos: roots.filter(
        (r) => r.level.kind === 'repo' && space.level.kind === 'space' && r.spaceId === space.level.spaceId
      )
    }))
  return { machine, assist, spaces }
}
