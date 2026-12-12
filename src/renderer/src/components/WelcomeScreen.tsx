import { useStore } from '@renderer/state/store'
import { useWelcomeStore } from '@renderer/state/welcomeStore'
import { globalAccount } from '@renderer/lib/account'
import { tailscaleReady } from '@renderer/lib/thisMachine'
import { welcomeStart } from '@renderer/lib/welcome'
import { buttonClass, cardClass } from './settings/ui'
import { useTailscale } from './thisMachine/useTailscale'
import { OtherMachineLinks } from './welcome/OtherMachineLinks'
import { ClaudeStep, GithubStep, SpaceStep, TailscaleStep } from './welcome/WelcomeSteps'

/**
 * Primera vez (sin spaces), a pantalla completa: cuatro pasos (Claude Code, obligatorio; GitHub y Tailscale,
 * recomendados; y el primer space) y «Empezar», que se activa con lo obligatorio hecho (o con un space de otra máquina
 * conectada). Debajo, discreto, conectar una máquina que ya tienes o enseñar un código para que otra se conecte a
 * esta. Lo opcional se puede hacer luego en Ajustes.
 */
export function WelcomeScreen(): React.JSX.Element {
  const localMachineId = useStore((s) => s.localMachineId)
  const notice = useStore((s) => s.notice)
  const claudeReady = useStore((s) => Boolean(s.appInfo?.claudePath) && globalAccount(s.accounts)?.auth?.loggedIn === true)
  const spaceMachines = useStore((s) => s.spaces.map((space) => space.machineId).join('\n'))
  const finish = useWelcomeStore((s) => s.finish)
  const tailscale = useTailscale()
  const start = welcomeStart({
    claudeReady,
    spaceMachines: spaceMachines ? spaceMachines.split('\n') : [],
    localMachineId
  })

  return (
    <main className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-bg">
      <div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col justify-center gap-5 px-6 py-10">
        <header className="flex flex-col gap-1">
          <h1 className="text-[18px] font-semibold tracking-wide text-fg">Bienvenido a Orquesta</h1>
          <p className="text-muted">Prepara este equipo. Lo opcional puedes hacerlo luego en Ajustes.</p>
        </header>

        {notice && (
          <p role="alert" className="rounded border border-danger/30 bg-danger/10 px-3 py-2 text-danger select-text">
            {notice}
          </p>
        )}

        <ol aria-label="Pasos" className={`${cardClass} divide-y divide-line`}>
          <ClaudeStep number={1} />
          <GithubStep number={2} machineId={localMachineId} />
          <TailscaleStep number={3} tailscale={tailscale} />
          <SpaceStep number={4} />
        </ol>

        <footer className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <OtherMachineLinks tailscaleReady={tailscaleReady(tailscale.result)} />
          <span className="ml-auto flex items-center gap-3">
            {start.missing && <span className="text-[12px] text-dim">{start.missing}</span>}
            <button type="button" className={buttonClass.primary} disabled={!start.canStart} onClick={finish}>
              Empezar
            </button>
          </span>
        </footer>
      </div>
    </main>
  )
}
