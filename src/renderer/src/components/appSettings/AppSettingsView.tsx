import { useEffect, useRef } from 'react'
import { useStore } from '@renderer/state/store'
import { useSettingsStore } from '@renderer/state/settingsStore'
import {
  APP_SETTINGS_LABELS,
  appSettingsAlert,
  appSettingsSections,
  type AppSettingsSection
} from '@renderer/lib/appSettings'
import { machineLevels } from '@renderer/lib/settings/levels'
import { sessionCountText } from '@renderer/lib/account'
import { FolderIcon, KeyboardIcon, MonitorIcon, RobotSmallIcon, SlidersIcon, SpeakerIcon, UserIcon } from '../icons'
import { ArrowLeftIcon } from '../settings/icons'
import { navItemClass } from '../settings/ui'
import { IconButton } from '../ui/Button'
import { AccountsSection } from './AccountsSection'
import { AgentDefaultsSection } from './AgentDefaultsSection'
import { GeneralSection } from './GeneralSection'
import { MachinesSection } from './MachinesSection'
import { ShortcutsSection } from './ShortcutsSection'
import { SoundThemeSection } from './SoundThemeSection'
import { useAgentDefaultsDraft, type AgentDefaultsDraft } from './useAgentDefaultsDraft'
import { AssistSection } from './AssistSection'
import { AssistIcon } from '../focus/FocusIcons'

function AssistNavIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <span className={`inline-flex ${className ?? ''}`}>
      <AssistIcon />
    </span>
  )
}

/** El icono de cada sección en el índice, para distinguirlas de un vistazo. */
const SECTION_ICONS: Record<AppSettingsSection, (props: { className?: string }) => React.JSX.Element> = {
  general: SlidersIcon,
  machines: MonitorIcon,
  agents: RobotSmallIcon,
  accounts: UserIcon,
  sound: SpeakerIcon,
  assist: AssistNavIcon,
  shortcuts: KeyboardIcon
}

/**
 * Ajustes de la app (engranaje de la cabecera): una vista a pantalla completa encima de las demás (que siguen montadas
 * debajo, inertes), con su índice a la izquierda. Se vuelve con Esc, con «Volver», con el engranaje o con las vistas
 * de la barra; con cambios sin guardar, antes se pregunta (`requestCloseAppSettings`).
 */
export function AppSettingsView(): React.JSX.Element {
  // Con ajustes por nivel en esta máquina, «Nuevos agentes» va en los ajustes de la máquina.
  const levels = useStore((s) => machineLevels(s.machines, s.localMachineId))
  const sections = appSettingsSections(levels)
  const picked = useStore((s) => s.appSettingsSection)
  const section = sections.includes(picked) ? picked : 'general'
  const openAppSettings = useStore((s) => s.openAppSettings)
  const requestClose = useStore((s) => s.requestCloseAppSettings)
  const setDirty = useStore((s) => s.setAppSettingsDirty)
  const draft = useAgentDefaultsDraft()
  const rootRef = useRef<HTMLElement>(null)

  useEffect(() => setDirty(draft.dirty), [draft.dirty, setDirty])

  // Foco: a la vista al abrirla; al cerrarla, de vuelta a donde estaba (el engranaje) si se ha perdido.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    rootRef.current?.focus({ preventScroll: true })
    return () => {
      const lost = document.activeElement === null || document.activeElement === document.body
      if (lost && previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  // Esc vuelve, salvo que lo use antes otra cosa (un diálogo, un menú, un tooltip, un campo que cancela su edición).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('[aria-modal="true"], [role="listbox"]')) return
      e.preventDefault()
      void useStore.getState().requestCloseAppSettings()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <section
      ref={rootRef}
      aria-label="Ajustes de la app"
      tabIndex={-1}
      data-ui-portal
      className="absolute inset-0 z-40 flex min-h-0 bg-page text-[13px] leading-[18px] text-fg outline-none"
    >
      <aside className="flex w-[252px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-hairline bg-panel px-3 pt-3 pb-4">
        <div className="flex items-center gap-1.5">
          <IconButton label="Cerrar ajustes" tip="Volver (Esc)" onClick={() => void requestClose()}>
            <ArrowLeftIcon className="size-4" />
          </IconButton>
          <h1 className="font-display text-[18px] leading-6 font-semibold tracking-[-0.01em]">Ajustes</h1>
        </div>
        <SectionNav sections={sections} section={section} draft={draft} onSelect={(id) => openAppSettings(id)} />
        <ProjectLinks />
        <p className="mt-auto px-3 text-[12px] leading-4 text-dim">Se guardan en este equipo.</p>
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <SectionBody section={section} draft={draft} />
      </main>
    </section>
  )
}

/** Título de un grupo del índice. */
function GroupLabel({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <p className="px-3 pb-1.5 text-[12px] leading-4 font-semibold text-dim">
      {children}
    </p>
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
    <nav aria-label="Secciones de los ajustes de la app">
      <GroupLabel>App</GroupLabel>
      <ul className="flex flex-col gap-0.5">
        {sections.map((id) => {
          const active = id === section
          // Lo pendiente (cambios sin guardar, ninguna cuenta con sesión), en una línea bajo el nombre.
          const alert = appSettingsAlert(id, summary)
          const Icon = SECTION_ICONS[id]
          return (
            <li key={id}>
              <button
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => onSelect(id)}
                className={`${navItemClass(active)} items-start gap-2.5`}
              >
                <Icon className={`mt-px size-4 shrink-0 ${active ? 'text-fg' : 'text-dim'}`} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{APP_SETTINGS_LABELS[id]}</span>
                  {alert && <span className="truncate text-[12px] leading-4 font-normal text-needs">{alert}</span>}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

/**
 * Los ajustes de los proyectos (instrucciones, skills, MCP…), por nivel: desde aquí, los de este equipo. Se abren en
 * Terminales, donde también están los del space y del repo. Solo con un anfitrión con ajustes por nivel.
 */
function ProjectLinks(): React.JSX.Element | null {
  const levels = useStore((s) => machineLevels(s.machines, s.localMachineId))
  if (!levels) return null

  function open(): void {
    const store = useStore.getState()
    void store.requestCloseAppSettings().then((closed) => {
      if (!closed) return
      store.setCenterMode('terminals')
      useSettingsStore.getState().open({
        machineId: store.localMachineId,
        level: { kind: 'machine' },
        levels: true,
        context: useStore.getState().selectedProject
      })
    })
  }

  return (
    <div>
      <GroupLabel>Proyectos</GroupLabel>
      <button type="button" onClick={open} className={`${navItemClass(false)} items-start gap-2.5`}>
        <FolderIcon className="mt-px size-4 shrink-0 text-dim" />
        <span className="flex min-w-0 flex-col">
          <span className="truncate">Ajustes de este equipo</span>
          <span className="truncate text-[12px] leading-4 text-dim">Instrucciones, skills, MCP…</span>
        </span>
      </button>
    </div>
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
    case 'assist':
      return <AssistSection />
    case 'shortcuts':
      return <ShortcutsSection />
  }
}
