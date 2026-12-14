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
import { AgentAvatar } from './AgentAvatar'
import { FocusWhere } from './FocusWhere'
import { FxSelect } from './FxSelect'
import { CheckSmall, Chevron, CloseSmall } from './FocusIcons'
import { openTerminal, resumeSubject, sleepSubject } from './focusActions'
import type { FocusModel } from './useFocusModel'

function Row({ k, children }: { k: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="fx-sh-row">
      <span className="fx-k">{k}</span>
      <span className="fx-v">{children}</span>
    </div>
  )
}

function SheetHead({ title, sub, avatar }: { title: string; sub: React.ReactNode; avatar?: React.ReactNode }): React.JSX.Element {
  const setSheet = useFocusStore((s) => s.setSheet)
  return (
    <div className="fx-sh-head">
      {avatar}
      <div className="fx-grow">
        <h2>{title}</h2>
        <div className="fx-sub">{sub}</div>
      </div>
      <button type="button" className="fx-icon-btn" title="Cerrar" aria-label="Cerrar hoja" onClick={() => setSheet(null)}>
        <CloseSmall />
      </button>
    </div>
  )
}

/** La hoja abierta («⋯» de la ficha o «Ajustes» del repo); null si ninguna. */
export function FocusSheet({ model }: { model: FocusModel }): React.JSX.Element | null {
  const sheet = useFocusStore((s) => s.sheet)
  if (!sheet) return null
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
    <aside className="fx-sheet" aria-label={`Opciones de ${record.title}`}>
      <SheetHead
        title={record.title}
        sub={<FocusWhere address={address} branch={record.branch} />}
        avatar={<AgentAvatar record={record} size="sm" />}
      />
      <div className="fx-sh-body">
        <section className="fx-sh-sec">
          <Row k="Nombre">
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
          </Row>
          <Row k="Color">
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
          </Row>
          {model.multiProvider && <Row k="IA">{providerName(provider)}</Row>}
          <Row k="Modelo">{runtime?.model ?? record.model ?? 'El de su CLI'}</Row>
          <Row k="Esfuerzo">{effort ? AGENT_EFFORT_LABELS[effort] : 'El de su CLI'}</Row>
          {account && <Row k="Cuenta">{account.name}</Row>}
          <Row k="Permisos">{permission ? AGENT_PERMISSION_LABELS[permission].split(' (')[0] : 'Los del repo'}</Row>
          <Row k="Rama">
            {record.branch ? (
              <>
                <code>{record.branch}</code>
                {record.worktree ? ' · en worktree' : ''}
              </>
            ) : (
              'La del repo'
            )}
          </Row>
          <p className="fx-sh-note">Modelo y esfuerzo se cambian en su terminal (/model, /effort); el resto se eligió al crearlo.</p>
          {msg && (
            <p className="fx-sh-msg">
              <span className="fx-ok">
                <CheckSmall />
              </span>
              {msg}
            </p>
          )}
        </section>
        <section className="fx-sh-sec">
          <div className="fx-sh-actions">
            <button type="button" className="fx-btn" disabled={renamedTitle(name, record.title) === null} onClick={rename}>
              Renombrar
            </button>
            {alive ? (
              <button type="button" className="fx-btn" onClick={() => void sleepSubject(subject)}>
                Dormir
              </button>
            ) : (
              <button type="button" className="fx-btn" onClick={() => void resumeSubject(subject)}>
                Reanudar
              </button>
            )}
            <button type="button" className="fx-btn fx-quiet" onClick={() => void openTerminal(subject)}>
              Abrir terminal
            </button>
            <button type="button" className="fx-btn fx-danger" disabled={runtime?.status === 'running'} onClick={() => requestDelete(subject.key)}>
              Eliminar…
            </button>
          </div>
          {runtime?.status === 'running' && <p className="fx-sh-note">Para eliminarlo, duérmelo antes.</p>}
        </section>
        <section className="fx-sh-sec">
          <button type="button" className="fx-link" onClick={() => setSheet({ kind: 'repo', project })}>
            Ajustes de {address.repo} <Chevron dir="right" />
          </button>
        </section>
      </div>
    </aside>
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
    <aside className="fx-sheet" aria-label={`Ajustes de ${address.repo}`}>
      <SheetHead
        title={address.repo}
        sub={
          <>
            <FocusWhere address={address} /> · {plural(count, 'agente', 'agentes')}
          </>
        }
      />
      <div className="fx-sh-body">
        <AgentsMdSection project={project} />
        <NewAgentsSection project={project} />
        <ServerSection project={project} />
        <section className="fx-sh-sec">
          <button type="button" className="fx-disclose" aria-expanded={more} onClick={() => setMore((v) => !v)}>
            <Chevron dir={more ? 'up' : 'down'} /> Más ajustes
          </button>
          {more && (
            <ul className="fx-more-list">
              {MORE_SECTIONS.map((section) => (
                <li key={section}>
                  <button type="button" className="fx-link" onClick={() => openFullSettings(project, section)}>
                    {SECTION_LABELS[section]} <Chevron dir="right" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="fx-sh-sec">
          <button type="button" className="fx-link" onClick={() => openFullSettings(project)}>
            Ajustes completos de {address.repo} <Chevron dir="right" />
          </button>
        </section>
      </div>
    </aside>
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
    <section className="fx-sh-sec">
      <h3>
        Instrucciones <span className="fx-mono">AGENTS.md</span>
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
            <p key={e} className="fx-sh-msg fx-bad">
              {e}
            </p>
          ))}
          {preview.warnings.map((w) => (
            <p key={w} className="fx-sh-note">
              {w}
            </p>
          ))}
          <div className="fx-sh-actions">
            <button
              type="button"
              className="fx-btn fx-primary"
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
            </button>
            <button type="button" className="fx-btn fx-quiet" onClick={() => setPreview(null)}>
              Seguir editando
            </button>
          </div>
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
          <div className="fx-sh-actions">
            <button
              type="button"
              className="fx-btn"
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
            </button>
          </div>
        </>
      )}
      {error && <p className="fx-sh-msg fx-bad">{error}</p>}
      {saved ? (
        <p className="fx-sh-msg">
          <span className="fx-ok">
            <CheckSmall />
          </span>
          {saved}
        </p>
      ) : (
        <p className="fx-sh-note">
          La leen todos los agentes de este repo, de Claude y de Grok, al empezar.
          {snap && !snap.exists ? ' Aún no existe: se creará al guardar.' : ''}
        </p>
      )}
    </section>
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
      <section className="fx-sh-sec">
        <h3>Nuevos agentes</h3>
        <p className="fx-sh-note">Esta máquina no tiene ajustes por repo: se eligen en Ajustes de la app.</p>
      </section>
    )
  }
  const resolved = view?.resolved
  const models = modelOptions('claude', null)
  return (
    <section className="fx-sh-sec">
      <h3>Nuevos agentes</h3>
      <Row k="Modelo">
        <FxSelect
          label="Modelo de los agentes nuevos"
          showLabel={false}
          disabled={!resolved}
          value={resolved?.model ?? ''}
          options={models.filter((o) => o.value !== '__custom__').map((o) => ({ value: o.value, label: o.label }))}
          onChange={(v) => set({ model: v || null })}
        />
      </Row>
      <Row k="Permisos">
        <FxSelect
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
      </Row>
      <Row k="Cada uno en su worktree">
        <span className="fx-seg">
          {(['always', 'never', 'auto'] as const).map((mode) => (
            <button key={mode} type="button" aria-pressed={resolved?.isolation === mode} disabled={!resolved} onClick={() => set({ isolation: mode })}>
              {ISOLATION_LABEL[mode]}
            </button>
          ))}
        </span>
      </Row>
      {error && <p className="fx-sh-msg fx-bad">{error}</p>}
      <p className="fx-sh-note">Solo para este repo. Auto: en worktree si ya hay otro agente trabajando en él.</p>
    </section>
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
    <section className="fx-sh-sec">
      <h3>Servidor</h3>
      {servers.length === 0 && (
        <p className="fx-sh-note">
          Este repo no tiene servidor de desarrollo.{' '}
          <button type="button" className="fx-link" onClick={() => openFullSettings(project)}>
            Configurarlo en Terminales
          </button>
        </p>
      )}
      {servers.map((server) => {
        const key = serverKey(server)
        const { status, port } = server.runtime
        const active = isServerActive(status)
        return (
          <div key={key}>
            <Row k={<code>{server.config.command}</code>}>
              {SERVER_STYLE[status].label}
              {port !== null && status === 'up' ? ` · localhost:${port}` : ''}
            </Row>
            <div className="fx-sh-actions">
              {active ? (
                <button type="button" className="fx-btn" disabled={status === 'stopping'} onClick={() => void stopServer(key)}>
                  Parar
                </button>
              ) : (
                <button type="button" className="fx-btn" onClick={() => void startServer(key)}>
                  Arrancar
                </button>
              )}
              {port !== null && status === 'up' && (
                <button type="button" className="fx-btn fx-quiet" onClick={() => void openServer(key)}>
                  Abrir
                </button>
              )}
              <button type="button" className="fx-btn fx-quiet" onClick={() => showServerLogs(key)}>
                Ver registro
              </button>
            </div>
          </div>
        )
      })}
    </section>
  )
}
