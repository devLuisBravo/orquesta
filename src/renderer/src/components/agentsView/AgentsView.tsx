import { withoutAssist } from '@renderer/lib/assist'
import { useEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { MachineInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useAgentsViewStore } from '@renderer/state/agentsViewStore'
import {
  currentSelection,
  fieldGroups,
  fieldOrder,
  stepSelection,
  summaryCounts,
  summaryParts,
  verticalNeighbor,
  type SummaryCounts,
  type SummaryKey
} from '@renderer/lib/agentsView'
import {
  agentsLayout,
  filterActive,
  keepIds,
  matchesFilter,
  NO_FILTER,
  pruneFilter,
  showFilters,
  shownText,
  splitByRepo,
  type AgentsLayout,
  type SpaceGroup
} from '@renderer/lib/agentsList'
import { seenState } from '@renderer/lib/agentState'
import { focusShape, SHAPE_WORD, type FocusShape } from '@renderer/lib/focus'
import { useNow } from '@renderer/lib/clock'
import { agentKey, forAttention, machineKey, spaceKey, groupByMachine, isMachineOffline, PLATFORM_LABEL } from '@renderer/lib/machines'
import { MACHINE_TONE_LABEL, machineStatusText, machineTone } from '@renderer/lib/machineIcons'
import { spaceOfProject } from '@renderer/lib/paths'
import { baseName } from '@renderer/lib/format'
import { parentKeyOf } from '@renderer/lib/agentLinks'
import { agentProviderOf, providerName } from '@renderer/lib/providers'
import { FolderIcon, HomeIcon } from '../icons'
import { MachineIcon } from '../ui/MachineIcon'
import { Tooltip } from '../ui/Tooltip'
import { Select, type SelectOption } from '../ui/Select'
import { Button } from '../ui/Button'
import { Sky } from '../ui/Sky'
import { StateShape } from '../focus/StateShape'
import { SearchIcon } from '../focus/FocusIcons'
import { AgentTile } from './AgentTile'
import { AgentPopover, cardElement, focusCard } from './AgentPopover'
import './agents.css'

/** Forma de cada grupo del resumen (la de Foco; «te necesitan» cuenta también los errores). */
const SUMMARY_SHAPE: Record<SummaryKey, FocusShape> = {
  needs: 'needs',
  working: 'working',
  done: 'done',
  seen: 'seen',
  idle: 'seen'
}

/** «● 4 te necesitan  ◔ 4 trabajando  ✓ 2 listos»: forma y número de cada estado; solo los tres que avisan, en color. */
function SummaryLine({ counts }: { counts: SummaryCounts }): React.JSX.Element {
  const parts = summaryParts(counts)
  return (
    <div className="av-summary">
      {parts.length === 0 ? (
        <span className="av-dim">Sin agentes abiertos</span>
      ) : (
        parts.map((part) => (
          <span key={part.key} data-summary={part.key} className={`av-count av-count--${part.key}`}>
            <StateShape shape={SUMMARY_SHAPE[part.key]} size={14} />
            <span>
              <b>{part.count}</b> {part.label}
            </span>
          </span>
        ))
      )}
    </div>
  )
}

/**
 * Cabecera de una máquina: su icono del color de la conexión, su nombre y una casita en la de esta ventana; el estado (y, sin conexión, cuándo se vio), en el tooltip.
 */
function MachineHeader({ machine, count }: { machine: MachineInfo; count: number }): React.JSX.Element {
  const now = useNow()
  const offline = isMachineOffline(machine)
  const tone = machineTone(machine)
  const system = machine.platform ? PLATFORM_LABEL[machine.platform] : null
  const tip = (
    <span className="flex flex-col gap-0.5">
      <span>{system ? `${machine.name} · ${system}` : machine.name}</span>
      <span>{machineStatusText(machine, now)}</span>
    </span>
  )
  return (
    <h2 className={`av-machine${offline ? ' is-offline' : ''}`}>
      <Tooltip content={tip} side="right">
        <span className="av-machine-in">
          <MachineIcon icon={machine.icon} tone={tone} />
          <span className="truncate">{machine.name}</span>
          <span className="sr-only">, {MACHINE_TONE_LABEL[tone]}</span>
          {machine.isLocal && (
            <>
              <HomeIcon className="size-3 shrink-0 text-dim" />
              <span className="sr-only">, este equipo</span>
            </>
          )}
        </span>
      </Tooltip>
      <span className="av-n">{count}</span>
    </h2>
  )
}

/** Un space: su nombre y, por repo, sus agentes (tarjetas o filas). `nested`: bajo la cabecera de su máquina. */
function SpaceSection({
  group,
  current,
  layout,
  multiProvider,
  nested = false
}: {
  group: SpaceGroup
  current: string | null
  layout: AgentsLayout
  multiProvider: boolean
  nested?: boolean
}): React.JSX.Element {
  const Heading = nested ? 'h3' : 'h2'
  return (
    <section aria-label={group.name} className="av-space">
      <Heading className="av-space-h">
        <FolderIcon className="av-space-i" />
        <span className="truncate">{group.name}</span>
        <span className="av-n">{group.ids.length}</span>
      </Heading>
      {group.repos.map((repo) => (
        <div key={repo.key} className="av-repo" role="group" aria-label={`${repo.name} · ${group.name}`}>
          <div className="av-repo-h">
            <span className="av-repo-name">{repo.name}</span>
            <span className="av-n">{repo.ids.length}</span>
          </div>
          <div className={layout === 'grid' ? 'av-grid' : 'av-list'}>
            {repo.ids.map((id) => (
              <AgentTile
                key={id}
                id={id}
                tabbable={id === current}
                layout={layout}
                multiProvider={multiProvider}
                depth={repo.depth?.[id] ?? 0}
              />
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}

/** Filtros (estado, máquina, space, IA) y búsqueda: solo con muchos agentes (`FILTERS_MIN`). */
function FilterBar({
  machines,
  spaces,
  providers,
  shown,
  total,
  searchRef
}: {
  machines: SelectOption[]
  spaces: SelectOption[]
  providers: SelectOption[]
  shown: number
  total: number
  searchRef: React.RefObject<HTMLInputElement | null>
}): React.JSX.Element {
  const filter = useAgentsViewStore((s) => s.filter)
  const setFilter = useAgentsViewStore((s) => s.setFilter)
  const all = { value: '', label: 'Todos' }
  const shapes: SelectOption[] = [
    all,
    ...(['needs', 'error', 'done', 'working', 'seen', 'asleep'] as const).map((shape) => ({
      value: shape,
      label: SHAPE_WORD[shape],
      node: (
        <span className="av-opt">
          <StateShape shape={shape} size={14} />
          {SHAPE_WORD[shape]}
        </span>
      )
    }))
  ]
  const more = shownText(shown, total)
  return (
    <div className="av-filters" role="search">
      <label className="av-search">
        <SearchIcon size={14} />
        <input
          ref={searchRef}
          type="search"
          value={filter.query}
          spellCheck={false}
          aria-label="Buscar agentes"
          placeholder="Buscar por nombre, repo, space o rama"
          onChange={(e) => setFilter({ query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && filter.query) {
              e.preventDefault()
              e.stopPropagation()
              setFilter({ query: '' })
            }
          }}
        />
        <kbd>Ctrl+K</kbd>
      </label>
      <Select
        label="Estado"
        value={filter.shape ?? ''}
        options={shapes}
        onChange={(v) => setFilter({ shape: v === '' ? null : (v as FocusShape) })}
      />
      {machines.length > 1 && (
        <Select
          label="Máquina"
          value={filter.machineId ?? ''}
          options={[all, ...machines]}
          onChange={(v) => setFilter({ machineId: v === '' ? null : v })}
        />
      )}
      {spaces.length > 1 && (
        <Select
          label="Space"
          value={filter.space ?? ''}
          options={[all, ...spaces]}
          onChange={(v) => setFilter({ space: v === '' ? null : v })}
        />
      )}
      {providers.length > 1 && (
        <Select
          label="IA"
          value={filter.provider ?? ''}
          options={[all, ...providers]}
          onChange={(v) => setFilter({ provider: v === '' ? null : v })}
        />
      )}
      {more && <span className="av-shown">{more}</span>}
      {filterActive(filter) && (
        <Button variant="text" size="sm" onClick={() => useAgentsViewStore.getState().clearFilter()}>
          Quitar filtros
        </Button>
      )}
    </div>
  )
}

/**
 * Vista «Agentes» (la capa pro): todos los agentes vivos de todas las máquinas, agrupados por máquina (con más de una)
 * › space › repo, en orden fijo (un estado nunca mueve nada: se ve por forma, palabra y color). Con menos de 6,
 * tarjetas; desde 6, lista agrupada; desde 20, filtros y búsqueda (Ctrl+K). Encima, el resumen por estado (sin las
 * máquinas desconectadas). Clic: minimodal para responder con texto o voz; doble clic: su terminal. Teclado: J/K o
 * ←/→ y ↑/↓ para moverse, Enter abre, Esc cierra.
 * Se suscribe solo a la forma del campo (qué agentes y en qué grupo) y al recuento: cada agente, a lo suyo.
 */
export function AgentsView(): React.JSX.Element {
  // La forma del campo como texto: solo cambia si entra o sale un agente, o cambia un space.
  const signature = useStore((s) => {
    const agents = withoutAssist(s.agents)
    const groups = fieldGroups(agents, s.spaces, s.windowsOf)
    const paths = new Map(agents.map((a) => [agentKey(a), a.record.projectPath]))
    const parents = new Map(agents.map((a) => [agentKey(a), parentKeyOf(a.record)]))
    return JSON.stringify(splitByRepo(groups, (id) => paths.get(id), (id) => parents.get(id) ?? null))
  })
  const tree = useMemo(() => JSON.parse(signature) as SpaceGroup[], [signature])
  const total = useMemo(() => tree.reduce((n, g) => n + g.ids.length, 0), [tree])
  const machines = useStore((s) => s.machines)
  const layout = agentsLayout(total)
  const filtersShown = showFilters(total)
  const storedFilter = useAgentsViewStore((s) => s.filter)

  // Lo que se puede filtrar, según los agentes que hay.
  const options = useStore(
    useShallow((s) => {
      const machineIds = new Set<string>()
      const providers = new Set<string>()
      for (const a of withoutAssist(s.agents)) {
        machineIds.add(a.machineId)
        providers.add(agentProviderOf(a.record) ?? 'claude')
      }
      return { machineIds: [...machineIds].join('\n'), providers: [...providers].sort().join('\n') }
    })
  )
  const machineOptions = useMemo<SelectOption[]>(() => {
    const ids = options.machineIds.split('\n')
    return machines
      .filter((m) => ids.includes(m.machineId))
      .map((m) => ({ value: m.machineId, label: m.name }))
  }, [machines, options.machineIds])
  const spaceOptions = useMemo<SelectOption[]>(() => tree.map((g) => ({ value: g.key, label: g.name })), [tree])
  const providerOptions = useMemo<SelectOption[]>(
    () => (options.providers ? options.providers.split('\n').map((p) => ({ value: p, label: providerName(p as 'claude') })) : []),
    [options.providers]
  )
  const multiProvider = providerOptions.length > 1

  // Sin la barra (pocos agentes) no se filtra; un filtro de algo que ya no está se quita.
  const filter = filtersShown
    ? pruneFilter(storedFilter, {
        machines: machineOptions.map((o) => o.value),
        spaces: spaceOptions.map((o) => o.value),
        providers: providerOptions.map((o) => o.value)
      })
    : NO_FILTER
  const filtering = filterActive(filter)
  const kept = useStore((s) => {
    if (!filtering) return ''
    return withoutAssist(s.agents)
      .filter((a) => {
        const key = agentKey(a)
        const own = s.spaces.filter((sp) => sp.machineId === a.machineId)
        const space = spaceOfProject(own, a.record.projectPath, s.windowsOf(a.machineId))
        const machine = s.machines.find((m) => m.machineId === a.machineId)
        return matchesFilter(
          {
            shape: focusShape(seenState(a.runtime, s.seenDone[key])),
            machineId: a.machineId,
            space: space ? spaceKey(space) : machineKey(a.machineId, ''),
            provider: agentProviderOf(a.record) ?? 'claude',
            words: [
              a.record.title,
              baseName(a.record.projectPath),
              space?.name,
              a.record.branch,
              machine?.name
            ]
          },
          filter
        )
      })
      .map(agentKey)
      .join('\n')
  })
  const shownTree = useMemo(
    () => (filtering ? keepIds(tree, new Set(kept.split('\n').filter(Boolean))) : tree),
    [filtering, kept, tree]
  )
  const shown = shownTree.reduce((n, g) => n + g.ids.length, 0)

  // Los grupos van bajo su máquina (y el orden del campo es el de la pantalla). Mientras llega la lista de máquinas,
  // sueltos.
  const byMachine = useMemo(
    () => (machines.length > 0 ? groupByMachine(shownTree, (g) => g.machineId, machines) : null),
    [shownTree, machines]
  )
  const order = useMemo(
    () => fieldOrder(byMachine ? byMachine.flatMap((m) => m.items) : shownTree),
    [shownTree, byMachine]
  )
  const counts = useStore(
    useShallow((s) => summaryCounts(forAttention(s.agents, s.machines, s.localMachineId), s.seenDone))
  )
  const selectedId = useAgentsViewStore((s) => s.selectedId)
  const openId = useAgentsViewStore((s) => s.openId)
  const current = currentSelection(order, selectedId)
  const fieldRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const openGone = openId !== null && !tree.some((g) => g.ids.includes(openId))

  // Al entrar, el foco va al agente seleccionado: la terminal (ya oculta) no debe seguir recibiendo teclas, y así J/K
  // funcionan sin más. Al salir de la vista, el minimodal se cierra.
  useEffect(() => {
    const field = fieldRef.current
    const card = field?.querySelector<HTMLElement>('[data-card-main][tabindex="0"]')
    ;(card ?? field)?.focus()
    return () => useAgentsViewStore.getState().close()
  }, [])

  // Su agente se cerró o desapareció: el minimodal se cierra (nunca pasa a otro).
  useEffect(() => {
    if (openGone) useAgentsViewStore.getState().close()
  }, [openGone])

  // Abierto desde fuera (Ctrl+Mayús+J): su agente, a la vista.
  useEffect(() => {
    cardElement(fieldRef.current, openId)?.scrollIntoView({ block: 'nearest' })
  }, [openId])

  // Ctrl+K: a la búsqueda (solo con la barra de filtros).
  useEffect(() => {
    if (!filtersShown) return
    const onKey = (e: KeyboardEvent): void => {
      if (document.querySelector('[aria-modal="true"]')) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [filtersShown])

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    // Esc lo atiende el minimodal (esté donde esté el foco).
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const target = e.target instanceof Element ? e.target : null
    // Solo desde el agente (no desde sus botones de acción).
    if (!target?.hasAttribute('data-card-main')) return
    const card = target.closest<HTMLElement>('[data-card]')
    const field = fieldRef.current
    if (!card || !field) return
    const id = card.dataset.card ?? null
    let next: string | null
    switch (e.key) {
      case 'j':
      case 'J':
      case 'ArrowRight':
        next = stepSelection(order, id, 1)
        break
      case 'k':
      case 'K':
      case 'ArrowLeft':
        next = stepSelection(order, id, -1)
        break
      case 'ArrowDown':
      case 'ArrowUp': {
        const cards = Array.from(field.querySelectorAll<HTMLElement>('[data-card]'))
        const index = verticalNeighbor(
          cards.map((c) => c.getBoundingClientRect()),
          cards.indexOf(card),
          e.key === 'ArrowDown' ? 'down' : 'up'
        )
        next = index === null ? null : (cards[index]?.dataset.card ?? null)
        break
      }
      default:
        return
    }
    e.preventDefault()
    if (next === null) return
    useAgentsViewStore.getState().select(next)
    focusCard(field, next)
  }

  const section = (group: SpaceGroup, nested = false): React.JSX.Element => (
    <SpaceSection
      key={group.key}
      group={group}
      current={current}
      layout={layout}
      multiProvider={multiProvider}
      nested={nested}
    />
  )

  return (
    <div className="av" data-center="agents" data-ui-portal>
      <Sky />
      <div className="av-top">
        <h1 className="av-title">Agentes</h1>
        <SummaryLine counts={counts} />
      </div>
      {filtersShown && (
        <FilterBar
          machines={machineOptions}
          spaces={spaceOptions}
          providers={providerOptions}
          shown={shown}
          total={total}
          searchRef={searchRef}
        />
      )}
      <div ref={fieldRef} tabIndex={-1} onKeyDown={onKeyDown} className="av-field">
        {tree.length === 0 ? (
          <div className="av-empty">
            <h2>No hay agentes abiertos</h2>
            <p>Lanza uno desde Foco o con «Nuevo agente» en Terminales.</p>
          </div>
        ) : shownTree.length === 0 ? (
          <div className="av-empty">
            <h2>Ningún agente cumple los filtros</h2>
            <Button size="sm" onClick={() => useAgentsViewStore.getState().clearFilter()}>
              Quitar filtros
            </Button>
          </div>
        ) : byMachine ? (
          byMachine.map(({ machine, items }) => (
            <section key={machine.machineId} aria-label={machine.name} className="av-machine-sec">
              <MachineHeader machine={machine} count={items.reduce((n, g) => n + g.ids.length, 0)} />
              {items.map((group) => section(group, true))}
            </section>
          ))
        ) : (
          shownTree.map((group) => section(group))
        )}
      </div>
      {openId !== null && !openGone && <AgentPopover key={openId} agentId={openId} />}
    </div>
  )
}
