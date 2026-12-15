import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from '@renderer/state/store'
import { useFocusStore } from '@renderer/state/focusStore'
import { agentFeatures, agentProviderOf } from '@renderer/lib/providers'
import { answersResponse, denyResponse, planChangesResponse } from '@renderer/lib/agentRequest'
import { agentKey, type ProjectRef } from '@renderer/lib/machines'
import { AGENT_EFFORT_LABELS, AGENT_PERMISSION_LABELS } from '@renderer/lib/format'
import { accountOptionLabel, hasSession } from '@renderer/lib/account'
import { cliDefaultLabel, CUSTOM_MODEL_CHOICE, effortOptions } from '@renderer/lib/providers'
import {
  askKind,
  canSend,
  composerPlaceholder,
  sendLabel,
  slashItems,
  titleFromTask,
  type ComposerTarget,
  type FocusSubject,
  type SlashItem
} from '@renderer/lib/focus'
import type { AgentEffort } from '@shared/types'
import { missingCliMessage } from '@shared/providers'
import { hasInitialPrompt } from '@shared/protocol'
import { VoiceButton } from '../VoiceButton'
import { useNewAgentForm } from '../dialogs/useNewAgentForm'
import { respondTo } from '../agentsView/useRequestResponder'
import { AgentGlyph } from '../ui/AgentGlyph'
import { Where } from '../ui/Where'
import { Select } from '../ui/Select'
import { AssistIcon, MicSmall, PlusSmall } from './FocusIcons'
import { Chevron } from '../ui/UiIcons'
import { RecipientPicker, recipientName } from './RecipientPicker'
import { assistAgentKey, assistCall, useAssistHome, useAssistStore } from '@renderer/state/assistStore'
import { advance, noteOk, openTerminal, resumeSubject, sendWhenReady, sleepSubject, stayInFocus } from './focusActions'
import type { FocusModel } from './useFocusModel'
import { Button, IconButton } from '../ui/Button'
import { surfaceClass } from '../ui/Surface'

/** El repo por defecto de «Nuevo agente»: el del agente de la ficha, el seleccionado o el primero que haya. */
export function defaultProject(model: FocusModel): ProjectRef | null {
  const current = model.current
  if (current) return { machineId: current.machineId, path: current.record.projectPath }
  const selected = useStore.getState().selectedProject
  if (selected) return selected
  const first = model.repos[0]
  return first ? { machineId: first.machineId, path: first.path } : null
}

/** «+ Nuevo agente» (y /nuevo): la caja pasa a lanzar un agente en ese repo (con un borrador, antes confirma). */
export function startNew(project: ProjectRef | null, model: FocusModel): void {
  const target = project ?? defaultProject(model)
  if (!target) return
  const repo = model.addressOf(target).repo
  useFocusStore
    .getState()
    .guard(() => useFocusStore.getState().setTarget({ kind: 'new', project: target }), `un agente nuevo en ${repo}`, recipientName())
}

/** La caja de abajo: un agente nuevo (con sus fichas) o el destinatario de la ficha / Assist. */
export function FocusComposer({ model }: { model: FocusModel }): React.JSX.Element {
  const target = useFocusStore((s) => s.target)
  const fallback = defaultProject(model)
  if (target.kind === 'new') {
    return <NewAgentComposer key={`${target.project.machineId}|${target.project.path}`} project={target.project} model={model} />
  }
  if (target.kind === 'card' && !model.current && fallback) {
    // Sin nadie en la ficha («Todo al día»), la caja lanza un agente nuevo en el repo por defecto.
    return <NewAgentComposer key={`${fallback.machineId}|${fallback.path}`} project={fallback} model={model} implicit />
  }
  return <CardComposer model={model} />
}

function composerTarget(
  model: FocusModel,
  kind: 'card' | 'assist',
  seenSince: string | undefined,
  assistReady: boolean
): ComposerTarget {
  if (kind === 'assist') return { kind: 'assist', ready: assistReady }
  const current = model.current
  if (!current) return { kind: 'none' }
  return {
    kind: 'agent',
    name: current.record.title,
    ask: askKind(current, seenSince),
    inQueue: model.inQueue,
    questions: current.runtime?.request?.questions.length ?? 0
  }
}

