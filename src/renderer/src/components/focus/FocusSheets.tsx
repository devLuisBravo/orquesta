import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentDefaultsView } from '@shared/cascade'
import type { ConfigFileSnapshot, ConfigPreview } from '@shared/config'
import { AGENT_COLORS, type IsolationMode, type PermissionMode } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { useFocusStore } from '@renderer/state/focusStore'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { errorMessage, machineApi } from '@renderer/lib/api'
import { AGENT_COLOR_LABEL, agentColor, agentColorVar } from '@renderer/lib/agentColors'
import { findAccount } from '@renderer/lib/account'
import { AGENT_EFFORT_LABELS, AGENT_PERMISSION_LABELS, PERMISSION_LABELS, isAlive } from '@renderer/lib/format'
import { agentProviderOf, modelOptions, permissionOptions, providerName } from '@renderer/lib/providers'
import { renamedTitle } from '@renderer/lib/newAgent'
import { levelConfigApi, machineLevels, repoTarget } from '@renderer/lib/settings/levels'
import { SECTION_LABELS, type SettingsSection } from '@renderer/lib/settings/sections'
import { diffRows } from '@renderer/lib/settings/diff'
import { fromEditorText, toEditorText } from '@renderer/lib/settings/text'
import { samePath } from '@renderer/lib/paths'
import { plural, type FocusSubject } from '@renderer/lib/focus'
import { serverKey, type ProjectRef } from '@renderer/lib/machines'
import { SERVER_STYLE, isServerActive } from '@renderer/lib/servers'
import { AgentGlyph } from '../ui/AgentGlyph'
import { Where } from '../ui/Where'
import { Select } from '../ui/Select'
import { CheckSmall, Chevron } from '../ui/UiIcons'
import { openTerminal, resumeSubject, sleepSubject } from './focusActions'
import type { FocusModel } from './useFocusModel'
import { RepoDocsSection } from './FocusDocs'
import { AssistSheet } from './FocusAssist'
import { Button } from '../ui/Button'
import { Sheet, SheetActions, SheetMessage, SheetNote, SheetRow, SheetSection } from '../ui/Sheet'

/** La hoja abierta («⋯» de la ficha o «Ajustes» del repo); null si ninguna. */
export function FocusSheet({ model }: { model: FocusModel }): React.JSX.Element | null {
  const sheet = useFocusStore((s) => s.sheet)
  if (!sheet) return null
  if (sheet.kind === 'assist') return <AssistSheet />
  if (sheet.kind === 'agent') {
    const subject = model.subjects.get(sheet.key)
    return subject ? <AgentSheet key={sheet.key} subject={subject} model={model} /> : null
  }
  return <RepoSheet key={`${sheet.project.machineId}|${sheet.project.path}`} project={sheet.project} model={model} />
}

