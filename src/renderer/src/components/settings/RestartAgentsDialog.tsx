import { withoutAssist } from '@renderer/lib/assist'
import { useState } from 'react'
import { levelKey, type ConfigLevel } from '@shared/cascade'
import { useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { isAlive } from '@renderer/lib/format'
import { agentKey } from '@renderer/lib/machines'
import { agentsAtLevel } from '@renderer/lib/settings/levels'
import { Modal, modalBody } from '../dialogs/Modal'
import { buttonClass } from './ui'

/**
 * Tras guardar una configuración con avisos, ofrece reiniciar los agentes vivos del repo (o de los repos del space)
 * para que la vean. Reiniciar conserva la conversación (cierra y reanuda).
 */
export function RestartAgentsDialog(): React.JSX.Element | null {
  const offer = useSettingsStore((s) => s.restartOfferFor)
  if (!offer) return null
  return <RestartAgentsContent key={`${offer.machineId}|${levelKey(offer.level)}`} machineId={offer.machineId} level={offer.level} />
}

function RestartAgentsContent({ machineId, level }: { machineId: string; level: ConfigLevel }): React.JSX.Element | null {
  const allAgents = useStore((s) => s.agents)
  const spaces = useStore((s) => s.spaces)
  const windows = useStore((s) => s.windowsOf(machineId))
  const restartAgents = useStore((s) => s.restartAgents)
  const close = useSettingsStore((s) => s.closeRestartOffer)
  const own = spaces.filter((sp) => sp.machineId === machineId)
  const live = agentsAtLevel(withoutAssist(allAgents), machineId, level, own, windows).filter((a) => isAlive(a.runtime.status))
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
      title={level.kind === 'space' ? 'Reiniciar los agentes de este space' : 'Reiniciar los agentes de este proyecto'}
      tip="Se reanudan con la misma conversación."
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
      <div className="flex justify-end gap-2 border-t border-hairline px-5 py-3.5">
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
