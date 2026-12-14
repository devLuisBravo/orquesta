import { useStore } from '@renderer/state/store'
import { useWelcomeVisible } from '@renderer/state/welcomeStore'
import { needsYouCount } from '@renderer/lib/agentsView'
import { forAttention } from '@renderer/lib/machines'
import { isMacPlatform, VIEW_ORDER, viewKeys } from '@renderer/lib/shortcuts'
import type { CenterMode } from '@renderer/lib/uiMemory'
import { GearIcon } from '../icons'
import logoUrl from '@renderer/assets/logo.png'
import { Tooltip } from '../ui/Tooltip'

const MODES: { mode: CenterMode; label: string }[] = [
  { mode: 'focus', label: 'Foco' },
  { mode: 'agents', label: 'Agentes' },
  { mode: 'terminals', label: 'Terminales' },
  { mode: 'docs', label: 'Docs' }
]

/**
 * Interruptor del centro «Foco | Agentes | Terminales | Docs» (radios con ←/→, como un grupo de radios; Ctrl+1/2/3/4). En
 * «Foco», el número de agentes que te necesitan (piden algo o se pararon por un error); los listos no dejan marca.
 */
function CenterSwitch(): React.JSX.Element {
  // Con los ajustes de la app abiertos, ninguna vista está marcada: pulsar cualquiera vuelve a ella.
  const settingsOpen = useStore((s) => s.appSettingsOpen)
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
      className="flex items-center gap-0.5 rounded-full bg-fg/[0.06] p-[3px]"
    >
      {MODES.map(({ mode, label }) => {
        const checked = !settingsOpen && centerMode === mode
        const tabbable = settingsOpen ? mode === VIEW_ORDER[0] : checked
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
              tabIndex={tabbable ? 0 : -1}
              data-center-mode={mode}
              onClick={() => setCenterMode(mode)}
              className={`flex h-[26px] items-center gap-1.5 rounded-full px-3.5 text-[12px] ${
                checked ? 'bg-fg/[0.13] font-semibold text-fg' : 'text-muted hover:bg-fg/[0.06] hover:text-fg'
              }`}
            >
              {label}
              {count > 0 && (
                <span className="min-w-[18px] shrink-0 rounded-full bg-status-needs-input px-1.5 text-center text-[12px] leading-4 font-semibold text-bg tabular-nums">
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
  const requestCloseAppSettings = useStore((s) => s.requestCloseAppSettings)
  // En la bienvenida no hay nada que alternar.
  const welcome = useWelcomeVisible()

  return (
    <header className="titlebar grid h-9 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-line bg-panel pl-4">
      <div className="flex items-center gap-2">
        <img src={logoUrl} alt="" className="size-5 rounded" draggable={false} />
        <span className="font-semibold tracking-wide text-fg">Orquesta</span>
      </div>

      {/* Control segmentado, centrado en la barra. */}
      {welcome ? <span /> : <CenterSwitch />}

      <Tooltip content={settingsOpen ? 'Cerrar ajustes (Esc)' : 'Ajustes de la app'}>
        <button
          type="button"
          aria-label="Ajustes de la app"
          aria-pressed={settingsOpen}
          onClick={() => (settingsOpen ? void requestCloseAppSettings() : openAppSettings())}
          className={`flex size-7 items-center justify-center justify-self-end rounded-pill ${
            settingsOpen ? 'bg-fg/[0.13] text-fg' : 'text-muted hover:bg-fg/[0.06] hover:text-fg'
          }`}
        >
          <GearIcon />
        </button>
      </Tooltip>
    </header>
  )
}
