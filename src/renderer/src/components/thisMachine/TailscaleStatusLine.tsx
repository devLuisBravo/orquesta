import { getApi } from '@renderer/lib/api'
import { TAILSCALE_DOWNLOAD_URL, tailscaleLine } from '@renderer/lib/thisMachine'
import { CheckIcon } from '../icons'
import { Button } from '../ui/Button'
import { HelpTip } from '../ui/Tooltip'
import type { TailscaleState } from './useTailscale'

/**
 * Estado de Tailscale en una línea: círculo verde con check si está en marcha; si no, qué le falta y, al lado,
 * «Descargar Tailscale ↗», «Iniciar sesión» o «Comprobar de nuevo». `tip`: un «?» con qué es Tailscale.
 */
export function TailscaleStatusLine({
  tailscale,
  tip
}: {
  tailscale: TailscaleState
  tip?: React.ReactNode
}): React.JSX.Element {
  const line = tailscaleLine(tailscale.result)
  const note = tailscale.loginNote

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        {line.tone === 'ok' ? (
          <span
            aria-hidden="true"
            className="flex size-4 shrink-0 items-center justify-center rounded-pill bg-done-soft text-done"
          >
            <CheckIcon className="size-3" />
          </span>
        ) : (
          <span
            aria-hidden="true"
            className={`inline-block size-2 shrink-0 rounded-pill ${line.tone === 'warn' ? 'bg-needs' : 'bg-dim'}`}
          />
        )}
        <span
          role="status"
          className={`min-w-0 break-words select-text ${line.tone === 'warn' ? 'text-needs' : line.tone === 'ok' ? 'text-fg' : 'text-dim'}`}
        >
          {line.text}
        </span>
        {tip && <HelpTip label="Más información: Tailscale">{tip}</HelpTip>}
        {line.action === 'download' && (
          <Button variant="link" onClick={() => void getApi().shell.openExternal(TAILSCALE_DOWNLOAD_URL)}>
            Descargar Tailscale ↗
          </Button>
        )}
        {line.action === 'login' && (
          <Button size="sm" disabled={tailscale.loggingIn} onClick={() => void tailscale.login()}>
            {tailscale.loggingIn ? 'Iniciando…' : 'Iniciar sesión'}
          </Button>
        )}
        {line.action === 'retry' && (
          <Button size="sm" onClick={() => void tailscale.refresh()}>
            Comprobar de nuevo
          </Button>
        )}
      </div>
      {note && (
        <span
          role={note.tone === 'error' ? 'alert' : undefined}
          className={`text-[12px] select-text ${note.tone === 'error' ? 'text-error' : 'text-dim'}`}
        >
          {note.text}
        </span>
      )}
    </div>
  )
}
