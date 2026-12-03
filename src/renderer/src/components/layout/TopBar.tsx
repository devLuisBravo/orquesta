import { APP_THEMES, type RateLimitWindow, type UpdateCheckResult } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useUpdateStore } from '@renderer/state/updateStore'
import { useNow } from '@renderer/lib/clock'
import { playSound } from '@renderer/lib/sounds'
import { accountLabel } from '@renderer/lib/format'
import { limitView } from '@renderer/lib/limits'
import { isInstalling } from '@renderer/lib/updateInstall'
import { VOICE_LANGUAGE_OPTIONS, voiceLanguageFromValue, voiceLanguageValue } from '@renderer/lib/voiceLanguage'
import { THEME_LABELS } from '@renderer/lib/theme'
import { isMacPlatform, shortcutList } from '@renderer/lib/shortcuts'
import { ChevronIcon, GearIcon } from '../icons'
import { Popover } from '../Popover'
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

// --- Ajustes de la app: filas compactas (etiqueta a la izquierda, control a la derecha). ---

const quietButton = 'shrink-0 rounded px-1.5 py-0.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-50'
const compactSelect =
  'max-w-40 min-w-0 rounded border border-line bg-bg px-1.5 py-0.5 text-fg focus:border-accent/60 focus:outline-none'

function Section({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="section-label">{label}</h3>
      {children}
    </section>
  )
}

function Row({
  label,
  title,
  children
}: {
  label: React.ReactNode
  title?: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-h-6 items-center justify-between gap-3" title={title}>
      <span className="min-w-0 truncate text-muted">{label}</span>
      {children}
    </div>
  )
}

function AccountSection(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const authStatus = useStore((s) => s.authStatus)
  const loginTask = useStore((s) => s.setupTasks.login)
  const runSetup = useStore((s) => s.runSetup)
  const showProc = useStore((s) => s.showProc)
  const hasSpaces = useStore((s) => s.spaces.length > 0)
  const loggingIn = loginTask?.status === 'running'

  if (authStatus?.loggedIn) {
    const label = accountLabel(authStatus)
    return (
      <Section label="Cuenta">
        <span className="truncate text-fg select-text" title={label}>
          {label}
        </span>
      </Section>
    )
  }
  const status =
    authStatus === null ? 'Comprobando…' : authStatus.loggedIn === false ? 'Sin sesión' : 'No se pudo comprobar la sesión'
  return (
    <Section label="Cuenta">
      <Row label={status}>
        {appInfo?.claudePath && authStatus !== null && (
          <button
            type="button"
            className="shrink-0 rounded px-1.5 py-0.5 text-accent hover:bg-hover"
            onClick={() =>
              loggingIn && loginTask ? showProc({ kind: 'setup', id: loginTask.id }) : void runSetup('login', hasSpaces)
            }
          >
            {loggingIn ? 'Ver terminal' : 'Iniciar sesión'}
          </button>
        )}
      </Row>
    </Section>
  )
}

function SoundSection(): React.JSX.Element {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const volumePercent = Math.round(settings.volume * 100)

  return (
    <Section label="Sonido">
      <Row label="Avisar con sonido" title="Al necesitarte, terminar o fallar un agente">
        <input
          type="checkbox"
          aria-label="Avisar con sonido"
          checked={settings.soundEnabled}
          onChange={(e) => updateSettings({ soundEnabled: e.target.checked })}
        />
      </Row>
      <div className={`flex min-h-6 items-center gap-2 ${settings.soundEnabled ? '' : 'opacity-50'}`}>
        <input
          type="range"
          aria-label="Volumen"
          className="volume min-w-0 flex-1"
          min={0}
          max={100}
          step={5}
          value={volumePercent}
          disabled={!settings.soundEnabled}
          onChange={(e) => updateSettings({ volume: Number(e.target.value) / 100 })}
        />
        <span className="w-8 text-right text-[11px] text-dim tabular-nums">{volumePercent}%</span>
        <button
          type="button"
          className={quietButton}
          disabled={!settings.soundEnabled}
          onClick={() => playSound('attention', settings.volume)}
        >
          Probar
        </button>
      </div>
    </Section>
  )
}

function AgentsSection({ onClose }: { onClose(): void }): React.JSX.Element {
  const setAgentDefaultsOpen = useStore((s) => s.setAgentDefaultsOpen)
  const voiceLanguage = useStore((s) => s.settings.voiceLanguage)
  const updateSettings = useStore((s) => s.updateSettings)
  const value = voiceLanguageValue(voiceLanguage)
  const known = VOICE_LANGUAGE_OPTIONS.some((o) => o.value === value)

  return (
    <Section label="Agentes">
      <Row label="Agentes nuevos">
        <button
          type="button"
          className={quietButton}
          title="Modelo, permisos y orquestador de los agentes nuevos"
          onClick={() => {
            onClose()
            setAgentDefaultsOpen(true)
          }}
        >
          Modelo, permisos… ›
        </button>
      </Row>
      <Row label="Idioma del dictado" title="También es el idioma en que te responden los agentes de Orquesta">
        <select
          aria-label="Idioma del dictado"
          className={compactSelect}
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
      </Row>
    </Section>
  )
}

