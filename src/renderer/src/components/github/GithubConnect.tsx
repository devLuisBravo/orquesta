// GitHub de una máquina en la interfaz (bienvenida y Ajustes → General): el estado en una línea, su botón y, mientras
// se instala `gh` o se inicia sesión, la terminal de la tarea (allí se contestan las preguntas de `gh`) y el código de
// un solo uso con «Copiar» y «Abrir GitHub». `gh` no abre el navegador por su cuenta: lo abre este equipo con «Abrir
// GitHub». Nunca se muestran ni se piden tokens, y no se ofrece cerrar sesión.
import { useState } from 'react'
import type { SetupTaskInfo } from '@shared/types'
import { GITHUB_CLI_URL } from '@shared/github'
import { errorMessage, getApi } from '@renderer/lib/api'
import { GITHUB_BUTTON_LABEL, showTaskTerminal, taskFailed, type GithubView } from '@renderer/lib/github'
import { machineKey } from '@renderer/lib/machineKey'
import { setupStatusText, setupTaskLabel } from '@renderer/lib/setup'
import { CheckIcon, CopyIcon } from '../icons'
import { buttonClass, smallButton } from '../settings/ui'
import { TerminalView } from '../terminal/TerminalView'
import { Tooltip } from '../ui/Tooltip'
import { useGithub, type GithubController } from './useGithub'

const TONE_TEXT: Record<GithubView['tone'], string> = {
  ok: 'text-fg',
  warn: 'text-warn',
  error: 'text-danger',
  muted: 'text-muted',
  pending: 'text-dim'
}

/**
 * «Conectado como @cuenta» (con su aviso discreto, si lo hay: «sin comprobar», «por variable de entorno») o qué le
 * falta. `icon`: el círculo verde con check cuando hay sesión. `textClass`: el color del texto (por defecto, el de su
 * tono).
 */
export function GithubStatusText({
  view,
  icon = false,
  textClass
}: {
  view: GithubView
  icon?: boolean
  textClass?: string
}): React.JSX.Element {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {icon && view.connected && (
        <span
          aria-hidden="true"
          className="flex size-4 shrink-0 items-center justify-center rounded-full bg-status-done/20 text-status-done"
        >
          <CheckIcon className="size-3" />
        </span>
      )}
      <span role="status" className={`min-w-0 truncate select-text ${textClass ?? TONE_TEXT[view.tone]}`}>
        {view.text}
      </span>
      {view.note && (
        <Tooltip content={view.note.tip} maxWidth={320}>
          <span
            tabIndex={0}
            className="shrink-0 cursor-help text-[11px] text-dim underline decoration-dotted underline-offset-2"
          >
            {view.note.label}
          </span>
        </Tooltip>
      )}
    </span>
  )
}

/** El botón del estado («Conectar GitHub», «Volver a iniciar sesión», «Reintentar»); en marcha, deshabilitado. */
export function GithubActionButton({
  github,
  className = smallButton
}: {
  github: GithubController
  className?: string
}): React.JSX.Element | null {
  const { view } = github
  if (view.busy) {
    return (
      <button type="button" className={className} disabled>
        {view.busy}
      </button>
    )
  }
  if (!view.button) return null
  return (
    <button type="button" className={className} onClick={github.act}>
      {GITHUB_BUTTON_LABEL[view.button]}
    </button>
  )
}

/** Terminal de una tarea de GitHub (de cualquier máquina), con qué es y cómo va. */
function TaskTerminal({
  machineId,
  task,
  heightClass
}: {
  machineId: string
  task: SetupTaskInfo
  heightClass: string
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-dim">
        {setupTaskLabel(task)} · {setupStatusText(task)}
      </span>
      <div className={`edge-lit ${heightClass} overflow-hidden rounded-md border border-line bg-bg`}>
        <TerminalView
          kind="proc"
          id={machineKey(machineId, task.id)}
          visible
          alive={task.status === 'running'}
          inline
        />
      </div>
    </div>
  )
}

