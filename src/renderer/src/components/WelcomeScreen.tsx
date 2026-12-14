import { useState } from 'react'
import { useStore } from '@renderer/state/store'
import { useWelcomeStore } from '@renderer/state/welcomeStore'
import { tailscaleReady } from '@renderer/lib/thisMachine'
import { anyAiReady, welcomeAis, welcomeAiText, welcomeStart } from '@renderer/lib/welcome'
import { PROVIDER_INFO } from '@shared/providers'
import logoUrl from '@renderer/assets/logo.png'
import { CheckIcon } from './icons'
import { useTailscale } from './thisMachine/useTailscale'
import { Button } from './ui/Button'
import { Sky } from './ui/Sky'
import { OtherMachineLinks } from './welcome/OtherMachineLinks'
import { AiStep, GithubOffer, ReadyLine, SpaceStep } from './welcome/WelcomeSteps'

type Step = 1 | 2 | 3

const STEPS: { step: Step; label: string; title: string; lead: string }[] = [
  { step: 1, label: 'Tus IAs', title: 'Tus IAs', lead: 'Cada agente es la CLI real de su IA, con tu cuenta. Basta una con la sesión iniciada.' },
  {
    step: 2,
    label: 'Tu carpeta',
    title: 'Tu primera carpeta de proyectos',
    lead: 'Elige la carpeta donde tienes tus repos.'
  },
  { step: 3, label: 'Listo', title: 'Listo', lead: 'Ya puedes lanzar tu primer agente. GitHub es opcional.' }
]

/**
 * Primera vez (sin spaces), a pantalla completa sobre el cielo de constelaciones: tres pasos, uno a la vista. 1 · Tus
 * IAs (basta una con sesión), 2 · tu primera carpeta de proyectos (un space) y 3 · Listo, con GitHub ofrecido ahí
 * (opcional y recomendado) y «Empezar», que entra en Foco con «Tu primer agente». Tailscale se pide solo al conectar
 * otra máquina (enlaces de abajo): con un space de otra máquina conectada no hace falta una IA en este equipo.
 */
export function WelcomeScreen(): React.JSX.Element {
  const localMachineId = useStore((s) => s.localMachineId)
  const notice = useStore((s) => s.notice)
  const appInfo = useStore((s) => s.appInfo)
  const accounts = useStore((s) => s.accounts)
  const ais = welcomeAis(appInfo, accounts)
  const aiReady = anyAiReady(ais)
  const remoteOnline = useStore((s) => s.machines.some((m) => !m.isLocal && m.status === 'online'))
  const spaceMachines = useStore((s) => s.spaces.map((space) => space.machineId).join('\n'))
  const space = useStore((s) => s.spaces.find((sp) => sp.machineId === s.localMachineId) ?? s.spaces[0] ?? null)
  const finish = useWelcomeStore((s) => s.finish)
  const tailscale = useTailscale()
  const [step, setStep] = useState<Step>(1)
  const start = welcomeStart({
    aiReady,
    spaceMachines: spaceMachines ? spaceMachines.split('\n') : [],
    localMachineId
  })

  // Lo que deja avanzar a cada paso (se puede volver atrás siempre).
  const reach: Record<Step, boolean> = {
    1: true,
    2: aiReady || remoteOnline,
    3: (aiReady || remoteOnline) && space !== null
  }
  const done: Record<Step, boolean> = { 1: aiReady, 2: space !== null, 3: false }
  const current = STEPS[step - 1]
  const next = (step + 1) as Step
  const readyAi = ais.find((ai) => ai.state === 'ready')

  let missing: string | null = null
  if (step === 1 && !reach[2]) missing = 'Falta una IA con sesión'
  if (step === 2 && !reach[3]) missing = 'Falta tu primer space'
  if (step === 3) missing = start.missing

  return (
    <main data-ui-portal className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-page text-[13px] leading-[18px]">
      <Sky />
      <div className="relative z-[1] h-full overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-[640px] flex-col justify-center gap-6 px-6 py-12">
          <header className="flex flex-col items-start gap-3">
            <img src={logoUrl} alt="" className="size-10 rounded-control" draggable={false} />
            <div>
              <h1 className="font-display text-[28px] leading-9 font-semibold tracking-[-0.015em] text-fg">
                Bienvenido a Orquesta
              </h1>
              <p className="mt-1 text-[14px] leading-5 text-muted">Varios agentes de IA a la vez, en tus proyectos.</p>
            </div>
          </header>

          <ol aria-label="Pasos" className="flex flex-wrap items-center gap-1.5">
            {STEPS.map((s, i) => {
              const active = s.step === step
              return (
                <li key={s.step} aria-label={s.label} className="flex items-center gap-1.5">
                  {i > 0 && <span aria-hidden="true" className="h-px w-5 bg-hairline-strong" />}
                  <button
                    type="button"
                    aria-current={active ? 'step' : undefined}
                    disabled={!reach[s.step]}
                    onClick={() => setStep(s.step)}
                    className={`flex h-8 items-center gap-2 rounded-pill pr-3.5 pl-1.5 text-[13px] disabled:cursor-default disabled:opacity-45 ${
                      active ? 'bg-selected font-semibold text-fg shadow-[inset_0_0_0_1px_var(--color-hairline-strong)]' : 'text-muted hover:text-fg'
                    }`}
                  >
                    <span
                      className={`grid size-5 place-items-center rounded-pill text-[12px] font-semibold tabular-nums ${
                        done[s.step] ? 'bg-done-soft text-done' : active ? 'bg-cta text-cta-fg' : 'bg-chip text-muted'
                      }`}
                    >
                      {done[s.step] ? <CheckIcon className="size-3" /> : s.step}
                    </span>
                    {s.label}
                    {done[s.step] && <span className="sr-only">(hecho)</span>}
                  </button>
                </li>
              )
            })}
          </ol>

          {notice && (
            <p role="alert" className="rounded-row bg-error-soft px-4 py-2.5 text-error select-text">
              {notice}
            </p>
          )}

          <section aria-label={current.title} className="ui-glass flex flex-col gap-4 p-6">
            <div>
              <h2 className="font-display text-[20px] leading-7 font-semibold tracking-[-0.01em] text-fg">
                {current.title}
              </h2>
              <p className="mt-0.5 text-muted">{current.lead}</p>
            </div>

            {step === 1 && <AiStep />}
            {step === 2 && <SpaceStep />}
            {step === 3 && (
              <>
                <ul aria-label="Preparado" className="flex flex-col">
                  {readyAi && (
                    <ReadyLine label="IA">
                      {PROVIDER_INFO[readyAi.provider].name} · {welcomeAiText(readyAi)}
                    </ReadyLine>
                  )}
                  {space && <ReadyLine label="Carpeta">{space.name}</ReadyLine>}
                </ul>
                <GithubOffer machineId={localMachineId} />
              </>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {step > 1 && (
                <Button variant="text" onClick={() => setStep((step - 1) as Step)}>
                  Atrás
                </Button>
              )}
              <span className="ml-auto flex items-center gap-3">
                {missing && <span className="text-[12px] text-dim">{missing}</span>}
                {step < 3 ? (
                  <Button variant={reach[next] ? 'primary' : 'secondary'} disabled={!reach[next]} onClick={() => setStep(next)}>
                    Continuar
                  </Button>
                ) : (
                  <Button variant="primary" disabled={!start.canStart} onClick={finish}>
                    Empezar
                  </Button>
                )}
              </span>
            </div>
          </section>

          {step < 3 && <OtherMachineLinks tailscaleReady={tailscaleReady(tailscale.result)} />}
        </div>
      </div>
    </main>
  )
}