/** Escribir al agente de la ficha o a Assist (a su máquina casa). */
function CardComposer({ model }: { model: FocusModel }): React.JSX.Element {
  const targetKind = useFocusStore((s) => (s.target.kind === 'assist' ? 'assist' : 'card'))
  const draft = useFocusStore((s) => s.draft)
  const setPickerOpen = useFocusStore((s) => s.setPickerOpen)
  const pickerOpen = useFocusStore((s) => s.pickerOpen)
  const current = model.current
  const home = useAssistHome()
  const assistKey = assistAgentKey(home)
  const assistAgent = useStore((s) => (assistKey ? (s.agents.find((a) => agentKey(a) === assistKey) ?? null) : null))
  const homeName = useStore((s) => {
    const m = home ? s.machines.find((x) => x.machineId === home.machineId) : undefined
    return m ? (m.isLocal ? 'Este equipo' : m.name) : null
  })
  const toAssist = targetKind === 'assist'
  // El dictado va a la terminal del destinatario: la del agente de la ficha o la de Assist.
  const voiceAgent = toAssist ? assistAgent : current
  const voiceKey = toAssist ? assistKey : (current?.key ?? null)
  const seenSince = useStore((s) => (current ? s.seenDone[current.key] : undefined))
  const recording = useStore((s) => voiceKey !== null && s.recordingAgentId === voiceKey)
  const voice = voiceAgent?.runtime?.status === 'running' && agentFeatures(agentProviderOf(voiceAgent.record)).voice
  const target = composerTarget(model, targetKind, seenSince, home !== null)
  const [sending, setSending] = useState(false)
  const [warn, setWarn] = useState<string | null>(null)
  const address = current ? model.addressOf({ machineId: current.machineId, path: current.record.projectPath }) : null

  const sendToAssist = async (): Promise<void> => {
    if (!home || !canSend(target, draft) || sending) return
    const text = draft.trim()
    setSending(true)
    setWarn(null)
    const state = await assistCall(home.machineId, (api) => api.send(text))
    setSending(false)
    if (!state) {
      setWarn(`No se pudo enviar a Assist: ${useAssistStore.getState().error ?? 'error desconocido'}`)
      return
    }
    useFocusStore.getState().setDraft('')
  }

  const send = async (): Promise<void> => {
    if (toAssist) return sendToAssist()
    if (!current || target.kind !== 'agent' || !canSend(target, draft) || sending) return
    const text = draft.trim()
    const where = address?.text ?? ''
    setSending(true)
    setWarn(null)
    const ok = await sendTo(current, target, text, model, where)
    setSending(false)
    if (!ok) {
      setWarn('No se pudo enviar: ya no está esperando esto. Revisa su terminal.')
      return
    }
    useFocusStore.getState().rememberAsked(current.key, text)
    useFocusStore.getState().setDraft('')
  }

  const head = (
    <div className="fx-para">
      <button type="button" className="fx-para-l" onClick={() => setPickerOpen(!pickerOpen)}>
        Para
      </button>
      {targetKind === 'assist' ? (
        <button type="button" className="fx-para-btn fx-as" onClick={() => setPickerOpen(!pickerOpen)}>
          <AssistIcon /> Assist
          <span className="fx-chev">
            <Chevron dir="down" />
          </span>
        </button>
      ) : current ? (
        <button
          type="button"
          className="fx-para-btn"
          aria-label={`Para: ${current.record.title}. Cambiar destinatario`}
          onClick={() => setPickerOpen(!pickerOpen)}
        >
          <AgentGlyph record={current.record} size="sm" />
          <span className="fx-pname">{current.record.title}</span>
          <span className="fx-chev">
            <Chevron dir="down" />
          </span>
        </button>
      ) : (
        <button type="button" className="fx-para-btn fx-as" onClick={() => setPickerOpen(!pickerOpen)}>
          Elige agente o repo
          <span className="fx-chev">
            <Chevron dir="down" />
          </span>
        </button>
      )}
      <span className="fx-para-addr">
        {targetKind === 'assist' ? (
          homeName ? (
            `todas tus máquinas · vive en ${homeName}`
          ) : (
            'todas tus máquinas y agentes'
          )
        ) : address ? (
          <Where address={address} branch={current?.record.branch ?? null} />
        ) : null}
      </span>
    </div>
  )

  return (
    <ComposerShell
      model={model}
      head={head}
      placeholder={recording ? 'Escuchando… el dictado va directo a su terminal' : composerPlaceholder(target)}
      label={sendLabel(target)}
      sendable={canSend(target, draft) && !sending}
      disabled={target.kind === 'agent' && (target.ask === 'terminal' || target.ask === 'expired')}
      onSend={() => void send()}
      warn={warn}
      mic={
        voice && voiceAgent && voiceKey ? (
          <span className="fx-mic">
            {recording && <span className="fx-listening">Escuchando…</span>}
            <VoiceButton agentId={voiceKey} agentTitle={voiceAgent.record.title} sizeClass="size-8" />
          </span>
        ) : (
          <IconButton disabled label="Dictar (no disponible)">
            <MicSmall />
          </IconButton>
        )
      }
    />
  )
}

