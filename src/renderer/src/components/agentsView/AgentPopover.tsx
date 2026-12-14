import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentRequest } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useAgentsViewStore } from '@renderer/state/agentsViewStore'
import { useNow } from '@renderer/lib/clock'
import { STATE_STYLE, seenState, stateElapsed, waitingDetail, type VisibleState } from '@renderer/lib/agentState'
import { cardStatus } from '@renderer/lib/agentsView'
import { accountChipTitle } from '@renderer/lib/account'
import { baseName } from '@renderer/lib/format'
import { agentColor, agentColorVar, stateOutlineColor } from '@renderer/lib/agentColors'
import { spaceOfProject } from '@renderer/lib/paths'
import { agentKey, findAgent, type MachineAgent } from '@renderer/lib/machines'
import { peekBody, placePeek } from '@renderer/lib/peek'
import { replyText } from '@renderer/lib/reply'
import { VOICE_REMOTE_HELP, voiceVia } from '@renderer/lib/voice'
import { agentFeatures, agentProviderOf } from '@renderer/lib/providers'
import { BranchIcon } from '../icons'
import { AccountChip } from '../accounts/AccountChip'
import { VoiceButton } from '../VoiceButton'
import { RequestActions } from './RequestActions'
import { openAgentTerminal } from './openTerminal'
import { useAgentAccountChip } from './useAgentAccountChip'
import { HelpTip, Tooltip } from '../ui/Tooltip'

/** Separación entre la tarjeta y el minimodal (y margen con los bordes de la ventana). */
const POP_GAP = 10
const POP_WIDTH = 400

/** La tarjeta de un agente en el campo. */
export function cardElement(root: ParentNode | null, agentId: string | null): HTMLElement | null {
  if (!root || agentId === null) return null
  return root.querySelector<HTMLElement>(`[data-card="${CSS.escape(agentId)}"]`)
}

function closeAndFocusCard(agentId: string): void {
  useAgentsViewStore.getState().close()
  cardElement(document, agentId)?.focus({ preventScroll: true })
}

/**
 * Minimodal de un agente, anclado a su tarjeta (a la derecha si cabe; si no, a la izquierda). Va ligado al
 * id: si la tarjeta cambia de estado sigue siendo el mismo agente, y si el agente deja de estar vivo se
 * cierra (nunca salta a otro). Al abrirse el foco va al minimodal, no al cuadro de texto. Se cierra con Esc
 * (el foco vuelve a la tarjeta), con un clic fuera o con otro clic en su tarjeta.
 */
