import { APP_THEMES } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { playSound } from '@renderer/lib/sounds'
import { THEME_LABELS } from '@renderer/lib/theme'
import { smallButton } from '../settings/ui'
import { Block, SectionFrame, SettingRow, Switch } from './parts'

function SoundCard(): React.JSX.Element {
  const soundEnabled = useStore((s) => s.clientPrefs.soundEnabled)
  const volume = useStore((s) => s.clientPrefs.volume)
  const updateClientPrefs = useStore((s) => s.updateClientPrefs)
  const volumePercent = Math.round(volume * 100)

  return (
    <Block title="Sonido">
      <SettingRow
        title="Avisar con sonido"
        tip="Suena al necesitarte, terminar o fallar un agente. Las notificaciones del sistema van aparte."
      >
        <Switch
          label="Avisar con sonido"
          checked={soundEnabled}
          onChange={(checked) => updateClientPrefs({ soundEnabled: checked })}
        />
      </SettingRow>
      <SettingRow title="Volumen" disabled={!soundEnabled}>
        <input
          type="range"
          aria-label="Volumen"
          className="volume w-44"
          min={0}
          max={100}
          step={5}
          value={volumePercent}
          disabled={!soundEnabled}
          onChange={(e) => updateClientPrefs({ volume: Number(e.target.value) / 100 })}
        />
        <span className="w-9 text-right text-[11px] text-dim tabular-nums">{volumePercent}%</span>
        <button
          type="button"
          className={smallButton}
          disabled={!soundEnabled}
          onClick={() => playSound('attention', volume)}
        >
          Probar
        </button>
      </SettingRow>
    </Block>
  )
}

function ThemeCard(): React.JSX.Element {
  const theme = useStore((s) => s.clientPrefs.theme)
  const updateClientPrefs = useStore((s) => s.updateClientPrefs)
  return (
    <Block title="Tema">
      <SettingRow
        title="Tema de la app"
        tip={
          <>
            Los colores de Claude dentro de la terminal se cambian en cada agente con <code>/theme</code>.
          </>
        }
      >
        <div role="radiogroup" aria-label="Tema" className="flex gap-0.5 rounded-md border border-line bg-bg p-0.5">
          {APP_THEMES.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={theme === option}
              onClick={() => updateClientPrefs({ theme: option })}
              className={`rounded px-3 py-1 text-[11px] ${
                theme === option
                  ? 'bg-accent/15 text-accent shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-accent)_35%,transparent)]'
                  : 'text-muted hover:bg-hover hover:text-fg'
              }`}
            >
              {THEME_LABELS[option]}
            </button>
          ))}
        </div>
      </SettingRow>
    </Block>
  )
}

export function SoundThemeSection(): React.JSX.Element {
  return (
    <SectionFrame title="Sonido y tema">
      <SoundCard />
      <ThemeCard />
    </SectionFrame>
  )
}
