// Los tres pasos de la bienvenida: tus IAs (basta una con sesión), tu primera carpeta de proyectos (un space) y «Listo»,
// con GitHub ofrecido ahí (opcional y recomendado). Cada paso es un panel; debajo de cada IA, solo mientras importa, la
// terminal de su tarea. Tailscale no es un paso: se pide al conectar otra máquina (`OtherMachineLinks`).
import { useState } from 'react'
import { PROVIDER_INFO } from '@shared/providers'
import type { AccountInfo, SetupTaskInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { providerShortName } from '@renderer/lib/account'
import { providerInstallCommand, providerInstallTask } from '@renderer/lib/providers'
import { loginTaskKey, setupStatusText, setupTaskLabel } from '@renderer/lib/setup'
import { welcomeAis, welcomeAiText, type WelcomeAi } from '@renderer/lib/welcome'
import { useStore } from '@renderer/state/store'
import { useWelcomeStore } from '@renderer/state/welcomeStore'
import { CheckIcon, FolderIcon, RestartIcon } from '../icons'
import { AccountWizard, useAccountDevice, type WizardTarget } from '../appSettings/AccountWizard'
import { GithubActionButton, GithubStatusText, GithubTaskPanel } from '../github/GithubConnect'
import { useGithub } from '../github/useGithub'
import { TerminalView } from '../terminal/TerminalView'
import { Button, buttonClass, IconButton } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { CopyCommandButton } from '../ui/CopyCommandButton'
import { OneLine, PathText } from '../ui/OneLine'
import { ProviderLogo } from '../ui/ProviderLogo'
import { Select } from '../ui/Select'

const stepButton = buttonClass('secondary')

/** Marca de hecho (círculo con ✓, en verde: «Listo»), con su palabra para los lectores de pantalla. */
export function DoneMark({ label = 'Hecho' }: { label?: string }): React.JSX.Element {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[12px] font-semibold text-done">
      <CheckIcon className="size-3.5" />
      {label}
    </span>
  )
}

/** Botón de solo icono para volver a mirar («Buscar de nuevo», «Comprobar de nuevo»). */
function RecheckButton({ label, busy, onClick }: { label: string; busy: boolean; onClick(): void }): React.JSX.Element {
  return (
    <IconButton label={label} disabled={busy} onClick={onClick} className="size-[30px]">
      <RestartIcon className="size-3.5" />
    </IconButton>
  )
}

/** Terminal de una tarea de la bienvenida (de este equipo), con qué es y cómo va. */
function SetupTerminal({ info }: { info: SetupTaskInfo }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] text-dim">
        {setupTaskLabel(info)} · {setupStatusText(info)}
      </span>
      <div className="h-64 overflow-hidden rounded-row border border-hairline bg-bg p-1">
        <TerminalView kind="proc" id={info.id} visible alive={info.status === 'running'} inline />
      </div>
    </div>
  )
}

// ── 1 · Tus IAs ───────────────────────────────────────────────────────────────────────────────────────────

/** Código e «Abrir página» de un inicio de sesión por código de dispositivo en marcha (Grok), en la fila. */
function DeviceCodeLine({ machineId, account }: { machineId: string; account: AccountInfo }): React.JSX.Element {
  const device = useAccountDevice(machineId, account.id, account.device)
  const [error, setError] = useState<string | null>(null)

  function open(): void {
    if (!device.url) return
    setError(null)
    getApi()
      .accounts.openDevice(device.url)
      .catch((err: unknown) => setError(errorMessage(err)))
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3 rounded-row bg-code-bg px-4 py-2.5" data-device-login>
        <span className="text-[12px] text-dim">Código</span>
        <output
          aria-label={`Código de ${providerShortName(account.provider)}`}
          className="min-w-0 truncate font-mono text-[16px] tracking-[0.18em] text-fg select-text"
        >
          {device.code ?? '…'}
        </output>
        <span className="flex-1" />
        <Button size="sm" disabled={!device.url} onClick={open}>
          {device.url ? 'Abrir página ↗' : 'Esperando la página…'}
        </Button>
      </div>
      {error && (
        <span role="alert" className="text-[12px] text-error select-text">
          {error}
        </span>
      )}
    </div>
  )
}

/**
 * Una IA: su logo, su nombre, su estado y sus botones (siempre a la vista). Se instala desde aquí con su instalador
 * oficial, con la terminal debajo (con un anfitrión que no sepa instalarla, su comando para copiar). La sesión de Claude
 * Code se inicia en una terminal debajo; la de las demás, con el asistente de cuentas (con el código de dispositivo
 * también aquí, mientras dura).
 */
