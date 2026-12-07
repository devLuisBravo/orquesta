import { useState } from 'react'
import type { SetupTaskInfo } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { accountLabel, installCommand } from '@renderer/lib/format'
import { loginTaskKey, setupStatusText } from '@renderer/lib/setup'
import { globalAccount } from '@renderer/lib/account'
import { tailscaleReady } from '@renderer/lib/thisMachine'
import { buttonClass } from './dialogs/Modal'
import { TerminalView } from './terminal/TerminalView'
import { OtherMachinesStepBody, TailscaleStepBody } from './thisMachine/WelcomeMachineSteps'
import { useTailscale } from './thisMachine/useTailscale'

function Step({
  number,
  title,
  done,
  disabled = false,
  children
}: {
  number: number
  title: string
  done: boolean
  disabled?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <li className={`flex gap-3 ${disabled ? 'opacity-50' : ''}`}>
      <span
        className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] ${
          done ? 'border-status-done/60 bg-status-done/15 text-status-done' : 'edge-lit border-accent/40 bg-accent/10 text-accent'
        }`}
        aria-label={done ? 'Hecho' : `Paso ${number}`}
      >
        {done ? '✓' : number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
        <span className="text-[13px] text-fg">{title}</span>
        {children}
      </div>
    </li>
  )
}

function SetupTerminal({ info }: { info: SetupTaskInfo }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-dim">Terminal · {setupStatusText(info)}</span>
      <div className="edge-lit h-64 overflow-hidden rounded-md border border-line bg-bg">
        <TerminalView kind="proc" id={info.id} visible alive={info.status === 'running'} inline />
      </div>
    </div>
  )
}

/**
 * Primera vez (sin spaces): instalar Claude Code, iniciar sesión y elegir la carpeta de proyectos; y, opcionales,
 * Tailscale y otras máquinas.
 */
export function WelcomeScreen(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  // La sesión es la de la cuenta global (en la bienvenida, normalmente la única).
  const global = useStore((s) => globalAccount(s.accounts))
  const authStatus = global?.auth ?? null
  const install = useStore((s) => s.setupTasks['install-claude'])
  const login = useStore((s) => (global ? s.setupTasks[loginTaskKey(global.id)] : undefined))
  const runSetup = useStore((s) => s.runSetup)
  const recheckClaude = useStore((s) => s.recheckClaude)
  const refreshAccounts = useStore((s) => s.refreshAccounts)
  const addSpace = useStore((s) => s.addSpace)
  const notice = useStore((s) => s.notice)
  const [checking, setChecking] = useState(false)
  const tailscale = useTailscale()
  const tailscaleOk = tailscaleReady(tailscale.result)

  const hasClaude = Boolean(appInfo?.claudePath)
  const installing = install?.status === 'running'
  const loggingIn = login?.status === 'running'

  async function recheck(): Promise<void> {
    setChecking(true)
    await recheckClaude()
    setChecking(false)
  }

  return (
    <main className="min-w-0 flex-1 overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-10">
        <div>
          <h1 className="text-[18px] font-semibold tracking-wide text-fg">Bienvenido a Orquesta</h1>
          <p className="mt-1.5 text-muted">
            Tres pasos y podrás lanzar agentes de Claude Code en tus repos. Los dos últimos, para conectar otras
            máquinas, son opcionales.
          </p>
        </div>

        {notice && <p className="rounded border border-danger/30 bg-danger/10 px-3 py-2 text-danger select-text">{notice}</p>}

        <ol className="surface edge-lit flex flex-col gap-6 rounded-lg border border-line bg-panel/60 p-5">
          <Step number={1} title="Claude Code" done={hasClaude}>
            {hasClaude ? (
              <span className="text-muted">Instalado: {appInfo?.claudeVersion ?? appInfo?.claudePath}</span>
            ) : (
              <>
                <span className="text-muted">No se encontró el binario <code>claude</code>.</span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={buttonClass.primary}
                    disabled={installing}
                    onClick={() => void runSetup('install-claude', false)}
                  >
                    {installing ? 'Instalando…' : 'Instalar Claude Code'}
                  </button>
                  <button type="button" className={buttonClass.ghost} disabled={checking} onClick={() => void recheck()}>
                    {checking ? 'Buscando…' : 'Buscar de nuevo'}
                  </button>
                </div>
                <div className="text-[11px] text-dim">
                  O a mano, con el comando oficial:
                  <code className="mt-1 block rounded-md border border-line bg-panel px-2 py-1 text-muted select-text">
                    {installCommand(appInfo?.platform)}
                  </code>
                </div>
              </>
            )}
            {install && <SetupTerminal info={install} />}
          </Step>

          <Step number={2} title="Sesión de Claude" done={authStatus?.loggedIn === true} disabled={!hasClaude}>
            {!hasClaude ? (
              <span className="text-dim">Primero instala Claude Code.</span>
            ) : authStatus === null ? (
              <span className="text-dim">Comprobando…</span>
            ) : authStatus.loggedIn ? (
              <span className="text-muted">Conectado como {accountLabel(authStatus)}</span>
            ) : (
              <>
                <span className="text-muted">
                  {authStatus.loggedIn === false ? 'No hay sesión iniciada.' : 'No se pudo comprobar la sesión.'}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={buttonClass.primary}
                    disabled={loggingIn}
                    onClick={() => void runSetup('login', false)}
                  >
                    {loggingIn ? 'Iniciando sesión…' : 'Iniciar sesión'}
                  </button>
                  <button type="button" className={buttonClass.ghost} onClick={() => void refreshAccounts()}>
                    Comprobar de nuevo
                  </button>
                </div>
              </>
            )}
            {hasClaude && login && <SetupTerminal info={login} />}
          </Step>

          <Step number={3} title="Tu carpeta de repositorios" done={false}>
            <span className="text-muted">
              Elige la carpeta donde tienes tus repos. Orquesta la recorre y lista los repositorios git que hay dentro.
            </span>
            <div>
              <button type="button" className={buttonClass.primary} onClick={() => void addSpace()}>
                Elegir carpeta
              </button>
            </div>
          </Step>

          <Step number={4} title="Tailscale (opcional)" done={tailscaleOk}>
            <TailscaleStepBody tailscale={tailscale} />
          </Step>

          <Step number={5} title="Otras máquinas (opcional)" done={false} disabled={!tailscaleOk}>
            <OtherMachinesStepBody ready={tailscaleOk} />
          </Step>
        </ol>
      </div>
    </main>
  )
}