/**
 * Lo escrito llega al agente según lo que pide: rechazar con mensaje, pedir cambios del plan, otra respuesta a su
 * pregunta o, si no pide nada, un mensaje en su terminal (reanudándolo antes si duerme). Tras resolver lo de la cola,
 * entra el siguiente.
 */
async function sendTo(
  subject: FocusSubject,
  target: Extract<ComposerTarget, { kind: 'agent' }>,
  text: string,
  model: FocusModel,
  where: string
): Promise<boolean> {
  const store = useStore.getState()
  const request = subject.runtime?.request ?? null
  const resolve = (verb: string): void => {
    noteOk(verb, subject, where, text)
    if (model.inQueue) advance(model.queue, subject.key)
  }
  if (target.inQueue && request && request.state === 'pending') {
    if (target.ask === 'permission' || target.ask === 'spawn') {
      const ok = await respondTo(subject.key, request.id, denyResponse(text))
      if (ok) resolve('Rechazado con mensaje a')
      return ok
    }
    if (target.ask === 'plan') {
      const response = planChangesResponse(text)
      const ok = response !== null && (await respondTo(subject.key, request.id, response))
      if (ok) resolve('Cambios pedidos a')
      return ok
    }
    if (target.ask === 'question') {
      const response = answersResponse(request.questions, [{ picked: [], other: true, text }])
      const ok = response !== null && (await respondTo(subject.key, request.id, response))
      if (ok) resolve('Respondido a')
      return ok
    }
  }
  if (target.ask === 'asleep' || target.ask === 'closed') {
    if (!(await resumeSubject(subject))) return false
    const ok = await sendWhenReady(subject.key, text)
    if (ok) noteOk('Reanudado y enviado a', subject, where, text)
    return ok
  }
  const ok = await store.sendText(subject.key, text)
  if (!ok) return false
  if (target.ask === 'done') {
    store.markAgentSeen(subject.key)
    resolve('Encargo enviado a')
  } else if (target.inQueue) {
    resolve('Enviado a')
  } else {
    noteOk('Enviado a', subject, where, text)
  }
  return true
}

