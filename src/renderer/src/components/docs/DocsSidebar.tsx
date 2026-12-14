import { useEffect, useRef, useState } from 'react'
import { docsLevelKey, validDocName } from '@shared/docs'
import type { DocsLevel, DocsRootInfo } from '@shared/docs'
import { hasDocs } from '@shared/protocol'
import type { MachineInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { isMachineOffline, orderMachines } from '@renderer/lib/machines'
import { buildDocsTree, groupDocsRoots } from '@renderer/lib/docs/tree'
import type { DocsNode } from '@renderer/lib/docs/tree'
import { useStore } from '@renderer/state/store'
import { rootId, useDocsStore } from '@renderer/state/docsStore'
import { Chevron } from '../ui/UiIcons'
import { MachineIcon } from '../ui/MachineIcon'
import { HomeIcon } from '../icons'

/** Máquinas con docs (su anfitrión los anuncia y está conectada). */
export function useDocsMachines(): MachineInfo[] {
  const machines = useStore((s) => s.machines)
  return orderMachines(machines).filter((m) => hasDocs(m.hostCaps) && !isMachineOffline(m))
}

interface NamingTarget {
  machineId: string
  level: DocsLevel
  dirRel: string
  kind: 'note' | 'dir'
}

interface MenuState {
  x: number
  y: number
  machineId: string
  level: DocsLevel
  rel: string | null
  kind: 'dir' | 'file' | 'root'
}

const KIND_TEXT = { note: 'Nombre de la nota', dir: 'Nombre de la carpeta' } as const

/** Nombre en línea de una nota o carpeta nueva: Intro crea, Esc cancela. */
function NameForm({ target, onDone }: { target: NamingTarget; onDone(): void }): React.JSX.Element {
  const [name, setName] = useState('')
  const create = useDocsStore((s) => s.create)
  const valid = validDocName(name.trim())
  async function submit(): Promise<void> {
    if (!valid) return
    const rel = await create(target.machineId, target.level, target.dirRel, name.trim(), target.kind)
    if (rel !== null) onDone()
  }
  return (
    <form
      className="dx-name-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <input
        autoFocus
        aria-label={KIND_TEXT[target.kind]}
        placeholder={KIND_TEXT[target.kind]}
        value={name}
        aria-invalid={name !== '' && !valid}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onDone()
          }
        }}
        onBlur={() => {
          if (name.trim() === '') onDone()
        }}
      />
    </form>
  )
}

