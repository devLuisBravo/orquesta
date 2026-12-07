import { memo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { agentsOfProject, selectedLayout, useStore } from '@renderer/state/store'
import { baseName } from '@renderer/lib/format'
import { spaceOfProject } from '@renderer/lib/paths'
import { useNow } from '@renderer/lib/clock'
import { conversationGone } from '@renderer/lib/history'
import type { RightTab } from '@renderer/lib/uiMemory'
import { GearIcon, RobotIcon, ServerIcon } from '../icons'
import { NewAgentButton } from '../NewAgentButton'
import { AgentCard } from '../AgentCard'
import { ProjectHistory } from '../ProjectHistory'
import { ServerPanel } from '../ServerPanel'
import { SettingsSectionList } from '../settings/SettingsSectionList'
import { RepoAccountPicker } from '../accounts/RepoAccountPicker'
import { NewAgentAccountLine } from '../accounts/NewAgentAccountLine'
import { agentAccount, accountChipTitle } from '@renderer/lib/account'

const TABS: { id: RightTab; label: string; Icon: typeof GearIcon }[] = [
  { id: 'agents', label: 'Agentes', Icon: RobotIcon },
  { id: 'server', label: 'Servidor', Icon: ServerIcon },
  { id: 'settings', label: 'Ajustes', Icon: GearIcon }
]

function PickProject(): React.JSX.Element {
  return <p className="p-3 text-dim">Elige un repositorio en la columna izquierda.</p>
}

/** Tarjeta de un agente: se suscribe solo a lo suyo, así un `agentUpdate` de otro agente no la repinta. */
const AgentCardItem = memo(function AgentCardItem({
  agentId,
  multiple
}: {
  agentId: string
  /** Hay más de un agente en el proyecto («abrir al lado»). */
  multiple: boolean
}): React.JSX.Element | null {
  const agent = useStore((s) => s.agents.find((a) => a.record.id === agentId))
  const active = useStore((s) => s.activeAgentId === agentId)
  const shown = useStore((s) => selectedLayout(s).panes.some((p) => p.kind === 'agent' && p.id === agentId))
  const showInFocused = useStore((s) => s.showInFocused)
  const openBeside = useStore((s) => s.openBeside)
  const setAgentColor = useStore((s) => s.setAgentColor)
  const renameAgent = useStore((s) => s.renameAgent)
  const requestDelete = useStore((s) => s.requestDelete)
  const accounts = useStore((s) => s.accounts)
  const now = useNow()
  if (!agent) return null
  // El chip de la cuenta solo aporta con más de una cuenta.
  const account = accounts && accounts.accounts.length > 1 ? agentAccount(accounts, agent.record) : null
  return (
    <AgentCard
      agent={agent}
      active={active}
      shown={shown}
      now={now}
      onActivate={() => showInFocused({ kind: 'agent', id: agentId })}
      onOpenBeside={multiple ? () => openBeside({ kind: 'agent', id: agentId }) : undefined}
      onColorChange={(color) => void setAgentColor(agentId, color)}
      onRename={(title) => void renameAgent(agentId, title)}
      onRequestDelete={() => requestDelete(agentId)}
      onDelete={conversationGone(agent) ? () => requestDelete(agentId) : undefined}
      account={account ? { name: account.name, title: accountChipTitle(account) } : null}
    />
  )
})

export function RightPanel(): React.JSX.Element {
  const tab = useStore((s) => s.rightTab)
  const setTab = useStore((s) => s.setRightTab)
  const selectedProjectPath = useStore((s) => s.selectedProjectPath)
  const projects = useStore((s) => s.projects)
  const windows = useStore((s) => s.isWindows())
  // Solo los ids (en orden de apertura): cada tarjeta se suscribe a su agente.
  const agentIds = useStore(
    useShallow((s) =>
      s.selectedProjectPath ? agentsOfProject(s.agents, s.selectedProjectPath, windows).map((a) => a.record.id) : []
    )
  )
  const spaces = useStore((s) => s.spaces)

  const project = projects.find((p) => p.path === selectedProjectPath)
  const projectName = project?.name ?? (selectedProjectPath ? baseName(selectedProjectPath) : null)
  // Space del proyecto (el que lo tiene como externo o el más interior que lo contiene): «self / orquesta», con el space atenuado.
  const space = selectedProjectPath ? spaceOfProject(spaces, selectedProjectPath, windows) : null

  return (
    <aside className="surface flex w-72 shrink-0 flex-col border-l border-line bg-panel">
      <div className="shrink-0 px-3.5 pt-3.5 pb-2.5">
        <div className="section-label">Repositorio</div>
        <div
          className={`mt-1.5 truncate text-[13px] ${projectName ? 'text-fg' : 'text-dim'}`}
          title={selectedProjectPath ?? undefined}
        >
          {space && projectName && (
            <>
              <span className="text-dim" title={space.path}>
                {space.name}
              </span>
              <span className="text-dim"> / </span>
            </>
          )}
          {projectName ?? 'Ninguno seleccionado'}
        </div>
      </div>

      <div role="tablist" className="flex shrink-0 gap-1 border-b border-line px-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px flex items-center gap-1 rounded-t-md border-b px-2 py-2 ${
              tab === t.id
                ? 'border-accent bg-linear-to-t from-accent/12 to-transparent text-fg'
                : 'border-transparent text-muted hover:text-fg'
            }`}
          >
            <t.Icon className="size-3" />
            {t.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'server' &&
          (selectedProjectPath ? (
            <ServerPanel
              key={selectedProjectPath}
              projectPath={selectedProjectPath}
              projectName={projectName ?? baseName(selectedProjectPath)}
            />
          ) : (
            <PickProject />
          ))}
        {tab === 'settings' &&
          (selectedProjectPath ? (
            <>
              <RepoAccountPicker key={`account:${selectedProjectPath}`} projectPath={selectedProjectPath} />
              <SettingsSectionList key={selectedProjectPath} projectPath={selectedProjectPath} />
            </>
          ) : (
            <PickProject />
          ))}
        {tab === 'agents' &&
          (!selectedProjectPath ? (
            <PickProject />
          ) : (
            <>
              {agentIds.length === 0 ? (
                <p className="p-3 text-dim">Este repositorio no tiene agentes abiertos.</p>
              ) : (
                <ul className="flex flex-col gap-2 p-2.5">
                  {agentIds.map((id) => (
                    <li key={id} data-agent-id={id}>
                      <AgentCardItem agentId={id} multiple={agentIds.length > 1} />
                    </li>
                  ))}
                </ul>
              )}
              <ProjectHistory projectPath={selectedProjectPath} />
            </>
          ))}
      </div>

      <div className="shrink-0 border-t border-line p-3">
        <NewAgentButton projectPath={selectedProjectPath} wide />
        <NewAgentAccountLine projectPath={selectedProjectPath} className="mt-1.5" />
      </div>
    </aside>
  )
}
