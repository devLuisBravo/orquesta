import { useState } from 'react'
import { getApi } from '@renderer/lib/api'
import { CopyIcon } from '../icons'
import { Tooltip } from './Tooltip'

/** «Copiar comando»: copia `command` al portapapeles; el tooltip enseña el comando. */
export function CopyCommandButton({ command, className }: { command: string; className: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)

  async function copy(): Promise<void> {
    try {
      await getApi().clipboard.writeText(command)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <Tooltip content={<code className="font-mono">{command}</code>}>
      <button type="button" className={`${className} flex items-center gap-1.5`} onClick={() => void copy()}>
        <CopyIcon className="size-3" />
        {copied ? 'Copiado' : 'Copiar comando'}
      </button>
    </Tooltip>
  )
}
