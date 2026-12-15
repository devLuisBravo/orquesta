// Assist en Foco (`docs/rediseno/04-agentes-y-assist.md` §5.2): su bloque en el hilo (respuesta, estado, sus propias
// peticiones, aviso de confianza y «Activa Assist»), sus propuestas en la cola, «Assist hizo» y su menú (hoja).
import { useMemo, useState } from 'react'
import { ASSIST_NAME, type AssistProposal } from '@shared/assist'
import { getApi } from '@renderer/lib/api'
import {
  actionDetail,
  actionTitle,
  actionWhere,
  activityBy,
  activityText,
  canEditAction,
  canUndo,
  groupDoLabel,
  groupProposals,
  groupTitle,
  pendingProposals,
  proposalEdit,
  workingText,
  type ProposalGroup
} from '@renderer/lib/assist'
import { clockText, plural } from '@renderer/lib/focus'
import { formatTokens, visibleTokens } from '@renderer/lib/format'
import { assistAgentKey, assistCall, useAssistHome, useAssistStore } from '@renderer/state/assistStore'
import { useFocusStore } from '@renderer/state/focusStore'
import { useStore } from '@renderer/state/store'
import { RequestActions } from '../agentsView/RequestActions'
import { renderMarkdown } from '../settings/MarkdownPreview'
import { AssistGrants } from '../assist/AssistGrants'
import { AssistSetupForm } from '../assist/AssistSetupForm'
import { openAssistNotes, openAssistSettings, openAssistTerminal, reviewRule, respondAll, respondProposal } from '../assist/assistActions'
import { Button, IconButton } from '../ui/Button'
import { Input } from '../ui/Field'
import { Sheet, SheetActions, SheetMessage, SheetNote, SheetSection } from '../ui/Sheet'
import { surfaceClass } from '../ui/Surface'
import { CheckSmall, Chevron } from '../ui/UiIcons'
import { AssistIcon, DotsH, InfoIcon } from './FocusIcons'
import { agentKey as keyOf } from '@renderer/lib/machines'

/** El agente de Assist de hoy (vivo o en el historial), por su clave. */
function useAssistAgent(key: string | null) {
  return useStore((s) => (key ? (s.agents.find((a) => keyOf(a) === key) ?? null) : null))
}

