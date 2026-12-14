import { describe, expect, it } from 'vitest'
import type { DocFile } from '@shared/docs'
import {
  diskRead,
  docText,
  editDoc,
  isDirty,
  keepMine,
  linesLost,
  openDoc,
  saveConflict,
  saveDone,
  saveFailed,
  saveStarted,
  shouldAutosave,
  useDisk
} from './editor'

const file = (content: string, hash: string): DocFile => ({ rel: 'a.md', exists: true, content, hash, mtimeMs: 1 })
const gone: DocFile = { rel: 'a.md', exists: false, content: '', hash: null, mtimeMs: null }

describe('doc editor states', () => {
  it('clean → dirty → saving → clean', () => {
    let s = openDoc(file('uno', 'h1'))
    expect(isDirty(s)).toBe(false)
    s = editDoc(s, 'dos')
    expect(shouldAutosave(s)).toBe(true)
    s = saveStarted(s)
    expect(shouldAutosave(s)).toBe(false)
    s = saveDone(s, 'dos', file('dos', 'h2'))
    expect(s).toMatchObject({ status: 'idle', draft: null, base: { hash: 'h2' } })
    // Volver al texto leído deja la nota limpia.
    expect(isDirty(editDoc(editDoc(s, 'x'), 'dos'))).toBe(false)
  })

  it('typing during a save keeps the newer draft', () => {
    let s = saveStarted(editDoc(openDoc(file('uno', 'h1')), 'dos'))
    s = editDoc(s, 'tres')
    s = saveDone(s, 'dos', file('dos', 'h2'))
    expect(s.draft).toBe('tres')
    expect(shouldAutosave(s)).toBe(true)
  })

  it('reloads in place when clean and remembers when it changed', () => {
    const s = diskRead(openDoc(file('uno', 'h1')), file('del agente', 'h2'), 1000)
    expect(s).toMatchObject({ status: 'idle', draft: null, changedAt: 1000 })
    expect(docText(s)).toBe('del agente')
  })

  it('conflict when dirty and the disk changes; autosave stops', () => {
    const s = diskRead(editDoc(openDoc(file('uno', 'h1')), 'mío'), file('del agente', 'h2'), 1000)
    expect(s.status).toBe('conflict')
    expect(shouldAutosave(s)).toBe(false)
    expect(linesLost(s)).toBe(1)
    const mine = keepMine(s)
    expect(mine).toMatchObject({ status: 'idle', draft: 'mío', base: { hash: 'h2' } })
    expect(shouldAutosave(mine)).toBe(true)
    const theirs = useDisk(s)
    expect(theirs).toMatchObject({ status: 'idle', draft: null, base: { content: 'del agente' } })
  })

  it('a save that finds the disk changed is a conflict too', () => {
    const s = saveConflict(saveStarted(editDoc(openDoc(file('uno', 'h1')), 'mío')), file('otro', 'h3'))
    expect(s.status).toBe('conflict')
    expect(saveFailed(saveStarted(editDoc(openDoc(file('uno', 'h1')), 'x'))).status).toBe('idle')
  })

  it('deleted file: missing, keeps the text, back to idle if it returns', () => {
    let s = editDoc(openDoc(file('uno', 'h1')), 'mío')
    s = diskRead(s, gone, 1)
    expect(s.status).toBe('missing')
    expect(docText(s)).toBe('mío')
    expect(shouldAutosave(s)).toBe(false)
    expect(diskRead(s, file('uno', 'h1'), 2).status).toBe('idle')
  })
})
