import { useUpdateStore } from '@renderer/state/updateStore'
import { canInstallUpdate, installLabel, isInstalling } from '@renderer/lib/updateInstall'
import { CloseIcon } from './icons'
import { HelpTip, Tooltip } from './ui/Tooltip'

const bannerButton = 'rounded border border-accent/40 px-2 py-0.5 hover:bg-accent/15 disabled:opacity-60'
const bannerPrimary =
  'rounded border border-accent bg-accent px-2.5 py-0.5 font-medium text-bg hover:bg-accent/85 disabled:cursor-default disabled:opacity-80 tabular-nums'

/**
 * Botones de una versión nueva. Con `canInstall`: «Actualizar ahora» (con su progreso), «Novedades» y
 * «Descargar ZIP» como secundario. Sin él, como antes: «Descargar» y «Novedades».
 */
export function UpdateActions({
  primaryClass = bannerPrimary,
  secondaryClass = bannerButton
}: {
  primaryClass?: string
  secondaryClass?: string
}): React.JSX.Element | null {
  const result = useUpdateStore((s) => s.result)
  const install = useUpdateStore((s) => s.install)
  const startInstall = useUpdateStore((s) => s.startInstall)
  const open = useUpdateStore((s) => s.open)
  if (!result?.update) return null

  if (!canInstallUpdate(result)) {
    return (
      <>
        <button type="button" className={secondaryClass} onClick={() => void open('download')}>
          Descargar
        </button>
        <button type="button" className={secondaryClass} onClick={() => void open('page')}>
          Novedades
        </button>
      </>
    )
  }

  const busy = isInstalling(install)
  return (
    <>
      <button
        type="button"
        className={primaryClass}
        disabled={busy}
        aria-live="polite"
        onClick={() => void startInstall()}
      >
        {installLabel(install)}
      </button>
      <button type="button" className={secondaryClass} onClick={() => void open('page')}>
        Novedades
      </button>
      <Tooltip content="Descargar el ZIP y actualizar a mano">
        <span className="inline-flex">
          <button type="button" className={secondaryClass} disabled={busy} onClick={() => void open('download')}>
            Descargar ZIP
          </button>
        </span>
      </Tooltip>
    </>
  )
}

/** Hay una versión nueva en GitHub Releases. La × la oculta para esa versión. */
export function UpdateBanner(): React.JSX.Element | null {
  const result = useUpdateStore((s) => s.result)
  const dismissedVersion = useUpdateStore((s) => s.dismissedVersion)
  const dismiss = useUpdateStore((s) => s.dismiss)
  const install = useUpdateStore((s) => s.install)

  const update = result?.update
  if (!result || !update || update.version === dismissedVersion) return null
  const canInstall = canInstallUpdate(result)

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-accent/30 bg-accent/10 px-4 py-2 text-accent">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">
            Hay una versión nueva de Orquesta: {update.version} (tienes {result.current})
          </span>
          <HelpTip label="Más información: actualizar Orquesta">
            {canInstall
              ? 'Se descarga, se instala y Orquesta vuelve a abrirse sola. No se pierde nada de lo guardado.'
              : 'Cierra Orquesta y descomprime el ZIP nuevo encima de la carpeta actual. No se pierde nada de lo guardado.'}
          </HelpTip>
        </span>
        {install.phase === 'error' && install.error && (
          <span className="text-[11px] text-danger select-text">No se pudo actualizar: {install.error}</span>
        )}
      </div>
      <span className="flex shrink-0 items-center gap-3">
        <UpdateActions />
        <Tooltip content="No volver a avisar de esta versión" side="left">
          <span className="inline-flex">
            <button
              type="button"
              onClick={() => dismiss(update.version)}
              disabled={isInstalling(install)}
              className="rounded p-0.5 hover:bg-accent/20 disabled:opacity-40"
              aria-label="Cerrar aviso"
            >
              <CloseIcon className="size-3" />
            </button>
          </span>
        </Tooltip>
      </span>
    </div>
  )
}