function ThemeSection(): React.JSX.Element {
  const theme = useStore((s) => s.settings.theme)
  const updateSettings = useStore((s) => s.updateSettings)
  return (
    <Section label="Tema">
      <div
        role="radiogroup"
        aria-label="Tema"
        title="Los colores de Claude dentro de la terminal se cambian en cada agente con /theme"
        className="flex rounded border border-line p-0.5"
      >
        {APP_THEMES.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={theme === option}
            onClick={() => updateSettings({ theme: option })}
            className={`flex-1 rounded-sm px-1 py-0.5 text-[11px] ${
              theme === option ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-hover hover:text-fg'
            }`}
          >
            {THEME_LABELS[option]}
          </button>
        ))}
      </div>
    </Section>
  )
}

function updateStatusText(result: UpdateCheckResult | null): string | null {
  if (!result) return null
  if (!result.source) return 'Esta copia no tiene configurado de dónde descargar versiones.'
  if (result.error) return result.error
  if (result.update) return `Hay una nueva: ${result.update.version}`
  return 'Tienes la última versión'
}

const panelPrimary =
  'rounded border border-accent bg-accent px-2.5 py-1 font-medium text-bg hover:bg-accent/85 disabled:cursor-default disabled:opacity-80 tabular-nums'
const panelSecondary = 'rounded px-2 py-1 text-muted hover:bg-hover hover:text-fg disabled:opacity-50'

function UpdatesSection(): React.JSX.Element {
  const checkUpdates = useStore((s) => s.settings.checkUpdates)
  const updateSettings = useStore((s) => s.updateSettings)
  const result = useUpdateStore((s) => s.result)
  const checking = useUpdateStore((s) => s.checking)
  const check = useUpdateStore((s) => s.check)
  const install = useUpdateStore((s) => s.install)
  const status = checking ? 'Buscando…' : updateStatusText(result)
  const tone = result?.error && !checking ? 'text-warn' : result?.update && !checking ? 'text-accent' : 'text-dim'

  return (
    <Section label="Actualizaciones">
      <Row label="Buscar al arrancar">
        <input
          type="checkbox"
          aria-label="Buscar actualizaciones al arrancar"
          checked={checkUpdates}
          onChange={(e) => updateSettings({ checkUpdates: e.target.checked })}
        />
      </Row>
      <div className="flex min-h-6 items-center justify-between gap-3">
        <span className={`min-w-0 text-[11px] break-words ${tone}`}>{status ?? ''}</span>
        <button
          type="button"
          className={quietButton}
          disabled={checking || isInstalling(install)}
          onClick={() => void check()}
        >
          Buscar ahora
        </button>
      </div>
      {result?.update && !checking && (
        <div className="flex flex-wrap items-center gap-1.5">
          <UpdateActions primaryClass={panelPrimary} secondaryClass={panelSecondary} />
        </div>
      )}
      {install.phase === 'error' && install.error && (
        <span className="text-[11px] text-danger select-text">No se pudo actualizar: {install.error}</span>
      )}
    </Section>
  )
}

function ShortcutHelp(): React.JSX.Element {
  const platform = useStore((s) => s.appInfo?.platform)
  const mac = platform ? platform === 'darwin' : isMacPlatform()
  return (
    <details className="group">
      <summary className="section-label flex cursor-pointer list-none items-center gap-1 hover:text-muted [&::-webkit-details-marker]:hidden">
        <ChevronIcon className="size-2.5 transition-transform group-open:rotate-90" />
        Atajos
      </summary>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
        {shortcutList(mac).map((s) => (
          <div key={s.keys} className="contents">
            <dt className="text-fg tabular-nums whitespace-nowrap">{s.keys}</dt>
            <dd className="text-muted">{s.label}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

function AppSettingsPanel({ onClose }: { onClose(): void }): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  return (
    <div className="flex max-h-[80vh] flex-col gap-4 overflow-y-auto p-3">
      <AccountSection />
      <SoundSection />
      <AgentsSection onClose={onClose} />
      <ThemeSection />
      <UpdatesSection />
      <ShortcutHelp />
      <p className="text-[11px] text-dim select-text">
        Orquesta {appInfo?.appVersion ?? ''} · Claude Code {appInfo?.claudeVersion?.split(' ')[0] ?? 'no encontrado'}
      </p>
    </div>
  )
}

export function TopBar(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const limits = useStore((s) => s.limits)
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
          label="Ajustes"
          triggerTitle="Ajustes"
          triggerAriaLabel="Ajustes"
          panelClassName="w-72 p-0"
          trigger={<GearIcon />}
        >
          {(close) => <AppSettingsPanel onClose={close} />}
        </Popover>
      </div>
    </header>
  )
}
