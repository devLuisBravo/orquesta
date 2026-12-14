// Copia en GitHub en la interfaz: tono del estado, nombre de la máquina de cada copia y copias agrupadas por máquina y
// rama. Puro: sin DOM ni store.
import { agoText, backupStatusText, machineRefKey } from '@shared/backup'
import type { BackupCopy, BackupRepoStatus, BackupTargetStatus } from '@shared/backup'
import type { MachineInfo } from '@shared/types'

export type BackupTone = 'off' | 'ok' | 'busy' | 'warn' | 'error'

export function backupTone(status: BackupRepoStatus | null): BackupTone {
  if (!status || !status.enabled) return 'off'
  if (status.state === 'running' || status.state === 'pending') return 'busy'
  if (status.state === 'error') return 'error'
  if (status.state === 'warning') return 'warn'
  return 'ok'
}

export const BACKUP_TONE_CLASS: Record<BackupTone, string> = {
  off: 'text-dim',
  ok: 'text-status-done',
  busy: 'text-muted',
  warn: 'text-warn',
  error: 'text-danger'
}

/** Estado corto para el índice de ajustes y el tooltip de la nube. */
export function backupSummary(status: BackupRepoStatus | null, now: number): { text: string; tone: BackupTone } {
  return { text: backupStatusText(status, now), tone: backupTone(status) }
}

/** «main · hace 2 min · 4 archivos». */
export function targetLine(target: BackupTargetStatus, now: number): string {
  const parts = [target.label]
  parts.push(target.lastCopyAt ? agoText(now - Date.parse(target.lastCopyAt)) : 'sin copia')
  if (target.lastCopyAt) parts.push(target.files === 1 ? '1 archivo' : `${target.files} archivos`)
  if (target.flattened) parts.push('sin historial')
  return parts.join(' · ')
}

/** Nombre de la máquina de una copia: «Este equipo», el de una máquina conocida o «Otro equipo (a1b2c3d4e5f6)». */
export function copyMachineName(
  machineKey: string,
  machines: readonly Pick<MachineInfo, 'machineId' | 'name' | 'isLocal'>[],
  thisMachine: boolean
): string {
  if (thisMachine) return 'Este equipo'
  const known = machines.find((m) => machineRefKey(m.machineId) === machineKey)
  if (known) return known.isLocal ? 'Este equipo' : known.name
  return `Otro equipo (${machineKey})`
}

export interface CopyBranchGroup {
  branch: string
  /** De la más nueva a la más vieja. */
  copies: BackupCopy[]
}

export interface CopyMachineGroup {
  machineKey: string
  name: string
  thisMachine: boolean
  branches: CopyBranchGroup[]
}

/** Copias por máquina (esta primero) y, dentro, por rama (la de la copia más reciente primero). */
export function groupCopies(
  copies: readonly BackupCopy[],
  machines: readonly Pick<MachineInfo, 'machineId' | 'name' | 'isLocal'>[]
): CopyMachineGroup[] {
  const byMachine = new Map<string, CopyMachineGroup>()
  const sorted = [...copies].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  for (const copy of sorted) {
    let group = byMachine.get(copy.machineKey)
    if (!group) {
      group = {
        machineKey: copy.machineKey,
        name: copyMachineName(copy.machineKey, machines, copy.thisMachine),
        thisMachine: copy.thisMachine,
        branches: []
      }
      byMachine.set(copy.machineKey, group)
    }
    let branch = group.branches.find((b) => b.branch === copy.branch)
    if (!branch) {
      branch = { branch: copy.branch, copies: [] }
      group.branches.push(branch)
    }
    branch.copies.push(copy)
  }
  return [...byMachine.values()].sort((a, b) => Number(b.thisMachine) - Number(a.thisMachine))
}

/** ¿Es este estado del repo de la ruta? (en Windows, sin mayúsculas). */
export function sameRepo(a: string, b: string, windows: boolean): boolean {
  const norm = (p: string): string => {
    const s = p.replace(/[\\/]+$/, '')
    return windows ? s.replace(/\//g, '\\').toLowerCase() : s
  }
  return norm(a) === norm(b)
}
