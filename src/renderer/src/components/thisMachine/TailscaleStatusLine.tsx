import { getApi } from '@renderer/lib/api'
import { TAILSCALE_DOWNLOAD_URL, tailscaleLine } from '@renderer/lib/thisMachine'
import { CheckIcon } from '../icons'
import { smallButton } from '../settings/ui'
import { HelpTip } from '../ui/Tooltip'
import type { TailscaleState } from './useTailscale'

/**
 * Estado de Tailscale en una línea: círculo verde con check si está en marcha; si no, qué le falta y, al lado,
 * «Descargar Tailscale ↗», «Iniciar sesión» o «Comprobar de nuevo». `tip`: un «?» con qué es Tailscale.
 */
export function TailscaleStatusLine({
  tailscale,
  variant = 'settings',
  tip
}: {
  tailscale: TailscaleState
  variant?: 'settings' | 'welcome'
  tip?: React.ReactNode
}): React.JSX.Element {
  const line = tailscaleLine(tailscale.result, variant)
  const note = tailscale.loginNote

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        {line.tone === 'ok' ? (
          <span
            aria-hidden="true"
            className="flex size-4 shrink-0 items-center justify-center rounded-full bg-status-done/20 text-status-done"
          >
            <CheckIcon className="size-3" />
          </span>
        ) : (
          <span
            aria-hidden="true"
            className={`inline-block size-2 shrink-0 rounded-full ${line.tone === 'warn' ? 'bg-warn' : 'bg-dim'}`}
          />
        )}
        <span
          role="status"
          className={`min-w-0 break-words select-text ${line.tone === 'warn' ? 'text-warn' : line.tone === 'ok' ? 'text-fg' : 'text-dim'}`}
        >
          {line.text}
        </span>
        {tip && <HelpTip label="Más información: Tailscale">{tip}</HelpTip>}
        {line.action === 'download' && (
          <button
            type="button"
            className="text-accent hover:underline"
            onClick={() => void getApi().shell.openExternal(TAILSCALE_DOWNLOAD_URL)}
          >
            Descargar Tailscale ↗
          </button>
        )}
        {line.action === 'login' && (
          <button
            type="button"
            className={smallButton}
            disabled={tailscale.loggingIn}
            onClick={() => void tailscale.login()}
          >
            {tailscale.loggingIn ? 'Iniciando…' : 'Iniciar sesión'}
          </button>
        )}
        {line.action === 'retry' && (
          <button type="button" className={smallButton} onClick={() => void tailscale.refresh()}>
            Comprobar de nuevo
          </button>
        )}
      </div>
      {note && (
        <span
          role={note.tone === 'error' ? 'alert' : undefined}
          className={`text-[11px] select-text ${note.tone === 'error' ? 'text-danger' : 'text-dim'}`}
        >
          {note.text}
        </span>
      )}
    </div>
  )
}
