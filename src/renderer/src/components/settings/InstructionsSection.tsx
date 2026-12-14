// «Instrucciones»: `AGENTS.md` del nivel, común a todas las IAs, con el editor y la vista previa de CLAUDE.md. Si el
// nivel aún tiene sus instrucciones en un CLAUDE.md propio, un aviso con «Pasar a AGENTS.md» (vista previa y diff).
import { useState } from 'react'
import type { CascadeView, ConfigLevel } from '@shared/cascade'
import type { ConfigOverview } from '@shared/config'
import type { ProviderId } from '@shared/providers'
import { sectionReaders, showMigrateNotice } from '@renderer/lib/settings/sections'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { LayoutSegmented, MarkdownFileEditor, type MarkdownLayout } from './ClaudeMdSection'
import { InheritedClaudeMd } from './Inherited'
import { ProviderChips } from './ProviderChips'
import { SectionHeader, smallButton } from './ui'

const TIP: Record<ConfigLevel['kind'], string> = {
  repo: 'Las leen todas tus IAs. Se versiona.',
  space: 'Para todos los repos del space.',
  machine: 'Para todos los agentes de la máquina.'
}

const WHO: Record<ConfigLevel['kind'], string> = { repo: 'Este repo', space: 'Este space', machine: 'Esta máquina' }

export function InstructionsSection({
  level,
  overview,
  cascade,
  providers
}: {
  level: ConfigLevel
  overview: ConfigOverview
  cascade: CascadeView | null
  /** Las IAs que tienes (para los chips). */
  providers: readonly ProviderId[]
}): React.JSX.Element {
  const [layout, setLayout] = useState<MarkdownLayout>('split')
  const requestSave = useSettingsStore((s) => s.requestSave)

  function migrate(): void {
    void requestSave(level, { kind: 'migrateToAgentsMd' }, { title: 'Pasar a AGENTS.md', confirmLabel: 'Pasar' })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Instrucciones"
        tip={TIP[level.kind]}
        subtitle={
          <span className="flex items-center gap-2">
            <span className="font-mono">AGENTS.md</span>
            <ProviderChips readers={sectionReaders('instructions', providers)} />
          </span>
        }
      >
        <LayoutSegmented value={layout} onChange={setLayout} />
      </SectionHeader>
      {showMigrateNotice(overview) && (
        <div
          role="status"
          className="mx-6 mt-3 flex items-center gap-3 rounded-md border border-l-2 border-warn/40 bg-warn/10 px-3.5 py-2 text-warn"
        >
          <span className="min-w-0 flex-1 truncate">
            {WHO[level.kind]} tiene sus instrucciones en <span className="font-mono">CLAUDE.md</span>, que solo lee Claude
          </span>
          <button type="button" className={smallButton} onClick={migrate}>
            Pasar a AGENTS.md
          </button>
        </div>
      )}
      <InheritedClaudeMd cascade={cascade} file="AGENTS.md" />
      <MarkdownFileEditor key="agentsMd" level={level} fileRef={{ kind: 'agentsMd' }} layout={layout} />
    </div>
  )
}
