import { useState } from 'react'
import { agentsOfProject, useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { isAlive } from '@renderer/lib/format'
import { agentKey, machineKey, type ProjectRef } from '@renderer/lib/machines'
import { Modal, modalBody } from '../dialogs/Modal'
import { buttonClass } from './ui'

/**
 * Tras guardar una configuración con avisos, ofrece reiniciar los agentes vivos del proyecto para que la
 * vean. Reiniciar conserva la conversación (cierra y reanuda).
 */
export function RestartAgentsDialog(): React.JSX.Element | null {
  const project = useSettingsStore((s) => s.restartOfferFor)
  if (!project) return null
  return <RestartAgentsContent key={machineKey(project.machineId, project.path)} project={project} />
}

function RestartAgentsContent({ project }: { project: ProjectRef }): React.JSX.Element | null {
  const allAgents = useStore((s) => s.agents)
  const windows = useStore((s) => s.windowsOf(project.machineId))
  const restartAgents = useStore((s) => s.restartAgents)
  const close = useSettingsStore((s) => s.closeRestartOffer)
  const live = agentsOfProject(allAgents, project, windows).filter((a) => isAlive(a.runtime.status))
  const [selected, setSelected] = useState<string[]>(() => live.map(agentKey))
  const [busy, setBusy] = useState(false)

  if (live.length === 0 && !busy) return null
  const chosen = selected.filter((key) => live.some((a) => agentKey(a) === key))

  async function restart(): Promise<void> {
    setBusy(true)
    await restartAgents(chosen)
    setBusy(false)
    close()
  }

  return (
    <Modal
      title="Reiniciar los agentes de este proyecto"
      tip="Se cierran y se reanudan con la misma conversación."
      onClose={() => !busy && close()}
      width="w-[460px]"
    >
      <div className={`flex flex-col gap-4 px-5 py-5 text-muted ${modalBody}`}>
        <p>Algunos cambios solo se aplican al arrancar: reinicia los agentes para que los vean.</p>
        <ul className="flex flex-col gap-1">
          {live.map((agent) => {
            const id = agentKey(agent)
            return (
              <li key={id}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={selected.includes(id)}
                    disabled={busy}
                    onChange={(e) =>
                      setSelected((prev) => (e.target.checked ? [...prev, id] : prev.filter((x) => x !== id)))
                    }
                  />
                  <span className="truncate text-fg">{agent.record.title}</span>
                </label>
              </li>
            )
          })}
        </ul>
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">
        <button type="button" className={buttonClass.ghost} disabled={busy} onClick={close}>
          Ahora no
        </button>
        <button
          type="button"
          autoFocus
          className={buttonClass.primary}
          disabled={busy || chosen.length === 0}
          onClick={() => void restart()}
        >
          {busy ? 'Reiniciando…' : `Reiniciar (${chosen.length})`}
        </button>
      </div>
    </Modal>
  )
}
