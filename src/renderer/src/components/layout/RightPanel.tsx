import { memo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { agentsOfProject, selectedLayout, useStore } from '@renderer/state/store'
import { baseName } from '@renderer/lib/format'
import { spaceOfProject } from '@renderer/lib/paths'
import { useNow } from '@renderer/lib/clock'
import { conversationGone } from '@renderer/lib/history'
import { agentKey, findAgent, isMachineOffline, machineKey, showMachineGroups } from '@renderer/lib/machines'
import type { RightTab } from '@renderer/lib/uiMemory'
import { GearIcon, PanelRightIcon, RobotIcon, ServerIcon } from '../icons'
import { NewAgentButton } from '../NewAgentButton'
import { AgentCard } from '../AgentCard'
import { ProjectHistory } from '../ProjectHistory'
import { ServerPanel } from '../ServerPanel'
import { SettingsSectionList } from '../settings/SettingsSectionList'
import { RepoAccountPicker } from '../accounts/RepoAccountPicker'
import { machineLevels } from '@renderer/lib/settings/levels'
import { NewAgentAccountLine } from '../accounts/NewAgentAccountLine'
import { agentAccount, accountChipTitle } from '@renderer/lib/account'
import { machineStatusText, machineTone } from '@renderer/lib/machineIcons'
import type { MachineInfo } from '@shared/types'
import { MachineIcon } from '../ui/MachineIcon'
import { Tooltip } from '../ui/Tooltip'
import { BackupCloudButton } from '../backup/BackupCloudButton'

const TABS: { id: RightTab; label: string; Icon: typeof GearIcon; tip?: string }[] = [
  { id: 'agents', label: 'Agentes', Icon: RobotIcon },
  { id: 'server', label: 'Servidor', Icon: ServerIcon },
  { id: 'settings', label: 'Ajustes', Icon: GearIcon, tip: 'Ajustes de las IAs del repo' }
]

/** La máquina del repo (si no es este equipo): su icono del color de la conexión y su nombre; el estado, en el tooltip. */
function RepoMachine({ machine, now }: { machine: MachineInfo; now: number }): React.JSX.Element {
  const status = machineStatusText(machine, now)
  return (
    <Tooltip content={status}>
      <span className="flex w-fit max-w-full min-w-0 items-center gap-1.5 text-[11px] text-muted">
        <MachineIcon icon={machine.icon} tone={machineTone(machine)} size={12} label={status} />
        <span className="truncate">{machine.name}</span>
      </span>
    </Tooltip>
  )
}

function PickProject(): React.JSX.Element {
  return <p className="p-3 text-dim">Elige un repositorio en la columna izquierda.</p>
}

/** Tarjeta de un agente: se suscribe solo a lo suyo, así un `agentUpdate` de otro agente no la repinta. */
const AgentCardItem = memo(function AgentCardItem({
  agentId,
  multiple
}: {
  /** Clave del agente (`agentKey`). */
  agentId: string
  /** Hay más de un agente en el proyecto («abrir al lado»). */
  multiple: boolean
}): React.JSX.Element | null {
  const agent = useStore((s) => findAgent(s.agents, agentId))
  const active = useStore((s) => s.activeAgentKey === agentId)
  const local = useStore((s) => agent?.machineId === s.localMachineId)
  const shown = useStore((s) => selectedLayout(s).panes.some((p) => p.kind === 'agent' && p.id === agentId))
  const showInFocused = useStore((s) => s.showInFocused)
  const openBeside = useStore((s) => s.openBeside)
  const setAgentColor = useStore((s) => s.setAgentColor)
  const renameAgent = useStore((s) => s.renameAgent)
  const requestDelete = useStore((s) => s.requestDelete)
  const accounts = useStore((s) => s.accounts)
  const now = useNow()
  if (!agent) return null
  // La cuenta va siempre que se sepa (las cuentas son de esta máquina: los agentes de otra no la llevan).
  const account = local && accounts ? agentAccount(accounts, agent.record) : null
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
      account={account ? { name: account.name, provider: account.provider, title: accountChipTitle(account) } : null}
    />
  )
})

