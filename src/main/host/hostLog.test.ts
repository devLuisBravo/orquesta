import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatLogLine, formatTimestamp, HOST_LOG_MAX_BYTES, HostLog, hostLogPaths, rotateLog } from './hostLog'

let base: string

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orquesta-hostlog-')))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('rotateLog', () => {
  const file = (): string => join(base, 'host.log')
  const backup = (): string => join(base, 'host.1.log')

  it('con más del tope, el log pasa a host.1.log (sustituyendo el anterior)', async () => {
    writeFileSync(file(), 'x'.repeat(11))
    writeFileSync(backup(), 'respaldo viejo')
    expect(await rotateLog(file(), backup(), 10)).toBe(true)
    expect(existsSync(file())).toBe(false)
    expect(readFileSync(backup(), 'utf8')).toBe('x'.repeat(11))
  })

  it('hasta el tope (incluido) no toca nada', async () => {
    writeFileSync(file(), 'x'.repeat(10))
    expect(await rotateLog(file(), backup(), 10)).toBe(false)
    expect(readFileSync(file(), 'utf8')).toBe('x'.repeat(10))
    expect(existsSync(backup())).toBe(false)
  })

  it('sin log no hace nada', async () => {
    expect(await rotateLog(file(), backup(), 10)).toBe(false)
    expect(existsSync(backup())).toBe(false)
  })

  it('el tope por defecto son 5 MB', () => {
    expect(HOST_LOG_MAX_BYTES).toBe(5 * 1024 * 1024)
  })
})

describe('formato', () => {
  it('fecha local con milisegundos', () => {
    expect(formatTimestamp(new Date(2026, 11, 7, 9, 5, 3, 7))).toBe('2026-12-07 09:05:03.007')
  })

  it('una línea con fecha, nivel y lo mismo que escribiría console', () => {
    const date = new Date(2026, 0, 2, 3, 4, 5, 600)
    expect(formatLogLine(date, 'info', ['[host] Listo.'])).toBe('2026-01-02 03:04:05.600 INFO  [host] Listo.\n')
    expect(formatLogLine(date, 'error', ['%s de %d', 'uno', 2, { a: 1 }])).toBe(
      '2026-01-02 03:04:05.600 ERROR uno de 2 { a: 1 }\n'
    )
    const line = formatLogLine(date, 'warn', ['Fallo:', new Error('roto')])
    expect(line).toMatch(/^2026-01-02 03:04:05\.600 WARN {2}Fallo: Error: roto\n {4}at /)
  })
})

describe('HostLog', () => {
  const now = (): Date => new Date(2026, 11, 7, 12, 0, 0, 0)

  it('crea logs/, rota al abrir y añade al final', async () => {
    const paths = hostLogPaths(base)
    expect(paths.file).toBe(join(base, 'logs', 'host.log'))
    mkdirSync(paths.dir)
    writeFileSync(paths.file, 'viejo y grande\n')
    const log = await HostLog.open(base, { maxBytes: 5, now })
    log.write('info', ['nuevo'])
    await log.close()
    expect(readFileSync(paths.backup, 'utf8')).toBe('viejo y grande\n')
    expect(readFileSync(paths.file, 'utf8')).toBe('2026-12-07 12:00:00.000 INFO  nuevo\n')

    const again = await HostLog.open(base, { now })
    again.write('warn', ['otra vez'])
    await again.close()
    expect(readFileSync(paths.file, 'utf8')).toBe(
      '2026-12-07 12:00:00.000 INFO  nuevo\n2026-12-07 12:00:00.000 WARN  otra vez\n'
    )
  })

  it('captura console y lo devuelve como estaba', async () => {
    const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug }
    const log = await HostLog.open(base, { now })
    const restore = log.captureConsole()
    console.log('uno')
    console.info('dos')
    console.warn('tres')
    console.error('cuatro')
    console.debug('cinco')
    restore()
    expect({ log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug }).toEqual(
      original
    )
    await log.close()
    const lines = readFileSync(hostLogPaths(base).file, 'utf8').trimEnd().split('\n')
    expect(lines.map((l) => l.slice(24))).toEqual(['INFO  uno', 'INFO  dos', 'WARN  tres', 'ERROR cuatro', 'DEBUG cinco'])
  })

  it('con `tee`, además escribe en la consola de antes', async () => {
    const seen: unknown[][] = []
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      seen.push(args)
    })
    const log = await HostLog.open(base, { now })
    const restore = log.captureConsole({ tee: true })
    console.warn('aviso', 1)
    restore()
    await log.close()
    expect(seen).toEqual([['aviso', 1]])
    expect(readFileSync(hostLogPaths(base).file, 'utf8')).toBe('2026-12-07 12:00:00.000 WARN  aviso 1\n')
  })

  it('después de cerrar no escribe y cerrar otra vez no falla', async () => {
    const log = await HostLog.open(base, { now })
    log.write('info', ['antes'])
    await log.close()
    log.write('info', ['después'])
    await log.close()
    expect(readFileSync(hostLogPaths(base).file, 'utf8')).toBe('2026-12-07 12:00:00.000 INFO  antes\n')
  })
})
