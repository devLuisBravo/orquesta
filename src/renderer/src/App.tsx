import { useEffect } from 'react'
import { connectAgentUpdates, useStore } from '@renderer/state/store'
import { errorMessage } from '@renderer/lib/api'
import { TopBar } from '@renderer/components/layout/TopBar'
import { LeftSidebar } from '@renderer/components/layout/LeftSidebar'
import { CenterTabs } from '@renderer/components/layout/CenterTabs'
import { RightPanel } from '@renderer/components/layout/RightPanel'
import { NewAgentDialog } from '@renderer/components/dialogs/NewAgentDialog'
import { ConfirmDialog } from '@renderer/components/dialogs/ConfirmDialog'

function ClaudeMissingBanner(): React.JSX.Element | null {
  const appInfo = useStore((s) => s.appInfo)
  if (!appInfo || appInfo.claudePath) return null
  return (
    <div className="shrink-0 border-b border-warn/30 bg-warn/10 px-4 py-2 text-warn">
      No se encontró el binario <code>claude</code> en el PATH. Instala Claude Code o revisa tu PATH y
      reinicia Orquesta; sin él no se pueden lanzar agentes.
    </div>
  )
}

export default function App(): React.JSX.Element {
  const newAgentFor = useStore((s) => s.newAgentFor)

  useEffect(() => {
    let disconnect: (() => void) | null = null
    try {
      // Primero onUpdate, luego la carga inicial: así no se pierde ninguna actualización.
      disconnect = connectAgentUpdates()
    } catch (err) {
      useStore.getState().setNotice(errorMessage(err))
    }
    void useStore.getState().init()
    return () => disconnect?.()
  }, [])

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <ClaudeMissingBanner />
      <div className="flex min-h-0 flex-1">
        <LeftSidebar />
        <CenterTabs />
        <RightPanel />
      </div>
      {newAgentFor && <NewAgentDialog key={newAgentFor} projectPath={newAgentFor} />}
      <ConfirmDialog />
    </div>
  )
}