export function AgentPopover({ agentId }: { agentId: string }): React.JSX.Element | null {
  const title = useStore((s) => findAgent(s.agents, agentId)?.record.title)
  const color = useStore((s) => {
    const agent = findAgent(s.agents, agentId)
    return agent ? agentColor(agent.record) : null
  })
  // Como su tarjeta: relleno con el tinte del agente; contorno de color solo si te quiere decir algo (te necesita,
  // error o listo).
  const outline = useStore((s) => {
    const agent = findAgent(s.agents, agentId)
    return agent ? STATE_STYLE[seenState(agent.runtime, s.seenDone[agentId])].outline : null
  })
  const exists = title !== undefined
  const panelRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  // Se mide ya pintado (invisible) y se coloca junto a la tarjeta; se recoloca al cambiar de alto, con el
  // scroll del campo y al cambiar el tamaño de la ventana.
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const place = (): void => {
      const card = cardElement(document, agentId)
      if (!card) return
      const next = placePeek(
        card.getBoundingClientRect(),
        { width: panel.offsetWidth, height: panel.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        'right',
        POP_GAP
      )
      setPosition((prev) => (prev && prev.top === next.top && prev.left === next.left ? prev : next))
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(panel)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [agentId, exists])

  // El foco, una vez colocado: mientras está invisible (sin medir) no se puede enfocar y se quedaría en la
  // tarjeta, donde Enter lo cerraría y J/K moverían la selección por debajo.
  const placed = position !== null
  useEffect(() => {
    if (placed) panelRef.current?.focus({ preventScroll: true })
  }, [agentId, exists, placed])

  // Un clic fuera lo cierra; en su propia tarjeta no (ese clic ya lo cierra o es un doble clic). Esc lo
  // cierra esté donde esté el foco (salvo con un diálogo modal delante) y devuelve el foco a la tarjeta.
  useEffect(() => {
    const onMouseDown = (e: MouseEvent): void => {
      const target = e.target
      if (!(target instanceof Element)) return
      if (panelRef.current?.contains(target)) return
      if (target.closest(`[data-card="${CSS.escape(agentId)}"]`)) return
      useAgentsViewStore.getState().close()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      if (document.querySelector('[aria-modal="true"]')) return
      e.preventDefault()
      closeAndFocusCard(agentId)
    }
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [agentId])

  if (!exists) return null

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`Agente ${title}`}
      tabIndex={-1}
      data-agent-id={agentId}
      data-pop={agentId}
      className={`agent-popover floating fixed z-40 flex flex-col overflow-hidden rounded-md border border-line bg-panel text-fg ${
        position ? '' : 'invisible'
      }`}
      style={{
        top: position?.top ?? 0,
        left: position?.left ?? 0,
        width: POP_WIDTH,
        maxHeight: `min(70vh, calc(100vh - ${2 * POP_GAP}px))`,
        borderColor: outline ? stateOutlineColor(outline) : undefined,
        // El tinte va en el color de fondo: la imagen de fondo es el brillo de `floating`.
        backgroundColor: color
          ? `color-mix(in srgb, ${agentColorVar(color)} var(--agent-tint), var(--color-panel))`
          : undefined
      }}
    >
      <PopoverContent agentId={agentId} />
    </div>,
    document.body
  )
}

function PopoverContent({ agentId }: { agentId: string }): React.JSX.Element | null {
  const agent = useStore((s) => findAgent(s.agents, agentId))
  const seenSince = useStore((s) => s.seenDone[agentId])
  const markAgentSeen = useStore((s) => s.markAgentSeen)
  const state = agent ? seenState(agent.runtime, seenSince) : null
  const since = agent?.runtime.activitySince

  // Abrir el minimodal de un terminado sin ver lo deja «visto» (como enfocar su terminal); también si
  // termina mientras lo miras con la ventana enfocada.
  useEffect(() => {
    if (state === 'done' && document.hasFocus()) markAgentSeen(agentId)
  }, [state, since, agentId, markAgentSeen])

  if (!agent || !state) return null
  const alive = agent.runtime.status === 'running'
  const request = alive ? (agent.runtime.request ?? null) : null
  return (
    <>
      <PopoverHeader agent={agent} state={state} />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* Lo que pide (permiso, pregunta o plan) va primero, con sus botones; el resumen, debajo. */}
        <RequestActions agentId={agentId} />
        <PopoverSummary agent={agent} state={state} hasRequest={request !== null} />
      </div>
      <ReplyBox agentId={agentId} title={agent.record.title} state={state} alive={alive} request={request} />
    </>
  )
}