export function RightPanel(): React.JSX.Element {
  const tab = useStore((s) => s.rightTab)
  const setTab = useStore((s) => s.setRightTab)
  const collapsed = useStore((s) => s.rightCollapsed)
  const setCollapsed = useStore((s) => s.setRightCollapsed)
  const selected = useStore((s) => s.selectedProject)
  const selectedProjectPath = selected?.path ?? null
  const projects = useStore((s) => s.projects)
  const windows = useStore((s) => (selected ? s.windowsOf(selected.machineId) : s.isWindows()))
  // Solo las claves (en orden de apertura): cada tarjeta se suscribe a su agente.
  const agentIds = useStore(
    useShallow((s) => (s.selectedProject ? agentsOfProject(s.agents, s.selectedProject, windows).map(agentKey) : []))
  )
  const spaces = useStore((s) => s.spaces)
  const machines = useStore((s) => s.machines)
  const localMachineId = useStore((s) => s.localMachineId)
  const now = useNow()

  const project = projects.find((p) => p.machineId === selected?.machineId && p.path === selectedProjectPath)
  const projectName = project?.name ?? (selectedProjectPath ? baseName(selectedProjectPath) : null)
  // Space del proyecto (el que lo tiene como externo o el más interior que lo contiene): «self / orquesta», con el space atenuado.
  const space = selected
    ? spaceOfProject(
        spaces.filter((s) => s.machineId === selected.machineId),
        selected.path,
        windows
      )
    : null
  // La máquina del repo, solo si no es este equipo (y hay más de una).
  const machine =
    selected && selected.machineId !== localMachineId && showMachineGroups(machines)
      ? (machines.find((m) => m.machineId === selected.machineId) ?? null)
      : null
  const offline = isMachineOffline(machine ?? undefined)
  const local = selected?.machineId === localMachineId
  // Con ajustes por nivel, la cuenta del repo va en su sección «Cuenta» (no encima de la lista).
  const levels = selected ? machineLevels(machines, selected.machineId) : false
  const projectKey = selected ? machineKey(selected.machineId, selected.path) : null

  if (collapsed) {
    // Plegado: una franja con el botón de desplegar y las pestañas (al pulsar una, se despliega en ella).
    return (
      <aside className="surface flex w-10 shrink-0 flex-col items-center gap-1 border-l border-line bg-panel pt-1.5">
        <Tooltip content="Desplegar panel" side="left">
          <button
            type="button"
            aria-label="Desplegar panel derecho"
            onClick={() => setCollapsed(false)}
            className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
          >
            <PanelRightIcon className="size-3.5" />
          </button>
        </Tooltip>
        <div className="my-1 h-px w-5 bg-line" aria-hidden />
        {TABS.map((t) => (
          <Tooltip key={t.id} content={t.label} side="left">
            <button
              type="button"
              aria-label={t.label}
              onClick={() => {
                setTab(t.id)
                setCollapsed(false)
              }}
              className={`flex size-7 items-center justify-center rounded-md hover:bg-hover ${
                tab === t.id ? 'text-fg' : 'text-muted hover:text-fg'
              }`}
            >
              <t.Icon className="size-3.5" />
            </button>
          </Tooltip>
        ))}
      </aside>
    )
  }

  return (
    <aside className="surface flex w-72 shrink-0 flex-col border-l border-line bg-panel">
      {/* «space / repo», como los títulos de la columna izquierda; si no cabe, entero en el tooltip. */}
      <div className="shrink-0 pt-1.5 pr-1.5 pb-1 pl-3.5">
        <div className="flex h-7 min-w-0 items-center gap-1">
          <h2 className="flex min-w-0 flex-1 items-center text-[12px] font-normal">
            {projectName ? (
              <Tooltip
                content={
                  <span className="flex flex-col gap-0.5">
                    <span>{space ? `${space.name} / ${projectName}` : projectName}</span>
                    {selectedProjectPath && <span className="font-mono text-[11px]">{selectedProjectPath}</span>}
                  </span>
                }
                maxWidth={480}
              >
                <span className="flex min-w-0 items-center">
                  {space && (
                    <>
                      <span className="min-w-0 shrink-[3] truncate text-dim">{space.name}</span>
                      <span className="shrink-0 px-1 text-dim">/</span>
                    </>
                  )}
                  <span className="min-w-0 truncate font-medium text-fg">{projectName}</span>
                </span>
              </Tooltip>
            ) : (
              <span className="min-w-0 truncate text-dim">Ningún repositorio seleccionado</span>
            )}
          </h2>
          {selected && !offline && <BackupCloudButton key={projectKey} project={selected} levels={levels} />}
          <Tooltip content="Plegar panel" side="left">
            <button
              type="button"
              aria-label="Plegar panel derecho"
              onClick={() => setCollapsed(true)}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            >
              <PanelRightIcon className="size-3.5" />
            </button>
          </Tooltip>
        </div>
        {machine && (
          <div className="pb-1">
            <RepoMachine machine={machine} now={now} />
          </div>
        )}
      </div>

      <div role="tablist" className="flex shrink-0 gap-1 border-b border-line px-2">
        {TABS.map((t) => (
          <Tooltip key={t.id} content={t.tip}>
            <button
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
          </Tooltip>
        ))}
      </div>

      <div className={`min-h-0 flex-1 ${tab === 'agents' && selected ? 'flex flex-col' : 'overflow-y-auto'}`}>
        {tab === 'server' &&
          (selected ? (
            <ServerPanel
              key={projectKey}
              project={selected}
              projectName={projectName ?? baseName(selected.path)}
              disabled={offline}
            />
          ) : (
            <PickProject />
          ))}
        {tab === 'settings' &&
          (selected ? (
            <>
              {local && !levels && <RepoAccountPicker key={`account:${selected.path}`} projectPath={selected.path} />}
              {offline ? (
                <p className="p-3 text-dim">Sin conexión con esta máquina.</p>
              ) : (
                <SettingsSectionList key={projectKey} project={selected} />
              )}
            </>
          ) : (
            <PickProject />
          ))}
        {tab === 'agents' &&
          (!selected ? (
            <PickProject />
          ) : (
            <>
              {/* Las tarjetas se desplazan; los dormidos (y «Nuevo agente», abajo) quedan siempre a la vista. */}
              <div className={agentIds.length > 0 ? 'min-h-0 flex-1 overflow-y-auto' : 'shrink-0'}>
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
              </div>
              <ProjectHistory key={projectKey} project={selected} disabled={offline} hasLive={agentIds.length > 0} />
            </>
          ))}
      </div>

      <div className="shrink-0 border-t border-line p-3">
        <NewAgentButton project={selected} wide disabled={offline} />
        {(local || !selected) && <NewAgentAccountLine projectPath={selectedProjectPath} className="mt-1.5" />}
      </div>
    </aside>
  )
}