/** «+ Nuevo agente»: las fichas de `NewAgentDialog` (misma lógica) y la tarea, que será su primer mensaje. */
function NewAgentComposer({
  project,
  model,
  implicit = false
}: {
  project: ProjectRef
  model: FocusModel
  /** Sin pedirlo: la caja de «Todo al día» (sin cabecera «Nuevo agente» ni «Cancelar»). */
  implicit?: boolean
}): React.JSX.Element {
  const form = useNewAgentForm(project)
  const draft = useFocusStore((s) => s.draft)
  const setTarget = useFocusStore((s) => s.setTarget)
  const [details, setDetails] = useState(false)
  const address = model.addressOf(project)
  const repoKey = `${project.machineId}|${project.path}`

  const cancel = (): void => {
    useFocusStore.getState().setDraft('')
    setTarget({ kind: 'card' })
    document.getElementById('fx-ta')?.focus()
  }

  const launch = async (): Promise<void> => {
    const task = draft.trim()
    if (!task || !form.canLaunch) return
    const taken = useStore.getState().agents.map((a) => a.record.title)
    // La tarea la entrega el anfitrión al lanzar (prompt inicial o pegada por él): teclearla aquí podía mezclarse con
    // las respuestas de la terminal al arrancar. Un anfitrión anterior no la entiende: entonces se teclea como antes.
    const byHost = hasInitialPrompt(useStore.getState().machines.find((m) => m.machineId === project.machineId)?.hostCaps)
    const result = await stayInFocus(() => form.launch(titleFromTask(task, taken), byHost ? task : undefined))
    if (!result?.agent) return
    const agent = result.agent
    const key = agentKey(agent)
    const focus = useFocusStore.getState()
    focus.rememberAsked(key, task)
    focus.setDraft('')
    focus.note({ kind: 'ok', verb: 'Lanzado', name: agent.record.title, after: ` en ${address.repo}`, address: address.text, quote: null })
    focus.setTarget({ kind: 'card' })
    if (!byHost) void sendWhenReady(key, task)
  }

  const repoOptions = model.repos.filter(
    (r, i, all) => all.findIndex((x) => x.machineId === r.machineId && x.path.toLowerCase() === r.path.toLowerCase()) === i
  )

  const head = (
    <>
      {!implicit && (
        <div className="fx-newhead">
          <PlusSmall /> Nuevo agente
          <span className="fx-grow" />
          <Button variant="text" size="sm" onClick={cancel}>
            Cancelar
          </Button>
        </div>
      )}
      <div className="fx-chips">
        <Select
          label="Repo"
          value={repoKey}
          options={repoOptions.map((r) => {
            const where = model.addressOf({ machineId: r.machineId, path: r.path })
            return { value: `${r.machineId}|${r.path}`, label: where.repo, node: <Where address={where} /> }
          })}
          onChange={(key) => {
            const repo = repoOptions.find((r) => `${r.machineId}|${r.path}` === key)
            if (repo) setTarget({ kind: 'new', project: { machineId: repo.machineId, path: repo.path } })
          }}
        />
        {form.showAccount && form.accountsState && (
          <Select
            label="Cuenta"
            value={form.accountValue}
            options={form.accountsState.accounts.map((account) => ({
              value: account.id,
              label: `${accountOptionLabel(account)}${hasSession(account) ? '' : ' — sin sesión'}`,
              disabled: !hasSession(account)
            }))}
            onChange={form.setPickedAccount}
          />
        )}
        <Select
          label="Rama"
          value={form.worktree && form.canWorktree ? 'worktree' : 'actual'}
          options={[
            { value: 'worktree', label: 'Worktree nuevo', disabled: !form.canWorktree },
            { value: 'actual', label: 'Rama actual' }
          ]}
          onChange={(v) => form.setWorktree(v === 'worktree')}
        />
        <button type="button" className="fx-chip fx-tg" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
          Detalles <Chevron dir={details ? 'up' : 'down'} />
        </button>
      </div>
      {details && (
        <div className="fx-chips">
          <Select
            label="Modelo"
            value={form.modelChoice}
            options={form.options
              .filter((o) => o.value !== CUSTOM_MODEL_CHOICE)
              .map((o) => ({ value: o.value, label: o.label, disabled: o.value === '' && form.fixed('model') }))}
            onChange={form.setModelChoice}
          />
          <Select
            label="Esfuerzo"
            value={form.effort}
            options={[
              { value: '', label: cliDefaultLabel(form.provider), disabled: form.fixed('effort') },
              ...effortOptions(form.provider).map((level) => ({ value: level, label: AGENT_EFFORT_LABELS[level] }))
            ]}
            onChange={(v) => form.setEffort(v as AgentEffort | '')}
          />
          <span className="fx-chip-note">
            Permisos: {form.permissionMode ? AGENT_PERMISSION_LABELS[form.permissionMode].split(' (')[0] : 'los del repo'}
            {form.hint('permissionMode', form.permissionMode || null) ? ` (${form.hint('permissionMode', form.permissionMode || null)})` : ''}
          </span>
        </div>
      )}
      {form.cliMissing && <div className="fx-chips"><span className="fx-chip-note fx-bad">{missingCliMessage(form.provider)}</span></div>}
      {form.inspectError && (
        <div className="fx-chips">
          <span className="fx-chip-note fx-bad">No se pudo inspeccionar el repo: {form.inspectError}</span>
        </div>
      )}
    </>
  )

  return (
    <ComposerShell
      model={model}
      head={head}
      placeholder={implicit ? composerPlaceholder({ kind: 'none' }) : composerPlaceholder({ kind: 'new', repo: address.repo })}
      label={form.launching ? 'Lanzando…' : sendLabel({ kind: 'new', repo: address.repo })}
      sendable={canSend({ kind: 'new', repo: address.repo }, draft) && form.canLaunch}
      onSend={() => void launch()}
      warn={form.launchError}
      showNewButton={false}
      onEscapeEmpty={implicit ? undefined : cancel}
      mic={
        <IconButton disabled label="Dictar (no disponible)">
          <MicSmall />
        </IconButton>
      }
    />
  )
}

/**
 * Lo común de la caja: el texto (borrador único), Ctrl+Enter, los comandos con «/», el selector «Para», la confirmación
 * del borrador y la barra de abajo.
 */
