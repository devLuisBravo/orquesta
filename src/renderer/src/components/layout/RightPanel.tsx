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
import { IconButton } from '../ui/Button'
import { MachineIcon } from '../ui/MachineIcon'
import { Tooltip } from '../ui/Tooltip'
import { Where } from '../ui/Where'
import './terminals.css'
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
      <span className="mt-0.5 flex w-fit max-w-full min-w-0 items-center gap-1.5 text-[12px] text-muted">
        <MachineIcon icon={machine.icon} tone={machineTone(machine)} size={12} label={status} />
        <span className="truncate">{machine.name}</span>
      </span>
    </Tooltip>
  )
}

function PickProject(): React.JSX.Element {
  return <p className="in-note">Elige un repo en la columna izquierda.</p>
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
      <aside className="in in--folded">
        <IconButton label="Desplegar panel derecho" tip="Desplegar panel" onClick={() => setCollapsed(false)}>
          <PanelRightIcon className="size-4" />
        </IconButton>
        <div className="my-1 h-px w-5 bg-hairline" aria-hidden />
        {TABS.map((t) => (
          <IconButton
            key={t.id}
            label={t.label}
            className={tab === t.id ? 'is-current' : ''}
            onClick={() => {
              setTab(t.id)
              setCollapsed(false)
            }}
          >
            <t.Icon className="size-4" />
          </IconButton>
        ))}
      </aside>
    )
  }

  return (
    <aside className="in">
      {/* Dónde: (máquina ›) space › repo; si no cabe, entero en el tooltip con su ruta. */}
      <div className="in-head">
        <div className="min-w-0 flex-1">
          {projectName ? (
            <Tooltip
              content={
                <span className="flex flex-col gap-0.5">
                  <span>{space ? `${space.name} / ${projectName}` : projectName}</span>
                  {selectedProjectPath && <span className="font-mono text-[12px]">{selectedProjectPath}</span>}
                </span>
              }
              maxWidth={480}
            >
              <h2 className="in-title">
                <Where
                  address={{ machine: null, machineIcon: null, space: space?.name ?? null, repo: projectName }}
                  nowrap
                />
              </h2>
            </Tooltip>
          ) : (
            <h2 className="in-title text-dim">Ningún repositorio seleccionado</h2>
          )}
          {machine && <RepoMachine machine={machine} now={now} />}
        </div>
        {selected && !offline && <BackupCloudButton key={projectKey} project={selected} levels={levels} />}
        <IconButton label="Plegar panel derecho" tip="Plegar panel" onClick={() => setCollapsed(true)}>
          <PanelRightIcon className="size-4" />
        </IconButton>
      </div>

      <div role="tablist" aria-label="Inspector del repo" className="in-tabs">
        {TABS.map((t) => {
          const button = (
            <button
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className="in-tab"
            >
              <t.Icon className="size-3.5" />
              {t.label}
            </button>
          )
          return t.tip ? (
            <Tooltip key={t.id} content={t.tip}>
              {button}
            </Tooltip>
          ) : (
            <span key={t.id} className="flex flex-1">
              {button}
            </span>
          )
        })}
      </div>

      <div className={`in-body ${tab === 'agents' && selected ? 'flex flex-col' : 'overflow-y-auto'}`}>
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
                <p className="in-note">Sin conexión con esta máquina.</p>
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
                  <p className="in-note">Este repositorio no tiene agentes abiertos.</p>
                ) : (
                  <ul className="flex flex-col gap-2 p-3">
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

      <div className="in-foot">
        <NewAgentButton project={selected} wide disabled={offline} />
        {(local || !selected) && <NewAgentAccountLine projectPath={selectedProjectPath} className="mt-2" />}
      </div>
    </aside>
  )
}
