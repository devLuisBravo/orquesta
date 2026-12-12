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
            ? 'Con ⌘. No actúan mientras haya un diálogo abierto.'
            : 'Con Ctrl o Ctrl+Mayús. No actúan mientras haya un diálogo abierto.'
        }
      >
        <dl className="grid grid-cols-[148px_1fr] items-center gap-x-4 gap-y-2">
          {shortcutList(mac).map((s) => (
            <div key={s.keys} className="contents">
              <dt>
                <kbd className="inline-block rounded border border-b-2 border-line bg-raised px-1.5 font-mono text-[11px] leading-[18px] whitespace-nowrap text-fg tabular-nums">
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