/** Cabecera inequívoca: título, estado con su tiempo, repo · space (y rama) y cuenta. */
function PopoverHeader({ agent, state }: { agent: MachineAgent; state: VisibleState }): React.JSX.Element {
  const space = useStore((s) =>
    spaceOfProject(
      s.spaces.filter((sp) => sp.machineId === agent.machineId),
      agent.record.projectPath,
      s.windowsOf(agent.machineId)
    )
  )
  const account = useAgentAccountChip(agentKey(agent))
  const now = useNow()
  const { record, runtime } = agent
  const status = cardStatus(state)
  const elapsed = stateElapsed(state, runtime, now)
  const detail = state === 'waiting' ? waitingDetail(runtime.waiting) : null
  const repo = baseName(record.projectPath)

  return (
    <div className="shrink-0 border-b border-line pt-2.5 pr-2.5 pb-2 pl-3">
      <div className="flex items-center gap-2">
        <Tooltip content={record.title}>
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg">{record.title}</span>
        </Tooltip>
        <Tooltip content="Abrir su terminal">
          <button
            type="button"
            onClick={() => openAgentTerminal(agentKey(agent))}
            className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-hover hover:text-fg"
          >
            Abrir terminal ↗
          </button>
        </Tooltip>
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] whitespace-nowrap">
        <span aria-hidden className={`agent-tile-dot tone-${status.tone}`} />
        <span className={`agent-tile-verb tone-${status.tone} shrink-0`}>{status.label}</span>
        {detail && (
          <>
            <span className="text-dim">·</span>
            <span className="min-w-0 truncate text-dim">{detail}</span>
          </>
        )}
        {elapsed && (
          <>
            <span className="text-dim">·</span>
            <span className="shrink-0 text-dim tabular-nums">{elapsed}</span>
          </>
        )}
      </div>
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pl-[13px] text-[11px] text-muted">
        <Tooltip content={record.projectPath}>
          <span className="min-w-0 truncate">{space ? `${repo} · ${space.name}` : repo}</span>
        </Tooltip>
        {record.branch && (
          <Tooltip content={`Rama: ${record.branch}`}>
            <span className="flex min-w-0 items-center gap-1 text-dim">
              <BranchIcon className="size-3 shrink-0" />
              <span className="max-w-[160px] truncate font-mono">{record.branch}</span>
            </span>
          </Tooltip>
        )}
        {account && (
          <Tooltip content={accountChipTitle(account)}>
            <span className="inline-flex min-w-0">
              <AccountChip name={account.name} provider={account.provider} />
            </span>
          </Tooltip>
        )}
      </div>
    </div>
  )
}

/**
 * Resumen del hook Stop (o el último mensaje, o una línea según el estado) y «Ver mensaje completo». Con una
 * petición encima, la línea según el estado («Te necesita: …») sobra y no se pinta.
 */
function PopoverSummary({
  agent,
  state,
  hasRequest
}: {
  agent: MachineAgent
  state: VisibleState
  hasRequest: boolean
}): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  const body = peekBody(state, agent.runtime)
  const full = body.kind === 'summary' ? body.fullMessage : body.kind === 'message' && body.long ? body.full : null
  if (hasRequest && body.kind === 'status') return null

  return (
    <div className="shrink-0 px-3 pt-2.5 pb-3">
      {body.kind !== 'status' && (
        <div className="section-label mb-1.5">{body.kind === 'summary' ? 'Resumen' : 'Último mensaje'}</div>
      )}
      {body.kind === 'summary' && !(expanded && full && body.includesSummary) && (
        <p className="text-[12.5px] leading-relaxed text-fg select-text">{body.text}</p>
      )}
      {body.kind === 'message' && !(expanded && full) && (
        <p className="text-[12px] leading-relaxed text-muted select-text">{body.preview}</p>
      )}
      {body.kind === 'status' && <p className="text-dim">{body.text}</p>}
      {full && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 text-[11px] text-muted underline decoration-dotted underline-offset-[3px] hover:text-fg"
        >
          {expanded ? 'Ver menos' : 'Ver mensaje completo'}
        </button>
      )}
      {expanded && full && (
        <div className="mt-1.5 max-h-[40vh] overflow-y-auto rounded border border-line bg-bg p-2 text-[12px] leading-relaxed whitespace-pre-wrap text-muted select-text">
          {full}
        </div>
      )}
    </div>
  )
}

/** Cómo le llegará el texto según su estado (va en el «?» junto al micrófono); null si no hace falta. */
function replyNote(state: VisibleState, request: AgentRequest | null): string | null {
  if (request?.state === 'pending') return 'Se teclea en su terminal.'
  if (state === 'working') return 'Está trabajando: quedará en cola.'
  if (state === 'needs-input') {
    return 'Responde en su terminal: el texto se teclea tal cual.'
  }
  return null
}

/** Cómo se envía (va en el «?» junto al micrófono). */
const REPLY_KEYS_HELP = 'Enter envía · Mayús+Enter, salto de línea.'

const MIN_INPUT_HEIGHT = 38
const MAX_INPUT_HEIGHT = 120

/**
 * Responder con texto: lo teclea en el PTY del agente y pulsa Enter (`sendText`). Borrador por agente:
 * se queda al cerrar el minimodal y la tarjeta muestra ✎. Enter envía; Mayús+Enter, salto de línea.
 */
