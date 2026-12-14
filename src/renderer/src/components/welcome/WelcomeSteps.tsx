// Los cuatro pasos de la bienvenida: tus IAs (al menos una con sesión), GitHub y Tailscale (recomendados) y el primer
// space. Cada uno en una fila: título con su etiqueta y su «?», una línea, un botón (o «Hecho») y, debajo, solo mientras
// importa, la terminal de su tarea.
import { useId, useState } from 'react'
import { PROVIDER_INFO } from '@shared/providers'
import type { AccountInfo, SetupTaskInfo } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { providerShortName } from '@renderer/lib/account'
import { providerInstallCommand, providerInstallTask } from '@renderer/lib/providers'
import { loginTaskKey, setupStatusText, setupTaskLabel } from '@renderer/lib/setup'
import { TAILSCALE_ABOUT, TAILSCALE_DOWNLOAD_URL, tailscaleLine } from '@renderer/lib/thisMachine'
import { anyAiReady, welcomeAis, welcomeAiText, type WelcomeAi } from '@renderer/lib/welcome'
import { useStore } from '@renderer/state/store'
import { useWelcomeStore } from '@renderer/state/welcomeStore'
import { CheckIcon, RestartIcon } from '../icons'
import { AccountWizard, useAccountDevice, type WizardTarget } from '../appSettings/AccountWizard'
import { GithubActionButton, GithubStatusText, GithubTaskPanel } from '../github/GithubConnect'
import { useGithub } from '../github/useGithub'
import { iconButton } from '../settings/ui'
import { TerminalView } from '../terminal/TerminalView'
import type { TailscaleState } from '../thisMachine/useTailscale'
import { CopyCommandButton } from '../ui/CopyCommandButton'
import { OneLine, PathText } from '../ui/OneLine'
import { ProviderLogo } from '../ui/ProviderLogo'
import { HelpTip, Tooltip } from '../ui/Tooltip'

/** El botón de cada paso (el de acento es «Empezar»). */
const stepButton =
  'rounded-md border border-line bg-raised px-3 py-1.5 text-fg hover:border-[color-mix(in_srgb,var(--color-accent)_35%,var(--color-line))] hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50'

/** Selector de la máquina del space (solo con otra conectada). */
const machineSelect =
  'max-w-44 min-w-0 rounded-md border border-line bg-bg px-2 py-1.5 text-fg hover:border-[color-mix(in_srgb,var(--color-accent)_25%,var(--color-line))] focus:border-accent/70 focus:outline-none'

type StepTag = 'recommended'

const TAG_LABEL: Record<StepTag, string> = { recommended: 'Recomendado' }
const TAG_CLASS: Record<StepTag, string> = {
  recommended: 'border-accent/40 bg-accent/10 text-accent'
}

