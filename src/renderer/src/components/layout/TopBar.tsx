import { useStore } from '@renderer/state/store'
import { useWelcomeVisible } from '@renderer/state/welcomeStore'
import { needsYouCount } from '@renderer/lib/agentsView'
import { forAttention } from '@renderer/lib/machines'
import { isMacPlatform, VIEW_ORDER, viewKeys } from '@renderer/lib/shortcuts'
import type { CenterMode } from '@renderer/lib/uiMemory'
import { CardsIcon, FocusIcon, GearIcon, TerminalIcon } from '../icons'
import logoUrl from '@renderer/assets/logo.png'
import { Tooltip } from '../ui/Tooltip'

const MODES: { mode: CenterMode; label: string; Icon: typeof GearIcon }[] = [
  { mode: 'focus', label: 'Foco', Icon: FocusIcon },
  { mode: 'agents', label: 'Agentes', Icon: CardsIcon },
  { mode: 'terminals', label: 'Terminales', Icon: TerminalIcon }
]

/**
 * Interruptor del centro «Foco | Agentes | Terminales» (radios con ←/→, como un grupo de radios; Ctrl+1/2/3). En
 * «Foco», el número de agentes que te necesitan (piden algo o se pararon por un error); los listos no dejan marca.
 */
function CenterSwitch(): React.JSX.Element {
  const centerMode = useStore((s) => s.centerMode)
  const setCenterMode = useStore((s) => s.setCenterMode)
  // Las máquinas sin conexión no cuentan.
  const needs = useStore((s) => needsYouCount(forAttention(s.agents, s.machines, s.localMachineId)))
  const mac = useStore((s) => (s.appInfo ? s.appInfo.platform === 'darwin' : isMacPlatform()))

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const step = e.key === 'ArrowRight' ? 1 : -1
    const next = VIEW_ORDER[(VIEW_ORDER.indexOf(centerMode) + step + VIEW_ORDER.length) % VIEW_ORDER.length]
    setCenterMode(next)
    e.currentTarget.querySelector<HTMLElement>(`[data-center-mode="${next}"]`)?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-label="Vista del centro"
      onKeyDown={onKeyDown}
      className="flex items-center gap-0.5 rounded border border-line p-px"
    >
      {MODES.map(({ mode, label, Icon }) => {
        const checked = centerMode === mode
        const count = mode === 'focus' && needs > 0 ? needs : 0
        const keys = viewKeys(mode, mac)
        const needsText = `${count} ${count === 1 ? 'agente te necesita' : 'agentes te necesitan'}`
        const tip = count > 0 ? `${label} (${keys})\n${needsText}` : `${label} (${keys})`
        return (
          <Tooltip key={mode} content={tip}>
            <button
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              data-center-mode={mode}
              onClick={() => setCenterMode(mode)}
              className={`flex items-center gap-1.5 rounded-[3px] border px-2 leading-[18px] ${
                checked
                  ? 'border-accent/50 bg-accent/15 text-accent'
                  : 'border-transparent text-muted hover:bg-hover hover:text-fg'
              }`}
            >
              <Icon className="size-3" />
              {label}
              {count > 0 && (
                <span className="shrink-0 rounded-full bg-status-needs-input/15 px-1.5 text-[10px] leading-[14px] text-status-needs-input tabular-nums">
                  {count}
                </span>
              )}
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}

/**
 * Cabecera: logo y nombre a la izquierda (las versiones de cada IA, en Ajustes → General), con el interruptor
 * Foco | Agentes | Terminales; a la derecha, solo el engranaje (ajustes de la app). En Windows es también la barra de título (`.titlebar`): se arrastra
 * desde lo vacío y los botones nativos van encima a la derecha, de su mismo alto (`h-9`, ver `main/titleBar.ts`).
 */
export function TopBar(): React.JSX.Element {
  const settingsOpen = useStore((s) => s.appSettingsOpen)
  const openAppSettings = useStore((s) => s.openAppSettings)
  // En la bienvenida no hay nada que alternar.
  const welcome = useWelcomeVisible()

  return (
    <header className="titlebar flex h-9 shrink-0 items-center gap-6 border-b border-line bg-panel pl-4">
      <div className="flex items-center gap-2">
        <img src={logoUrl} alt="" className="size-5 rounded" draggable={false} />
        <span className="font-semibold tracking-wide text-fg">Orquesta</span>
      </div>

      {!welcome && <CenterSwitch />}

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
