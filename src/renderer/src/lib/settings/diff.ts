// Formato del diff de la vista previa de guardado.
import type { ConfigFileChange, DiffLine } from '@shared/config'

export interface DiffRow {
  kind: 'context' | 'add' | 'remove' | 'skip'
  oldLine: string
  newLine: string
  marker: ' ' | '+' | '-' | ''
  text: string
}

export function diffRows(diff: DiffLine[]): DiffRow[] {
  return diff.map((line): DiffRow => {
    if (line.type === 'skip') {
      return {
        kind: 'skip',
        oldLine: '',
        newLine: '',
        marker: '',
        text: `… ${line.count} ${line.count === 1 ? 'línea' : 'líneas'} sin cambios`
      }
    }
    return {
      kind: line.type,
      oldLine: line.oldLine === null ? '' : String(line.oldLine),
      newLine: line.newLine === null ? '' : String(line.newLine),
      marker: line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ',
      text: line.text
    }
  })
}

export function diffStats(diff: DiffLine[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of diff) {
    if (line.type === 'add') added++
    else if (line.type === 'remove') removed++
  }
  return { added, removed }
}

export function changeActionLabel(action: ConfigFileChange['action']): string {
  if (action === 'create') return 'nuevo'
  if (action === 'delete') return 'se borra'
  return 'modificado'
}