/** Una fila de la bienvenida. `line`: una línea (se corta con «…»); `children`: lo de debajo (terminales). */
function StepRow({
  number,
  title,
  tag,
  tip,
  line,
  done,
  action,
  children
}: {
  number: number
  title: string
  tag?: StepTag
  tip: React.ReactNode
  line: React.ReactNode
  done: boolean
  action?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  const titleId = useId()
  return (
    <li aria-labelledby={titleId} className="flex flex-col gap-3 px-5 py-4">
      <div className="flex items-center gap-4">
        {done ? (
          <span
            aria-hidden="true"
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-status-done/15 text-status-done"
          >
            <CheckIcon className="size-3.5" />
          </span>
        ) : (
          <span
            aria-hidden="true"
            className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line text-[11px] text-muted tabular-nums"
          >
            {number}
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <h2 id={titleId} className="shrink-0 text-[13px] font-medium text-fg">
              {title}
            </h2>
            {tag && (
              <span className={`shrink-0 rounded-full border px-1.5 py-px text-[10.5px] ${TAG_CLASS[tag]}`}>
                {TAG_LABEL[tag]}
              </span>
            )}
            <HelpTip label={`Más información: ${title}`} maxWidth={320}>
              {tip}
            </HelpTip>
          </span>
          <div className="min-w-0 text-muted">{line}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {done ? (
            <span className="flex items-center gap-1.5 text-[12px] text-status-done">
              <CheckIcon className="size-3" />
              Hecho
            </span>
          ) : (
            action
          )}
        </div>
      </div>
      {/* Sin nada dentro (p. ej. GitHub sin tarea en marcha), no ocupa. */}
      {children && <div className="flex min-w-0 flex-col gap-2 pl-10 empty:hidden">{children}</div>}
    </li>
  )
}

/** Botón pequeño con solo un icono y su tooltip («Buscar de nuevo», «Comprobar de nuevo»). */
function RecheckButton({ label, busy, onClick }: { label: string; busy: boolean; onClick(): void }): React.JSX.Element {
  return (
    <Tooltip content={label}>
      <button type="button" className={iconButton} aria-label={label} disabled={busy} onClick={onClick}>
        <RestartIcon className="size-3.5" />
      </button>
    </Tooltip>
  )
}

/** Terminal de una tarea de la bienvenida (de este equipo), con qué es y cómo va. */
function SetupTerminal({ info }: { info: SetupTaskInfo }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-dim">
        {setupTaskLabel(info)} · {setupStatusText(info)}
      </span>
      <div className="edge-lit h-64 overflow-hidden rounded-md border border-line bg-bg">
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
      <div className="flex items-center gap-3 rounded-md border border-line bg-raised/50 px-3 py-2" data-device-login>
        <span className="text-[11px] text-dim">Código</span>
        <output
          aria-label={`Código de ${providerShortName(account.provider)}`}
          className="min-w-0 truncate font-mono text-[15px] tracking-[0.18em] text-fg select-text"
        >
          {device.code ?? '…'}
        </output>
        <span className="flex-1" />
        <Tooltip content={device.url ?? 'Esperando la página…'}>
          {/* En un span: deshabilitado, el botón no recibe el ratón y el tooltip no saldría. */}
          <span className="inline-flex shrink-0">
            <button type="button" className={stepButton} disabled={!device.url} onClick={open}>
              Abrir página ↗
            </button>
          </span>
        </Tooltip>
      </div>
      {error && (
        <span role="alert" className="text-[11px] text-danger select-text">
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
          <button
            type="button"
            className={stepButton}
            disabled={installing}
            onClick={() => void runSetup(installTask, false)}
          >
            {installing ? 'Instalando…' : 'Instalar'}
          </button>
        ) : (
          <CopyCommandButton command={providerInstallCommand(ai.provider, platform)} className={stepButton} />
        )}
      </>
    )
  } else if (ai.state === 'signed-out' || ai.state === 'unknown') {
    action = (
      <>
        <RecheckButton label="Comprobar de nuevo" busy={checking} onClick={() => void recheck(refreshAccounts)} />
        <button type="button" className={stepButton} disabled={loggingIn && !deviceLogin} onClick={signIn}>
          Iniciar sesión
        </button>
      </>
    )
  } else if (ai.state === 'logging-in') {
    action = deviceLogin ? (
      <button type="button" className={stepButton} onClick={signIn}>
        Ver
      </button>
    ) : (
      <button type="button" className={stepButton} disabled>
        Iniciando sesión…
      </button>
    )
  }

  // Las terminales, mientras importan: en marcha o sin haber dejado la IA lista (para leer qué pasó).
  const showInstall = install !== null && (installing || ai.state === 'missing')
  const showLogin = !deviceLogin && login !== null && ai.state !== 'missing' && (loggingIn || ai.state !== 'ready')
  const manual = install !== null && !installing && ai.state === 'missing'
  const showDevice = deviceLogin && ai.state === 'logging-in' && account !== null

  return (
    <li aria-label={info.name} className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex items-center gap-3">
        <ProviderLogo provider={ai.provider} size={16} className="text-muted" />
        <span className="w-24 shrink-0 text-fg">{info.name}</span>
        <OneLine className={`flex-1 ${ai.state === 'ready' ? 'text-status-done' : 'text-muted'}`}>
          {welcomeAiText(ai)}
        </OneLine>
        <div className="flex shrink-0 items-center gap-2">{action}</div>
      </div>
      {(showInstall || showLogin || manual || showDevice) && (
        <div className="flex min-w-0 flex-col gap-2 pl-7">
          {showInstall && install && <SetupTerminal info={install} />}
          {manual && (
            <div className="text-[11px] text-dim">
              O a mano, con el comando oficial, y luego «Buscar de nuevo»:
              <code className="mt-1 block rounded-md border border-line bg-panel px-2 py-1 font-mono text-muted select-text">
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

/**
 * Las IAs de este equipo, una fila por proveedor. Hecho con una cualquiera con la sesión iniciada: ninguna es
 * obligatoria por sí misma.
 */
export function AiStep({ number }: { number: number }): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const accounts = useStore((s) => s.accounts)
  const machineId = useStore((s) => s.localMachineId)
  const [wizard, setWizard] = useState<WizardTarget | null>(null)
  const ais = welcomeAis(appInfo, accounts)

  return (
    <StepRow
      number={number}
      title="Tus IAs"
      done={anyAiReady(ais)}
      line={<OneLine>Usa una o varias; basta con una con sesión.</OneLine>}
      tip={
        <>
          Cada agente es la CLI real de su IA (<code>claude</code>, <code>grok</code>…) con tu cuenta. Orquesta no ve
          tus credenciales.
        </>
      }
    >
      <ul aria-label="Tus IAs" className="divide-y divide-line rounded-md border border-line">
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
    </StepRow>
  )
}

// ── 2 · GitHub ────────────────────────────────────────────────────────────────────────────────────────────

/** GitHub de este equipo: «Conectar GitHub» instala `gh` si falta y luego inicia sesión; hecho con la cuenta. */
export function GithubStep({ number, machineId }: { number: number; machineId: string }): React.JSX.Element {
  const github = useGithub(machineId)
  const { view } = github
  const plain = view.tone === 'muted'
  return (
    <StepRow
      number={number}
      title="GitHub"
      tag="recommended"
      done={view.connected}
      line={
        plain ? (
          <OneLine>Conecta tu cuenta para tus repos y pull requests.</OneLine>
        ) : (
          <GithubStatusText
            view={view}
            textClass={view.tone === 'warn' || view.tone === 'error' ? undefined : 'text-muted'}
          />
        )
      }
      action={<GithubActionButton github={github} className={stepButton} />}
      tip={
        <>
          Usa GitHub CLI (<code>gh</code>). Orquesta no guarda tus credenciales.
        </>
      }
    >
      <GithubTaskPanel github={github} />
    </StepRow>
  )
}

// ── 3 · Tailscale ─────────────────────────────────────────────────────────────────────────────────────────

/** Tailscale de este equipo: descargarlo o iniciar sesión (se vuelve a mirar solo); hecho en marcha. */
export function TailscaleStep({ number, tailscale }: { number: number; tailscale: TailscaleState }): React.JSX.Element {
  const line = tailscaleLine(tailscale.result, 'welcome')
  const note = tailscale.loginNote
  let action: React.ReactNode = null
  if (line.action === 'download') {
    action = (
      <button
        type="button"
        className={stepButton}
        onClick={() => void getApi().shell.openExternal(TAILSCALE_DOWNLOAD_URL)}
      >
        Descargar Tailscale ↗
      </button>
    )
  } else if (line.action === 'login') {
    action = (
      <button type="button" className={stepButton} disabled={tailscale.loggingIn} onClick={() => void tailscale.login()}>
        {tailscale.loggingIn ? 'Iniciando…' : 'Iniciar sesión'}
      </button>
    )
  } else if (line.action === 'retry') {
    action = (
      <button type="button" className={stepButton} onClick={() => void tailscale.refresh()}>
        Comprobar de nuevo
      </button>
    )
  }
  return (
    <StepRow
      number={number}
      title="Tailscale"
      tag="recommended"
      done={line.tone === 'ok'}
      line={<OneLine className={line.action === 'retry' ? 'text-warn' : ''}>{line.text}</OneLine>}
      action={action}
      tip={`Obligatorio para conectar otro PC. ${TAILSCALE_ABOUT}`}
    >
      {note && (
        <span
          role={note.tone === 'error' ? 'alert' : undefined}
          className={`text-[11px] select-text ${note.tone === 'error' ? 'text-danger' : 'text-dim'}`}
        >
          {note.text}
        </span>
      )}
    </StepRow>
  )
}

// ── 4 · Tu primer space ───────────────────────────────────────────────────────────────────────────────────

/**
 * La carpeta con los repos (un space). En este equipo, con su diálogo; con otra máquina conectada, también en ella
 * (con el explorador de carpetas de su anfitrión). Elegirla no cierra la bienvenida: sigue hasta «Empezar».
 */
export function SpaceStep({ number }: { number: number }): React.JSX.Element {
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

  return (
    <StepRow
      number={number}
      title="Tu primer space"
      done={space !== null}
      line={
        space ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">{space.name}</span>
            {spaceMachine && <span className="shrink-0">· {spaceMachine.name}</span>}
            <span aria-hidden="true" className="shrink-0 text-dim">
              ·
            </span>
            <PathText path={space.path} className="text-[11px] text-dim" />
          </span>
        ) : (
          <OneLine>Elige la carpeta donde tienes tus repos.</OneLine>
        )
      }
      action={
        <>
          {others.length > 0 && (
            <select
              aria-label="Máquina de la carpeta"
              className={machineSelect}
              value={chosen}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">Este equipo</option>
              {others.map((m) => (
                <option key={m.machineId} value={m.machineId}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className={stepButton}
            onClick={() => {
              hold()
              void addSpace(chosen || undefined)
            }}
          >
            Elegir carpeta
          </button>
        </>
      }
      tip="Un space es una carpeta con varios repos."
    />
  )
}
