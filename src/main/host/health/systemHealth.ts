// Lo que mide esta máquina para `machine:health`. Dos niveles:
//
// - En segundo plano (nadie mira la salud), solo lo barato con Node: CPU y RAM con `os` y los discos con `fs.statfs`.
//   Basta para las alertas de RAM y disco. Temperaturas, GPU y red quedan en null («sin dato»).
// - Mientras alguien mira esta máquina (`watching`), además, en Windows, el PowerShell de larga vida
//   (`windowsProbe.ts`: temperaturas, GPU, red, discos con su nombre y energía) y `nvidia-smi` (solo con la NVIDIA
//   despierta: preguntarle a una dormida la despierta). El monitor suelta el PowerShell cuando se deja de mirar.
//
// La latencia (conexión TCP a 1.1.1.1:443) solo se mide mientras alguien mira la máquina y como mucho una vez por
// minuto: nada sale a la red en segundo plano.

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { connect } from 'node:net'
import { cpus, freemem, totalmem } from 'node:os'
import { join, parse as parsePath, win32 } from 'node:path'
import type { DiskHealth, HealthReading } from '@shared/health'
import {
  buildGpus,
  cpuTempFromZones,
  cpuUsage,
  driveName,
  fixedDisks,
  gpuUsageByLuid,
  netReading,
  NVIDIA_SMI_QUERY,
  parseNvidiaSmi,
  shouldAskNvidia
} from './parse'
import type { CpuTimes, NvidiaGpu, ProbeSample } from './parse'
import { WindowsProbe } from './windowsProbe'

export interface HealthSource {
  /**
   * Una lectura. `watching`: alguien mira esta máquina; sin eso, solo CPU, RAM y discos con Node (sin PowerShell ni
   * `nvidia-smi`). Nunca lanza.
   */
  read(watching: boolean): Promise<HealthReading>
  /** Suelta lo que tenga abierto (el PowerShell); la siguiente lectura lo vuelve a abrir. */
  release(): void
}

/** Lo que usa del PowerShell (los tests lo sustituyen). */
export interface ProbeLike {
  sample(): Promise<ProbeSample | null>
  release(): void
}

export interface SystemHealthOptions {
  platform: NodeJS.Platform
  userDataDir: string
  /** Carpetas de los spaces: sus discos van siempre. */
  spacePaths(): string[]
  // Solo tests: sustituyen el sistema.
  probe?: ProbeLike | null
  /** La salida de `nvidia-smi`; null si no está o no contesta. */
  nvidiaSmi?: () => Promise<string | null>
  latency?: () => Promise<number | null>
  statfs?: (path: string) => Promise<{ free: number; total: number; id: string } | null>
  cpuTimes?: () => { model: string; times: CpuTimes }[]
  memory?: () => { total: number; free: number }
  env?: NodeJS.ProcessEnv
  now?: () => number
}

export const LATENCY_HOST = '1.1.1.1'
export const LATENCY_PORT = 443
export const LATENCY_EVERY_MS = 60_000
/** Una latencia más vieja que esto ya no se enseña. */
export const LATENCY_MAX_AGE_MS = 5 * 60_000
const LATENCY_TIMEOUT_MS = 3_000
const NVIDIA_SMI_TIMEOUT_MS = 6_000
/** Sin `nvidia-smi`, cada cuánto se vuelve a mirar (se pudo instalar el driver). */
const NVIDIA_SMI_RECHECK_MS = 10 * 60_000
const STATFS_TIMEOUT_MS = 2_000

/** ms de la conexión TCP a `host:port`; null si no conecta a tiempo. */
export function tcpConnectMs(host = LATENCY_HOST, port = LATENCY_PORT, timeoutMs = LATENCY_TIMEOUT_MS): Promise<number | null> {
  return new Promise((resolve) => {
    const started = performance.now()
    const socket = connect({ host, port })
    const done = (value: number | null): void => {
      clearTimeout(timer)
      socket.destroy()
      resolve(value)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    timer.unref()
    socket.once('connect', () => done(Math.round(performance.now() - started)))
    socket.once('error', () => done(null))
  })
}

/** Dónde suele estar `nvidia-smi` en Windows (con el driver DCH, en System32). */
function nvidiaSmiCandidates(env: NodeJS.ProcessEnv): string[] {
  const systemRoot = env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows'
  const programFiles = env['ProgramFiles'] ?? env['PROGRAMFILES'] ?? 'C:\\Program Files'
  return [join(systemRoot, 'System32', 'nvidia-smi.exe'), join(programFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')]
}

/** `nvidia-smi` de esta máquina (lo busca de vez en cuando) y su salida; null si no está o no contesta. */
function nvidiaSmiRunner(env: NodeJS.ProcessEnv, now: () => number): () => Promise<string | null> {
  let path: string | null = null
  let checkedAt = Number.NEGATIVE_INFINITY
  return async () => {
    if (!path && now() - checkedAt >= NVIDIA_SMI_RECHECK_MS) {
      checkedAt = now()
      for (const candidate of nvidiaSmiCandidates(env)) {
        if (await fs.access(candidate).then(() => true, () => false)) {
          path = candidate
          break
        }
      }
    }
    const file = path
    if (!file) return null
    return new Promise((resolve) => {
      execFile(
        file,
        [`--query-gpu=${NVIDIA_SMI_QUERY}`, '--format=csv,noheader,nounits'],
        { timeout: NVIDIA_SMI_TIMEOUT_MS, windowsHide: true },
        (error, stdout) => resolve(error ? null : String(stdout))
      )
    })
  }
}

/** Libre y total del sistema de archivos de `path` (y algo que lo identifica); null si no se puede a tiempo. */
async function statfsOf(path: string): Promise<{ free: number; total: number; id: string } | null> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), STATFS_TIMEOUT_MS).unref())
  const read = fs
    .statfs(path)
    .then((s) => ({ free: s.bavail * s.bsize, total: s.blocks * s.bsize, id: `${s.type}:${s.blocks}:${s.bsize}` }))
    .catch(() => null)
  return Promise.race([read, timeout])
}