function ComposerShell({
  model,
  head,
  placeholder,
  label,
  sendable,
  disabled = false,
  onSend,
  warn,
  mic,
  showNewButton = true,
  onEscapeEmpty
}: {
  model: FocusModel
  head: React.ReactNode
  placeholder: string
  label: string
  sendable: boolean
  disabled?: boolean
  onSend: () => void
  warn: string | null
  mic: React.ReactNode
  showNewButton?: boolean
  onEscapeEmpty?: () => void
}): React.JSX.Element {
  const draft = useFocusStore((s) => s.draft)
  const setDraft = useFocusStore((s) => s.setDraft)
  const confirm = useFocusStore((s) => s.confirm)
  const pickerOpen = useFocusStore((s) => s.pickerOpen)
  const [slashOff, setSlashOff] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const ref = useRef<HTMLTextAreaElement>(null)
  const current = model.current
  const project = defaultProject(model)
  const items = slashOff ? [] : slashItems(draft, { repo: project ? model.addressOf(project).repo : null, agent: current?.record.title ?? null })
  const slashActive = Math.min(slashIndex, Math.max(0, items.length - 1))

  // Alto según el contenido, entre dos líneas y unas siete.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(160, Math.max(52, el.scrollHeight))}px`
  }, [draft])

  // Al abrir Foco, el foco va a la caja.
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) ref.current?.focus()
  }, [])

  const runSlash = (item: SlashItem | undefined): void => {
    if (!item || item.disabled) return
    setDraft('')
    setSlashIndex(0)
    switch (item.id) {
      case 'new':
        return startNew(project, model)
      case 'go':
        return useFocusStore.getState().setPickerOpen(true)
      case 'settings':
        if (project) useFocusStore.getState().setSheet({ kind: 'repo', project })
        return
      case 'sleep':
        if (current) void sleepSubject(current)
        return
      case 'terminal':
        if (current) void openTerminal(current)
        return
    }
  }

  return (
    <div className="fx-composer-wrap">
      <div className="fx-composer-in">
        {pickerOpen && <RecipientPicker model={model} />}
        {!pickerOpen && items.length > 0 && (
          <div className={`fx-pop fx-slash ${surfaceClass('glass')}`} role="listbox" aria-label="Comandos">
            <div className="fx-pop-list">
              {items.map((item, i) => (
                <div
                  key={item.id}
                  role="option"
                  aria-selected={i === slashActive}
                  aria-disabled={item.disabled}
                  className="fx-pi"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => runSlash(item)}
                  onMouseMove={() => setSlashIndex(i)}
                >
                  <span className="fx-cmdn">{item.command}</span>
                  <span className="fx-pn">{item.description}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className={`fx-composer ${surfaceClass('glass-thin')}`}>
          {head}
          <textarea
            id="fx-ta"
            ref={ref}
            value={draft}
            disabled={disabled}
            spellCheck={false}
            aria-label="Mensaje"
            placeholder={placeholder}
            onChange={(e) => {
              setDraft(e.target.value)
              setSlashOff(false)
              setSlashIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (items.length > 0) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const n = items.length
                  setSlashIndex((slashActive + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
                  return
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault()
                  runSlash(items[slashActive])
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setSlashOff(true)
                  return
                }
              }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                if (sendable) onSend()
                return
              }
              if (e.key === 'Escape' && onEscapeEmpty && draft.trim() === '') {
                e.preventDefault()
                e.stopPropagation()
                onEscapeEmpty()
              }
            }}
          />
          {confirm && (
            <div className="fx-confirm" role="alert">
              <span>{confirm.text}</span>
              <Button size="sm" onClick={() => useFocusStore.getState().confirmYes()}>
                {confirm.label}
              </Button>
              <Button
                variant="text"
                size="sm"
                onClick={() => {
                  useFocusStore.getState().confirmNo()
                  ref.current?.focus()
                }}
              >
                Seguir escribiendo
              </Button>
            </div>
          )}
          {warn && <div className="fx-warn">{warn}</div>}
          <div className="fx-comp-bar">
            {showNewButton && (
              <Button variant="text" onClick={() => startNew(null, model)}>
                <PlusSmall /> Nuevo agente
              </Button>
            )}
            <span className="fx-grow" />
            {mic}
            <Button variant="primary" disabled={!sendable} onClick={onSend}>
              {label}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
