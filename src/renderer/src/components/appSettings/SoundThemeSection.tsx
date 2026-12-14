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
        tip="Suena cuando un agente te necesita, termina o falla."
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
        <span className="w-10 text-right text-[12px] text-dim tabular-nums">{volumePercent}%</span>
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
            Los colores de la terminal se cambian con <code>/theme</code>.
          </>
        }
      >
        <div role="radiogroup" aria-label="Tema" className="flex gap-0.5 rounded-pill bg-track p-[3px]">
          {APP_THEMES.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={theme === option}
              onClick={() => updateClientPrefs({ theme: option })}
              className={`flex h-[26px] items-center rounded-pill px-3.5 text-[12px] ${
                theme === option ? 'bg-track-on font-semibold text-fg' : 'text-muted hover:bg-fill-soft hover:text-fg'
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
