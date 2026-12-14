import { memo } from 'react'
import { useStore } from '@renderer/state/store'
import { useAgentsViewStore } from '@renderer/state/agentsViewStore'
import { useNow } from '@renderer/lib/clock'
import { seenState, waitingDetail } from '@renderer/lib/agentState'
import { hasDraft } from '@renderer/lib/agentsView'
import { rowTime, stateDetail, type AgentsLayout } from '@renderer/lib/agentsList'
import { askKind, focusShape, rowSummary, SHAPE_WORD, shortWhat, stateTone } from '@renderer/lib/focus'
import { accountChipTitle } from '@renderer/lib/account'
import { findAgent, isMachineOffline } from '@renderer/lib/machines'
import { agentProviderOf, providerName } from '@renderer/lib/providers'
import { AccountChip } from '../accounts/AccountChip'
import { VoiceButton } from '../VoiceButton'
import { FocusIcon, PencilIcon, TerminalIcon } from '../icons'
import { AgentGlyph } from '../ui/AgentGlyph'
import { IconButton } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { ProviderLogo } from '../ui/ProviderLogo'
import { Tooltip } from '../ui/Tooltip'
import { Where } from '../ui/Where'
import { StateShape } from '../focus/StateShape'
import { CreatedByChip } from '../CreatedByChip'
import { cardElement, focusCard } from './AgentPopover'
import { openAgentInFocus, openAgentTerminal } from './openTerminal'
import { useAgentAccountChip } from './useAgentAccountChip'
import { useAgentAddress } from './useAgentAddress'

/** Un clic en una acción de la fila no abre el minimodal. */
function onAction(e: React.MouseEvent): boolean {
  const target = e.target instanceof Element ? e.target.closest('button, a, input') : null
  return target !== null && !target.hasAttribute('data-card-main')
}

/** «creado por»: selecciona al creador en el campo y lo pone a la vista (si sigue abierto). */
function goToCard(parentKey: string): void {
  if (!cardElement(document, parentKey)) return
  useAgentsViewStore.getState().select(parentKey)
  cardElement(document, parentKey)?.scrollIntoView({ block: 'nearest' })
  focusCard(document, parentKey)
}

/**
 * Un agente en la vista «Agentes», con el lenguaje de las filas de Foco: su glifo en su color, nombre y dirección
 * (máquina › space › repo · rama) debajo, lo último que dijo (o lo que pide), el estado con forma y palabra y el tiempo
 * dicho según el estado («espera 5 min», «falló hace…», «terminó hace…»). Las acciones siempre a la vista: dictar,
 * abrir su terminal y verlo en Foco. `grid`: tarjeta (pocos agentes); `list`: fila de lista agrupada.
 * Clic: minimodal; doble clic: su terminal. Solo Te necesita, Error y Listo llevan color (contorno y cápsula).
 * Memo y selectores estrechos: solo se repinta si cambia su agente, lo suyo de la vista o el reloj.
 */
