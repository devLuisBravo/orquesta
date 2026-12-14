import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DocsChangedEvent } from '@shared/docs'
import { DocsWatcher, isDocsWatchedRel } from './docsWatcher'

let dir: string
let watcher: DocsWatcher | null = null

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orq-docsw-'))
  await fs.mkdir(join(dir, 'notas'))
})

afterEach(async () => {
  await watcher?.close()
  watcher = null
  await fs.rm(dir, { recursive: true, force: true })
})

function waitFor(check: () => boolean, ms = 4000): Promise<void> {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (check()) resolve()
      else if (Date.now() - start > ms) reject(new Error('timeout'))
      else setTimeout(tick, 25)
    }
    tick()
  })
}

describe('isDocsWatchedRel', () => {
  it('ignores hidden folders, node_modules, temp files and other types', () => {
    expect(isDocsWatchedRel('a.md', true)).toBe(true)
    expect(isDocsWatchedRel('img/x.png', true)).toBe(true)
    expect(isDocsWatchedRel('notas', false)).toBe(true)
    expect(isDocsWatchedRel('.obsidian/app.json', true)).toBe(false)
    expect(isDocsWatchedRel('.obsidian', false)).toBe(false)
    expect(isDocsWatchedRel('node_modules', false)).toBe(false)
    expect(isDocsWatchedRel('a.md.tmp-1-2', true)).toBe(false)
    expect(isDocsWatchedRel('x.exe', true)).toBe(false)
  })
})

describe('DocsWatcher', () => {
  it('batches changes per root', async () => {
    const events: DocsChangedEvent[] = []
    watcher = new DocsWatcher({ emit: (e) => events.push(e), debounceMs: 150 })
    await watcher.watch([{ key: 'repo:x', dir, skip: [] }])
    await watcher.ready()
    await fs.writeFile(join(dir, 'a.md'), 'a')
    await fs.writeFile(join(dir, 'notas', 'b.md'), 'b')
    await fs.writeFile(join(dir, 'ignorado.txt'), 'c')
    await waitFor(() => events.length > 0)
    await new Promise((r) => setTimeout(r, 300))
    const rels = events.flatMap((e) => e.rels)
    expect(events.every((e) => e.key === 'repo:x')).toBe(true)
    expect(rels).toContain('a.md')
    expect(rels).toContain('notas/b.md')
    expect(rels).not.toContain('ignorado.txt')
  })

  it('stops when the lease expires', async () => {
    watcher = new DocsWatcher({ emit: () => undefined, leaseMs: 100 })
    await watcher.watch([{ key: 'repo:x', dir, skip: [] }])
    expect(watcher.watchedKeys).toHaveLength(1)
    await waitFor(() => watcher?.watchedKeys.length === 0, 2000)
  })

  it('renewing keeps it alive and [] stops it', async () => {
    watcher = new DocsWatcher({ emit: () => undefined, leaseMs: 200 })
    const target = { key: 'repo:x', dir, skip: [] }
    await watcher.watch([target])
    await new Promise((r) => setTimeout(r, 120))
    await watcher.watch([target])
    await new Promise((r) => setTimeout(r, 120))
    expect(watcher.watchedKeys).toHaveLength(1)
    await watcher.watch([])
    expect(watcher.watchedKeys).toHaveLength(0)
  })
})
