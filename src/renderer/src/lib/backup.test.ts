import { describe, expect, it } from 'vitest'
import type { BackupCopy, BackupRepoStatus } from '@shared/backup'
import { backupTone, copyMachineName, groupCopies, sameRepo, targetLine } from './backup'

const machines = [
  { machineId: '082782f1-e4f5-40b7-ac43-02fad082a7dd', name: 'Sobremesa', isLocal: true },
  { machineId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', name: 'Portátil', isLocal: false }
]

function copy(machineKey: string, branch: string, date: string, thisMachine = false): BackupCopy {
  return { ref: `refs/orquesta/backup/${machineKey}/${date}/${branch}`, sha: 'a'.repeat(40), machineKey, thisMachine, branch, date }
}

describe('copia en la interfaz', () => {
  it('tono del estado', () => {
    const base: BackupRepoStatus = { projectPath: 'C:/r', enabled: true, state: 'ok', remote: null, targets: [], canCreateRepo: false }
    expect(backupTone(null)).toBe('off')
    expect(backupTone({ ...base, enabled: false, state: 'off' })).toBe('off')
    expect(backupTone(base)).toBe('ok')
    expect(backupTone({ ...base, state: 'running' })).toBe('busy')
    expect(backupTone({ ...base, state: 'warning' })).toBe('warn')
    expect(backupTone({ ...base, state: 'error', problem: 'public' })).toBe('error')
  })

  it('línea de una rama', () => {
    const now = Date.parse('2026-12-14T12:00:00Z')
    expect(targetLine({ label: 'main', worktree: false, lastCopyAt: '2026-12-14T11:58:00Z', files: 4, excluded: [], flattened: false }, now)).toBe(
      'main · hace 2 min · 4 archivos'
    )
    expect(targetLine({ label: 'x', worktree: true, files: 0, excluded: [], flattened: false }, now)).toBe('x · sin copia')
  })

  it('nombre de la máquina de cada copia', () => {
    expect(copyMachineName('aaaaaaaabbbb', machines, false)).toBe('Portátil')
    expect(copyMachineName('082782f1e4f5', machines, false)).toBe('Este equipo')
    expect(copyMachineName('123456789012', machines, false)).toBe('Otro equipo (123456789012)')
  })

  it('agrupa por máquina (esta primero) y rama, de la más nueva a la más vieja', () => {
    const groups = groupCopies(
      [
        copy('aaaaaaaabbbb', 'main', '2026-12-14T10:00:00.000Z'),
        copy('082782f1e4f5', 'main', '2026-12-14T09:00:00.000Z', true),
        copy('aaaaaaaabbbb', 'main', '2026-12-14T11:00:00.000Z'),
        copy('aaaaaaaabbbb', 'feat/x', '2026-12-14T08:00:00.000Z')
      ],
      machines
    )
    expect(groups.map((g) => g.name)).toEqual(['Este equipo', 'Portátil'])
    expect(groups[1]!.branches.map((b) => [b.branch, b.copies.length])).toEqual([
      ['main', 2],
      ['feat/x', 1]
    ])
    expect(groups[1]!.branches[0]!.copies[0]!.date).toBe('2026-12-14T11:00:00.000Z')
  })

  it('misma ruta de repo', () => {
    expect(sameRepo('C:\\Repos\\Demo', 'c:/repos/demo/', true)).toBe(true)
    expect(sameRepo('/home/a/Demo', '/home/a/demo', false)).toBe(false)
  })
})