function AiRow({
  ai,
  platform,
  machineId,
  onWizard
}: {
  ai: WelcomeAi
  platform: string | null
  machineId: string
  onWizard(target: WizardTarget): void
}): React.JSX.Element {
  const info = PROVIDER_INFO[ai.provider]
  const deviceLogin = info.capabilities.login === 'device-code'
  const account = ai.account
  const installTask = useStore((s) => providerInstallTask(ai.provider, s.machines.find((m) => m.isLocal)?.hostCaps))
  const install = useStore((s) => (installTask ? (s.setupTasks[installTask] ?? null) : null))
  const login = useStore((s) => (account ? (s.setupTasks[loginTaskKey(account.id)] ?? null) : null))
  const runSetup = useStore((s) => s.runSetup)
  const loginAccount = useStore((s) => s.loginAccount)
  const recheckClaude = useStore((s) => s.recheckClaude)
  const refreshAccounts = useStore((s) => s.refreshAccounts)
  const [checking, setChecking] = useState(false)

  const installing = install?.status === 'running'
  const loggingIn = login?.status === 'running' || ai.state === 'logging-in'

  async function recheck(action: () => Promise<void>): Promise<void> {
    setChecking(true)
    await action()
    setChecking(false)
  }

  function signIn(): void {
    if (account && !deviceLogin) void loginAccount(account.id, false)
    else onWizard(account ? { kind: 'login', accountId: account.id } : { kind: 'add', provider: ai.provider })
  }

  let action: React.ReactNode = null
  if (ai.state === 'missing') {
    action = (
      <>
        <RecheckButton
          label={checking ? 'Buscando…' : 'Buscar de nuevo'}
          busy={checking}
          onClick={() => void recheck(recheckClaude)}
        />
        {installTask ? (
          <Button disabled={installing} onClick={() => void runSetup(installTask, false)}>
            {installing ? 'Instalando…' : 'Instalar'}
          </Button>
        ) : (
          <CopyCommandButton command={providerInstallCommand(ai.provider, platform)} className={stepButton} />
        )}
      </>
    )
  } else if (ai.state === 'signed-out' || ai.state === 'unknown') {
    action = (
      <>
        <RecheckButton label="Comprobar de nuevo" busy={checking} onClick={() => void recheck(refreshAccounts)} />
        <Button disabled={loggingIn && !deviceLogin} onClick={signIn}>
          Iniciar sesión
        </Button>
      </>
    )
  } else if (ai.state === 'logging-in') {
    action = deviceLogin ? (
      <Button onClick={signIn}>Ver</Button>
    ) : (
      <Button disabled>Iniciando sesión…</Button>
    )
  }

  // Las terminales, mientras importan: en marcha o sin haber dejado la IA lista (para leer qué pasó).
  const showInstall = install !== null && (installing || ai.state === 'missing')
  const showLogin = !deviceLogin && login !== null && ai.state !== 'missing' && (loggingIn || ai.state !== 'ready')
  const manual = install !== null && !installing && ai.state === 'missing'
  const showDevice = deviceLogin && ai.state === 'logging-in' && account !== null
  const ready = ai.state === 'ready'

  return (
    <li aria-label={info.name} className="flex flex-col gap-3 rounded-row bg-fill-soft px-4 py-3">
      <div className="flex min-h-[30px] items-center gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-pill bg-chip text-fg">
          <ProviderLogo provider={ai.provider} size={16} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[14px] leading-5 font-semibold text-fg">{info.name}</span>
          <OneLine className="text-[12px] leading-4 text-muted">{welcomeAiText(ai)}</OneLine>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">{ready ? <DoneMark label="Lista" /> : action}</div>
      </div>
      {(showInstall || showLogin || manual || showDevice) && (
        <div className="flex min-w-0 flex-col gap-2">
          {showInstall && install && <SetupTerminal info={install} />}
          {manual && (
            <div className="text-[12px] text-dim">
              O a mano, con el comando oficial, y luego «Buscar de nuevo»:
              <code className="mt-1.5 block rounded-control bg-code-bg px-3 py-1.5 font-mono text-[13px] text-muted select-text">
                {providerInstallCommand(ai.provider, platform)}
              </code>
            </div>
          )}
          {showLogin && login && <SetupTerminal info={login} />}
          {showDevice && <DeviceCodeLine machineId={machineId} account={account} />}
        </div>
      )}
    </li>
  )
}

/** Paso 1: las IAs de este equipo, una fila por proveedor. Basta una cualquiera con la sesión iniciada. */
export function AiStep(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const accounts = useStore((s) => s.accounts)
  const machineId = useStore((s) => s.localMachineId)
  const [wizard, setWizard] = useState<WizardTarget | null>(null)
  const ais = welcomeAis(appInfo, accounts)

  return (
    <>
      <ul aria-label="Tus IAs" className="flex flex-col gap-2">
        {ais.map((ai) => (
          <AiRow
            key={ai.provider}
            ai={ai}
            platform={appInfo?.platform ?? null}
            machineId={machineId}
            onWizard={setWizard}
          />
        ))}
      </ul>
      {wizard && (
        <AccountWizard
          target={wizard}
          machineId={machineId}
          onClose={() => setWizard(null)}
          onDone={() => setWizard(null)}
        />
      )}
    </>
  )
}

