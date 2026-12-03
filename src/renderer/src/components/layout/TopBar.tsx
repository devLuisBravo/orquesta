import { useStore } from '@renderer/state/store'
import { BellIcon, GearIcon } from '../icons'

function LimitMeter({ label }: { label: string }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2" title="Uso del límite: llega en la Fase 2">
      <span className="text-dim">{label}</span>
      <span className="h-1.5 w-16 rounded-full bg-raised" />
      <span className="w-8 text-muted">—</span>
    </div>
  )
}

export function TopBar(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)

  return (
    <header className="flex h-9 shrink-0 items-center gap-6 border-b border-line bg-panel px-4">
      <div className="flex items-baseline gap-2">
        <span className="font-semibold tracking-wide text-fg">Orquesta</span>
        {appInfo?.claudeVersion && (
          <span className="text-[10px] text-dim">claude {appInfo.claudeVersion.split(' ')[0]}</span>
        )}
      </div>

      <div className="flex flex-1 items-center justify-center gap-6">
        <LimitMeter label="5h" />
        <LimitMeter label="7d" />
      </div>

      <div className="flex items-center gap-1 text-muted">
        <button
          type="button"
          disabled
          className="flex items-center gap-1.5 rounded px-2 py-1 opacity-60"
          title="Sonido: llega en la Fase 2"
        >
          <BellIcon />
          <span>on</span>
        </button>
        <button
          type="button"
          disabled
          className="flex items-center gap-1.5 rounded px-2 py-1 opacity-60"
          title="Ajustes de la app: llegan más adelante"
        >
          <GearIcon />
          <span>app</span>
        </button>
      </div>
    </header>
  )
}