function ReplyBox({
  agentId,
  title,
  state,
  alive,
  request
}: {
  agentId: string
  title: string
  state: VisibleState
  alive: boolean
  request: AgentRequest | null
}): React.JSX.Element {
  const draft = useAgentsViewStore((s) => s.drafts[agentId] ?? '')
  const setDraft = useAgentsViewStore((s) => s.setDraft)
  const sendText = useStore((s) => s.sendText)
  // Agente de otra máquina con dictado: el micro graba con el de este equipo.
  const remoteVoice = useStore((s) => {
    const agent = findAgent(s.agents, agentId)
    return (
      agent !== undefined &&
      agentFeatures(agentProviderOf(agent.record)).voice &&
      voiceVia(agentId, s.localMachineId) === 'dictation'
    )
  })
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // Alto según el contenido, entre una línea y unas cinco.
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${Math.min(MAX_INPUT_HEIGHT, Math.max(MIN_INPUT_HEIGHT, input.scrollHeight))}px`
  }, [draft])

  const canSend = alive && !sending && replyText(draft) !== null
  const note = alive ? replyNote(state, request) : null
  const keysHelp = remoteVoice ? `${REPLY_KEYS_HELP}\n${VOICE_REMOTE_HELP}` : REPLY_KEYS_HELP
  const help = note ? `${note}\n${keysHelp}` : keysHelp
  const pending = request?.state === 'pending'

  const send = async (): Promise<void> => {
    if (!canSend) return
    const text = draft
    setSending(true)
    setDraft(agentId, '')
    // El foco sigue en el cuadro (el botón queda desactivado y lo perdería).
    inputRef.current?.focus()
    const ok = await sendText(agentId, text)
    setSending(false)
    setSent(ok)
    // Si no se pudo, el texto vuelve al cuadro (salvo que ya hayas escrito otra cosa).
    if (!ok && !useAgentsViewStore.getState().drafts[agentId]) setDraft(agentId, text)
  }

  return (
    <div className="shrink-0 border-t border-line px-2.5 pt-2 pb-2.5">
      {!alive && (
        <p className="px-0.5 pb-1.5 text-[11px] leading-snug text-dim">Se está cerrando: ya no se le puede escribir.</p>
      )}
      <textarea
        ref={inputRef}
        rows={1}
        value={draft}
        disabled={!alive}
        spellCheck={false}
        aria-label={`Mensaje para ${title}`}
        placeholder={pending ? 'Escribir en su terminal…' : `Responder a ${title}…`}
        onChange={(e) => {
          setSent(false)
          setDraft(agentId, e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          }
        }}
        className="block w-full resize-none rounded-md border border-line bg-bg px-2.5 py-2 leading-normal text-fg placeholder:text-dim disabled:opacity-50"
        style={{ minHeight: MIN_INPUT_HEIGHT, maxHeight: MAX_INPUT_HEIGHT }}
      />
      <div className="mt-1.5 flex items-center gap-1.5">
        <VoiceButton agentId={agentId} agentTitle={title} sizeClass="size-[26px]" />
        <HelpTip label="Cómo se envía el mensaje" side="top" className="ml-0.5">
          {help}
        </HelpTip>
        <span className="flex-1" />
        {sent && (
          <span role="status" className="shrink-0 text-[11px] text-status-done">
            Enviado ✓
          </span>
        )}
        <Tooltip content="Enviar (Enter)">
          {/* En un span: deshabilitado, el botón no recibe el ratón y el tooltip no saldría. */}
          <span className="inline-flex shrink-0">
            <button
              type="button"
              disabled={!canSend}
              onClick={() => void send()}
              className="flex h-[26px] shrink-0 items-center rounded px-3 text-accent shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-accent)_45%,transparent)] bg-accent/20 hover:bg-accent/30 disabled:bg-transparent disabled:text-dim disabled:shadow-[inset_0_0_0_1px_var(--color-line)]"
            >
              Enviar
            </button>
          </span>
        </Tooltip>
      </div>
    </div>
  )
}
