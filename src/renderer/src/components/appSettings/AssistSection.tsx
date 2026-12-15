// Ajustes › Assist (`docs/rediseno/04-agentes-y-assist.md` §4.1, §5.1): activar (IA, cuenta, modelo, máquina casa y
// nivel), pausa, permisos, notas y qué máquinas puede usar a través de esta ventana (`clientPrefs.assistMachines`).
import { ASSIST_LEVELS, type AssistLevel } from '@shared/assist'
import { ASSIST_LEVEL_HELP, ASSIST_LEVEL_LABEL, ASSIST_RULES_NOTE, toggleAssistMachine } from '@renderer/lib/assist'
import { orderMachines } from '@renderer/lib/machines'
import { assistCall, disableAssist, useAssistHome, useAssistStore } from '@renderer/state/assistStore'
import { useStore } from '@renderer/state/store'
import { AssistGrants } from '../assist/AssistGrants'
import { AssistSetupForm } from '../assist/AssistSetupForm'
import { openAssistNotes } from '../assist/assistActions'
import { Button } from '../ui/Button'
import { Block, SectionFrame, Switch } from './parts'

export function AssistSection(): React.JSX.Element {
  const home = useAssistHome()
  const busy = useAssistStore((s) => s.busy)

  return (
    <SectionFrame title="Assist" subtitle="Te ayuda en tus palabras con todos tus agentes, desde Foco.">
      <Block
        title={home ? 'Assist está activado' : 'Activa Assist'}
        help={home ? 'Cambia su IA, su cuenta, su modelo o la máquina donde vive.' : 'Elige con qué IA trabaja y dónde vive.'}
        actions={
          home ? (
            <Button size="sm" disabled={busy} onClick={() => void disableAssist()} data-testid="assist-disable">
              Desactivar
            </Button>
          ) : undefined
        }
      >
        <AssistSetupForm
          key={home ? `${home.machineId}|${home.state.config.provider}` : 'new'}
          config={home?.state.config ?? null}
          homeId={home?.machineId ?? null}
          submitLabel={home ? 'Guardar' : 'Activar Assist'}
        />
      </Block>

      {home && (
        <Block title="Qué puede hacer" help={ASSIST_RULES_NOTE}>
          <div role="radiogroup" aria-label="Qué puede hacer Assist" className="flex flex-col gap-2" data-testid="assist-level">
            {ASSIST_LEVELS.map((level: AssistLevel) => (
              <label key={level} className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="radio"
                  name="assist-level"
                  className="mt-1 accent-accent"
                  checked={home.state.config.level === level}
                  disabled={busy}
                  onChange={() => void assistCall(home.machineId, (api) => api.configure({ level }))}
                />
                <span className="flex flex-col">
                  <span className="font-semibold text-fg">{ASSIST_LEVEL_LABEL[level]}</span>
                  <span className="text-[12px] leading-4 text-muted">{ASSIST_LEVEL_HELP[level]}</span>
                </span>
              </label>
            ))}
          </div>
        </Block>
      )}

      {home && (
        <Block
          title="Pausar Assist"
          help={home.state.config.paused ? 'En pausa: no hace nada por su cuenta y sus permisos no cuentan.' : 'Suspende al momento todo lo que hace por su cuenta.'}
          toggle={{
            checked: home.state.config.paused,
            disabled: busy,
            onChange: (paused) => void assistCall(home.machineId, (api) => api.pause(paused))
          }}
        />
      )}

      {home && (
        <Block title="Permisos" help="Lo que puede hacer sin preguntarte con «Actúa en lo que le dejes».">
          <AssistGrants homeId={home.machineId} state={home.state} />
        </Block>
      )}

      <WindowMachines />

      {home && (
        <Block
          title="Notas"
          help="Su memoria: tus preferencias, decisiones y un diario. Puedes leerlas, editarlas o borrarlas."
          actions={
            <Button size="sm" onClick={() => openAssistNotes(home.machineId)}>
              Abrir notas
            </Button>
          }
        />
      )}
    </SectionFrame>
  )
}

/** «Assist puede usar esta ventana para: [máquinas]». Se guarda en las preferencias de este visor. */
function WindowMachines(): React.JSX.Element {
  const allMachines = useStore((s) => s.machines)
  const marked = useStore((s) => s.clientPrefs.assistMachines)
  const updateClientPrefs = useStore((s) => s.updateClientPrefs)
  const machines = orderMachines(allMachines)

  return (
    <Block
      title="Máquinas que puede usar desde esta ventana"
      help="Con esta ventana abierta, Assist ve y maneja los agentes de las máquinas que marques. Sin marcar, solo los de la suya."
    >
      <div className="flex flex-col gap-2" data-testid="assist-window-machines">
        {machines.length === 0 && <span className="text-dim">Cargando…</span>}
        {machines.map((m) => (
          <Switch
            key={m.machineId}
            label={m.isLocal ? `${m.name} (este equipo)` : m.name}
            checked={marked?.includes(m.machineId) ?? false}
            onChange={(on) => updateClientPrefs({ assistMachines: toggleAssistMachine(marked, m.machineId, on) })}
          >
            {m.isLocal ? `${m.name} (este equipo)` : m.name}
          </Switch>
        ))}
      </div>
    </Block>
  )
}