// ── 2 · Tu primera carpeta de proyectos ──────────────────────────────────────────────────────────────────

/**
 * La carpeta con los repos (un space). En este equipo, con su diálogo; con otra máquina conectada, también en ella
 * (con el explorador de carpetas de su anfitrión). Elegirla no cierra la bienvenida: sigue hasta «Empezar».
 */
export function SpaceStep(): React.JSX.Element {
  const spaces = useStore((s) => s.spaces)
  const machines = useStore((s) => s.machines)
  const localMachineId = useStore((s) => s.localMachineId)
  const addSpace = useStore((s) => s.addSpace)
  const hold = useWelcomeStore((s) => s.hold)
  const [target, setTarget] = useState('')
  const others = machines.filter((m) => !m.isLocal && m.status === 'online')
  const chosen = others.some((m) => m.machineId === target) ? target : ''
  const space = spaces.find((s) => s.machineId === localMachineId) ?? spaces[0] ?? null
  const spaceMachine = space && space.machineId !== localMachineId ? machines.find((m) => m.machineId === space.machineId) : null

  const choose = (): void => {
    hold()
    void addSpace(chosen || undefined)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-h-[64px] items-center gap-3 rounded-row bg-fill-soft px-4 py-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-pill bg-chip text-fg">
          <FolderIcon className="size-4" />
        </span>
        {space ? (
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5 text-[14px] leading-5 font-semibold text-fg">
              <span className="truncate">{space.name}</span>
              {spaceMachine && <span className="shrink-0 font-normal text-muted">· {spaceMachine.name}</span>}
            </span>
            <PathText path={space.path} className="text-[12px] leading-4 text-dim" />
          </span>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-[14px] leading-5 font-semibold text-fg">Ninguna todavía</span>
            <span className="text-[12px] leading-4 text-muted">La carpeta donde tienes tus repos.</span>
          </span>
        )}
        <div className="flex shrink-0 items-center gap-2">
          {space ? (
            <DoneMark />
          ) : (
            <>
              {others.length > 0 && (
                <Select
                  label="Máquina de la carpeta"
                  showLabel={false}
                  value={chosen}
                  options={[
                    { value: '', label: 'Este equipo' },
                    ...others.map((m) => ({ value: m.machineId, label: m.name }))
                  ]}
                  onChange={setTarget}
                />
              )}
              <Button variant="primary" onClick={choose}>
                Elegir carpeta
              </Button>
            </>
          )}
        </div>
      </div>
      <p className="px-1 text-[12px] leading-4 text-dim">
        Orquesta la llama «space»: cada carpeta de dentro es un repo. Puedes añadir más luego.
      </p>
    </div>
  )
}

// ── 3 · Listo ─────────────────────────────────────────────────────────────────────────────────────────────

/** GitHub de este equipo, opcional: «Conectar GitHub» instala `gh` si falta y luego inicia sesión. */
export function GithubOffer({ machineId }: { machineId: string }): React.JSX.Element {
  const github = useGithub(machineId)
  const { view } = github
  const plain = view.tone === 'muted'
  return (
    <section aria-label="GitHub" className="flex flex-col gap-3 rounded-row bg-fill-soft px-4 py-3">
      <div className="flex min-h-[30px] items-center gap-3">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <span className="text-[14px] leading-5 font-semibold text-fg">GitHub</span>
            {!view.connected && <Chip>Recomendado</Chip>}
          </span>
          <span className="min-w-0 text-[12px] leading-4 text-muted">
            {plain ? (
              <OneLine>Para pull requests y la copia continua de tus repos. Opcional.</OneLine>
            ) : (
              <GithubStatusText view={view} textClass={view.tone === 'warn' || view.tone === 'error' ? undefined : 'text-muted'} />
            )}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {view.connected ? <DoneMark /> : <GithubActionButton github={github} className={stepButton} />}
        </div>
      </div>
      <GithubTaskPanel github={github} />
    </section>
  )
}

/** Una línea del resumen de «Listo»: qué quedó preparado. */
export function ReadyLine({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <li className="flex min-h-9 items-center gap-3 px-1">
      <CheckIcon className="size-4 shrink-0 text-done" />
      <span className="w-20 shrink-0 text-muted">{label}</span>
      <span className="min-w-0 flex-1 truncate text-fg">{children}</span>
    </li>
  )
}
