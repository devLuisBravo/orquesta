import { useStore } from '@renderer/state/store'
import { isMacPlatform, shortcutList } from '@renderer/lib/shortcuts'
import { Block, SectionFrame } from './parts'

export function ShortcutsSection(): React.JSX.Element {
  const platform = useStore((s) => s.appInfo?.platform)
  const mac = platform ? platform === 'darwin' : isMacPlatform()
  return (
    <SectionFrame title="Atajos">
      <Block
        title="De la app"
        tip={
          mac
            ? 'Con ⌘.'
            : 'Con Ctrl o Ctrl+Mayús.'
        }
      >
        <dl className="grid grid-cols-[180px_1fr] items-center gap-x-5 gap-y-2.5">
          {shortcutList(mac).map((s) => (
            <div key={s.keys} className="contents">
              <dt>
                <kbd className="inline-block rounded-control bg-chip px-2 font-mono text-[12px] leading-[22px] whitespace-nowrap text-fg shadow-[inset_0_-1px_0_var(--color-hairline-strong)] tabular-nums">
                  {s.keys}
                </kbd>
              </dt>
              <dd className="text-muted">{s.label}</dd>
            </div>
          ))}
        </dl>
      </Block>
    </SectionFrame>
  )
}
