import { useEffect, useMemo, useRef, useState } from 'react'
import { useFocusStore } from '@renderer/state/focusStore'
import type { FocusSubject } from '@renderer/lib/focus'
import { SHAPE_WORD } from '@renderer/lib/focus'
import { isSelectable, pickerRows, stepPicker, type SelectableRow } from '@renderer/lib/focusPicker'
import { AgentGlyph } from '../ui/AgentGlyph'
import { Where } from '../ui/Where'
import { surfaceClass } from '../ui/Surface'
import { MachineIcon } from '../ui/MachineIcon'
import { StateShape } from './StateShape'
import { AssistIcon, PlusSmall, SearchIcon } from './FocusIcons'
import { titleOf } from './focusActions'
import type { FocusModel } from './useFocusModel'
import { PickerDocsButton } from './FocusDocs'
import { useAssistHome } from '@renderer/state/assistStore'

/** Nombre del destinatario actual, para «Tienes un borrador para …». */
export function recipientName(): string {
  const focus = useFocusStore.getState()
  if (focus.target.kind === 'assist') return 'Assist'
  if (focus.target.kind === 'new') return 'el agente nuevo'
  return focus.currentKey ? titleOf(focus.currentKey) : 'el agente nuevo'
}

/** Elige destinatario (con un borrador, antes pide confirmar). */
export function chooseRow(row: SelectableRow, model: FocusModel): void {
  const focus = useFocusStore.getState()
  const from = recipientName()
  if (row.type === 'assist') {
    if (focus.target.kind === 'assist') return focus.setPickerOpen(false)
    focus.guard(() => useFocusStore.getState().setTarget({ kind: 'assist' }), 'Assist', from)
    return
  }
  if (row.type === 'new') {
    const project = { machineId: row.repo.machineId, path: row.repo.path }
    focus.guard(() => useFocusStore.getState().setTarget({ kind: 'new', project }), `un agente nuevo en ${row.repo.name}`, from)
    return
  }
  const key = row.agent.key
  if (key === focus.currentKey && focus.target.kind === 'card') return focus.setPickerOpen(false)
  focus.guard(
    () => useFocusStore.getState().pin(key, model.queue.includes(key) ? 'queue' : 'picked'),
    row.agent.title,
    from
  )
}

/**
 * «Para» (Ctrl+K): busca agente, repo, space o máquina. Assist arriba; debajo, máquina › space › repo
 * › agente y «Nuevo agente en <repo>…». ↑/↓ y Enter eligen; Esc cierra.
 */
export function RecipientPicker({ model }: { model: FocusModel }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const currentKey = useFocusStore((s) => s.currentKey)
  const targetKind = useFocusStore((s) => s.target.kind)
  const setPickerOpen = useFocusStore((s) => s.setPickerOpen)
  const assistOn = useAssistHome() !== null
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const rows = useMemo(
    () =>
      pickerRows({
        query,
        agents: model.pickerAgents,
        repos: model.repos,
        machines: model.machines,
        windowsOf: model.windowsOf
      }),
    [query, model]
  )
  const selectable = rows.filter(isSelectable)
  const active = Math.min(index, Math.max(0, selectable.length - 1))

  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query])

  const close = (): void => {
    setPickerOpen(false)
    document.getElementById('fx-ta')?.focus()
  }

  const subjectOf = (key: string): FocusSubject['record'] | null => model.subjects.get(key)?.record ?? null

  let i = -1
  return (
    <div className={`fx-pop ${surfaceClass('glass')}`} role="dialog" aria-label="Elegir destinatario">
      <div className="fx-pop-search">
        <SearchIcon />
        <input
          ref={inputRef}
          value={query}
          placeholder="Busca agente, repo, space o máquina…"
          aria-label="Buscar destinatario"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex(stepPicker(selectable.length, active, e.key === 'ArrowDown' ? 1 : -1))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              const row = selectable[active]
              if (row) chooseRow(row, model)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              close()
            }
          }}
        />
      </div>
      <div className="fx-pop-list" role="listbox" ref={listRef} aria-label="Destinatarios">
        {selectable.length === 0 && <div className="fx-pop-empty">Nada coincide con «{query}».</div>}
        {rows.map((row, n) => {
          if (row.type === 'machine') {
            return (
              <div key={`m${n}`} className="fx-pg-m">
                <MachineIcon icon={row.machine.icon ?? 'desktop'} size={12} />
                {row.machine.name}
                <span>· {row.count === 1 ? '1 agente' : `${row.count} agentes`}</span>
              </div>
            )
          }
          if (row.type === 'repo') {
            return (
              <div key={`r${n}`} className="fx-pg-r flex items-center">
                <Where address={{ machine: null, machineIcon: null, space: row.repo.space, repo: row.repo.name }} />
                <PickerDocsButton machineId={row.repo.machineId} path={row.repo.path} name={row.repo.name} />
              </div>
            )
          }
          i++
          const at = i
          const selected = at === active
          const pick = (): void => chooseRow(row, model)
          if (row.type === 'assist') {
            return (
              <div
                key="assist"
                role="option"
                aria-selected={selected}
                className="fx-pi fx-assist"
                data-testid="assist-recipient"
                onMouseDown={(e) => e.preventDefault()}
                onClick={pick}
                onMouseMove={() => setIndex(at)}
              >
                <span style={{ color: 'var(--color-accent)' }}>
                  <AssistIcon />
                </span>
                <span className="fx-pn">
                  <b>Assist</b>
                  <small>
                    Lo mismo que esta pantalla, en tus palabras: «lanza un agente en web que arregle el login», «duerme
                    los de tienda».
                  </small>
                </span>
                {!assistOn && <span className="fx-soon">Sin activar</span>}
              </div>
            )
          }
          if (row.type === 'new') {
            return (
              <div
                key={`n${n}`}
                role="option"
                aria-selected={selected}
                className="fx-pi fx-new"
                onMouseDown={(e) => e.preventDefault()}
                onClick={pick}
                onMouseMove={() => setIndex(at)}
              >
                <span />
                <span className="fx-pi-ic">
                  <PlusSmall size={12} />
                </span>
                <span className="fx-pn">Nuevo agente en {row.repo.name}…</span>
              </div>
            )
          }
          const look = subjectOf(row.agent.key)
          const here = row.agent.key === currentKey && targetKind === 'card'
          return (
            <div
              key={row.agent.key}
              role="option"
              aria-selected={selected}
              data-agent={row.agent.key}
              className="fx-pi"
              onMouseDown={(e) => e.preventDefault()}
              onClick={pick}
              onMouseMove={() => setIndex(at)}
            >
              <StateShape shape={row.agent.shape} />
              {look ? <AgentGlyph record={look} size="sm" /> : <span />}
              <span className="fx-pn">
                <b>{row.agent.title}</b>
                {here ? ' · ahora en la ficha' : ''}
                {row.agent.what ? ` · ${row.agent.what}` : ''}
              </span>
              <span className={`fx-ps fx-st-${row.agent.shape}`}>{SHAPE_WORD[row.agent.shape]}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