/** «⋯» del agente: nombre, color, lo que usa, dormir o reanudar, eliminar y el enlace a los ajustes de su repo. */
function AgentSheet({ subject, model }: { subject: FocusSubject; model: FocusModel }): React.JSX.Element {
  const renameAgent = useStore((s) => s.renameAgent)
  const setAgentColor = useStore((s) => s.setAgentColor)
  const requestDelete = useStore((s) => s.requestDelete)
  const accounts = useStore((s) => (subject.machineId === s.localMachineId ? s.accounts : null))
  const setSheet = useFocusStore((s) => s.setSheet)
  const { record, runtime } = subject
  const [name, setName] = useState(record.title)
  const [msg, setMsg] = useState<string | null>(null)
  const provider = agentProviderOf(record) ?? 'claude'
  const project = { machineId: subject.machineId, path: record.projectPath }
  const address = model.addressOf(project)
  const color = agentColor(record)
  const account = accounts && accounts.accounts.length > 1 ? findAccount(accounts, record.accountId ?? null) : null
  const alive = runtime !== null && isAlive(runtime.status)
  const effort = runtime?.effort ?? record.effort
  const permission = record.permissionMode

  const rename = (): void => {
    const title = renamedTitle(name, record.title)
    if (!title) return
    void renameAgent(subject.key, title).then(() => setMsg(`Renombrado: ${record.title} → ${title}`))
  }

  return (
    <Sheet
      label={`Opciones de ${record.title}`}
      title={record.title}
      sub={<Where address={address} branch={record.branch} />}
      lead={<AgentGlyph record={record} size="sm" />}
      onClose={() => setSheet(null)}
    >
        <SheetSection>
          <SheetRow label="Nombre">
            <input
              type="text"
              value={name}
              aria-label="Nombre del agente"
              spellCheck={false}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') rename()
              }}
            />
          </SheetRow>
          <SheetRow label="Color">
            <span className="fx-swatches" role="radiogroup" aria-label="Color del agente">
              {AGENT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={c === color}
                  aria-label={AGENT_COLOR_LABEL[c]}
                  title={AGENT_COLOR_LABEL[c]}
                  className="fx-swatch"
                  style={{ '--fx-agent': agentColorVar(c) } as React.CSSProperties}
                  onClick={() => void setAgentColor(subject.key, c)}
                />
              ))}
            </span>
          </SheetRow>
          {model.multiProvider && <SheetRow label="IA">{providerName(provider)}</SheetRow>}
          <SheetRow label="Modelo">{runtime?.model ?? record.model ?? 'El de su CLI'}</SheetRow>
          <SheetRow label="Esfuerzo">{effort ? AGENT_EFFORT_LABELS[effort] : 'El de su CLI'}</SheetRow>
          {account && <SheetRow label="Cuenta">{account.name}</SheetRow>}
          <SheetRow label="Permisos">{permission ? AGENT_PERMISSION_LABELS[permission].split(' (')[0] : 'Los del repo'}</SheetRow>
          <SheetRow label="Rama">
            {record.branch ? (
              <>
                <code>{record.branch}</code>
                {record.worktree ? ' · en worktree' : ''}
              </>
            ) : (
              'La del repo'
            )}
          </SheetRow>
          <SheetNote>Modelo y esfuerzo se cambian en su terminal (/model, /effort); el resto se eligió al crearlo.</SheetNote>
          {msg && (
            <SheetMessage>
              <span className="fx-ok">
                <CheckSmall />
              </span>
              {msg}
            </SheetMessage>
          )}
        </SheetSection>
        <SheetSection>
          <SheetActions>
            <Button disabled={renamedTitle(name, record.title) === null} onClick={rename}>
              Renombrar
            </Button>
            {alive ? (
              <Button onClick={() => void sleepSubject(subject)}>
                Dormir
              </Button>
            ) : (
              <Button onClick={() => void resumeSubject(subject)}>
                Reanudar
              </Button>
            )}
            <Button variant="text" onClick={() => void openTerminal(subject)}>
              Abrir terminal
            </Button>
            <Button danger disabled={runtime?.status === 'running'} onClick={() => requestDelete(subject.key)}>
              Eliminar…
            </Button>
          </SheetActions>
          {runtime?.status === 'running' && <SheetNote>Para eliminarlo, duérmelo antes.</SheetNote>}
        </SheetSection>
        <SheetSection>
          <Button variant="link" onClick={() => setSheet({ kind: 'repo', project })}>
            Ajustes de {address.repo} <Chevron dir="right" />
          </Button>
        </SheetSection>
    </Sheet>
  )
}

/** Abre los Ajustes de hoy del repo (en Terminales, sobre la rejilla), en una sección si se da. */
function openFullSettings(project: ProjectRef, section?: SettingsSection): void {
  const state = useStore.getState()
  state.selectProject(project)
  useSettingsStore.getState().open(repoTarget(project, machineLevels(state.machines, project.machineId)), section ?? null)
  useFocusStore.getState().setSheet(null)
}

const MORE_SECTIONS: SettingsSection[] = ['account', 'limits', 'orchestrator', 'agents', 'skills', 'hooks', 'mcp']

