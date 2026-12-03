import { APP_THEMES, type RateLimitWindow, type UpdateCheckResult } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useUpdateStore } from '@renderer/state/updateStore'
import { useNow } from '@renderer/lib/clock'
import { playSound } from '@renderer/lib/sounds'
import { accountLabel, baseName } from '@renderer/lib/format'
import { limitView } from '@renderer/lib/limits'
import { trayGroups } from '@renderer/lib/tray'
import { doneSummary } from '@renderer/lib/summary'
import { isInstalling } from '@renderer/lib/updateInstall'
import { VOICE_LANGUAGE_OPTIONS, voiceLanguageFromValue, voiceLanguageValue } from '@renderer/lib/voiceLanguage'
import { formatElapsed, needsInputCount, STATE_STYLE, visibleState } from '@renderer/lib/agentState'
import { agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { THEME_LABELS } from '@renderer/lib/theme'
import { isMacPlatform, shortcutList } from '@renderer/lib/shortcuts'
import { BellIcon, FolderIcon, GearIcon, InboxIcon, RobotIcon } from '../icons'
import { StatusDot } from '../StatusDot'
import { Popover } from '../Popover'
import { inputClass } from '../settings/ui'
import { UpdateActions } from '../UpdateBanner'
import logoUrl from '@renderer/assets/logo.png'

const NO_LIMITS_TOOLTIP =
  'Tu plan no informa de los límites (solo Pro, Max y Ultra) o aún no ha llegado la primera respuesta'

/** «5h 32% · 3 h 37 min», siempre a la vista. Atenuado si los datos tienen más de 30 min. */
function LimitMeter({
  label,
  longLabel,
  limit,
  updatedAt,
  now
}: {
  label: string
  longLabel: string
  limit: RateLimitWindow | null
  updatedAt: string | null
  now: number
}): React.JSX.Element {
  const view = limitView(limit, updatedAt, now)
  const percent = view.percent ?? 0
  const danger = percent >= 90
  const staleNote =
    view.stale && view.updatedAgo ? `\nActualizado ${view.updatedAgo}, cuando un agente responda se refresca.` : ''
  const title =
    view.percent !== null && limit
      ? `${longLabel}: ${view.percent} %${view.countdown ? ` · ${view.countdown}` : ''}${staleNote}`
      : NO_LIMITS_TOOLTIP

  return (
    <div className={`flex items-center gap-2 ${view.stale ? 'opacity-50' : ''}`} title={title}>
      <span className="text-dim">{label}</span>
      <span className="h-1 w-12 overflow-hidden rounded-full bg-line">
        {view.percent !== null && (
          <span className={`block h-full rounded-full ${danger ? 'bg-danger' : 'bg-muted'}`} style={{ width: `${percent}%` }} />
        )}
      </span>
      {view.percent === null ? (
        <span className="text-muted">—</span>
      ) : (
        <span className="whitespace-nowrap text-muted tabular-nums">
          {view.percent}%
          {view.countdown && (
            <>
              {' '}
              <span className="text-dim">·</span> {view.countdown}
            </>
          )}
        </span>
      )}
    </div>
  )
}

/** Bandeja: todos los agentes vivos, agrupados por space y del más urgente al menos. */
function TrayPanel({ now, onPick }: { now: number; onPick(): void }): React.JSX.Element {
  const agents = useStore((s) => s.agents)
  const spaces = useStore((s) => s.spaces)
  const activeSpaceId = useStore((s) => s.activeSpaceId)
  const windows = useStore((s) => s.isWindows())
  const activateAgent = useStore((s) => s.activateAgent)
  const groups = trayGroups(agents, spaces, windows, activeSpaceId)

  if (groups.length === 0) {
    return <p className="p-3 text-dim">No hay agentes abiertos.</p>
  }
  return (
    <div className="flex max-h-[60vh] flex-col overflow-y-auto pb-1">
      {groups.map((group, index) => (
        <section key={group.space?.id ?? 'none'} className={index > 0 ? 'border-t border-line' : ''}>
          <h3
            className="section-label flex items-center gap-1.5 px-3 pt-2.5 pb-1"
            title={group.space?.path ?? 'Proyectos fuera de cualquier space'}
          >
            <FolderIcon className="size-3 shrink-0" />
            <span className="min-w-0 truncate">{group.space?.name ?? 'Sin space'}</span>
            {group.state && <StatusDot state={group.state} />}
          </h3>
          <ul className="flex flex-col">
            {group.agents.map((agent) => {
              const state = visibleState(agent.runtime)
              const elapsed = formatElapsed(agent.runtime.activitySince, now)
              const summary = doneSummary(agent.runtime)
              return (
                <li key={agent.record.id}>
                  <button
                    type="button"
                    onClick={() => {
                      activateAgent(agent.record.id)
                      onPick()
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover"
                    title={agent.record.projectPath}
                  >
                    <span
                      className="h-6 w-1 shrink-0 rounded-full"
                      style={{ backgroundColor: agentColorVar(agentColor(agent.record)) }}
                      aria-hidden
                    />
                    <StatusDot state={state} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-fg">{agent.record.title}</span>
                      <span className="truncate text-[11px] text-dim">{baseName(agent.record.projectPath)}</span>
                      {summary && <span className="line-clamp-2 text-[11px] text-muted">{summary}</span>}
                    </span>
                    <span className={`shrink-0 text-[11px] ${STATE_STYLE[state].text}`}>
                      {STATE_STYLE[state].label}
                      {elapsed ? ` · ${elapsed}` : ''}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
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
      <div role="radiogroup" aria-label="Tema" className="grid grid-cols-2 gap-1">
        {APP_THEMES.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={theme === option}
            onClick={() => updateSettings({ theme: option })}
            className={`rounded border px-2 py-1 ${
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
  const install = useUpdateStore((s) => s.install)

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
          disabled={checking || isInstalling(install)}
          onClick={() => void check()}
          className="shrink-0 rounded border border-line px-3 py-1.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-50"
        >
          Buscar ahora
        </button>
        {status && <span className={`text-[11px] ${tone}`}>{status}</span>}
      </div>
      {result?.update && !checking && (
        <div className="flex flex-wrap items-center gap-1.5">
          <UpdateActions primaryClass={panelPrimary} secondaryClass={panelSecondary} />
        </div>
      )}
      {install.phase === 'error' && install.error && (
        <span className="text-[11px] text-danger select-text">No se pudo actualizar: {install.error}</span>
      )}
    </div>
  )
}

const panelPrimary =
  'rounded border border-accent bg-accent px-3 py-1.5 font-medium text-bg hover:bg-accent/85 disabled:cursor-default disabled:opacity-80 tabular-nums'
const panelSecondary =
  'rounded border border-line px-2.5 py-1.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-50'

function VoiceLanguagePicker(): React.JSX.Element {
  const voiceLanguage = useStore((s) => s.settings.voiceLanguage)
  const updateSettings = useStore((s) => s.updateSettings)
  const value = voiceLanguageValue(voiceLanguage)
  const known = VOICE_LANGUAGE_OPTIONS.some((o) => o.value === value)
  return (
    <label className="flex flex-col gap-1.5 border-t border-line pt-3">
      <span className="section-label">Idioma del dictado</span>
      <select
        className={inputClass}
        value={value}
        onChange={(e) => updateSettings({ voiceLanguage: voiceLanguageFromValue(e.target.value) })}
      >
        {VOICE_LANGUAGE_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        {!known && <option value={value}>{value}</option>}
      </select>
      <span className="text-[11px] text-dim">También es el idioma en que te responden los agentes de Orquesta.</span>
    </label>
  )
}

function AppSettingsPanel({ onClose }: { onClose(): void }): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const authStatus = useStore((s) => s.authStatus)
  const loginTask = useStore((s) => s.setupTasks.login)
  const runSetup = useStore((s) => s.runSetup)
  const showProc = useStore((s) => s.showProc)
  const hasSpaces = useStore((s) => s.spaces.length > 0)
  const setAgentDefaultsOpen = useStore((s) => s.setAgentDefaultsOpen)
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
      <div className="flex flex-col gap-1.5 border-t border-line pt-3">
        <span className="section-label">Agentes nuevos</span>
        <button
          type="button"
          className="flex items-center justify-center gap-1.5 rounded border border-line px-3 py-1.5 text-muted hover:bg-hover hover:text-fg"
          onClick={() => {
            onClose()
            setAgentDefaultsOpen(true)
          }}
        >
          <RobotIcon className="size-3.5" />
          Modelo, permisos y orquestador…
        </button>
      </div>
      <VoiceLanguagePicker />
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
  const needYou = useStore((s) => needsInputCount(s.agents.map((a) => a.runtime)))
  const now = useNow()
  const updatedAt = limits?.updatedAt ?? null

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
        <LimitMeter
          label="5h"
          longLabel="Límite de 5 horas"
          limit={limits?.fiveHour ?? null}
          updatedAt={updatedAt}
          now={now}
        />
        <LimitMeter
          label="7d"
          longLabel="Límite de 7 días"
          limit={limits?.sevenDay ?? null}
          updatedAt={updatedAt}
          now={now}
        />
      </div>

      <div className="flex items-center gap-1 text-muted">
        <Popover
          label="Bandeja"
          triggerTitle={
            needYou > 0
              ? `${needYou} agente${needYou === 1 ? ' te necesita' : 's te necesitan'}`
              : 'Agentes de todos los proyectos'
          }
          panelClassName="w-96 p-0"
          trigger={
            <>
              <InboxIcon />
              <span>Bandeja</span>
              {needYou > 0 && (
                <span className="min-w-4 rounded-full bg-status-needs-input px-1 text-center text-[10px] leading-4 font-semibold text-bg tabular-nums">
                  {needYou}
                </span>
              )}
            </>
          }
        >
          {(close) => <TrayPanel now={now} onPick={close} />}
        </Popover>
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
          {(close) => <AppSettingsPanel onClose={close} />}
        </Popover>
      </div>
    </header>
  )
}