function cpuSnapshot(): { model: string; times: CpuTimes }[] {
  return cpus().map((cpu) => ({ model: cpu.model, times: cpu.times }))
}

/** La raíz de una unidad de Windows (`C:\`); null en una ruta de red. */
function windowsDriveRoot(path: string): string | null {
  const root = win32.parse(path).root
  return /^[a-z]:\\$/i.test(root) ? root.toUpperCase() : null
}

export function createSystemHealth(options: SystemHealthOptions): HealthSource {
  const now = options.now ?? Date.now
  const env = options.env ?? process.env
  const windows = options.platform === 'win32'
  const probe: ProbeLike | null =
    options.probe !== undefined ? options.probe : windows ? new WindowsProbe({ userDataDir: options.userDataDir }) : null
  const runNvidiaSmi = options.nvidiaSmi ?? (windows ? nvidiaSmiRunner(env, now) : async () => null)
  const measureLatency = options.latency ?? (() => tcpConnectMs())
  const statfs = options.statfs ?? statfsOf
  const readCpus = options.cpuTimes ?? cpuSnapshot
  const readMemory = options.memory ?? (() => ({ total: totalmem(), free: freemem() }))

  let previousCpu = readCpus()
  let previousSample: ProbeSample | null = null
  let latency: { ms: number | null; at: number } | null = null
  let latencyRunning = false
  let warned = false

  /** La del sistema y las de los spaces (las que van siempre, en Windows). */
  function requiredRoots(): string[] {
    const system = windowsDriveRoot(`${env['SystemDrive'] ?? 'C:'}\\`)
    const roots = options.spacePaths().map(windowsDriveRoot)
    return [...new Set([system, ...roots].filter((root): root is string => root !== null))]
  }

  /** Sin la lista del PowerShell: `statfs` de lo que va siempre (en otros sistemas, `/` y los spaces). */
  async function disksWithStatfs(): Promise<DiskHealth[]> {
    const targets = windows
      ? requiredRoots().map((root) => ({ path: root, name: driveName(root) }))
      : [{ path: '/', name: '/' }, ...options.spacePaths().map((path) => ({ path, name: parsePath(path).base || path }))]
    const disks: DiskHealth[] = []
    const seen = new Set<string>()
    for (const target of targets) {
      const result = await statfs(target.path)
      if (!result || result.total <= 0 || seen.has(result.id)) continue
      seen.add(result.id)
      disks.push({ name: target.name, label: null, free: Math.min(result.free, result.total), total: result.total })
    }
    return disks
  }

  /** La latencia de ahora: la última (si no es vieja) y, si toca, una medida nueva en segundo plano. */
  function currentLatency(watching: boolean): number | null {
    if (watching && !latencyRunning && (!latency || now() - latency.at >= LATENCY_EVERY_MS)) {
      latencyRunning = true
      void measureLatency()
        .catch(() => null)
        .then((ms) => {
          latency = { ms, at: now() }
          latencyRunning = false
        })
    }
    return latency && now() - latency.at <= LATENCY_MAX_AGE_MS ? latency.ms : null
  }

  async function read(watching: boolean): Promise<HealthReading> {
    const sample = probe && watching ? await probe.sample() : null
    // La red se calcula entre dos muestras seguidas del PowerShell: tras un rato sin él, se empieza de cero.
    if (!sample) previousSample = null
    const cpuNow = readCpus()
    const usage = cpuUsage(
      previousCpu.map((c) => c.times),
      cpuNow.map((c) => c.times)
    )
    previousCpu = cpuNow
    const memory = readMemory()

    const gpuUsage = sample ? gpuUsageByLuid(sample.engines, sample.engineMs) : new Map<string, number>()
    let nvidia: NvidiaGpu[] | null = null
    if (windows && watching && shouldAskNvidia(sample, gpuUsage, watching)) {
      const output = await runNvidiaSmi().catch(() => null)
      nvidia = output === null ? null : parseNvidiaSmi(output)
    }
    const net = sample
      ? netReading(previousSample, sample)
      : { rxRate: null, txRate: null, adapter: null }
    if (sample) previousSample = sample

    const disks = sample?.disks ? fixedDisks(sample.disks, requiredRoots()) : await disksWithStatfs()
    const model = cpuNow[0]?.model.trim() ?? ''
    return {
      at: now(),
      cpu: {
        usage,
        temp: cpuTempFromZones(sample?.zones ?? null),
        model: model || null,
        cores: cpuNow.length || null
      },
      gpus: windows ? buildGpus(sample, gpuUsage, nvidia) : [],
      memory: memory.total > 0 ? { used: Math.max(0, memory.total - memory.free), total: memory.total } : null,
      disks,
      net: { ...net, latencyMs: currentLatency(watching) },
      ...(sample?.power ? { power: sample.power } : {})
    }
  }

  return {
    read: (watching) =>
      read(watching).catch((error: unknown) => {
        // No debería pasar (cada parte tolera sus fallos); por si acaso, una lectura vacía y una sola línea en el log.
        if (!warned) console.warn('[health] No se pudo medir este equipo:', error instanceof Error ? error.message : error)
        warned = true
        return {
          at: now(),
          cpu: { usage: null, temp: null, model: null, cores: null },
          gpus: [],
          memory: null,
          disks: [],
          net: { rxRate: null, txRate: null, adapter: null, latencyMs: null }
        }
      }),
    release: () => probe?.release()
  }
}
