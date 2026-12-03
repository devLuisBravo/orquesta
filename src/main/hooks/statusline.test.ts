// statusline.cjs real, lanzado con node contra un servidor falso.
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingHttpHeaders, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { STATUSLINE_SOURCE } from './sessionSettings'

let dir = ''
let script = ''

beforeAll(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orquesta-statusline-'))
  script = join(dir, 'statusline.cjs')
  await fs.writeFile(script, STATUSLINE_SOURCE)
})

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

/** Entorno mínimo: sin nada de Orquesta salvo lo que se pase. */
function minimalEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...extra }
  if (process.platform === 'win32' && process.env['SystemRoot']) env['SystemRoot'] = process.env['SystemRoot']
  return env
}

function runStatusline(stdin: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; ms: number }> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const child = spawn(process.execPath, [script], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c: string) => (stdout += c))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, ms: Date.now() - started }))
    child.stdin.end(stdin)
  })
}

const INPUT = JSON.stringify({
  session_id: 'aaaaaaaa-2222-4333-8444-555555555555',
  model: { display_name: 'Opus 5.5' },
  context_window: { used_percentage: 41.6 }
})

describe('statusline.cjs', () => {
  it('envía el JSON a /status con Authorization y X-Orquesta-Agent, e imprime modelo y contexto', async () => {
    let got: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string } | null = null
    const server: Server = createServer((req, res) => {
      let body = ''
      req.on('data', (c: Buffer) => (body += c.toString('utf8')))
      req.on('end', () => {
        got = { method: req.method, url: req.url, headers: req.headers, body }
        res.statusCode = 204
        res.end()
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as AddressInfo).port
    try {
      const result = await runStatusline(
        INPUT,
        minimalEnv({ ORQUESTA_PORT: String(port), ORQUESTA_TOKEN: 'secreto', ORQUESTA_AGENT_ID: 'agente-1' })
      )
      expect(result.code).toBe(0)
      expect(result.stdout).toBe('Opus 5.5 · ctx 42%')
      expect(got).not.toBeNull()
      const g = got as unknown as { method: string; url: string; headers: IncomingHttpHeaders; body: string }
      expect(g.method).toBe('POST')
      expect(g.url).toBe('/status')
      expect(g.headers['host']).toBe(`127.0.0.1:${port}`)
      expect(g.headers['authorization']).toBe('Bearer secreto')
      expect(g.headers['x-orquesta-agent']).toBe('agente-1')
      expect(JSON.parse(g.body)).toEqual(JSON.parse(INPUT))
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('sin servidor escuchando: sale con 0 en menos de 1 s', async () => {
    const probe = createServer()
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
    const freePort = (probe.address() as AddressInfo).port
    await new Promise<void>((r) => probe.close(() => r()))
    const result = await runStatusline(INPUT, minimalEnv({ ORQUESTA_PORT: String(freePort), ORQUESTA_TOKEN: 't' }))
    expect(result.code).toBe(0)
    expect(result.ms).toBeLessThan(1000)
    expect(result.stdout).toBe('Opus 5.5 · ctx 42%')
  })

  it('servidor que no contesta: sale con 0 en menos de 1 s', async () => {
    const server = createServer(() => undefined)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as AddressInfo).port
    try {
      const result = await runStatusline(INPUT, minimalEnv({ ORQUESTA_PORT: String(port) }))
      expect(result.code).toBe(0)
      expect(result.ms).toBeLessThan(1000)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('sin variables de entorno ni JSON válido: imprime lo que puede y sale con 0', async () => {
    const a = await runStatusline(INPUT, minimalEnv())
    expect(a.code).toBe(0)
    expect(a.stdout).toBe('Opus 5.5 · ctx 42%')
    const b = await runStatusline('no es json', minimalEnv())
    expect(b.code).toBe(0)
    expect(b.stdout).toBe('')
    const c = await runStatusline(JSON.stringify({ model: { display_name: 'Haiku' }, context_window: { used_percentage: null } }), minimalEnv())
    expect(c.stdout).toBe('Haiku')
  })
})
