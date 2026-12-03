import { APP_THEMES, type RateLimitWindow, type UpdateCheckResult } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useUpdateStore } from '@renderer/state/updateStore'
import { useNow } from '@renderer/lib/clock'
import { playSound } from '@renderer/lib/sounds'
import { accountLabel } from '@renderer/lib/format'
import { formatCountdown } from '@renderer/lib/countdown'
import { THEME_LABELS } from '@renderer/lib/theme'
import { isMacPlatform, shortcutList } from '@renderer/lib/shortcuts'
import { BellIcon, GearIcon } from '../icons'
import { Popover } from '../Popover'
import logoUrl from '@renderer/assets/logo.png'

const NO_LIMITS_TOOLTIP =
  'Tu plan no informa de los límites (solo Pro, Max y Ultra) o aún no ha llegado la primera respuesta'

/** Una ventana cuyo `resetsAt` ya pasó no cuenta. */
function activeWindow(limit: RateLimitWindow | null, now: number): RateLimitWindow | null {
  if (!limit || limit.resetsAt * 1000 <= now) return null
  return limit
}

function resetText(resetsAt: number, now: number): string {
  const date = new Date(resetsAt * 1000)
  const time = date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === new Date(now).toDateString()) return `hoy a las ${time}`
  const day = date.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })
  return `el ${day} a las ${time}`
}

function LimitMeter({
  label,
  longLabel,
  limit,
  now,
  showCountdown = false
}: {
  label: string
  longLabel: string
  limit: RateLimitWindow | null
  now: number
  /** Muestra a la vista cuánto falta para el reinicio (la ventana de 5 h). */
  showCountdown?: boolean
}): React.JSX.Element {
  const active = activeWindow(limit, now)
  const percent = active ? Math.min(100, Math.max(0, active.usedPercentage)) : 0
  const barColor = percent >= 90 ? 'bg-danger' : percent >= 75 ? 'bg-warn' : 'bg-accent'
  const countdown = active ? formatCountdown(active.resetsAt, now) : null
  const title = active
    ? `${longLabel}: ${Math.round(percent)} % usado. Se reinicia ${resetText(active.resetsAt, now)}${countdown ? ` (en ${countdown})` : ''}.`
    : NO_LIMITS_TOOLTIP

  return (
    <div className="flex items-center gap-2" title={title}>
      <span className="text-dim">{label}</span>
      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-raised">
        {active && <span className={`block h-full rounded-full ${barColor}`} style={{ width: `${percent}%` }} />}
      </span>
      <span className="w-8 text-muted">{active ? `${Math.round(percent)}%` : '—'}</span>
      {showCountdown && countdown && (
        <span className="text-[11px] text-dim">
          reinicio en <span className="text-muted tabular-nums">{countdown}</span>
        </span>
      )}
    </div>
  )
}

function SoundPanel(): React.JSX.Element {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const volumePercent = Math.round(settings.volume * 100)

  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={settings.soundEnabled}
          onChange={(e) => updateSettings({ soundEnabled: e.target.checked })}
        />
        <span>Sonido al necesitarte, terminar o fallar</span>
      </label>
      <label className={`flex flex-col gap-1 ${settings.soundEnabled ? '' : 'opacity-50'}`}>
        <span className="flex justify-between text-muted">
          <span>Volumen</span>
          <span>{volumePercent}%</span>
        </span>
        <input
          type="range"
          className="volume w-full"
          min={0}
          max={100}
          step={5}
          value={volumePercent}
          disabled={!settings.soundEnabled}
          onChange={(e) => updateSettings({ volume: Number(e.target.value) / 100 })}
        />
      </label>
      <button
        type="button"
        onClick={() => playSound('attention', settings.volume)}
        className="rounded border border-line px-3 py-1.5 text-muted hover:bg-hover hover:text-fg"
      >
        Probar sonido
      </button>
    </div>
  )
}

function ThemePicker(): React.JSX.Element {
  const theme = useStore((s) => s.settings.theme)
  const updateSettings = useStore((s) => s.updateSettings)
  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-3">
      <span className="section-label">Tema</span>
      <div role="radiogroup" aria-label="Tema" className="flex gap-1">
        {APP_THEMES.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={theme === option}
            onClick={() => updateSettings({ theme: option })}
            className={`flex-1 rounded border px-2 py-1 ${
              theme === option ? 'border-accent/50 bg-accent/15 text-accent' : 'border-line text-muted hover:bg-hover hover:text-fg'
            }`}
          >
            {THEME_LABELS[option]}
          </button>
        ))}
      </div>
      <span className="text-[11px] text-dim">
        Los colores del propio Claude dentro de la terminal se cambian en cada agente con <code>/theme</code>.
      </span>
    </div>
  )
}

