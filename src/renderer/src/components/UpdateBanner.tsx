import { useUpdateStore } from '@renderer/state/updateStore'
import { CloseIcon } from './icons'

const bannerButton = 'rounded border border-accent/40 px-2 py-0.5 hover:bg-accent/15'

/** Hay una versión nueva en GitHub Releases. La × la oculta para esa versión. */
export function UpdateBanner(): React.JSX.Element | null {
  const result = useUpdateStore((s) => s.result)
  const dismissedVersion = useUpdateStore((s) => s.dismissedVersion)
  const open = useUpdateStore((s) => s.open)
  const dismiss = useUpdateStore((s) => s.dismiss)

  const update = result?.update
  if (!result || !update || update.version === dismissedVersion) return null

  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-accent/30 bg-accent/10 px-4 py-2 text-accent">
      <div className="flex flex-1 flex-col">
        <span>
          Hay una versión nueva de Orquesta: {update.version} (tienes {result.current})
        </span>
        <span className="text-[11px] text-dim">
          Cierra Orquesta y descomprime el ZIP nuevo encima de la carpeta actual. No se pierde nada de lo guardado.
        </span>
      </div>
      <button type="button" className={bannerButton} onClick={() => void open('download')}>
        Descargar
      </button>
      <button type="button" className={bannerButton} onClick={() => void open('page')}>
        Novedades
      </button>
      <button
        type="button"
        onClick={() => dismiss(update.version)}
        className="rounded p-0.5 hover:bg-accent/20"
        aria-label="Cerrar aviso"
        title="No volver a avisar de esta versión"
      >
        <CloseIcon className="size-3" />
      </button>
    </div>
  )
}
