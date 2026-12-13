import { useId, useRef } from 'react'
import { useStore } from '@renderer/state/store'
import {
  APP_SETTINGS_LABELS,
  appSettingsAlert,
  appSettingsSections,
  type AppSettingsSection
} from '@renderer/lib/appSettings'
import { machineLevels } from '@renderer/lib/settings/levels'
import { CloseIcon, KeyboardIcon, MonitorIcon, RobotSmallIcon, SlidersIcon, SpeakerIcon, UserIcon } from '../icons'
import { useDialogFocus } from '../dialogs/useDialogFocus'
import { iconButton, navItemClass } from '../settings/ui'
import { HelpTip, Tooltip } from '../ui/Tooltip'
import { sessionCountText } from '@renderer/lib/account'
import { AccountsSection } from './AccountsSection'
import { AgentDefaultsSection } from './AgentDefaultsSection'
import { GeneralSection } from './GeneralSection'
import { MachinesSection } from './MachinesSection'
import { ShortcutsSection } from './ShortcutsSection'
import { SoundThemeSection } from './SoundThemeSection'
import { useAgentDefaultsDraft, type AgentDefaultsDraft } from './useAgentDefaultsDraft'

/** El icono de cada sección en el menú, para distinguirlas de un vistazo. */
const SECTION_ICONS: Record<AppSettingsSection, (props: { className?: string }) => React.JSX.Element> = {
  general: SlidersIcon,
  machines: MonitorIcon,
  agents: RobotSmallIcon,
  accounts: UserIcon,
  sound: SpeakerIcon,
  shortcuts: KeyboardIcon
}

/**
 * Ajustes de la app (engranaje de la cabecera): modal grande (hasta 1180 × 800, sin pasar del 92 % del ancho ni del
 * 90 % del alto de la ventana) con el menú de secciones a la izquierda.
 */
export function AppSettingsModal(): React.JSX.Element | null {
  const open = useStore((s) => s.appSettingsOpen)
  if (!open) return null
  return <AppSettingsModalContent />
}

function AppSettingsModalContent(): React.JSX.Element {
  // Con ajustes por nivel en esta máquina, «Nuevos agentes» va en los ajustes de la máquina (⚙ en la columna izquierda).
  const levels = useStore((s) => machineLevels(s.machines, s.localMachineId))
  const sections = appSettingsSections(levels)
  const picked = useStore((s) => s.appSettingsSection)
  const section = sections.includes(picked) ? picked : 'general'
  const openAppSettings = useStore((s) => s.openAppSettings)
  const closeAppSettings = useStore((s) => s.closeAppSettings)
  const askConfirm = useStore((s) => s.askConfirm)
  const draft = useAgentDefaultsDraft()
  const dialogRef = useRef<HTMLDivElement>(null)
  const onKeyDown = useDialogFocus(dialogRef, () => void requestClose())
  const titleId = useId()

  /** Con cambios sin guardar en «Nuevos agentes», pregunta antes de cerrar. */
  async function requestClose(): Promise<void> {
    if (draft.dirty) {
      const discard = await askConfirm({
        title: 'Cambios sin guardar',
        message: 'Los cambios de «Nuevos agentes» no se han guardado. ¿Descartarlos y cerrar los ajustes?',
        confirmLabel: 'Descartar y cerrar',
        danger: true
      })
      if (!discard) {
        dialogRef.current?.focus({ preventScroll: true })
        return
      }
    }
    closeAppSettings()
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6 pt-[var(--modal-inset-top)] backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) void requestClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="floating flex h-full max-h-[min(800px,90vh)] w-full max-w-[min(1180px,92vw)] flex-col overflow-hidden rounded-lg border border-line bg-panel outline-none"
      >
        <div className="accent-hairline flex h-11 shrink-0 items-center gap-2 border-b border-line pr-2.5 pl-4">
          <h1 id={titleId} className="text-[13px] font-medium tracking-wide whitespace-nowrap text-fg">
            Ajustes de la app
          </h1>
          <HelpTip label="Dónde se guardan">Se guardan en este equipo.</HelpTip>
          <Tooltip content="Cerrar (Esc)">
            <button
              type="button"
              className={`ml-auto ${iconButton}`}
              aria-label="Cerrar ajustes"
              onClick={() => void requestClose()}
            >
              <CloseIcon />
            </button>
          </Tooltip>
        </div>

        <div className="flex min-h-0 flex-1">
          <SectionNav sections={sections} section={section} draft={draft} onSelect={(id) => openAppSettings(id)} />
          <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg">
            <SectionBody section={section} draft={draft} />
          </main>
        </div>
      </div>
    </div>
  )
}

function SectionNav({
  sections,
  section,
  draft,
  onSelect
}: {
  sections: AppSettingsSection[]
  section: AppSettingsSection
  draft: AgentDefaultsDraft
  onSelect(section: AppSettingsSection): void
}): React.JSX.Element {
  const accounts = useStore((s) => sessionCountText(s.accounts))
  const accountsWarn = useStore((s) => s.accounts !== null && !s.accounts.accounts.some((a) => a.auth?.loggedIn === true))
  const summary = { agentsDirty: draft.dirty, accounts, accountsWarn }

  return (
    <nav
      aria-label="Secciones de los ajustes de la app"
      className="w-52 shrink-0 overflow-y-auto border-r border-line bg-panel/40 px-2 py-3"
    >
      <ul className="flex flex-col gap-1">
        {sections.map((id) => {
          const active = id === section
          // Lo pendiente (cambios sin guardar, ninguna cuenta con sesión): un punto con el texto en su tooltip.
          const alert = appSettingsAlert(id, summary)
          const Icon = SECTION_ICONS[id]
          return (
            <li key={id}>
              <Tooltip content={alert} side="right">
                <button
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onSelect(id)}
                  className={`${navItemClass(active)} items-center gap-2`}
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate">{APP_SETTINGS_LABELS[id]}</span>
                  {alert && (
                    <>
                      <span aria-hidden="true" className="ml-auto size-1.5 shrink-0 rounded-full bg-warn" />
                      <span className="sr-only">({alert})</span>
                    </>
                  )}
                </button>
              </Tooltip>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

function SectionBody({ section, draft }: { section: AppSettingsSection; draft: AgentDefaultsDraft }): React.JSX.Element {
  switch (section) {
    case 'general':
      return <GeneralSection />
    case 'machines':
      return <MachinesSection />
    case 'agents':
      return <AgentDefaultsSection draft={draft} />
    case 'accounts':
      return <AccountsSection />
    case 'sound':
      return <SoundThemeSection />
    case 'shortcuts':
      return <ShortcutsSection />
  }
}