/** El código de un solo uso, grande, con «Copiar» y «Abrir GitHub». */
function DeviceCode({ github }: { github: GithubController }): React.JSX.Element | null {
  const [copied, setCopied] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const device = github.device
  if (!device) return null

  async function copy(code: string): Promise<void> {
    try {
      await getApi().clipboard.writeText(code)
      setCopied(code)
    } catch {
      setCopied(null)
    }
  }

  async function open(): Promise<void> {
    setError(null)
    try {
      await github.openGithub()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-line bg-raised/50 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-muted">Código</span>
        <output
          aria-label="Código de GitHub"
          className="font-mono text-[20px] tracking-[.12em] text-fg tabular-nums select-text"
        >
          {device.code}
        </output>
        <button
          type="button"
          className={`${smallButton} flex items-center gap-1.5`}
          onClick={() => void copy(device.code)}
        >
          <CopyIcon className="size-3" />
          {copied === device.code ? 'Copiado' : 'Copiar'}
        </button>
        <button type="button" className={buttonClass.primary} onClick={() => void open()}>
          Abrir GitHub ↗
        </button>
      </div>
      <span className="text-[11px] text-dim">Escribe el código en la página de GitHub y autoriza el acceso.</span>
      {error && (
        <span role="alert" className="text-[11px] text-danger select-text">
          {error}
        </span>
      )}
    </div>
  )
}

/**
 * Lo que hay debajo del estado mientras importa: el código (con el inicio de sesión en marcha), las terminales de las
 * tareas (en marcha o si terminaron mal) y, si no se pudo instalar `gh` desde aquí, el enlace a la descarga oficial.
 * Nada si no hay nada que enseñar.
 */
export function GithubTaskPanel({
  github,
  heightClass = 'h-48'
}: {
  github: GithubController
  heightClass?: string
}): React.JSX.Element | null {
  const { machineId, install, login, device, runError, status } = github
  const installFailed = runError?.task === 'install-gh' || (taskFailed(install) && status?.installed !== true)
  const loginError = runError?.task === 'gh-login' ? runError.message : null
  const waitingCode = login?.status === 'running' && !device
  const showInstall = showTaskTerminal(install)
  const showLogin = showTaskTerminal(login)
  if (!device && !waitingCode && !showInstall && !showLogin && !installFailed && !loginError) return null

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <DeviceCode github={github} />
      {waitingCode && (
        <span className="text-[11px] text-dim">
          Contesta en la terminal lo que pregunte GitHub CLI; después saldrá aquí el código.
        </span>
      )}
      {showInstall && install && <TaskTerminal machineId={machineId} task={install} heightClass={heightClass} />}
      {showLogin && login && <TaskTerminal machineId={machineId} task={login} heightClass={heightClass} />}
      {installFailed && (
        <span role="alert" className="flex flex-wrap items-center gap-x-2 text-[11px] text-warn">
          No se pudo instalar GitHub CLI desde Orquesta.
          <button
            type="button"
            className="text-accent hover:underline"
            onClick={() => void getApi().shell.openExternal(GITHUB_CLI_URL)}
          >
            Descargar GitHub CLI ↗
          </button>
        </span>
      )}
      {loginError && (
        <span role="alert" className="text-[11px] text-danger select-text">
          {loginError}
        </span>
      )}
    </div>
  )
}

/**
 * GitHub de una máquina en versión compacta (Ajustes → General): estado y botón en una fila (con `label` delante,
 * p. ej. la máquina) y, debajo y a todo el ancho, lo de la tarea en marcha. `online` false: una remota sin conexión (no
 * se le pregunta).
 */
export function GithubConnect({
  machineId,
  online = true,
  label
}: {
  machineId: string
  online?: boolean
  label?: React.ReactNode
}): React.JSX.Element {
  const github = useGithub(machineId, online)
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <div className="flex min-h-[26px] min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
        {label}
        <GithubStatusText view={github.view} icon />
        <GithubActionButton github={github} />
      </div>
      <GithubTaskPanel github={github} heightClass="h-40" />
    </div>
  )
}