function AssistMarkdown({ text }: { text: string }): React.JSX.Element {
  const html = useMemo(() => renderMarkdown(text), [text])
  const onClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const anchor = (e.target as HTMLElement).closest('a')
    if (!anchor) return
    e.preventDefault()
    const href = anchor.getAttribute('href') ?? ''
    if (/^(https?:|mailto:)/i.test(href)) void getApi().shell.openExternal(href)
  }
  return (
    <div
      className="fx-md"
      tabIndex={0}
      role="region"
      aria-label="Respuesta de Assist"
      data-testid="assist-answer"
      onClick={onClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

/** Una línea discreta con los tokens de hoy (su conversación es la del día). */
export function AssistTokensLine({ agentKey }: { agentKey: string | null }): React.JSX.Element | null {
  const agent = useAssistAgent(agentKey)
  const tokens = agent?.runtime.tokens
  if (!tokens) return null
  return <span className="text-[12px] leading-4 text-dim">{formatTokens(visibleTokens(tokens), 'tokens')} hoy</span>
}

/**
 * El bloque de Assist en el hilo. Se ve con «Para: Assist», mientras trabaja, si te necesita (su propia petición o la
 * confianza de su carpeta) y, sin activar, como «Activa Assist».
 */
export function AssistBlock(): React.JSX.Element | null {
  const home = useAssistHome()
  const target = useFocusStore((s) => s.target.kind)
  const setSheet = useFocusStore((s) => s.setSheet)
  const agentKey = assistAgentKey(home)
  const agent = useAssistAgent(agentKey)
  const digest = useFocusStore((s) => (agentKey ? (s.digests[agentKey] ?? null) : null))
  const error = useAssistStore((s) => s.error)
  const runtime = agent?.runtime ?? null
  const request = runtime?.request?.state === 'pending' ? runtime.request : null
  const working = workingText(runtime?.activity, digest?.current ?? runtime?.turn?.current)
  const needsTrust = home?.state.needsTrust ?? false
  const chosen = target === 'assist'

  if (!home) {
    if (!chosen) return null
    return (
      <div className="fx-ti fx-on">
        <span className="fx-node">
          <span className="text-accent">
            <AssistIcon />
          </span>
        </span>
        <div className={`fx-block ${surfaceClass('card')}`} data-testid="assist-activate">
          <h2 className="mb-1 text-[18px] leading-6 font-semibold">Activa Assist</h2>
          <p className="mb-4 text-muted">
            Te ayuda en tus palabras con todos tus agentes: «lanza un agente en web que arregle el login», «¿qué terminó
            en agro?», «duerme los de tienda». Por defecto solo propone y tú decides.
          </p>
          <AssistSetupForm config={null} homeId={null} submitLabel="Activar Assist" />
        </div>
      </div>
    )
  }

  if (!chosen && !working && !request && !needsTrust) return null
  const answer = runtime?.lastMessage?.trim() ?? ''
  const tone = request || needsTrust ? 'needs' : null

  return (
    <div className="fx-ti fx-on" data-testid="assist-block">
      <span className="fx-node">
        <span className={tone ? 'text-needs' : 'text-accent'}>
          <AssistIcon />
        </span>
      </span>
      <div className={`fx-block ${surfaceClass('card', tone)}`}>
        <div className="mb-3 flex items-center gap-2">
          <span className="text-accent">
            <AssistIcon />
          </span>
          <b className="text-[15px] font-semibold">{ASSIST_NAME}</b>
          {home.state.config.paused && <span className="text-[12px] text-muted">· en pausa</span>}
          <span className="fx-grow" />
          <AssistTokensLine agentKey={agentKey} />
          <IconButton label="Menú de Assist" onClick={() => setSheet({ kind: 'assist' })} data-testid="assist-menu">
            <DotsH />
          </IconButton>
        </div>
        {needsTrust && (
          <div className="mb-3 flex flex-wrap items-center gap-3" data-testid="assist-trust">
            <span className="min-w-0 flex-1">
              <b>Assist necesita que abras su terminal una vez</b> para confiar en su carpeta. Acepta allí y vuelve.
            </span>
            <Button variant="primary" size="sm" disabled={!agentKey} onClick={() => void openAssistTerminal(agentKey)}>
              Abrir su terminal
            </Button>
          </div>
        )}
        {request && agentKey && (
          <div className="mb-3" data-testid="assist-request">
            <p className="mb-2">
              <b>Te necesita:</b> {request.title}
            </p>
            <RequestActions agentId={agentKey} />
          </div>
        )}
        {working ? (
          <p className="text-muted" role="status" data-testid="assist-working">
            {working}
          </p>
        ) : answer ? (
          <AssistMarkdown text={answer} />
        ) : (
          <p className="text-muted">
            Escríbele abajo en tus palabras. Ve tus agentes en todas las máquinas marcadas y te propone lo que haga falta.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-2 text-[12px] leading-4 text-error">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}

/** Propuestas pendientes de Assist en la cola, agrupadas cuando son iguales. */
export function AssistProposals(): React.JSX.Element | null {
  const home = useAssistHome()
  const pending = pendingProposals(home?.state)
  if (!home || pending.length === 0) return null
  const groups = groupProposals(pending)
  return (
    <>
      <div className="fx-ti">
        <div className="fx-after">Propone Assist · {pending.length}</div>
      </div>
      {groups.map((group) => (
        <ProposalRow key={group.key} homeId={home.machineId} group={group} />
      ))}
    </>
  )
}

function ProposalRow({ homeId, group }: { homeId: string; group: ProposalGroup }): React.JSX.Element {
  const busy = useAssistStore((s) => s.busy)
  const [editing, setEditing] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const first = group.items[0] as AssistProposal
  const many = group.items.length > 1
  const ids = group.items.map((p) => p.id)
  const isRule = first.action.kind === 'rule'
  const detail = many ? null : actionDetail(first.action)

  const doIt = (): void => {
    if (isRule) void reviewRule(homeId, first)
    else if (many) void respondAll(homeId, ids, 'do')
    else void respondProposal(homeId, first.id, 'do')
  }

  return (
    <div className="fx-ti fx-pending" data-testid="assist-proposal">
      <span className="fx-node">
        <span className="text-accent">
          <AssistIcon size={14} />
        </span>
      </span>
      <div className="mb-1.5 rounded-control border border-hairline bg-page px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">
              <b className="font-semibold">{groupTitle(group)}</b>
              {!many && <span className="text-dim"> · {actionWhere(first.action)}</span>}
            </span>
            {detail && <span className="truncate text-[12px] leading-4 text-muted">{detail}</span>}
          </span>
          <Button variant="primary" size="sm" disabled={busy} onClick={doIt} data-testid="assist-proposal-do">
            {groupDoLabel(group)}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void respondAll(homeId, ids, 'no')} data-testid="assist-proposal-no">
            No
          </Button>
          {!many && canEditAction(first.action) && (
            <Button variant="text" size="sm" onClick={() => setEditing(editing ? null : first.id)}>
              Editar
            </Button>
          )}
          {many && (
            <Button variant="text" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              Una a una <Chevron dir={open ? 'up' : 'down'} />
            </Button>
          )}
        </div>
        {editing && <ProposalEditor homeId={homeId} proposal={first} onClose={() => setEditing(null)} />}
        {many && open && (
          <ul className="mt-2 flex flex-col gap-1.5">
            {group.items.map((p) => (
              <li key={p.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">
                  {actionTitle(p.action)} <span className="text-dim">· {actionWhere(p.action)}</span>
                </span>
                <Button size="sm" disabled={busy} onClick={() => void respondProposal(homeId, p.id, 'do')}>
                  Hacer
                </Button>
                <Button variant="text" size="sm" disabled={busy} onClick={() => void respondProposal(homeId, p.id, 'no')}>
                  No
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/** Editar antes de hacerla: el texto de un mensaje, o la tarea y el nombre de un agente nuevo. */
function ProposalEditor({ homeId, proposal, onClose }: { homeId: string; proposal: AssistProposal; onClose: () => void }): React.JSX.Element {
  const action = proposal.action
  const busy = useAssistStore((s) => s.busy)
  const [text, setText] = useState(action.kind === 'send' ? action.text : action.kind === 'new' ? action.task : '')
  const [name, setName] = useState(action.kind === 'new' ? (action.name ?? '') : '')
  const edit = proposalEdit(action, action.kind === 'send' ? { text } : { task: text, name })

  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="assist-proposal-edit">
      {action.kind === 'new' && (
        <Input value={name} placeholder="Nombre (opcional)" aria-label="Nombre del agente" onChange={(e) => setName(e.target.value)} />
      )}
      <textarea
        className="fx-editor"
        value={text}
        spellCheck={false}
        aria-label={action.kind === 'send' ? 'Mensaje' : 'Tarea'}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex gap-2">
        <Button
          variant="primary"
          size="sm"
          disabled={busy || text.trim() === ''}
          onClick={() => void respondProposal(homeId, proposal.id, 'do', edit ?? undefined).then((ok) => ok && onClose())}
        >
          Hacer con los cambios
        </Button>
        <Button variant="text" size="sm" onClick={onClose}>
          Cancelar
        </Button>
      </div>
    </div>
  )
}

/** «Assist hizo»: plegado; una línea por acción, con «Deshacer» cuando se puede. */
export function AssistActivityFold(): React.JSX.Element | null {
  const home = useAssistHome()
  const busy = useAssistStore((s) => s.busy)
  const [open, setOpen] = useState(false)
  const activity = home?.state.activity ?? []
  if (!home || activity.length === 0) return null
  return (
    <>
      <div className="fx-ti" data-testid="assist-activity">
        <span className="fx-node">
          <span className="text-accent">
            <AssistIcon size={14} />
          </span>
        </span>
        <button type="button" className="fx-fold" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <Chevron dir={open ? 'up' : 'down'} /> Assist hizo · {plural(activity.length, 'acción', 'acciones')}
        </button>
      </div>
      {open &&
        activity.map((a) => (
          <div key={a.id} className="fx-ti">
            <span className="fx-node">
              {a.ok ? (
                <span className="fx-ok">
                  <CheckSmall />
                </span>
              ) : (
                <InfoIcon />
              )}
            </span>
            <div className="fx-res">
              <span className="min-w-0 truncate">
                {a.undone ? 'Deshecho: ' : a.ok ? '' : 'Falló: '}
                {activityText(a)} <span className="text-dim">· {activityBy(a)}</span>
              </span>
              {canUndo(a) && (
                <Button variant="text" size="sm" disabled={busy} onClick={() => void assistCall(home.machineId, (api) => api.undo(a.id))}>
                  Deshacer
                </Button>
              )}
              <span className="fx-tm">{clockText(Date.parse(a.at))}</span>
            </div>
          </div>
        ))}
    </>
  )
}

/** Menú de Assist: pausar, nueva conversación, terminal, permisos, notas y ajustes. */
export function AssistSheet(): React.JSX.Element | null {
  const home = useAssistHome()
  const setSheet = useFocusStore((s) => s.setSheet)
  const busy = useAssistStore((s) => s.busy)
  const error = useAssistStore((s) => s.error)
  const agentKey = assistAgentKey(home)
  const agent = useAssistAgent(agentKey)
  const close = (): void => setSheet(null)
  if (!home) return null
  const { state, machineId } = home
  const running = agent?.runtime.status === 'running'

  return (
    <Sheet label="Menú de Assist" title={ASSIST_NAME} sub={<AssistTokensLine agentKey={agentKey} />} onClose={close}>
      <SheetSection>
        <SheetActions>
          <Button
            disabled={busy}
            onClick={() => void assistCall(machineId, (api) => api.pause(!state.config.paused))}
            data-testid="assist-pause"
          >
            {state.config.paused ? 'Reanudar Assist' : 'Pausar Assist'}
          </Button>
          <Button disabled={busy} onClick={() => void assistCall(machineId, (api) => api.newConversation())}>
            Nueva conversación
          </Button>
        </SheetActions>
        <SheetNote>
          {state.config.paused
            ? 'En pausa: no hace nada por su cuenta y sus permisos no cuentan.'
            : 'Pausar suspende todos sus permisos al momento. Cada día empieza una conversación nueva.'}
        </SheetNote>
      </SheetSection>
      <SheetSection>
        <h3>Permisos</h3>
        <AssistGrants homeId={machineId} state={state} />
      </SheetSection>
      <SheetSection>
        <SheetActions>
          <Button
            onClick={() => {
              close()
              openAssistNotes(machineId)
            }}
            data-testid="assist-notes"
          >
            Notas
          </Button>
          <Button
            onClick={() => {
              close()
              openAssistSettings()
            }}
          >
            Ajustes
          </Button>
          <Button
            variant="text"
            disabled={!agentKey}
            onClick={() => {
              close()
              void openAssistTerminal(agentKey)
            }}
          >
            Abrir su terminal
          </Button>
        </SheetActions>
        {!running && <SheetNote>Su terminal se abre cuando tiene una conversación en marcha.</SheetNote>}
      </SheetSection>
      {error && (
        <SheetSection>
          <SheetMessage error>{error}</SheetMessage>
        </SheetSection>
      )}
    </Sheet>
  )
}
