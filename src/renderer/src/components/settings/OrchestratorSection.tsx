import { useState } from 'react'
import type { ProjectConfigOverview } from '@shared/config'
import { ORCHESTRATOR_FILE, ORCHESTRATOR_TEMPLATE } from '@shared/config'
import { AgentEditor } from './AgentEditor'
import { buttonClass, Notice, SectionHeader } from './ui'

export function OrchestratorSection({
  projectPath,
  overview
}: {
  projectPath: string
  overview: ProjectConfigOverview
}): React.JSX.Element {
  const [creating, setCreating] = useState(false)
  const exists = overview.orchestrator !== null
  const takenFiles = overview.agents.map((a) => a.file)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Orquestador"
        subtitle={`.claude/agents/${ORCHESTRATOR_FILE}.md · el agente principal que planifica y reparte en subagentes`}
      />
      {exists ? (
        <AgentEditor
          key="existing"
          projectPath={projectPath}
          file={ORCHESTRATOR_FILE}
          fixedFile={ORCHESTRATOR_FILE}
          takenFiles={takenFiles}
        />
      ) : creating ? (
        <AgentEditor
          key="new"
          projectPath={projectPath}
          file={null}
          template={ORCHESTRATOR_TEMPLATE}
          fixedFile={ORCHESTRATOR_FILE}
          takenFiles={takenFiles}
          onSaved={() => setCreating(false)}
          onCancelNew={() => setCreating(false)}
        />
      ) : (
        <div className="flex max-w-xl flex-col gap-3 px-5 py-5">
          <Notice>
            Este proyecto no tiene orquestador. La plantilla le dice que planifique, delegue en subagentes con encargos
            completos, verifique lo que entregan e informe al terminar.
          </Notice>
          <div>
            <button type="button" className={buttonClass.primary} onClick={() => setCreating(true)}>
              Crear desde plantilla
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
