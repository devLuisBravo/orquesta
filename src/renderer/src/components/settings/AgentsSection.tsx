import { useState } from 'react'
import type { ProjectConfigOverview } from '@shared/config'
import { AGENT_TEMPLATE, ORCHESTRATOR_FILE } from '@shared/config'
import { PlusIcon } from '../icons'
import { AgentEditor } from './AgentEditor'
import { ItemList } from './ItemList'
import { SectionHeader, smallButton } from './ui'

type Selection = { kind: 'file'; file: string } | { kind: 'new' } | null

export function AgentsSection({
  projectPath,
  overview
}: {
  projectPath: string
  overview: ProjectConfigOverview
}): React.JSX.Element {
  const [selected, setSelected] = useState<Selection>(null)
  const agents = overview.agents
  const takenFiles = [...agents.map((a) => a.file), ORCHESTRATOR_FILE]
  const current = selected?.kind === 'file' ? agents.find((a) => a.file === selected.file) : undefined
  const selectedFile = current ? current.file : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Agentes"
        subtitle={
          <>
            <span className="font-mono">.claude/agents/*.md</span> · subagentes del proyecto
          </>
        }
      >
        <button type="button" className={smallButton} onClick={() => setSelected({ kind: 'new' })}>
          <span className="flex items-center gap-1">
            <PlusIcon className="h-3 w-3" /> Nuevo agente
          </span>
        </button>
      </SectionHeader>
      <div className="flex min-h-0 flex-1">
        <ItemList
          label="Agentes del proyecto"
          empty="Aún no hay agentes."
          selected={selected?.kind === 'new' ? null : selectedFile}
          onSelect={(file) => setSelected({ kind: 'file', file })}
          items={agents.map((a) => ({
            id: a.file,
            title: a.name ?? a.file,
            detail: a.error ?? a.description ?? `${a.file}.md`,
            error: a.error !== null
          }))}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selected?.kind === 'new' ? (
            <AgentEditor
              key="new"
              projectPath={projectPath}
              file={null}
              template={AGENT_TEMPLATE}
              takenFiles={takenFiles}
              onSaved={(file) => setSelected({ kind: 'file', file })}
              onCancelNew={() => setSelected(null)}
            />
          ) : current ? (
            <AgentEditor
              key={current.file}
              projectPath={projectPath}
              file={current.file}
              takenFiles={takenFiles}
              onSaved={(file) => setSelected({ kind: 'file', file })}
              onDeleted={() => setSelected(null)}
            />
          ) : (
            <p className="px-6 py-6 text-dim">Elige un agente de la lista o crea uno nuevo.</p>
          )}
        </div>
      </div>
    </div>
  )
}