/** Ajustes del repo en Foco: AGENTS.md (con diff), Nuevos agentes, Servidor y el enlace a los Ajustes completos. */
function RepoSheet({ project, model }: { project: ProjectRef; model: FocusModel }): React.JSX.Element {
  const [more, setMore] = useState(false)
  const address = model.addressOf(project)
  const count = [...model.subjects.values()].filter(
    (s) => s.machineId === project.machineId && samePath(s.record.projectPath, project.path, model.windowsOf(project.machineId))
  ).length
  return (
    <Sheet
      label={`Ajustes de ${address.repo}`}
      title={address.repo}
      sub={
        <>
          <Where address={address} /> · {plural(count, 'agente', 'agentes')}
        </>
      }
      onClose={() => useFocusStore.getState().setSheet(null)}
    >
        <AgentsMdSection project={project} />
        <NewAgentsSection project={project} />
        <ServerSection project={project} />
        <RepoDocsSection project={project} />
        <SheetSection>
          <button type="button" className="fx-disclose" aria-expanded={more} onClick={() => setMore((v) => !v)}>
            <Chevron dir={more ? 'up' : 'down'} /> Más ajustes
          </button>
          {more && (
            <ul className="fx-more-list">
              {MORE_SECTIONS.map((section) => (
                <li key={section}>
                  <Button variant="link" onClick={() => openFullSettings(project, section)}>
                    {SECTION_LABELS[section]} <Chevron dir="right" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SheetSection>
        <SheetSection>
          <Button variant="link" onClick={() => openFullSettings(project)}>
            Ajustes completos de {address.repo} <Chevron dir="right" />
          </Button>
        </SheetSection>
    </Sheet>
  )
}

/**
 * `AGENTS.md` del repo con los mismos servicios que Ajustes: leer, vista previa con diff y escritura atómica con la
 * huella de lo leído (si cambió en disco entretanto, main lo rechaza).
 */
function AgentsMdSection({ project }: { project: ProjectRef }): React.JSX.Element {
  const levels = useStore((s) => machineLevels(s.machines, project.machineId))
  const [snap, setSnap] = useState<ConfigFileSnapshot | null>(null)
  const [draft, setDraft] = useState('')
  const [preview, setPreview] = useState<ConfigPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const api = levelConfigApi(machineApi(project.machineId), { kind: 'repo', projectPath: project.path }, levels)
  const initial = snap ? toEditorText(snap.content) : null

  useEffect(() => {
    let cancelled = false
    levelConfigApi(machineApi(project.machineId), { kind: 'repo', projectPath: project.path }, levels)
      .read({ kind: 'agentsMd' })
      .then((s) => {
        if (cancelled) return
        setSnap(s)
        setDraft(toEditorText(s.content).text)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [project.machineId, project.path, levels, tick])

  const edit = snap && initial ? ({ kind: 'text', ref: snap.ref, content: fromEditorText(draft, initial.meta) } as const) : null
  const changed = initial !== null && draft !== initial.text

  return (
    <SheetSection>
      <h3>
        Instrucciones <code>AGENTS.md</code>
      </h3>
      {preview ? (
        <>
          {preview.changes.map((change) => (
            <div key={change.relPath} className="fx-diff" aria-label={`Cambios en ${change.relPath}`}>
              {diffRows(change.diff).map((row, i) => (
                <div key={i} className={row.kind === 'add' ? 'fx-add' : row.kind === 'remove' ? 'fx-del' : 'fx-ctx'}>
                  {row.marker} {row.text}
                </div>
              ))}
            </div>
          ))}
          {preview.errors.map((e) => (
            <SheetMessage key={e} error>
              {e}
            </SheetMessage>
          ))}
          {preview.warnings.map((w) => (
            <SheetNote key={w}>
              {w}
            </SheetNote>
          ))}
          <SheetActions>
            <Button
              variant="primary"
              disabled={!edit || preview.errors.length > 0 || preview.changes.length === 0}
              onClick={() => {
                if (!edit) return
                api
                  .apply(edit, preview.baseHashes)
                  .then(() => {
                    setPreview(null)
                    setSaved('AGENTS.md guardado. Los agentes lo leerán al empezar su próximo turno.')
                    setTick((t) => t + 1)
                  })
                  .catch((err: unknown) => setError(errorMessage(err)))
              }}
            >
              Guardar
            </Button>
            <Button variant="text" onClick={() => setPreview(null)}>
              Seguir editando
            </Button>
          </SheetActions>
        </>
      ) : (
        <>
          <textarea
            className="fx-editor"
            value={draft}
            disabled={!snap}
            spellCheck={false}
            aria-label="AGENTS.md"
            placeholder={snap && !snap.exists ? '# Instrucciones para todos los agentes de este repo…' : ''}
            onChange={(e) => {
              setDraft(e.target.value)
              setSaved(null)
            }}
          />
          <SheetActions>
            <Button
              disabled={!changed || !edit}
              onClick={() => {
                if (!edit) return
                setError(null)
                api
                  .preview(edit)
                  .then(setPreview)
                  .catch((err: unknown) => setError(errorMessage(err)))
              }}
            >
              Revisar y guardar
            </Button>
          </SheetActions>
        </>
      )}
      {error && <SheetMessage error>{error}</SheetMessage>}
      {saved ? (
        <SheetMessage>
          <span className="fx-ok">
            <CheckSmall />
          </span>
          {saved}
        </SheetMessage>
      ) : (
        <SheetNote>
          La leen todos los agentes de este repo, de Claude y de Grok, al empezar.
          {snap && !snap.exists ? ' Aún no existe: se creará al guardar.' : ''}
        </SheetNote>
      )}
    </SheetSection>
  )
}

const ISOLATION_LABEL: Record<IsolationMode, string> = { always: 'Sí', never: 'No', auto: 'Auto' }

/** «Nuevos agentes» del repo (cascada de niveles): modelo, permisos y si cada uno va en su worktree. */
function NewAgentsSection({ project }: { project: ProjectRef }): React.JSX.Element {
  const levels = useStore((s) => machineLevels(s.machines, project.machineId))
  const [view, setView] = useState<AgentDefaultsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const level = { kind: 'repo', projectPath: project.path } as const

  useEffect(() => {
    if (!levels) return
    let cancelled = false
    machineApi(project.machineId)
      .agentDefaults.get({ kind: 'repo', projectPath: project.path })
      .then((v) => {
        if (!cancelled) setView(v)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [levels, project.machineId, project.path])

  const set = (patch: Parameters<ReturnType<typeof machineApi>['agentDefaults']['set']>[1]['set']): void => {
    machineApi(project.machineId)
      .agentDefaults.set(level, { set: patch, unset: [] })
      .then(setView)
      .catch((err: unknown) => setError(errorMessage(err)))
  }

  if (!levels) {
    return (
      <SheetSection>
        <h3>Nuevos agentes</h3>
        <SheetNote>Esta máquina no tiene ajustes por repo: se eligen en Ajustes de la app.</SheetNote>
      </SheetSection>
    )
  }
  const resolved = view?.resolved
  const models = modelOptions('claude', null)
  return (
    <SheetSection>
      <h3>Nuevos agentes</h3>
      <SheetRow label="Modelo">
        <Select
          label="Modelo de los agentes nuevos"
          showLabel={false}
          disabled={!resolved}
          value={resolved?.model ?? ''}
          options={models.filter((o) => o.value !== '__custom__').map((o) => ({ value: o.value, label: o.label }))}
          onChange={(v) => set({ model: v || null })}
        />
      </SheetRow>
      <SheetRow label="Permisos">
        <Select
          label="Permisos de los agentes nuevos"
          showLabel={false}
          disabled={!resolved}
          value={resolved?.permissionMode ?? ''}
          options={[
            { value: '', label: 'Los del repo' },
            ...permissionOptions('claude').map((mode) => ({
              value: mode,
              label: PERMISSION_LABELS[mode as PermissionMode]?.split(' (')[0] ?? mode
            }))
          ]}
          onChange={(v) => set({ permissionMode: (v || null) as PermissionMode | null })}
        />
      </SheetRow>
      <SheetRow label="Cada uno en su worktree">
        <span className="fx-seg">
          {(['always', 'never', 'auto'] as const).map((mode) => (
            <button key={mode} type="button" aria-pressed={resolved?.isolation === mode} disabled={!resolved} onClick={() => set({ isolation: mode })}>
              {ISOLATION_LABEL[mode]}
            </button>
          ))}
        </span>
      </SheetRow>
      {error && <SheetMessage error>{error}</SheetMessage>}
      <SheetNote>Solo para este repo. Auto: en worktree si ya hay otro agente trabajando en él.</SheetNote>
    </SheetSection>
  )
}

/** Servidor de desarrollo del repo: arrancar, parar, abrir y ver su registro (en Terminales). */
function ServerSection({ project }: { project: ProjectRef }): React.JSX.Element {
  const servers = useStore(
    useShallow((s) =>
      s.servers.filter(
        (sv) => sv.machineId === project.machineId && samePath(sv.config.projectPath, project.path, s.windowsOf(project.machineId))
      )
    )
  )
  const startServer = useStore((s) => s.startServer)
  const stopServer = useStore((s) => s.stopServer)
  const openServer = useStore((s) => s.openServer)
  const showServerLogs = useStore((s) => s.showServerLogs)
  return (
    <SheetSection>
      <h3>Servidor</h3>
      {servers.length === 0 && (
        <SheetNote>
          Este repo no tiene servidor de desarrollo.{' '}
          <Button variant="link" onClick={() => openFullSettings(project)}>
            Configurarlo en Terminales
          </Button>
        </SheetNote>
      )}
      {servers.map((server) => {
        const key = serverKey(server)
        const { status, port } = server.runtime
        const active = isServerActive(status)
        return (
          <div key={key}>
            <SheetRow label={<code>{server.config.command}</code>}>
              {SERVER_STYLE[status].label}
              {port !== null && status === 'up' ? ` · localhost:${port}` : ''}
            </SheetRow>
            <SheetActions>
              {active ? (
                <Button disabled={status === 'stopping'} onClick={() => void stopServer(key)}>
                  Parar
                </Button>
              ) : (
                <Button onClick={() => void startServer(key)}>
                  Arrancar
                </Button>
              )}
              {port !== null && status === 'up' && (
                <Button variant="text" onClick={() => void openServer(key)}>
                  Abrir
                </Button>
              )}
              <Button variant="text" onClick={() => showServerLogs(key)}>
                Ver registro
              </Button>
            </SheetActions>
          </div>
        )
      })}
    </SheetSection>
  )
}
