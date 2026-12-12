// Los cuatro pasos de la bienvenida: Claude Code (obligatorio), GitHub y Tailscale (recomendados) y el primer space.
// Cada uno en una fila: título con su etiqueta y su «?», una línea, un botón (o «Hecho») y, debajo, solo mientras
// importa, la terminal de su tarea.
import { useId, useState } from 'react'
import type { SetupTaskInfo } from '@shared/types'
import { getApi } from '@renderer/lib/api'
import { globalAccount } from '@renderer/lib/account'
import { accountLabel, installCommand } from '@renderer/lib/format'
import { loginTaskKey, setupStatusText, setupTaskLabel } from '@renderer/lib/setup'
import { TAILSCALE_ABOUT, TAILSCALE_DOWNLOAD_URL, tailscaleLine } from '@renderer/lib/thisMachine'
import { useStore } from '@renderer/state/store'
import { useWelcomeStore } from '@renderer/state/welcomeStore'
import { CheckIcon, RestartIcon } from '../icons'
import { GithubActionButton, GithubStatusText, GithubTaskPanel } from '../github/GithubConnect'
import { useGithub } from '../github/useGithub'
import { iconButton } from '../settings/ui'
import { TerminalView } from '../terminal/TerminalView'
import type { TailscaleState } from '../thisMachine/useTailscale'
import { OneLine, PathText } from '../ui/OneLine'
import { HelpTip, Tooltip } from '../ui/Tooltip'

/** El botón de cada paso (el de acento es «Empezar»). */
const stepButton =
  'rounded-md border border-line bg-raised px-3 py-1.5 text-fg hover:border-[color-mix(in_srgb,var(--color-accent)_35%,var(--color-line))] hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50'

/** Selector de la máquina del space (solo con otra conectada). */
const machineSelect =
  'max-w-44 min-w-0 rounded-md border border-line bg-bg px-2 py-1.5 text-fg hover:border-[color-mix(in_srgb,var(--color-accent)_25%,var(--color-line))] focus:border-accent/70 focus:outline-none'

type StepTag = 'required' | 'recommended'

const TAG_LABEL: Record<StepTag, string> = { required: 'Obligatorio', recommended: 'Recomendado' }
const TAG_CLASS: Record<StepTag, string> = {
  required: 'border-line bg-raised text-muted',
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

/** Terminal de una tarea de Claude Code (de este equipo), con qué es y cómo va. */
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

// ── 1 · Claude Code ───────────────────────────────────────────────────────────────────────────────────────

/** Instalar si falta, iniciar sesión (la cuenta global) si falta; hecho con la cuenta. */
export function ClaudeStep({ number }: { number: number }): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  // La sesión es la de la cuenta global (en la bienvenida, normalmente la única).
  const global = useStore((s) => globalAccount(s.accounts))
  const auth = global?.auth ?? null
  const install = useStore((s) => s.setupTasks['install-claude'] ?? null)
  const login = useStore((s) => (global ? (s.setupTasks[loginTaskKey(global.id)] ?? null) : null))
  const runSetup = useStore((s) => s.runSetup)
  const recheckClaude = useStore((s) => s.recheckClaude)
  const refreshAccounts = useStore((s) => s.refreshAccounts)
  const [checking, setChecking] = useState(false)

  const hasClaude = Boolean(appInfo?.claudePath)
  const installing = install?.status === 'running'
  const loggingIn = login?.status === 'running'
  const done = hasClaude && auth?.loggedIn === true

  async function recheck(): Promise<void> {
    setChecking(true)
    await recheckClaude()
    setChecking(false)
  }

  let line: string
  let action: React.ReactNode = null
  if (!appInfo) {
    line = 'Comprobando…'
  } else if (!hasClaude) {
    line = 'No se encontró en este equipo.'
    action = (
      <>
        <RecheckButton label={checking ? 'Buscando…' : 'Buscar de nuevo'} busy={checking} onClick={() => void recheck()} />
        <button
          type="button"
          className={stepButton}
          disabled={installing}
          onClick={() => void runSetup('install-claude', false)}
        >
          {installing ? 'Instalando…' : 'Instalar Claude Code'}
        </button>
      </>
    )
  } else if (auth === null) {
    line = 'Instalado · comprobando la sesión…'
  } else if (auth.loggedIn) {
    line = `Sesión iniciada como ${accountLabel(auth)}`
  } else {
    line = auth.loggedIn === false ? 'Instalado. Falta iniciar sesión.' : 'Instalado. No se pudo comprobar la sesión.'
    action = (
      <>
        <RecheckButton label="Comprobar de nuevo" busy={false} onClick={() => void refreshAccounts()} />
        <button type="button" className={stepButton} disabled={loggingIn} onClick={() => void runSetup('login', false)}>
          {loggingIn ? 'Iniciando sesión…' : 'Iniciar sesión'}
        </button>
      </>
    )
  }

  // Las terminales, mientras importan: en marcha o sin haber dejado el paso listo (para leer qué pasó).
  const showInstall = install !== null && (installing || !hasClaude)
  const showLogin = hasClaude && login !== null && (loggingIn || auth?.loggedIn !== true)
  const manual = install !== null && !installing && !hasClaude
  const version = appInfo?.claudeVersion

  return (
    <StepRow
      number={number}
      title="Claude Code"
      tag="required"
      done={done}
      line={<OneLine>{line}</OneLine>}
      action={action}
      tip={
        <>
          Cada agente es Claude Code (<code>claude</code>) de este equipo, con tu cuenta. El inicio de sesión lo hace
          Claude Code en una terminal: Orquesta nunca ve tus credenciales.
          {appInfo && !hasClaude && (
            <>
              {' '}
              Para instalarlo a mano: <code>{installCommand(appInfo.platform)}</code>
            </>
          )}
          {version && <span className="mt-1 block text-dim">Versión: {version}</span>}
        </>
      }
    >
      {(showInstall || showLogin || manual) && (
        <>
          {showInstall && install && <SetupTerminal info={install} />}
          {manual && (
            <div className="text-[11px] text-dim">
              O a mano, con el comando oficial, y luego «Buscar de nuevo»:
              <code className="mt-1 block rounded-md border border-line bg-panel px-2 py-1 font-mono text-muted select-text">
                {installCommand(appInfo?.platform)}
              </code>
            </div>
          )}
          {showLogin && login && <SetupTerminal info={login} />}
        </>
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
          Con GitHub CLI (<code>gh</code>) de este equipo. Si no está, «Conectar GitHub» la instala y después abre el
          inicio de sesión: copias un código y lo escribes en github.com. Orquesta nunca ve ni guarda tus credenciales.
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
      tip="Un space es una carpeta con varios repos: Orquesta la recorre y lista los repositorios git que hay dentro. Luego puedes añadir más en la columna izquierda."
    />
  )
}
