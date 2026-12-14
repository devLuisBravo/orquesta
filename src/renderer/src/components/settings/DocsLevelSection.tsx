// «Docs» en los ajustes del repo, del space y del equipo (`docs/rediseno/05-documentacion.md` §D2, paso 10): la carpeta
// de docs del nivel y, apagadas por defecto, «Decir a los agentes dónde están los docs» (una línea fija en su prompt)
// y «y darles acceso» (`--add-dir`, solo space y equipo). Todo lo guarda el anfitrión de la máquina, nunca el repo.
import { useEffect, useState } from 'react'
import type { ConfigLevel } from '@shared/cascade'
import { DOCS_DEFAULT_DIR, docsAgentLine, docsLevelKey, validDocRel } from '@shared/docs'
import type { DocsRootInfo } from '@shared/docs'
import { errorMessage, getApi, machineApi } from '@renderer/lib/api'
import { useStore } from '@renderer/state/store'
import { useDocsStore } from '@renderer/state/docsStore'
import { Block, SectionFrame, SettingRow, Switch } from '../appSettings/parts'
import { Button } from '../ui/Button'
import { Notice } from './ui'

export function DocsLevelSection({ machineId, level }: { machineId: string; level: ConfigLevel }): React.JSX.Element {
  const [root, setRoot] = useState<DocsRootInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dir, setDir] = useState('')
  const [busy, setBusy] = useState(false)
  const local = useStore((s) => s.localMachineId === machineId)
  const api = machineApi(machineId)

  const levelKeyText = docsLevelKey(level)

  function show(roots: DocsRootInfo[]): void {
    const found = roots.find((r) => r.key.toLowerCase() === levelKeyText.toLowerCase()) ?? null
    setRoot(found)
    setDir(found?.settings.dir ?? '')
    setError(found ? null : 'No se encuentra este nivel en esa máquina.')
  }

  async function load(): Promise<void> {
    try {
      show((await api.docs.roots()).roots)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  useEffect(() => {
    let alive = true
    machineApi(machineId)
      .docs.roots()
      .then(({ roots }) => {
        if (alive) show(roots)
      })
      .catch((err: unknown) => {
        if (alive) setError(errorMessage(err))
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machineId, levelKeyText])

  async function apply(patch: { dir?: string | null; tellAgents?: boolean; grantAccess?: boolean }): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await api.docs.setLevel(level, patch)
      await load()
      void useDocsStore.getState().loadRoots(machineId)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function pickMachineDir(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await getApi().docs.pickMachineDir()
      await load()
      void useDocsStore.getState().loadRoots(machineId)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (!root) {
    return (
      <SectionFrame title="Docs">
        {error ? <Notice tone="error">{error}</Notice> : <p className="text-dim">Cargando…</p>}
      </SectionFrame>
    )
  }

  const settings = root.settings
  const own = level.kind !== 'machine'
  const trimmed = dir.trim().replace(/\/+$/, '')
  const dirValid = trimmed === '' || trimmed === '.' || validDocRel(trimmed)
  const dirChanged = (trimmed === '' ? null : trimmed) !== settings.dir
  const preview = docsAgentLine([
    {
      kind: level.kind,
      path: level.kind === 'repo' ? (settings.dir ?? DOCS_DEFAULT_DIR) : (root.dirLabel ?? '…')
    }
  ])
  const absoluteHint = level.kind === 'space' ? 'en la línea va su ruta completa' : null

  return (
    <SectionFrame title="Docs" subtitle="Notas en Markdown que leéis tú y tus agentes. Se ven en la vista Docs (Ctrl+4).">
      {error && <Notice tone="error">{error}</Notice>}
      <Block title="Carpeta de docs">
        {own ? (
          <SettingRow
            title={level.kind === 'repo' ? 'Dentro del repo' : 'Dentro del space'}
            help={
              level.kind === 'space'
                ? 'Relativa a la carpeta del space. «.» usa la carpeta entera (sin listar sus repos).'
                : 'Relativa a la carpeta del repo. Vacía = docs.'
            }
          >
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (dirValid && dirChanged) void apply({ dir: trimmed === '' ? null : trimmed })
              }}
            >
              <input
                aria-label="Carpeta de docs"
                className="ui-input ui-input--mono w-48"
                placeholder={DOCS_DEFAULT_DIR}
                value={dir}
                aria-invalid={!dirValid}
                onChange={(e) => setDir(e.target.value)}
              />
              <Button size="sm" type="submit" disabled={busy || !dirValid || !dirChanged}>
                Guardar
              </Button>
            </form>
          </SettingRow>
        ) : (
          <SettingRow title="Carpeta del equipo" help="Por ejemplo, tu bóveda de Obsidian. Nunca dentro de los datos de Orquesta ni de las cuentas.">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[12px] text-muted select-text">{root.dirLabel ?? 'Ninguna'}</span>
              {local ? (
                <Button size="sm" disabled={busy} onClick={() => void pickMachineDir()}>
                  {root.dirLabel ? 'Cambiar…' : 'Elegir carpeta…'}
                </Button>
              ) : (
                <span className="text-[12px] text-dim">Elígela desde ese equipo.</span>
              )}
              {root.dirLabel && (
                <Button size="sm" variant="text" disabled={busy} onClick={() => void apply({ dir: null })}>
                  Quitar
                </Button>
              )}
            </div>
          </SettingRow>
        )}
        {root.dirLabel && !root.exists && <p className="text-[12px] text-dim">Esa carpeta aún no existe. Créala desde la vista Docs.</p>}
      </Block>
      <Block title="Los agentes">
        <SettingRow
          title="Decir a los agentes dónde están los docs"
          help={preview ? `Añade una línea a su prompt: «${preview}»${absoluteHint ? ` (${absoluteHint})` : ''}.` : undefined}
        >
          <Switch
            label="Decir a los agentes dónde están los docs"
            checked={settings.tellAgents}
            disabled={busy}
            onChange={(checked) => void apply({ tellAgents: checked })}
          />
        </SettingRow>
        {level.kind !== 'repo' && (
          <SettingRow
            title="Y darles acceso"
            help="Pasa la carpeta con --add-dir: Claude no pedirá permiso para leerla. Sin esto, lo pide la primera vez."
          >
            <Switch
              label="Y darles acceso"
              checked={settings.grantAccess}
              disabled={busy}
              onChange={(checked) => void apply({ grantAccess: checked })}
            />
          </SettingRow>
        )}
        <p className="text-[12px] text-dim">Apagado, no se añade nada: los agentes encuentran los docs del repo con un vistazo a su carpeta.</p>
      </Block>
    </SectionFrame>
  )
}
