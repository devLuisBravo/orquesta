// Subagentes de Grok (`.grok/agents/*.md`, solo en un repo): lista, editor (el de los de Claude, con lo que entiende
// Grok) y borrado. Sin herencia: Grok no los busca en el space ni en la máquina.
import { useState } from 'react'
import type { ConfigLevel } from '@shared/cascade'
import type { ConfigOverview } from '@shared/config'
import { PlusIcon } from '../icons'
import { AgentEditor, type AgentTemplate } from './AgentEditor'
import { ItemList, type ListItem } from './ItemList'
import { SectionHeader, smallButton } from './ui'

type Selection = { kind: 'file'; file: string } | { kind: 'new' } | null

const GROK_AGENT_TEMPLATE: AgentTemplate = { frontmatter: { name: '', description: '' }, body: '' }

export function GrokAgentsSection({
  level,
  overview
}: {
  level: ConfigLevel
  overview: ConfigOverview
}): React.JSX.Element {
  const [selected, setSelected] = useState<Selection>(null)
  const agents = overview.grokAgents ?? []
  const takenFiles = agents.map((a) => a.file)
  const current = selected?.kind === 'file' ? agents.find((a) => a.file === selected.file) : undefined

  const items: ListItem[] = agents.map((a) => ({
    id: a.file,
    title: a.name ?? a.file,
    detail: a.error ?? a.description ?? `${a.file}.md`,
    error: a.error !== null
  }))

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Subagentes"
        tip="Los de Grok, uno por archivo."
        subtitle={<span className="font-mono">.grok/agents/*.md</span>}
      >
        <button type="button" className={smallButton} onClick={() => setSelected({ kind: 'new' })}>
          <span className="flex items-center gap-1">
            <PlusIcon className="h-3 w-3" /> Nuevo subagente
          </span>
        </button>
      </SectionHeader>
      <div className="@container flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
          <ItemList
            label="Subagentes de Grok"
            empty="Aún no hay subagentes."
            selected={selected?.kind === 'file' ? selected.file : null}
            onSelect={(file) => setSelected({ kind: 'file', file })}
            items={items}
          />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selected?.kind === 'new' ? (
              <AgentEditor
                key="new"
                flavor="grok"
                level={level}
                file={null}
                template={GROK_AGENT_TEMPLATE}
                takenFiles={takenFiles}
                onSaved={(file) => setSelected({ kind: 'file', file })}
                onCancelNew={() => setSelected(null)}
              />
            ) : current ? (
              <AgentEditor
                key={current.file}
                flavor="grok"
                level={level}
                file={current.file}
                takenFiles={takenFiles}
                onSaved={(file) => setSelected({ kind: 'file', file })}
                onDeleted={() => setSelected(null)}
              />
            ) : (
              <p className="px-8 py-6 text-dim">Elige un subagente o crea uno.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
