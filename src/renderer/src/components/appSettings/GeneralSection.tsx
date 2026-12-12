import { Fragment, useEffect, useState } from 'react'
import type { GithubStatus } from '@shared/github'
import type { TailscaleResult } from '@shared/types'
import { getApi } from '@renderer/lib/api'
import { useStore } from '@renderer/state/store'
import { useUpdateStore } from '@renderer/state/updateStore'
import { isInstalling, updateStatusText } from '@renderer/lib/updateInstall'
import { versionRows, type VersionState } from '@renderer/lib/versions'
import { VOICE_LANGUAGE_OPTIONS, voiceLanguageFromValue, voiceLanguageValue } from '@renderer/lib/voiceLanguage'
import { UpdateActions } from '../UpdateBanner'
import { smallButton } from '../settings/ui'
import { Tooltip } from '../ui/Tooltip'
import { Block, rowSelect, SectionFrame, SettingRow, Switch } from './parts'
import { SummaryCard } from './SummaryCard'

const updatePrimary =
  'rounded border border-accent bg-accent px-2.5 py-1 font-medium text-bg hover:bg-accent/85 disabled:cursor-default disabled:opacity-80 tabular-nums'
const updateSecondary = smallButton

const VERSION_CLASS: Record<VersionState, string> = {
  version: 'text-fg tabular-nums',
  installed: 'text-muted',
  missing: 'text-dim',
  pending: 'text-dim'
}

/** GitHub CLI y Tailscale de este equipo, preguntados al abrir la sección (null mientras no se sepa). */
function useToolStatus(): { github: GithubStatus | null; tailscale: TailscaleResult | null } {
  const [github, setGithub] = useState<GithubStatus | null>(null)
  const [tailscale, setTailscale] = useState<TailscaleResult | null>(null)

  useEffect(() => {
    let alive = true
    const api = getApi()
    // Al instalar `gh` (p. ej. con «Conectar GitHub» de arriba) llega el estado nuevo, con su versión.
    const offChanged = api.github.onChanged((next) => alive && setGithub(next))
    api.github
      .status()
      .then((next) => alive && setGithub(next))
      .catch(() => undefined)
    api.thisMachine
      .tailscale()
      .then((next) => alive && setTailscale(next))
      .catch(() => undefined)
    return () => {
      alive = false
      offChanged()
    }
  }, [])

  return { github, tailscale }
}

/** Orquesta, la herramienta de cada proveedor de IA, GitHub CLI y Tailscale de este equipo. */
function VersionsCard(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const { github, tailscale } = useToolStatus()
  return (
    <Block title="Versiones">
      <dl className="grid grid-cols-[148px_1fr] gap-x-4 gap-y-1.5 select-text">
        {versionRows({ appInfo, github, tailscale }).map((row) => (
          <Fragment key={row.id}>
            <dt className="text-muted">{row.name}</dt>
            <dd className={VERSION_CLASS[row.state]}>{row.text}</dd>
          </Fragment>
        ))}
      </dl>
    </Block>
  )
}

function UpdatesCard(): React.JSX.Element {
  const checkUpdates = useStore((s) => s.clientPrefs.checkUpdates)
  const updateClientPrefs = useStore((s) => s.updateClientPrefs)
  const result = useUpdateStore((s) => s.result)
  const checking = useUpdateStore((s) => s.checking)
  const check = useUpdateStore((s) => s.check)
  const install = useUpdateStore((s) => s.install)
  const status = checking ? 'Buscando…' : updateStatusText(result)
  const tone = result?.error && !checking ? 'text-warn' : result?.update && !checking ? 'text-accent' : 'text-dim'

  return (
    <Block title="Actualizaciones">
      <SettingRow title="Buscar al arrancar" tip="Al abrir Orquesta, mira si hay una versión nueva.">
        <Switch
          label="Buscar actualizaciones al arrancar"
          checked={checkUpdates}
          onChange={(checked) => updateClientPrefs({ checkUpdates: checked })}
        />
      </SettingRow>
      <SettingRow title="Comprobar">
        <Tooltip content="Comprueba si hay una versión más nueva.">
          <button
            type="button"
            className={smallButton}
            disabled={checking || isInstalling(install)}
            onClick={() => void check()}
          >
            Buscar ahora
          </button>
        </Tooltip>
        {status && <span className={`min-w-0 break-words ${tone}`}>{status}</span>}
      </SettingRow>
      {result?.update && !checking && (
        <div className="flex flex-wrap items-center gap-1.5 pl-[164px]">
          <UpdateActions primaryClass={updatePrimary} secondaryClass={updateSecondary} />
        </div>
      )}
      {install.phase === 'error' && install.error && (
        <span role="alert" className="text-[11px] text-danger select-text">
          No se pudo actualizar: {install.error}
        </span>
      )}
    </Block>
  )
}

function VoiceLanguageCard(): React.JSX.Element {
  const voiceLanguage = useStore((s) => s.hostSettings.voiceLanguage)
  const updateHostSettings = useStore((s) => s.updateHostSettings)
  const value = voiceLanguageValue(voiceLanguage)
  const known = VOICE_LANGUAGE_OPTIONS.some((o) => o.value === value)

  return (
    <Block title="Idioma">
      <SettingRow
        title="Idioma del dictado"
        tip="El de la voz y también el idioma en que te responden los agentes de Orquesta."
      >
        <select
          aria-label="Idioma del dictado"
          className={rowSelect}
          value={value}
          onChange={(e) => updateHostSettings({ voiceLanguage: voiceLanguageFromValue(e.target.value) })}
        >
          {VOICE_LANGUAGE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
          {!known && <option value={value}>{value}</option>}
        </select>
      </SettingRow>
    </Block>
  )
}

// «Parar este equipo» está en Ajustes → Máquinas (`MachinesSection.tsx`).
export function GeneralSection(): React.JSX.Element {
  return (
    <SectionFrame title="General">
      <SummaryCard />
      <VersionsCard />
      <UpdatesCard />
      <VoiceLanguageCard />
    </SectionFrame>
  )
}
