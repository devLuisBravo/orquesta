import { useUpdateStore } from '@renderer/state/updateStore'
import { canInstallUpdate, installLabel, isInstalling } from '@renderer/lib/updateInstall'
import { Banner } from './ui/Banner'
import { buttonClass } from './ui/Button'

const bannerPrimary = `${buttonClass('primary', { size: 'sm' })} tabular-nums`
const bannerButton = buttonClass('secondary', { size: 'sm' })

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
      <button type="button" className={secondaryClass} onClick={() => void open('page')}>
        Novedades
      </button>
      <button type="button" className={secondaryClass} disabled={busy} onClick={() => void open('download')}>
        Descargar ZIP
      </button>
      <button type="button" className={primaryClass} disabled={busy} aria-live="polite" onClick={() => void startInstall()}>
        {installLabel(install)}
      </button>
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
  const failed = install.phase === 'error' && install.error

  return (
    <Banner
      note={
        failed
          ? `No se pudo actualizar: ${install.error}`
          : canInstall
            ? 'Se descarga, se instala y Orquesta se reabre.'
            : 'Descomprime el ZIP nuevo encima de la carpeta actual.'
      }
      noteError={Boolean(failed)}
      actions={<UpdateActions />}
      onDismiss={() => dismiss(update.version)}
      dismissLabel="Cerrar aviso"
      dismissTip="No avisar de esta versión"
      dismissDisabled={isInstalling(install)}
    >
      Hay una versión nueva de Orquesta: <b className="font-semibold">{update.version}</b>{' '}
      <span className="text-muted">(tienes {result.current})</span>
    </Banner>
  )
}
