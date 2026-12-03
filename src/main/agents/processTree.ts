// Comprobación de procesos huérfanos en Windows al cerrar un agente.
// Se toma una foto del árbol del PID del PTY antes de cerrar; después se mira quién sigue vivo
// y solo se mata un superviviente si nombre y CreationDate coinciden (un PID reutilizado no coincide).

import { execFile } from 'node:child_process'

export interface ProcInfo {
  pid: number
  ppid: number
  name: string
  /** CreationDate en ISO; junto con el PID identifica el proceso. */
  created: string
}

const PS_TIMEOUT_MS = 10000

const PS_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Get-CimInstance Win32_Process | ForEach-Object {',
  '  $c = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("o") } else { "" }',
  '  "{0}`t{1}`t{2}`t{3}" -f $_.ProcessId, $_.ParentProcessId, $c, $_.Name',
  '}'
].join('\n')

/** Líneas `pid\tppid\tcreated\tname`. */
export function parseProcessList(stdout: string): ProcInfo[] {
  const out: ProcInfo[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.split('\t')
    if (parts.length < 4) continue
    const pid = Number(parts[0])
    const ppid = Number(parts[1])
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue
    out.push({ pid, ppid, created: parts[2] ?? '', name: parts.slice(3).join('\t').trim() })
  }
  return out
}

/** La raíz (si aparece) y todos sus descendientes, recorriendo por ParentProcessId. */
export function descendantsOf(all: ProcInfo[], rootPid: number): ProcInfo[] {
  const byParent = new Map<number, ProcInfo[]>()
  for (const p of all) {
    if (p.pid === p.ppid) continue // pid 0 (Idle) es su propio padre
    const list = byParent.get(p.ppid) ?? []
    list.push(p)
    byParent.set(p.ppid, list)
  }
  const result: ProcInfo[] = []
  const root = all.find((p) => p.pid === rootPid)
  if (root) result.push(root)
  const seen = new Set<number>([rootPid])
  const queue = [rootPid]
  while (queue.length > 0) {
    const pid = queue.shift() as number
    for (const child of byParent.get(pid) ?? []) {
      if (seen.has(child.pid)) continue
      // Un hijo creado antes que su "padre" es un PID reutilizado: no es descendiente.
      const parent = all.find((p) => p.pid === pid)
      if (parent && parent.created && child.created && child.created < parent.created) continue
      seen.add(child.pid)
      result.push(child)
      queue.push(child.pid)
    }
  }
  return result
}

/** Los de la foto que siguen vivos con el mismo PID, nombre y CreationDate. */
export function findSurvivors(snapshot: ProcInfo[], current: ProcInfo[]): ProcInfo[] {
  const now = new Map(current.map((p) => [p.pid, p]))
  return snapshot.filter((p) => {
    const c = now.get(p.pid)
    return !!c && c.name === p.name && c.created === p.created
  })
}

export interface ProcessTreeOps {
  list(): Promise<ProcInfo[]>
  kill(pid: number): void
}

export const windowsProcessOps: ProcessTreeOps = {
  list: () =>
    new Promise((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT],
        { timeout: PS_TIMEOUT_MS, windowsHide: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
        (error, stdout) => (error ? reject(error) : resolve(parseProcessList(stdout)))
      )
    }),
  kill: (pid) => {
    process.kill(pid)
  }
}

/**
 * Salida de `ps -A -o pid= -o ppid= -o lstart= -o comm=` (con `LC_ALL=C`):
 * `  123     1 Tue Dec  3 10:00:00 2026 /usr/bin/node`. `lstart` pasa a ISO para comparar fechas.
 */
export function parseUnixProcessList(stdout: string): ProcInfo[] {
  const out: ProcInfo[] = []
  const re = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/
  for (const line of stdout.split(/\r?\n/)) {
    const m = re.exec(line)
    if (!m) continue
    const ms = Date.parse((m[3] as string).replace(/\s+/g, ' '))
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      created: Number.isNaN(ms) ? '' : new Date(ms).toISOString(),
      name: (m[4] as string).trim()
    })
  }
  return out
}

export const unixProcessOps: ProcessTreeOps = {
  list: () =>
    new Promise((resolve, reject) => {
      execFile(
        'ps',
        ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'comm='],
        {
          timeout: PS_TIMEOUT_MS,
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
          env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
        },
        (error, stdout) => (error ? reject(error) : resolve(parseUnixProcessList(stdout)))
      )
    }),
  kill: (pid) => {
    process.kill(pid, 'SIGKILL')
  }
}

export async function snapshotTree(ops: ProcessTreeOps, rootPid: number): Promise<ProcInfo[]> {
  return descendantsOf(await ops.list(), rootPid)
}

/**
 * Tras cerrar: registra en consola los descendientes que siguen vivos y los mata.
 * Devuelve los supervivientes encontrados (vacío si no quedó ninguno).
 */
export async function reapSurvivors(ops: ProcessTreeOps, snapshot: ProcInfo[], label: string): Promise<ProcInfo[]> {
  if (snapshot.length === 0) return []
  const survivors = findSurvivors(snapshot, await ops.list())
  if (survivors.length === 0) {
    console.info(`[orphans] ${label}: sin procesos huérfanos (${snapshot.length} en la foto).`)
    return []
  }
  for (const p of survivors) {
    console.warn(`[orphans] ${label}: sigue vivo ${p.name} (PID ${p.pid}); se termina.`)
    try {
      ops.kill(p.pid)
    } catch (error) {
      console.warn(`[orphans] No se pudo terminar el PID ${p.pid}:`, error)
    }
  }
  return survivors
}
