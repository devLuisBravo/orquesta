// Diff por líneas con contexto y tramos ocultos (`skip`), para la vista previa de un cambio. Puro: main y el renderer.

import { diffArrays } from 'diff'
import type { DiffLine } from './config'

/** Líneas con su terminador: así un cambio de fin de línea o del salto final también se ve. */
function splitLines(text: string): string[] {
  if (text === '') return []
  return text.split(/(?<=\n)/)
}

const strip = (line: string): string => line.replace(/\r?\n$/, '')

type Full = Extract<DiffLine, { type: 'context' | 'add' | 'remove' }>

export function lineDiff(before: string, after: string, context = 3): DiffLine[] {
  const a = splitLines(before)
  const b = splitLines(after)
  const full: Full[] = []
  let oldLine = 1
  let newLine = 1
  for (const part of diffArrays(a, b)) {
    for (const line of part.value) {
      if (part.added) full.push({ type: 'add', text: strip(line), oldLine: null, newLine: newLine++ })
      else if (part.removed) full.push({ type: 'remove', text: strip(line), oldLine: oldLine++, newLine: null })
      else full.push({ type: 'context', text: strip(line), oldLine: oldLine++, newLine: newLine++ })
    }
  }
  if (!full.some((l) => l.type !== 'context')) return []

  // Se muestran las líneas de contexto a `context` o menos de un cambio; el resto se agrupa en `skip`.
  const keep = new Array<boolean>(full.length).fill(false)
  full.forEach((l, i) => {
    if (l.type === 'context') return
    for (let j = Math.max(0, i - context); j <= Math.min(full.length - 1, i + context); j++) keep[j] = true
  })
  const out: DiffLine[] = []
  let skipped = 0
  full.forEach((l, i) => {
    if (keep[i]) {
      if (skipped > 0) out.push({ type: 'skip', count: skipped })
      skipped = 0
      out.push(l)
    } else {
      skipped++
    }
  })
  if (skipped > 0) out.push({ type: 'skip', count: skipped })
  return out
}
