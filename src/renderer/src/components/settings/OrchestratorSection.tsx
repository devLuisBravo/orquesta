import { useState } from 'react'
import type { ProjectConfigOverview } from '@shared/config'
import { ORCHESTRATOR_FILE, ORCHESTRATOR_TEMPLATE } from '@shared/config'
import { useStore } from '@renderer/state/store'
import { personalOrchestratorTemplate } from '@renderer/lib/agentDefaults'
import { AgentEditor, type AgentTemplate } from './AgentEditor'
import { buttonClass, Card, SectionHeader, smallButton } from './ui'

const MINE_HELP =
  'Rellena nombre, descripción, modelo e instrucciones con tu orquestador global (⚙ Ajustes de la app → Nuevos agentes). Verás el diff antes de guardar.'

export function OrchestratorSection({
  projectPath,
  overview
}: {
  projectPath: string
  overview: ProjectConfigOverview
}): React.JSX.Element {
  const [creating, setCreating] = useState(false)
  /** Plantilla con la que se rellena el formulario; `nonce` vuelve a montar el editor en cada clic. */
  const [mine, setMine] = useState<{ template: AgentTemplate; nonce: number } | null>(null)

  function fillWithMine(): void {
    const template = personalOrchestratorTemplate(useStore.getState().hostSettings.agentDefaults)
    setMine((prev) => ({ template, nonce: (prev?.nonce ?? 0) + 1 }))
    setCreating(true)
  }

  function clearMine(): void {
    setMine(null)
    setCreating(false)
  }

  const exists = overview.orchestrator !== null
  const takenFiles = overview.agents.map((a) => a.file)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Orquestador"
        subtitle={
          <>
            <span className="font-mono">.claude/agents/{ORCHESTRATOR_FILE}.md</span> · el agente principal que planifica
            y reparte en subagentes
          </>
        }
      />
      {exists ? (
        <>
          <div className="flex items-center gap-3 px-6 pt-4">
            <button type="button" className={smallButton} title={MINE_HELP} onClick={fillWithMine}>
              Usar mi orquestador en este repo
            </button>
            {mine && (
              <span className="text-[11px] text-dim">Formulario rellenado con tu orquestador: revisa y guarda.</span>
            )}
          </div>
          <AgentEditor
            key={`existing-${mine?.nonce ?? 0}`}
            projectPath={projectPath}
            file={ORCHESTRATOR_FILE}
            fixedFile={ORCHESTRATOR_FILE}
            takenFiles={takenFiles}
            prefill={mine?.template}
          />
        </>
      ) : creating ? (
        <AgentEditor
          key={`new-${mine?.nonce ?? 0}`}
          projectPath={projectPath}
          file={null}
          template={mine?.template ?? ORCHESTRATOR_TEMPLATE}
          fixedFile={ORCHESTRATOR_FILE}
          takenFiles={takenFiles}
          onSaved={clearMine}
          onCancelNew={clearMine}
        />
      ) : (
        <div className="max-w-xl px-6 py-6">
          <Card
            title="Plantilla"
            help="Este proyecto no tiene orquestador. La plantilla le dice que planifique, delegue en subagentes con encargos completos, verifique lo que entregan e informe al terminar."
          >
            <div className="flex flex-wrap gap-2">
              <button type="button" className={buttonClass.primary} onClick={() => setCreating(true)}>
                Crear desde plantilla
              </button>
              <button type="button" className={buttonClass.ghost} title={MINE_HELP} onClick={fillWithMine}>
                Usar mi orquestador en este repo
              </button>
            </div>
          </Card>
        </div>
      )}
    </div>
  )
}
