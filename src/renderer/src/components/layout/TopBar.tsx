import { useStore } from '@renderer/state/store'
import { GearIcon } from '../icons'
import logoUrl from '@renderer/assets/logo.png'

/** Cabecera: logo, nombre y versión de claude a la izquierda; a la derecha, solo el engranaje (ajustes de la app). */
export function TopBar(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const settingsOpen = useStore((s) => s.appSettingsOpen)
  const openAppSettings = useStore((s) => s.openAppSettings)

  return (
    <header className="flex h-9 shrink-0 items-center gap-6 border-b border-line bg-panel px-4">
      <div className="flex items-center gap-2">
        <img src={logoUrl} alt="" className="size-5 rounded" draggable={false} />
        <span className="font-semibold tracking-wide text-fg">Orquesta</span>
        {appInfo?.claudeVersion && (
          <span className="text-[10px] text-dim">claude {appInfo.claudeVersion.split(' ')[0]}</span>
        )}
      </div>

      <button
        type="button"
        aria-label="Ajustes de la app"
        aria-haspopup="dialog"
        aria-expanded={settingsOpen}
        title="Ajustes de la app"
        onClick={() => openAppSettings()}
        className={`ml-auto flex items-center rounded-md px-2 py-1 text-muted hover:bg-hover hover:text-fg ${
          settingsOpen ? 'edge-lit bg-hover text-fg' : ''
        }`}
      >
        <GearIcon />
      </button>
    </header>
  )
}
