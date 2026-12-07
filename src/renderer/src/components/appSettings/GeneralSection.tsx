import { useStore } from '@renderer/state/store'
import { useUpdateStore } from '@renderer/state/updateStore'
import { isInstalling, updateStatusText } from '@renderer/lib/updateInstall'
import { VOICE_LANGUAGE_OPTIONS, voiceLanguageFromValue, voiceLanguageValue } from '@renderer/lib/voiceLanguage'
import { UpdateActions } from '../UpdateBanner'
import { Card, smallButton } from '../settings/ui'
import { rowSelect, SectionFrame, SettingRow } from './parts'

const updatePrimary =
  'rounded border border-accent bg-accent px-2.5 py-1 font-medium text-bg hover:bg-accent/85 disabled:cursor-default disabled:opacity-80 tabular-nums'
const updateSecondary = smallButton

function VersionsCard(): React.JSX.Element {
  const appInfo = useStore((s) => s.appInfo)
  const claudeVersion = appInfo?.claudeVersion?.split(' ')[0] ?? null
  return (
    <Card title="Versiones">
      <dl className="grid grid-cols-[120px_1fr] gap-x-4 gap-y-1.5 select-text">
        <dt className="text-dim">Orquesta</dt>
        <dd className="text-fg tabular-nums">{appInfo?.appVersion ?? '—'}</dd>
        <dt className="text-dim">Claude Code</dt>
        <dd className={claudeVersion ? 'text-fg tabular-nums' : 'text-warn'}>
          {claudeVersion ?? (appInfo ? 'no encontrado' : '—')}
        </dd>
      </dl>
    </Card>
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
    <Card title="Actualizaciones">
      <SettingRow title="Buscar al arrancar" help="Al abrir Orquesta, mira si hay una versión nueva.">
        <input
          type="checkbox"
          aria-label="Buscar actualizaciones al arrancar"
          checked={checkUpdates}
          onChange={(e) => updateClientPrefs({ checkUpdates: e.target.checked })}
        />
      </SettingRow>
      <SettingRow
        title="Buscar ahora"
        help={<span className={`break-words ${tone}`}>{status ?? 'Comprueba si hay una versión más nueva.'}</span>}
      >
        <button
          type="button"
          className={smallButton}
          disabled={checking || isInstalling(install)}
          onClick={() => void check()}
        >
          Buscar ahora
        </button>
      </SettingRow>
      {result?.update && !checking && (
        <div className="flex flex-wrap items-center gap-1.5">
          <UpdateActions primaryClass={updatePrimary} secondaryClass={updateSecondary} />
        </div>
      )}
      {install.phase === 'error' && install.error && (
        <span className="text-[11px] text-danger select-text">No se pudo actualizar: {install.error}</span>
      )}
    </Card>
  )
}

function VoiceLanguageCard(): React.JSX.Element {
  const voiceLanguage = useStore((s) => s.hostSettings.voiceLanguage)
  const updateHostSettings = useStore((s) => s.updateHostSettings)
  const value = voiceLanguageValue(voiceLanguage)
  const known = VOICE_LANGUAGE_OPTIONS.some((o) => o.value === value)

  return (
    <Card title="Idioma">
      <SettingRow
        title="Idioma del dictado"
        help="El de la voz y también el idioma en que te responden los agentes de Orquesta."
        tooltip="También es el idioma en que te responden los agentes de Orquesta"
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
    </Card>
  )
}

// «Parar este equipo» está en Ajustes → Máquinas (`MachinesSection.tsx`).
export function GeneralSection(): React.JSX.Element {
  return (
    <SectionFrame title="General" subtitle="Versiones, actualizaciones e idioma del dictado.">
      <VersionsCard />
      <UpdatesCard />
      <VoiceLanguageCard />
    </SectionFrame>
  )
}
