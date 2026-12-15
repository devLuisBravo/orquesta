import { useEffect } from 'react'
import {
  connectBadge,
  connectFocusRequests,
  connectMachines,
  connectUiMemory,
  connectVoice,
  useStore
} from '@renderer/state/store'
import { connectCenterMode, connectShortcuts, connectTheme } from '@renderer/state/connect'
import { connectUpdates } from '@renderer/state/updateStore'
import { connectMachineStatus } from '@renderer/state/machineStore'
import { connectMachineSnapshots } from '@renderer/state/remoteMachines'
import { connectHealth } from '@renderer/state/healthStore'
import { connectAvailability } from '@renderer/state/availabilityStore'
import { connectFocusReport } from '@renderer/state/focusConnect'
import { connectAssist } from '@renderer/state/assistStore'
import { useWelcomeVisible } from '@renderer/state/welcomeStore'
import { errorMessage } from '@renderer/lib/api'
import { machineKey } from '@renderer/lib/machines'
import { HostOfflineBanner } from '@renderer/components/HostOfflineBanner'
import { TopBar } from '@renderer/components/layout/TopBar'
import { LeftSidebar } from '@renderer/components/layout/LeftSidebar'
import { CenterView } from '@renderer/components/layout/CenterView'
import { RightPanel } from '@renderer/components/layout/RightPanel'
import { NewAgentDialog } from '@renderer/components/dialogs/NewAgentDialog'
import { ConfirmDialog } from '@renderer/components/dialogs/ConfirmDialog'
import { ProviderBanners } from '@renderer/components/ProviderBanners'
import { WelcomeScreen } from '@renderer/components/WelcomeScreen'
import { LastSessionBanner } from '@renderer/components/LastSessionBanner'
import { UpdateBanner } from '@renderer/components/UpdateBanner'
import { DeleteAgentDialog } from '@renderer/components/dialogs/DeleteAgentDialog'
import { RemoteFolderDialog } from '@renderer/components/dialogs/RemoteFolderDialog'
import { AppSettingsView } from '@renderer/components/appSettings/AppSettingsView'
import { RestartAgentsDialog } from '@renderer/components/settings/RestartAgentsDialog'
import { AutostartOfferBanner } from '@renderer/components/thisMachine/AutostartOfferBanner'

export default function App(): React.JSX.Element {
  const newAgentFor = useStore((s) => s.newAgentFor)
  const initialized = useStore((s) => s.initialized)
  const welcome = useWelcomeVisible()
  // Foco es global: sin la columna del «dónde» ni el panel derecho.
  // Docs también: lleva su propia columna de niveles.
  const focus = useStore((s) => s.centerMode === 'focus' || s.centerMode === 'docs')
  const settings = useStore((s) => s.appSettingsOpen)

  useEffect(() => {
    const disconnects: (() => void)[] = []
    try {
      // Primero las suscripciones, luego la carga inicial: así no se pierde ninguna actualización.
      for (const connect of [
        connectMachines,
        connectFocusRequests,
        connectBadge,
        connectUiMemory,
        connectTheme,
        connectShortcuts,
        connectCenterMode,
        connectUpdates,
        connectVoice,
        connectMachineStatus,
        connectMachineSnapshots,
        connectHealth,
        connectAvailability,
        connectFocusReport,
        connectAssist
      ]) {
        disconnects.push(connect())
      }
    } catch (err) {
      useStore.getState().setNotice(errorMessage(err))
    }
    void useStore.getState().init()
    return () => {
      for (const disconnect of disconnects) disconnect()
    }
  }, [])

  return (
    <div className="flex h-full flex-col">
      {/* La cabecera, siempre arriba: en Windows es la barra de título (los botones nativos van encima). */}
      <TopBar />
      <HostOfflineBanner />
      {initialized && !welcome && <ProviderBanners />}
      {initialized && !welcome && <LastSessionBanner />}
      {initialized && <UpdateBanner />}
      {initialized && !welcome && <AutostartOfferBanner />}
      <div className="relative flex min-h-0 flex-1">
        {/* La bienvenida va a pantalla completa, sin las columnas. Los ajustes de la app, encima de ellas: siguen
            montadas (las terminales no se rehacen ni cambian de tamaño), pero inertes. */}
        {welcome ? (
          <div inert={settings} className="flex min-h-0 min-w-0 flex-1">
            <WelcomeScreen />
          </div>
        ) : (
          <>
            <div inert={settings} className="flex min-h-0 min-w-0 flex-1">
              {!focus && <LeftSidebar />}
              <CenterView />
              {!focus && <RightPanel />}
            </div>
          </>
        )}
        {settings && <AppSettingsView />}
      </div>
      {newAgentFor && (
        <NewAgentDialog key={machineKey(newAgentFor.machineId, newAgentFor.path)} project={newAgentFor} />
      )}
      <DeleteAgentDialog />
      <RemoteFolderDialog />
      <RestartAgentsDialog />
      <ConfirmDialog />
    </div>
  )
}