export const AgentTile = memo(function AgentTile({
  id,
  tabbable,
  layout,
  multiProvider,
  depth = 0
}: {
  /** Clave del agente (`agentKey`). */
  id: string
  /** La del foco del teclado en el campo (tabindex 0; el resto, -1). */
  tabbable: boolean
  layout: AgentsLayout
  /** Hay agentes de más de una IA: se ve el logo de la suya. */
  multiProvider: boolean
  /** Creado por otro agente del mismo repo: va sangrado bajo su padre (1, 2…). */
  depth?: number
}): React.JSX.Element | null {
  const agent = useStore((s) => findAgent(s.agents, id))
  // De una máquina sin conexión: su última foto, atenuada.
  const offline = useStore((s) => isMachineOffline(s.machines.find((m) => m.machineId === agent?.machineId)))
  const seenSince = useStore((s) => s.seenDone[id])
  const account = useAgentAccountChip(id)
  const address = useAgentAddress(id)
  const draft = useAgentsViewStore((s) => hasDraft(s.drafts, id))
  const open = useAgentsViewStore((s) => s.openId === id)
  const now = useNow()
  if (!agent || !address) return null

  const { record, runtime } = agent
  const state = seenState(runtime, seenSince)
  const shape = focusShape(state)
  const tone = stateTone(shape)
  const kind = askKind(agent, seenSince)
  const request = runtime.status === 'running' ? (runtime.request ?? null) : null
  // Si pide algo, qué pide; si no, lo último que dijo (resumen del turno o su último mensaje).
  const what = request ? shortWhat(kind, request, null) : rowSummary(kind, runtime)
  const detail = state === 'waiting' ? waitingDetail(runtime.waiting) : stateDetail(state)
  const time = rowTime(state, runtime.activitySince, now)
  const provider = agentProviderOf(record) ?? 'claude'

  const chip = (
    <Chip tone={tone ?? 'neutral'} icon={<StateShape shape={shape} size={14} />} meta={detail ? `· ${detail}` : undefined}>
      {SHAPE_WORD[shape]}
    </Chip>
  )
  const name = (
    <span className="av-name-line">
      <span className="av-name">{record.title}</span>
      {multiProvider && (
        <Tooltip content={providerName(provider)}>
          <span className="av-logo">
            <ProviderLogo provider={provider} size={14} label={providerName(provider)} />
          </span>
        </Tooltip>
      )}
      {account && (
        <Tooltip content={accountChipTitle(account)}>
          <span className="inline-flex min-w-0 shrink-0">
            <AccountChip name={account.name} provider={account.provider} size="xs" />
          </span>
        </Tooltip>
      )}
      {draft && (
        <span className="av-draft">
          <PencilIcon className="size-3" />
          Borrador
        </span>
      )}
      {offline && <span className="av-offline">sin conexión</span>}
    </span>
  )
  const where = (
    <Where className="av-where" nowrap address={address} branch={record.branch} worktree={record.worktree !== null} />
  )
  const createdBy = <CreatedByChip record={record} onGo={goToCard} />
  const actions = (
    <span className="av-acts">
      <VoiceButton agentId={id} agentTitle={record.title} sizeClass="av-mic" />
      <IconButton label={`Abrir la terminal de ${record.title}`} tip="Abrir terminal" onClick={() => openAgentTerminal(id)}>
        <TerminalIcon className="size-4" />
      </IconButton>
      <IconButton label={`Ver ${record.title} en Foco`} tip="Ver en Foco" onClick={() => openAgentInFocus(id)}>
        <FocusIcon className="size-4" />
      </IconButton>
    </span>
  )
  const main = (children: React.ReactNode): React.JSX.Element => (
    <button
      type="button"
      data-card-main
      tabIndex={tabbable ? 0 : -1}
      aria-haspopup="dialog"
      aria-expanded={open}
      onFocus={() => useAgentsViewStore.getState().select(id)}
      className="av-main"
    >
      {children}
    </button>
  )

  return (
    <div
      data-card={id}
      data-agent-id={id}
      data-layout={layout}
      data-tone={tone ?? undefined}
      data-open={open || undefined}
      data-offline={offline || undefined}
      data-depth={depth > 0 ? depth : undefined}
      style={depth > 0 && layout === 'list' ? { marginLeft: depth * 24 } : undefined}
      className={layout === 'grid' ? 'av-card' : 'av-row'}
      onClick={(e) => {
        // El segundo clic de un doble clic no cierra lo que abrió el primero (el doble clic va a la terminal).
        if (e.detail > 1 || onAction(e)) return
        useAgentsViewStore.getState().toggle(id)
      }}
      onDoubleClick={(e) => {
        if (!onAction(e)) openAgentTerminal(id)
      }}
    >
      {layout === 'grid' ? (
        <>
          {main(
            <>
              <span className="av-head">
                <AgentGlyph record={record} size="sm" />
                <span className="av-who">
                  {name}
                  {where}
                </span>
              </span>
              <span className="av-what">{what || 'Sin mensajes todavía'}</span>
            </>
          )}
          <span className="av-foot">
            {chip}
            {time && <span className="av-time">{time}</span>}
            <span className="flex-1" />
            {createdBy}
            {actions}
          </span>
        </>
      ) : (
        <>
          {main(
            <>
              <AgentGlyph record={record} size="sm" />
              <span className="av-who">
                {name}
                {where}
              </span>
              <span className="av-what">{what}</span>
              <span className="av-state">
                {chip}
                {time && <span className="av-time">{time}</span>}
              </span>
            </>
          )}
          {createdBy}
          {actions}
        </>
      )}
    </div>
  )
})
