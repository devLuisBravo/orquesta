import { useMemo } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { getApi } from '@renderer/lib/api'

/** Sin imágenes, estilos ni formularios: nada del repo carga recursos ni ejecuta nada. */
const PURIFY = {
  FORBID_TAGS: ['img', 'picture', 'source', 'video', 'audio', 'style', 'form', 'input', 'button', 'iframe', 'object', 'embed'],
  FORBID_ATTR: ['style', 'srcset']
}

const PROSE = [
  'text-[13px] leading-relaxed text-fg select-text',
  '[&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-[18px] [&_h1]:text-fg',
  '[&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-[15px] [&_h2]:text-fg',
  '[&_h3]:mt-3 [&_h3]:mb-1.5 [&_h3]:text-[13px] [&_h3]:text-fg',
  '[&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5',
  '[&_a]:text-accent [&_a]:underline [&_a]:cursor-pointer',
  '[&_code]:rounded [&_code]:bg-code-bg [&_code]:px-1 [&_code]:text-[12px]',
  '[&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-code-bg [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0',
  '[&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-hairline [&_blockquote]:pl-3 [&_blockquote]:text-muted',
  '[&_hr]:my-4 [&_hr]:border-hairline',
  '[&_table]:my-2 [&_table]:border-collapse [&_td]:border [&_td]:border-hairline [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-hairline [&_th]:px-2 [&_th]:py-1'
].join(' ')

export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false, gfm: true })
  return DOMPurify.sanitize(html, PURIFY)
}

/** Vista previa saneada. Los enlaces se abren fuera (navegador del sistema) y nunca navegan. */
export function MarkdownPreview({ text }: { text: string }): React.JSX.Element {
  const html = useMemo(() => renderMarkdown(text), [text])

  function onClick(e: React.MouseEvent<HTMLDivElement>): void {
    const target = e.target as HTMLElement
    const anchor = target.closest('a')
    if (!anchor) return
    e.preventDefault()
    const href = anchor.getAttribute('href') ?? ''
    if (/^(https?:|mailto:)/i.test(href)) void getApi().shell.openExternal(href)
  }

  return (
    // Los enlaces ya se pueden enfocar; Intro sobre ellos también llega como clic.
    <div className={PROSE} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
  )
}
