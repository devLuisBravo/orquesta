// Accesos a Docs desde Foco (`docs/rediseno/05-documentacion.md` §D8): la sección «Docs» de la hoja del repo, «Escribió
// docs/…» en la ficha del agente y «Abrir docs» en «Para». Solo con anfitriones que anuncian `CAP_DOCS`.
import { useEffect, useState } from 'react'
import { DOCS_DEFAULT_DIR, docRelInRepoDocs, docsLevelKey, isMarkdownRel, openTaskCount } from '@shared/docs'
import type { DocsLevel, DocsRootInfo } from '@shared/docs'
import { hasDocs } from '@shared/protocol'
import type { TurnDigest } from '@shared/turn'
import { errorMessage, machineApi } from '@renderer/lib/api'
import type { ProjectRef } from '@renderer/lib/machines'
import { useFocusStore } from '@renderer/state/focusStore'
import { useStore } from '@renderer/state/store'
import { openDocsAt, useDocsStore } from '@renderer/state/docsStore'
import { Button } from '../ui/Button'
import { SheetMessage, SheetSection } from '../ui/Sheet'

/** Como mucho se leen tantas notas para contar sus tareas abiertas. */
const COUNT_MAX_FILES = 40

export function useMachineHasDocs(machineId: string): boolean {
  return useStore((s) => hasDocs(s.machines.find((m) => m.machineId === machineId)?.hostCaps))
}

function repoLevel(project: ProjectRef): DocsLevel {
  return { kind: 'repo', projectPath: project.path }
}

/** La raíz de docs de un repo en esa máquina (de las ya cargadas; si no, las pide). */
function useRepoRoot(project: ProjectRef, enabled: boolean): DocsRootInfo | null | undefined {
  const roots = useDocsStore((s) => s.roots[project.machineId])
  useEffect(() => {
    if (enabled && !roots) void useDocsStore.getState().loadRoots(project.machineId)
  }, [enabled, roots, project.machineId])
  if (!roots) return undefined
  const key = docsLevelKey(repoLevel(project)).toLowerCase()
  return roots.find((r) => r.key.toLowerCase() === key) ?? null
}

/** Sección «Docs» de la hoja del repo: `docs/` · «3 tareas abiertas» y «Abrir docs» (o «Crear docs/»). */
export function RepoDocsSection({ project }: { project: ProjectRef }): React.JSX.Element | null {
  const enabled = useMachineHasDocs(project.machineId)
  const root = useRepoRoot(project, enabled)
  const [open, setOpen] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!root?.exists) return
    let alive = true
    const api = machineApi(project.machineId)
    void (async () => {
      try {
        const tree = await api.docs.tree(root.level)
        const files = tree.entries.filter((e) => e.kind === 'file' && isMarkdownRel(e.rel)).slice(0, COUNT_MAX_FILES)
        let count = 0
        for (const f of files) {
          const doc = await api.docs.read(root.level, f.rel).catch(() => null)
          if (doc) count += openTaskCount(doc.content)
        }
        if (alive) setOpen(count)
      } catch (err) {
        if (alive) setError(errorMessage(err))
      }
    })()
    return () => {
      alive = false
    }
  }, [root, project.machineId])

  if (!enabled || root === undefined || root === null) return null
  const label = root.dirLabel ?? `${DOCS_DEFAULT_DIR}/`
  return (
    <SheetSection>
      <h3>Docs</h3>
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 text-muted">
          <code>{label}</code>
          {root.exists && open !== null && ` · ${open === 1 ? '1 tarea abierta' : `${open} tareas abiertas`}`}
          {!root.exists && ' · aún no existe'}
        </span>
        {root.exists ? (
          <Button size="sm" onClick={() => openDocsAt(project.machineId, root.level)}>
            Abrir docs
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={() =>
              void useDocsStore
                .getState()
                .createRoot(project.machineId, root.level)
                .then(() => openDocsAt(project.machineId, root.level))
            }
          >
            Crear {label}
          </Button>
        )}
      </div>
      {error && <SheetMessage error>{error}</SheetMessage>}
    </SheetSection>
  )
}

/** «Escribió docs/handoffs/x.md · Abrir»: los `.md` del turno que caen dentro de la carpeta de docs del repo. */
export function DocsWritten({ machineId, projectPath, digest }: {
  machineId: string
  projectPath: string
  digest: TurnDigest | null
}): React.JSX.Element | null {
  const project = { machineId, path: projectPath }
  const enabled = useMachineHasDocs(machineId)
  const root = useRepoRoot(project, enabled && digest !== null && digest.files.length > 0)
  if (!enabled || !digest) return null
  const dir = root?.settings.dir ?? DOCS_DEFAULT_DIR
  const written = digest.files
    .filter((f) => f.change !== 'deleted')
    .map((f) => ({ path: f.path, rel: docRelInRepoDocs(f.path, dir) }))
    .filter((f): f is { path: string; rel: string } => f.rel !== null)
    .slice(0, 3)
  if (written.length === 0) return null
  return (
    <ul className="fx-facts">
      {written.map((f) => (
        <li key={f.path} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate">
            Escribió <code>{f.path}</code>
          </span>
          <Button variant="link" onClick={() => openDocsAt(machineId, root?.level ?? repoLevel(project), f.rel)}>
            Abrir
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** «Abrir docs» junto a un repo en «Para» (acción secundaria: no cambia el destinatario). */
export function PickerDocsButton({ machineId, path, name }: { machineId: string; path: string; name: string }): React.JSX.Element | null {
  const enabled = useMachineHasDocs(machineId)
  if (!enabled) return null
  return (
    <button
      type="button"
      className="ui-link ml-auto text-[12px]"
      aria-label={`Abrir docs de ${name}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        useFocusStore.getState().setPickerOpen(false)
        openDocsAt(machineId, { kind: 'repo', projectPath: path })
      }}
    >
      Abrir docs
    </button>
  )
}