function ContextMenu({ menu, local, onClose, onName }: {
  menu: MenuState
  local: boolean
  onClose(): void
  onName(target: NamingTarget): void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const askConfirm = useStore((s) => s.askConfirm)
  const loadTree = useDocsStore((s) => s.loadTree)
  const closeDoc = useDocsStore((s) => s.closeDoc)
  const setNotice = useDocsStore((s) => s.setNotice)

  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  useEffect(() => {
    ref.current?.querySelector('button')?.focus()
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) closeRef.current()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeRef.current()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  const dirRel = menu.kind === 'file' ? null : (menu.rel ?? '')
  async function trash(): Promise<void> {
    onClose()
    if (menu.rel === null) return
    const name = menu.rel.slice(menu.rel.lastIndexOf('/') + 1)
    const ok = await askConfirm({
      title: 'Mandar a la Papelera',
      message: `«${name}» irá a la Papelera de este equipo.\nDesde allí se puede recuperar.`,
      confirmLabel: 'Mandar a la Papelera',
      danger: true
    })
    if (!ok) return
    try {
      await getApi().docs.trash(menu.machineId, menu.level, menu.rel)
      const open = useDocsStore.getState().open
      if (open && open.machineId === menu.machineId && (open.rel === menu.rel || open.rel.startsWith(`${menu.rel}/`))) closeDoc()
      await loadTree(menu.machineId, menu.level)
    } catch (err) {
      setNotice(errorMessage(err))
    }
  }
  async function show(): Promise<void> {
    onClose()
    try {
      await getApi().docs.showInFolder(menu.machineId, menu.level, menu.rel)
    } catch (err) {
      setNotice(errorMessage(err))
    }
  }

  return (
    <div ref={ref} role="menu" className="ui-glass dx-menu rounded-menu" style={{ left: menu.x, top: menu.y }}>
      {dirRel !== null && (
        <>
          <button type="button" role="menuitem" onClick={() => (onClose(), onName({ machineId: menu.machineId, level: menu.level, dirRel, kind: 'note' }))}>
            Nueva nota
          </button>
          <button type="button" role="menuitem" onClick={() => (onClose(), onName({ machineId: menu.machineId, level: menu.level, dirRel, kind: 'dir' }))}>
            Nueva carpeta
          </button>
        </>
      )}
      {local && (
        <button type="button" role="menuitem" onClick={() => void show()}>
          Mostrar en la carpeta
        </button>
      )}
      {local && menu.rel !== null && (
        <button type="button" role="menuitem" className="is-danger" onClick={() => void trash()}>
          Mandar a la Papelera…
        </button>
      )}
    </div>
  )
}

interface TreeProps {
  machineId: string
  root: DocsRootInfo
  nodes: DocsNode[]
  naming: NamingTarget | null
  setNaming(target: NamingTarget | null): void
  onMenu(e: React.MouseEvent, rel: string | null, kind: MenuState['kind']): void
}

function TreeNodes({ machineId, root, nodes, naming, setNaming, onMenu }: TreeProps): React.JSX.Element {
  const id = rootId(machineId, root.key)
  const expanded = useDocsStore((s) => s.expanded)
  const open = useDocsStore((s) => s.open)
  const toggleExpanded = useDocsStore((s) => s.toggleExpanded)
  const openDoc = useDocsStore((s) => s.openDoc)
  const isNaming = (dir: string): boolean =>
    naming !== null && naming.machineId === machineId && naming.dirRel === dir && naming.level === root.level
  return (
    <ul>
      {nodes.map((node) => {
        if (node.kind === 'file') {
          const current = open?.machineId === machineId && open.key === root.key && open.rel === node.rel
          return (
            <li key={node.rel}>
              <button
                type="button"
                className="dx-row"
                aria-current={current}
                onClick={() => void openDoc(machineId, root.level, node.rel)}
                onContextMenu={(e) => onMenu(e, node.rel, 'file')}
              >
                <span className="dx-chev" />
                <span className="dx-row-name">{node.name.replace(/\.md$/i, '')}</span>
              </button>
            </li>
          )
        }
        const key = `${id}\n${node.rel}`
        const isOpen = expanded[key] === true
        return (
          <li key={node.rel}>
            <button
              type="button"
              className="dx-row dx-row--dir"
              aria-expanded={isOpen}
              onClick={() => toggleExpanded(key)}
              onContextMenu={(e) => onMenu(e, node.rel, 'dir')}
            >
              <span className="dx-chev">
                <Chevron dir={isOpen ? 'down' : 'right'} size={10} />
              </span>
              <span className="dx-row-name">{node.name}</span>
            </button>
            {isOpen && (
              <>
                {node.children.length > 0 && (
                  <TreeNodes machineId={machineId} root={root} nodes={node.children} naming={naming} setNaming={setNaming} onMenu={onMenu} />
                )}
                {isNaming(node.rel) && naming && <NameForm target={naming} onDone={() => setNaming(null)} />}
              </>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Una raíz: su fila y, desplegada, su árbol con «Nueva nota» y «Nueva carpeta» al pie. */
function RootBlock({ machineId, root, label, onMenu, naming, setNaming }: {
  machineId: string
  root: DocsRootInfo
  label: string
  naming: NamingTarget | null
  setNaming(target: NamingTarget | null): void
  onMenu(e: React.MouseEvent, machineId: string, level: DocsLevel, rel: string | null, kind: MenuState['kind']): void
}): React.JSX.Element {
  const id = rootId(machineId, root.key)
  const isOpen = useDocsStore((s) => s.expanded[id] === true)
  const tree = useDocsStore((s) => s.trees[id])
  const selected = useDocsStore((s) => {
    const sel = s.open ?? s.selectedRoot
    return sel !== null && sel.machineId === machineId && sel.key === root.key && s.open === null
  })
  const toggleExpanded = useDocsStore((s) => s.toggleExpanded)
  const loadTree = useDocsStore((s) => s.loadTree)
  const selectRoot = useDocsStore((s) => s.selectRoot)
  const closeDoc = useDocsStore((s) => s.closeDoc)
  const nodes = tree ? buildDocsTree(tree.entries) : []
  const namingHere = naming !== null && naming.machineId === machineId && naming.level === root.level && naming.dirRel === ''

  function onClick(): void {
    toggleExpanded(id, !isOpen || !selected ? true : false)
    closeDoc()
    selectRoot(machineId, root.key)
    if (root.exists) void loadTree(machineId, root.level)
  }

  return (
    <li>
      <button
        type="button"
        className="dx-row dx-row--root"
        aria-expanded={isOpen}
        aria-selected={selected}
        onClick={onClick}
        onContextMenu={(e) => (root.exists ? onMenu(e, machineId, root.level, null, 'root') : undefined)}
      >
        <span className="dx-chev">
          <Chevron dir={isOpen ? 'down' : 'right'} size={10} />
        </span>
        <span className="dx-row-name">{label}</span>
        {root.dirLabel && root.level.kind !== 'machine' && root.level.kind !== 'assist' && (
          <span className="dx-row-meta">{root.dirLabel}</span>
        )}
      </button>
      {isOpen && (
        <>
          {!root.exists ? (
            <p className="dx-note">Aún no tiene {root.dirLabel ?? 'carpeta'}</p>
          ) : (
            <>
              {nodes.length > 0 && (
                <TreeNodes
                  machineId={machineId}
                  root={root}
                  nodes={nodes}
                  naming={naming}
                  setNaming={setNaming}
                  onMenu={(e, rel, kind) => onMenu(e, machineId, root.level, rel, kind)}
                />
              )}
              {tree?.truncated && <p className="dx-note">Hay más archivos de los que se listan.</p>}
              {namingHere && naming ? (
                <NameForm target={naming} onDone={() => setNaming(null)} />
              ) : (
                <div className="dx-actions">
                  <button
                    type="button"
                    className="ui-btn ui-btn--text ui-btn--sm"
                    onClick={() => setNaming({ machineId, level: root.level, dirRel: '', kind: 'note' })}
                  >
                    + Nueva nota
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn--text ui-btn--sm"
                    onClick={() => setNaming({ machineId, level: root.level, dirRel: '', kind: 'dir' })}
                  >
                    + Nueva carpeta
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </li>
  )
}

function MachineRoots({ machine, ...rest }: {
  machine: MachineInfo
  naming: NamingTarget | null
  setNaming(target: NamingTarget | null): void
  onMenu(e: React.MouseEvent, machineId: string, level: DocsLevel, rel: string | null, kind: MenuState['kind']): void
}): React.JSX.Element {
  const roots = useDocsStore((s) => s.roots[machine.machineId])
  const error = useDocsStore((s) => s.rootsError[machine.machineId])
  const expanded = useDocsStore((s) => s.expanded)
  const toggleExpanded = useDocsStore((s) => s.toggleExpanded)
  const groups = groupDocsRoots(roots ?? [])
  const id = machine.machineId
  const common = { machineId: id, ...rest }
  return (
    <section aria-label={machine.name}>
      <div className="dx-machine">
        <MachineIcon icon={machine.icon} size={12} />
        {machine.name}
        {machine.isLocal && (
          <>
            <HomeIcon className="size-3 shrink-0 text-dim" />
            <span className="sr-only">, este equipo</span>
          </>
        )}
      </div>
      {error && <p className="dx-note">{error}</p>}
      {!roots && !error && <p className="dx-note">Buscando docs…</p>}
      <ul className="dx-tree">
        {groups.spaces.map(({ space, repos }) => {
          const key = `${id}\ngroup:${space.key}`
          const isOpen = expanded[key] !== false
          return (
            <li key={space.key}>
              <button type="button" className="dx-row dx-row--root" aria-expanded={isOpen} onClick={() => toggleExpanded(key, !isOpen)}>
                <span className="dx-chev">
                  <Chevron dir={isOpen ? 'down' : 'right'} size={10} />
                </span>
                <span className="dx-row-name">{space.name}</span>
              </button>
              {isOpen && (
                <ul>
                  <RootBlock {...common} root={space} label="Docs del space" />
                  {repos.map((repo) => (
                    <RootBlock key={repo.key} {...common} root={repo} label={repo.name} />
                  ))}
                </ul>
              )}
            </li>
          )
        })}
        {groups.machine && <RootBlock {...common} root={groups.machine} label="Carpeta del equipo" />}
        {groups.assist && <RootBlock {...common} root={groups.assist} label="Assist" />}
      </ul>
    </section>
  )
}

/** Columna del «dónde» de Docs: los niveles de cada máquina con su carpeta y el árbol plegable. */
export function DocsSidebar(): React.JSX.Element {
  const machines = useDocsMachines()
  const [naming, setNaming] = useState<NamingTarget | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)

  function onMenu(e: React.MouseEvent, machineId: string, level: DocsLevel, rel: string | null, kind: MenuState['kind']): void {
    e.preventDefault()
    setMenu({ x: e.clientX, y: e.clientY, machineId, level, rel, kind })
  }

  return (
    <nav className="dx-side" aria-label="Docs">
      <div className="dx-side-head">Dónde</div>
      <div className="dx-side-body">
        {machines.length === 0 && <p className="dx-note">Ninguna máquina conectada tiene docs.</p>}
        {machines.map((m) => (
          <MachineRoots key={m.machineId} machine={m} naming={naming} setNaming={setNaming} onMenu={onMenu} />
        ))}
      </div>
      {menu && (
        <ContextMenu
          menu={menu}
          local={machines.find((m) => m.machineId === menu.machineId)?.isLocal ?? false}
          onClose={() => setMenu(null)}
          onName={(target) => {
            const id = rootId(target.machineId, docsLevelKey(target.level))
            useDocsStore.getState().toggleExpanded(target.dirRel === '' ? id : `${id}\n${target.dirRel}`, true)
            setNaming(target)
          }}
        />
      )}
    </nav>
  )
}