function ShortcutHelp(): React.JSX.Element {
  const platform = useStore((s) => s.appInfo?.platform)
  const mac = platform ? platform === 'darwin' : isMacPlatform()
  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-3">
      <span className="section-label">Atajos</span>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
        {shortcutList(mac).map((s) => (
          <div key={s.keys} className="contents">
            <dt className="text-fg tabular-nums whitespace-nowrap">{s.keys}</dt>
            <dd className="text-muted">{s.label}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function updateStatusText(result: UpdateCheckResult | null): string | null {
  if (!result) return null
  if (!result.source) return 'Esta copia no tiene configurado de dónde descargar versiones.'
  if (result.error) return result.error
  if (result.update) return `Hay una nueva: ${result.update.version}`
  return 'Tienes la última versión'
}

function UpdatesSection({ version }: { version: string }): React.JSX.Element {
  const checkUpdates = useStore((s) => s.settings.checkUpdates)
  const updateSettings = useStore((s) => s.updateSettings)
  const result = useUpdateStore((s) => s.result)
  const checking = useUpdateStore((s) => s.checking)
  const check = useUpdateStore((s) => s.check)
  const status = checking ? 'Buscando…' : updateStatusText(result)
  const tone = result?.error && !checking ? 'text-warn' : result?.update && !checking ? 'text-accent' : 'text-muted'

  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-3">
      <span className="section-label">Versión {version}</span>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={checkUpdates} onChange={(e) => updateSettings({ checkUpdates: e.target.checked })} />
        <span>Buscar actualizaciones al arrancar</span>
      </label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={checking}
          onClick={() => void check()}
          className="shrink-0 rounded border border-line px-3 py-1.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-50"
        >
          Buscar ahora
        </button>
        {status && <span className={`text-[11px] ${tone}`}>{status}</span>}
      </div>
    </div>
  )
}

function AppSettingsPanel(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const authStatus = useStore((s) => s.authStatus)
  const loginTask = useStore((s) => s.setupTasks.login)
  const runSetup = useStore((s) => s.runSetup)
  const showProc = useStore((s) => s.showProc)
  const hasSpaces = useStore((s) => s.spaces.length > 0)
  const loggingIn = loginTask?.status === 'running'

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1 text-[11px] text-dim">
        <span>Orquesta {appInfo?.appVersion ?? ''}</span>
        <span>Claude Code {appInfo?.claudeVersion ?? 'no encontrado'}</span>
      </div>
      <div className="flex flex-col gap-1.5 border-t border-line pt-3">
        <span className="section-label">Cuenta</span>
        {authStatus?.loggedIn ? (
          <span className="break-all text-muted select-text">{accountLabel(authStatus)}</span>
        ) : (
          <>
            <span className="text-muted">
              {authStatus === null
                ? 'Comprobando…'
                : authStatus.loggedIn === false
                  ? 'Sin sesión'
                  : 'No se pudo comprobar la sesión'}
            </span>
            {appInfo?.claudePath && authStatus !== null && (
              <button
                type="button"
                className="rounded border border-line px-3 py-1.5 text-muted hover:bg-hover hover:text-fg"
                onClick={() =>
                  loggingIn && loginTask
                    ? showProc({ kind: 'setup', id: loginTask.id })
                    : void runSetup('login', hasSpaces)
                }
              >
                {loggingIn ? 'Ver terminal de inicio de sesión' : 'Iniciar sesión'}
              </button>
            )}
          </>
        )}
      </div>
      <UpdatesSection version={appInfo?.appVersion ?? ''} />
      <ThemePicker />
      <ShortcutHelp />
    </div>
  )
}

export function TopBar(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const limits = useStore((s) => s.limits)
  const soundEnabled = useStore((s) => s.settings.soundEnabled)
  const now = useNow()

  return (
    <header className="flex h-9 shrink-0 items-center gap-6 border-b border-line bg-panel px-4">
      <div className="flex items-center gap-2">
        <img src={logoUrl} alt="" className="size-5 rounded" draggable={false} />
        <span className="font-semibold tracking-wide text-fg">Orquesta</span>
        {appInfo?.claudeVersion && (
          <span className="text-[10px] text-dim">claude {appInfo.claudeVersion.split(' ')[0]}</span>
        )}
      </div>

      <div className="flex flex-1 items-center justify-center gap-6">
        <LimitMeter label="5h" longLabel="Límite de 5 horas" limit={limits?.fiveHour ?? null} now={now} showCountdown />
        <LimitMeter label="7d" longLabel="Límite de 7 días" limit={limits?.sevenDay ?? null} now={now} />
      </div>

      <div className="flex items-center gap-1 text-muted">
        <Popover
          label="Sonido"
          triggerTitle={soundEnabled ? 'Sonido activado' : 'Sonido silenciado'}
          trigger={
            <>
              <BellIcon />
              <span>{soundEnabled ? 'on' : 'off'}</span>
            </>
          }
        >
          <SoundPanel />
        </Popover>
        <Popover
          label="Ajustes de la app"
          triggerTitle="Ajustes de la app"
          trigger={
            <>
              <GearIcon />
              <span>app</span>
            </>
          }
        >
          <AppSettingsPanel />
        </Popover>
      </div>
    </header>
  )
}
