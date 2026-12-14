import { useState } from 'react'
import type { CascadeView, ConfigLevel } from '@shared/cascade'
import type { ConfigOverview } from '@shared/config'
import { AGENT_TEMPLATE, ORCHESTRATOR_FILE } from '@shared/config'
import {
  inheritedAgents,
  inheritedKey,
  inheritedLabel,
  inheritedState,
  inheritedTip
} from '@renderer/lib/settings/inherited'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { CopyIcon, PlusIcon } from '../icons'
import { Tooltip } from '../ui/Tooltip'
import { AgentEditor } from './AgentEditor'
import { InheritedFilePanel } from './Inherited'
import { ItemList, type ListItem } from './ItemList'
import { iconButton, SectionHeader, smallButton } from './ui'

type Selection = { kind: 'file'; file: string } | { kind: 'new' } | { kind: 'inherited'; key: string } | null

const AGENTS_TIP: Record<ConfigLevel['kind'], React.ReactNode> = {
  repo: (
    <>
      Los subagentes del proyecto, uno por archivo. Los usan el orquestador y{' '}
      <span className="font-mono">--agent</span>; no son los agentes que lanzas desde la columna derecha.
    </>
  ),
  space: 'Subagentes para todos los repos de este space.',
  machine: 'Subagentes para todos los agentes de esta máquina.'
}

/**
 * «Copiar a Grok»: `.claude/agents/<file>.md` → `.grok/agents/<file>.md`, con vista previa. Si ya existe, la vista
 * previa es la de sobrescribirlo y pide confirmarlo.
 */
export function copyAgentToGrok(level: ConfigLevel, file: string, exists: boolean): void {
  void useSettingsStore.getState().requestSave(
    level,
    { kind: 'agentCopyToGrok', file, ...(exists ? { overwrite: true } : {}) },
    exists
      ? { title: `Sobrescribir .grok/agents/${file}.md`, confirmLabel: 'Sobrescribir', danger: true }
      : { title: `Copiar ${file}.md a Grok`, confirmLabel: 'Copiar' }
  )
}

export function AgentsSection({
  level,
  overview,
  cascade,
  copyToGrok = false,
  title = 'Agentes'
}: {
  level: ConfigLevel
  overview: ConfigOverview
  cascade: CascadeView | null
  /** Ofrece «Copiar a Grok» en cada subagente propio (con Grok y en un repo). */
  copyToGrok?: boolean
  title?: string
}): React.JSX.Element {
  const [selected, setSelected] = useState<Selection>(null)
  const grokFiles = (overview.grokAgents ?? []).map((g) => g.file)
  const agents = overview.agents
  const inherited = inheritedAgents(cascade)
  const takenFiles = [...agents.map((a) => a.file), ORCHESTRATOR_FILE]
  const current = selected?.kind === 'file' ? agents.find((a) => a.file === selected.file) : undefined
  const currentInherited =
    selected?.kind === 'inherited' ? inherited.find((i) => inheritedKey(i) === selected.key) : undefined
  const selectedId = current ? current.file : currentInherited ? inheritedKey(currentInherited) : null

  const items: ListItem[] = [
    ...agents.map((a) => ({
      id: a.file,
      title: a.name ?? a.file,
      detail: a.error ?? a.description ?? `${a.file}.md`,
      error: a.error !== null,
      actions: copyToGrok ? (
        <Tooltip content={grokFiles.includes(a.file) ? 'Copiar a Grok (sobrescribe)' : 'Copiar a Grok'}>
          <button
            type="button"
            aria-label={`Copiar a Grok: ${a.name ?? a.file}`}
            className={iconButton}
            onClick={() => copyAgentToGrok(level, a.file, grokFiles.includes(a.file))}
          >
            <CopyIcon className="size-3.5" />
          </button>
        </Tooltip>
      ) : undefined
    })),
    ...inherited.map((i) => ({
      id: inheritedKey(i),
      title: i.agent.name ?? i.agent.file,
      detail: inheritedState(i) === 'optedOut' ? 'no se usa aquí' : inheritedLabel(i),
      inherited: { tip: inheritedTip(i, level.kind), struck: inheritedState(i) !== 'used' }
    }))
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title={title}
        tip={AGENTS_TIP[level.kind]}
        subtitle={<span className="font-mono">.claude/agents/*.md</span>}
      >
        <button type="button" className={smallButton} onClick={() => setSelected({ kind: 'new' })}>
          <span className="flex items-center gap-1">
            <PlusIcon className="h-3 w-3" /> Nuevo agente
          </span>
        </button>
      </SectionHeader>
      {/* Ancha: lista a la izquierda y editor; estrecha (p. ej. a 1100 px): lista encima y editor a todo el ancho. */}
      <div className="@container flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
          <ItemList
            label={level.kind === 'repo' ? 'Agentes del proyecto' : 'Agentes de este nivel'}
            empty="Aún no hay agentes."
            selected={selected?.kind === 'new' ? null : selectedId}
            onSelect={(id) =>
              setSelected(agents.some((a) => a.file === id) ? { kind: 'file', file: id } : { kind: 'inherited', key: id })
            }
            items={items}
          />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selected?.kind === 'new' ? (
              <AgentEditor
                key="new"
                level={level}
                file={null}
                template={AGENT_TEMPLATE}
                takenFiles={takenFiles}
                onSaved={(file) => setSelected({ kind: 'file', file })}
                onCancelNew={() => setSelected(null)}
              />
            ) : current ? (
              <AgentEditor
                key={current.file}
                level={level}
                file={current.file}
                takenFiles={takenFiles}
                onSaved={(file) => setSelected({ kind: 'file', file })}
                onDeleted={() => setSelected(null)}
              />
            ) : currentInherited ? (
              <InheritedFilePanel
                key={inheritedKey(currentInherited)}
                item={currentInherited}
                level={level}
                onCopied={(file) => setSelected({ kind: 'file', file })}
              />
            ) : (
              <p className="px-8 py-6 text-dim">Elige un agente de la lista o crea uno nuevo.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
