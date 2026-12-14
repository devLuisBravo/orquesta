import { useState } from 'react'
import type { CascadeView, ConfigLevel } from '@shared/cascade'
import type { ConfigOverview } from '@shared/config'
import { ORCHESTRATOR_FILE, ORCHESTRATOR_TEMPLATE } from '@shared/config'
import { useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { machineApi } from '@renderer/lib/api'
import { personalOrchestratorTemplate } from '@renderer/lib/agentDefaults'
import { inheritedKey, inheritedOrchestrators, inheritedState } from '@renderer/lib/settings/inherited'
import { Block } from '../appSettings/parts'
import { Tooltip } from '../ui/Tooltip'
import { AgentEditor, type AgentTemplate } from './AgentEditor'
import { InheritedFilePanel } from './Inherited'
import { buttonClass, SectionHeader, smallButton } from './ui'

const MINE_HELP =
  'Rellena el agente con tu orquestador. Verás el diff antes de guardar.'

const TEMPLATE_HELP =
  'Planifica, delega en subagentes, verifica e informa.'

const ORCHESTRATOR_TIP: Record<ConfigLevel['kind'], string> = {
  repo: 'El agente principal del proyecto.',
  space: 'El agente principal de los repos de este space.',
  machine: 'El agente principal de esta máquina.'
}

export function OrchestratorSection({
  level,
  overview,
  cascade
}: {
  level: ConfigLevel
  overview: ConfigOverview
  cascade: CascadeView | null
}): React.JSX.Element {
  const [creating, setCreating] = useState(false)
  /** Plantilla con la que se rellena el formulario; `nonce` vuelve a montar el editor en cada clic. */
  const [mine, setMine] = useState<{ template: AgentTemplate; nonce: number } | null>(null)
  // El heredado que se usa (el más cercano); si no, el primero (sustituido o quitado aquí).
  const inherited = inheritedOrchestrators(cascade)
  const shownInherited = inherited.find((i) => inheritedState(i) === 'used') ?? inherited[0] ?? null

  async function fillWithMine(): Promise<void> {
    // Con ajustes por nivel, los «Nuevos agentes» que valen en este nivel; si no, los de esta máquina.
    const target = useSettingsStore.getState().openFor
    const view =
      target?.levels === true
        ? await machineApi(target.machineId)
            .agentDefaults.get(level)
            .catch(() => null)
        : null
    const template = personalOrchestratorTemplate(view?.resolved ?? useStore.getState().hostSettings.agentDefaults)
    setMine((prev) => ({ template, nonce: (prev?.nonce ?? 0) + 1 }))
    setCreating(true)
  }

  function clearMine(): void {
    setMine(null)
    setCreating(false)
  }

  const exists = overview.orchestrator !== null
  const takenFiles = overview.agents.map((a) => a.file)
  const mineLabel = level.kind === 'repo' ? 'Usar mi orquestador en este repo' : 'Usar mi orquestador aquí'
  const none = level.kind === 'repo' ? 'Este proyecto no tiene orquestador.' : 'Este nivel no tiene orquestador.'

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Orquestador"
        tip={ORCHESTRATOR_TIP[level.kind]}
        subtitle={<span className="font-mono">.claude/agents/{ORCHESTRATOR_FILE}.md</span>}
      />
      {exists ? (
        <>
          <div className="flex items-center gap-3 px-8 pt-4">
            <Tooltip content={MINE_HELP}>
              <button type="button" className={`${smallButton} shrink-0`} onClick={() => void fillWithMine()}>
                {mineLabel}
              </button>
            </Tooltip>
            {mine && (
              <span className="text-[12px] text-dim">Formulario rellenado con tu orquestador: revisa y guarda.</span>
            )}
          </div>
          <AgentEditor
            key={`existing-${mine?.nonce ?? 0}`}
            level={level}
            file={ORCHESTRATOR_FILE}
            fixedFile={ORCHESTRATOR_FILE}
            takenFiles={takenFiles}
            prefill={mine?.template}
          />
        </>
      ) : creating ? (
        <AgentEditor
          key={`new-${mine?.nonce ?? 0}`}
          level={level}
          file={null}
          template={mine?.template ?? ORCHESTRATOR_TEMPLATE}
          fixedFile={ORCHESTRATOR_FILE}
          takenFiles={takenFiles}
          onSaved={clearMine}
          onCancelNew={clearMine}
        />
      ) : (
        <>
          {shownInherited && (
            <InheritedFilePanel
              key={inheritedKey(shownInherited)}
              item={shownInherited}
              level={level}
              onCopied={clearMine}
            />
          )}
          <div className={`max-w-xl px-8 ${shownInherited ? 'pb-6' : 'py-6'}`}>
            <Block
              title="Plantilla"
              help={shownInherited ? 'O crea uno propio para este nivel.' : none}
              tip={TEMPLATE_HELP}
            >
              <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonClass.primary} onClick={() => setCreating(true)}>
                  Crear desde plantilla
                </button>
                <Tooltip content={MINE_HELP}>
                  <button type="button" className={buttonClass.ghost} onClick={() => void fillWithMine()}>
                    {mineLabel}
                  </button>
                </Tooltip>
              </div>
            </Block>
          </div>
        </>
      )}
    </div>
  )
}
