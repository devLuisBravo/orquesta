import { execFile as nodeExecFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createTailscale,
  findLoginUrl,
  findTailscaleCli,
  isAllowedBindAddress,
  isLoopback,
  isNodeScript,
  isTailscaleAddress,
  listenAddresses,
  loginFailureMessage,
  normalizeIp,
  parseForceDaemon,
  parseKeyExpiry,
  parseStatus,
  parseStatusVersion,
  parseWhois
} from './tailscale'
import type { ExecFileFn, LoginChild, SpawnFn } from './tailscale'

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as unknown

describe('direcciones', () => {
  it('reconoce los rangos de Tailscale', () => {
    for (const ip of ['100.64.0.0', '100.101.102.103', '100.127.255.255', 'fd7a:115c:a1e0::1', 'fd7a:115c:a1e0:ab12::5']) {
      expect(isTailscaleAddress(ip), ip).toBe(true)
    }
    for (const ip of ['100.63.255.255', '100.128.0.0', '192.168.1.5', '10.0.0.1', '8.8.8.8', 'fd7a:115c:a1e1::1', 'fe80::1', '::']) {
      expect(isTailscaleAddress(ip), ip).toBe(false)
    }
  })

  it('reconoce loopback', () => {
    for (const ip of ['127.0.0.1', '127.255.255.254', '::1']) expect(isLoopback(ip), ip).toBe(true)
    for (const ip of ['128.0.0.1', '0.0.0.0', '::', '::2', '100.64.0.1']) expect(isLoopback(ip), ip).toBe(false)
  })

  it('normaliza las IPv4 mapeadas', () => {
    expect(normalizeIp('::ffff:100.64.0.1')).toEqual({ address: '100.64.0.1', family: 4 })
    expect(normalizeIp('::ffff:6440:1')).toEqual({ address: '100.64.0.1', family: 4 })
    expect(normalizeIp('[::1]')).toEqual({ address: '::1', family: 6 })
    expect(normalizeIp('fe80::1%eth0')).toEqual({ address: 'fe80::1', family: 6 })
    expect(isTailscaleAddress('::ffff:100.101.102.103')).toBe(true)
    expect(isLoopback('::ffff:127.0.0.1')).toBe(true)
    expect(isAllowedBindAddress('::ffff:192.168.0.2')).toBe(false)
  })

  it('rechaza lo que no es una IP', () => {
    for (const v of ['', 'localhost', '100.64.0', '100.64.0.1.2', '1e2.0.0.1', undefined, null, 42, {}]) {
      expect(normalizeIp(v), String(v)).toBeNull()
      expect(isAllowedBindAddress(v), String(v)).toBe(false)
    }
  })

  it('isAllowedBindAddress: Tailscale o loopback, nunca LAN ni comodín', () => {
    expect(isAllowedBindAddress('100.100.100.100')).toBe(true)
    expect(isAllowedBindAddress('127.0.0.1')).toBe(true)
    expect(isAllowedBindAddress('::1')).toBe(true)
    expect(isAllowedBindAddress('0.0.0.0')).toBe(false)
    expect(isAllowedBindAddress('::')).toBe(false)
    expect(isAllowedBindAddress('192.168.1.10')).toBe(false)
  })
})

describe('parseStatus', () => {
  it('parsea el ejemplo completo', () => {
    const s = parseStatus(fixture('tailscale-status.json'))!
    expect(s.backendState).toBe('Running')
    expect(s.magicDnsSuffix).toBe('tail1234.ts.net')
    expect(s.tailnetName).toBe('luis@example.com')
    expect(s.self).toEqual({
      hostName: 'portatil',
      dnsName: 'portatil.tail1234.ts.net',
      tailscaleIPs: ['100.101.102.103', 'fd7a:115c:a1e0::1234:5678'],
      os: 'windows',
      online: true
    })
    expect(s.peers).toHaveLength(2)
    expect(s.peers[0]).toMatchObject({ id: 'nPEER1CNTRL', hostName: 'vps', dnsName: 'vps.tail1234.ts.net', os: 'linux', online: true, userLogin: 'luis@example.com' })
    expect(s.peers[1]).toMatchObject({ hostName: 'movil', online: false, userLogin: 'ana@example.com' })
  })

  it('tolera campos ausentes y tipos raros sin lanzar', () => {
    expect(parseStatus(null)).toBeNull()
    expect(parseStatus([])).toBeNull()
    expect(parseStatus('x')).toBeNull()
    expect(parseStatus({})).toEqual({ backendState: 'NoState', self: null, peers: [], magicDnsSuffix: '', tailnetName: '', })
    const odd = parseStatus({
      BackendState: 7,
      Self: { HostName: 5, TailscaleIPs: 'no', Online: 'yes' },
      Peer: { a: null, b: 'x', c: { UserID: 9, TailscaleIPs: [1, '100.64.0.2'] } },
      User: [],
      CurrentTailnet: 'x'
    })!
    expect(odd.backendState).toBe('7')
    expect(odd.self).toEqual({ hostName: '5', dnsName: '', tailscaleIPs: [], os: '', online: false })
    expect(odd.peers).toHaveLength(1)
    expect(odd.peers[0]).toMatchObject({ tailscaleIPs: ['100.64.0.2'], userLogin: '' })
  })

  it('conserva estados desconocidos', () => {
    expect(parseStatus({ BackendState: 'Rarisimo' })!.backendState).toBe('Rarisimo')
  })
})

describe('disponibilidad: ForceDaemon y KeyExpiry', () => {
  it('ForceDaemon solo si está', () => {
    expect(parseForceDaemon('{"ForceDaemon": false}')).toBe(false)
    expect(parseForceDaemon('{"ForceDaemon":true}')).toBe(true)
    expect(parseForceDaemon('{"RouteAll": true}')).toBeNull()
  })

  it('KeyExpiry: fecha, sin el campo en marcha (no caduca) o no se sabe', () => {
    expect(parseKeyExpiry({ BackendState: 'Running', Self: { KeyExpiry: '2027-01-02T03:04:05Z' } })).toEqual({
      keyExpiry: Date.parse('2027-01-02T03:04:05Z'),
      keyExpiryDisabled: false
    })
    expect(parseKeyExpiry({ BackendState: 'Running', Self: {} })).toEqual({ keyExpiry: null, keyExpiryDisabled: true })
    expect(parseKeyExpiry({ BackendState: 'Stopped', Self: {} })).toEqual({ keyExpiry: null, keyExpiryDisabled: null })
    expect(parseKeyExpiry({ BackendState: 'Running', Self: { KeyExpiry: 'mañana' } })).toEqual({
      keyExpiry: null,
      keyExpiryDisabled: null
    })
    expect(parseKeyExpiry('nada')).toEqual({ keyExpiry: null, keyExpiryDisabled: null })
  })
})

describe('parseStatusVersion', () => {
  it('la versión corta de la larga del servicio', () => {
    expect(parseStatusVersion(fixture('tailscale-status.json'))).toBe('1.80.2')
    expect(parseStatusVersion({ Version: '1.76.6-t3b9b5d3c4-g8a1b2c3d4' })).toBe('1.76.6')
    expect(parseStatusVersion({ Version: ' 1.80.0-fake ' })).toBe('1.80.0')
  })
  it('sin versión o con una que no se reconoce: null', () => {
    for (const json of [null, {}, { Version: '' }, { Version: 'dev' }, { Version: 7 }, []]) {
      expect(parseStatusVersion(json), JSON.stringify(json)).toBeNull()
    }
  })
})

describe('parseWhois', () => {
  it('parsea el ejemplo', () => {
    expect(parseWhois(fixture('tailscale-whois.json'))).toEqual({
      nodeName: 'vps.tail1234.ts.net',
      computedName: 'vps',
      hostName: 'vps-hetzner',
      os: 'linux',
      userLogin: 'luis@example.com',
      userDisplayName: 'Luis'
    })
  })
  it('tolera formas raras', () => {
    expect(parseWhois(null)).toBeNull()
    expect(parseWhois({})).toBeNull()
    expect(parseWhois({ Node: 3, UserProfile: 'x' })).toBeNull()
    expect(parseWhois({ UserProfile: { LoginName: 'a@b' } })).toMatchObject({ userLogin: 'a@b', nodeName: '' })
  })
})

describe('listenAddresses', () => {
  it('devuelve solo las IPs propias permitidas', () => {
    const base = parseStatus(fixture('tailscale-status.json'))!
    expect(listenAddresses(base)).toEqual(['100.101.102.103', 'fd7a:115c:a1e0::1234:5678'])
    const mixed = { ...base, self: { ...base.self!, tailscaleIPs: ['192.168.1.4', '0.0.0.0', '100.64.0.9', '127.0.0.1', 'nada'] } }
    expect(listenAddresses(mixed)).toEqual(['100.64.0.9', '127.0.0.1'])
    expect(listenAddresses({ ...base, self: null })).toEqual([])
  })
})

describe('findTailscaleCli', () => {
  it('prefiere el PATH', () => {
    const exists = (p: string) => p === '/opt/bin/tailscale' || p === '/usr/bin/tailscale'
    expect(findTailscaleCli({ env: { PATH: '/x:/opt/bin' }, platform: 'linux', exists })).toBe('/opt/bin/tailscale')
  })
  it('usa las rutas conocidas por sistema', () => {
    const only = (path: string) => (p: string) => p === path
    expect(findTailscaleCli({ env: { PATH: '' }, platform: 'win32', exists: only('C:\\Program Files\\Tailscale\\tailscale.exe') })).toBe(
      'C:\\Program Files\\Tailscale\\tailscale.exe'
    )
    expect(findTailscaleCli({ env: {}, platform: 'darwin', exists: only('/Applications/Tailscale.app/Contents/MacOS/Tailscale') })).toBe(
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
    )
    expect(findTailscaleCli({ env: {}, platform: 'linux', exists: only('/usr/local/bin/tailscale') })).toBe('/usr/local/bin/tailscale')
    expect(findTailscaleCli({ env: {}, platform: 'linux', exists: () => false })).toBeNull()
  })
  it('en Windows lee `Path` y prueba .exe', () => {
    const exists = (p: string) => p === 'C:\\ts\\tailscale.exe'
    expect(findTailscaleCli({ env: { Path: 'C:\\a;C:\\ts\\' }, platform: 'win32', exists })).toBe('C:\\ts\\tailscale.exe')
  })
})

describe('createTailscale (execFile falso)', () => {
  const found = { exists: () => true, env: { PATH: '/bin' }, platform: 'linux' as const }
  const ok = (json: unknown): ExecFileFn => async () => ({ stdout: JSON.stringify(json), stderr: '' })
  const rejects = (props: Record<string, unknown>): ExecFileFn => async () => {
    throw Object.assign(new Error('boom'), props)
  }

  it('sin CLI: not-installed', async () => {
    expect(await createTailscale({ exists: () => false, env: {}, platform: 'linux' }).status()).toEqual({ kind: 'not-installed' })
  })
  it('ENOENT al ejecutar: not-installed', async () => {
    expect(await createTailscale({ ...found, execFile: rejects({ code: 'ENOENT' }) }).status()).toEqual({ kind: 'not-installed' })
  })
  it('la CLI falla: error en español con el detalle', async () => {
    const r = await createTailscale({ ...found, execFile: rejects({ stderr: 'failed to connect to local tailscaled\nmás' }) }).status()
    expect(r).toEqual({ kind: 'error', message: 'No se pudo consultar Tailscale: failed to connect to local tailscaled' })
  })
  it('timeout: error', async () => {
    const r = await createTailscale({ ...found, execFile: rejects({ killed: true, signal: 'SIGTERM' }) }).status()
    expect(r).toEqual({ kind: 'error', message: 'Tailscale no respondió a tiempo.' })
  })
  it('salida que no es JSON: error', async () => {
    const r = await createTailscale({ ...found, execFile: async () => ({ stdout: 'hola', stderr: '' }) }).status()
    expect(r.kind).toBe('error')
  })
  it('mapea los estados del backend', async () => {
    const st = (s: string) => createTailscale({ ...found, execFile: ok({ BackendState: s }) }).status()
    expect(await st('NeedsLogin')).toEqual({ kind: 'needs-login', machineAuth: false })
    expect(await st('NeedsMachineAuth')).toEqual({ kind: 'needs-login', machineAuth: true })
    expect(await st('Stopped')).toEqual({ kind: 'stopped' })
    expect((await st('Starting')).kind).toBe('error')
    expect((await st('NoState')).kind).toBe('error')
    expect((await st('Running')).kind).toBe('running')
  })
  it('con la versión, si viene (en cualquier estado que responda)', async () => {
    const st = (s: string) =>
      createTailscale({ ...found, execFile: ok({ BackendState: s, Version: '1.80.2-t1234abcd' }) }).status()
    expect(await st('Stopped')).toEqual({ kind: 'stopped', version: '1.80.2' })
    expect(await st('NeedsLogin')).toEqual({ kind: 'needs-login', machineAuth: false, version: '1.80.2' })
    expect(await st('Starting')).toMatchObject({ kind: 'error', version: '1.80.2' })
    expect(await st('Running')).toMatchObject({ kind: 'running', version: '1.80.2' })
  })
  it('llama sin shell, con timeout y los argumentos esperados', async () => {
    const calls: Array<{ file: string; args: string[]; timeout: number }> = []
    const execFile: ExecFileFn = async (file, args, o) => {
      calls.push({ file, args, timeout: o.timeout })
      return { stdout: JSON.stringify(fixture('tailscale-whois.json')), stderr: '' }
    }
    const ts = createTailscale({ ...found, execFile, timeoutMs: 1234, exists: (p) => p === '/bin/tailscale' })
    expect((await ts.whois('100.64.0.7'))?.userLogin).toBe('luis@example.com')
    expect(calls).toEqual([{ file: '/bin/tailscale', args: ['whois', '--json', '100.64.0.7'], timeout: 1234 }])
    // Un argumento que no es una IP no llega a la CLI.
    expect(await ts.whois('--help')).toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('disponibilidad: modo desatendido y caducidad de la clave, cada uno por su lado', async () => {
    const execFile: ExecFileFn = async (_file, args) => {
      if (args[0] === 'debug') return { stdout: '{\n  "WantRunning": true,\n  "ForceDaemon": true,\n  "Config": {}\n}\n', stderr: '' }
      return { stdout: JSON.stringify({ BackendState: 'Running', Self: { KeyExpiry: '2027-06-01T10:00:00Z' } }), stderr: '' }
    }
    expect(await createTailscale({ ...found, execFile }).availability?.()).toEqual({
      unattended: true,
      keyExpiry: Date.parse('2027-06-01T10:00:00Z'),
      keyExpiryDisabled: false
    })
    // `debug prefs` falla (CLI antigua o falsa): solo eso queda sin saber.
    const noPrefs: ExecFileFn = async (_file, args) => {
      if (args[0] === 'debug') throw new Error('unknown subcommand')
      return { stdout: JSON.stringify({ BackendState: 'Running', Self: { HostName: 'x' } }), stderr: '' }
    }
    expect(await createTailscale({ ...found, execFile: noPrefs }).availability?.()).toEqual({
      unattended: null,
      keyExpiry: null,
      keyExpiryDisabled: true
    })
    expect(await createTailscale({ exists: () => false, env: {}, platform: 'linux' }).availability?.()).toBeNull()
  })

  it('CLI fija (pruebas): sin buscarla; si es un script, con Node y ELECTRON_RUN_AS_NODE', async () => {
    expect(isNodeScript('C:\\x\\fake-tailscale.mjs')).toBe(true)
    expect(isNodeScript('/x/fake.cjs')).toBe(true)
    expect(isNodeScript('C:\\Program Files\\Tailscale\\tailscale.exe')).toBe(false)
    const calls: Array<{ file: string; args: string[]; env?: NodeJS.ProcessEnv }> = []
    const execFile: ExecFileFn = async (file, args, o) => {
      calls.push({ file, args, env: o.env })
      return { stdout: JSON.stringify({ BackendState: 'Stopped' }), stderr: '' }
    }
    const script = createTailscale({ execFile, exists: () => false, cliPath: '/e2e/fake.mjs', nodePath: '/node', env: { A: '1' } })
    expect(script.findCli()).toBe('/e2e/fake.mjs')
    expect(await script.status()).toEqual({ kind: 'stopped' })
    expect(calls[0]).toEqual({ file: '/node', args: ['/e2e/fake.mjs', 'status', '--json'], env: { A: '1', ELECTRON_RUN_AS_NODE: '1' } })
    const exe = createTailscale({ execFile, exists: () => false, cliPath: '/opt/tailscale', env: { A: '1' } })
    await exe.status()
    expect(calls[1]).toEqual({ file: '/opt/tailscale', args: ['status', '--json'], env: { A: '1' } })
  })
})

describe('«Iniciar sesión» (tailscale up)', () => {
  /** Un `tailscale up` falso que se maneja desde el test. */
  class FakeChild extends EventEmitter implements LoginChild {
    readonly stdout = new EventEmitter()
    readonly stderr = new EventEmitter()
    killed = false
    kill(): boolean {
      this.killed = true
      this.emit('exit', null)
      return true
    }
  }
  const setup = (opts: { loginUrlWaitMs?: number; loginMaxMs?: number; throws?: Error } = {}) => {
    const children: FakeChild[] = []
    const calls: Array<{ file: string; args: string[]; env?: NodeJS.ProcessEnv }> = []
    const spawn: SpawnFn = (file, args, o) => {
      if (opts.throws) throw opts.throws
      calls.push({ file, args, env: o.env })
      const child = new FakeChild()
      children.push(child)
      return child
    }
    const ts = createTailscale({
      spawn,
      exists: (p) => p === '/bin/tailscale',
      env: { PATH: '/bin' },
      platform: 'linux',
      loginUrlWaitMs: opts.loginUrlWaitMs ?? 1000,
      loginMaxMs: opts.loginMaxMs ?? 60_000
    })
    return { ts, children, calls }
  }
  const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

  it('findLoginUrl y loginFailureMessage', () => {
    expect(findLoginUrl('\nTo authenticate, visit:\n\n\thttps://login.tailscale.com/a/abc123\n\n')).toBe(
      'https://login.tailscale.com/a/abc123'
    )
    expect(findLoginUrl('visita https://login.tailscale.com/a/x.')).toBe('https://login.tailscale.com/a/x')
    expect(findLoginUrl('nada que ver http://inseguro')).toBeNull()
    expect(loginFailureMessage('\n  error: Access denied \nhttps://x\n')).toBe(
      'No se pudo iniciar Tailscale: error: Access denied'
    )
    expect(loginFailureMessage('')).toBe('No se pudo iniciar Tailscale.')
  })

  it('sin CLI: not-installed, sin lanzar nada', async () => {
    const spawn = vi.fn()
    const ts = createTailscale({ spawn, exists: () => false, env: {}, platform: 'linux' })
    expect(await ts.login()).toEqual({ kind: 'not-installed' })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('da la página de inicio de sesión en cuanto aparece (por stderr, troceada)', async () => {
    const { ts, children, calls } = setup()
    const result = ts.login()
    await tick()
    expect(calls).toEqual([{ file: '/bin/tailscale', args: ['up'], env: { PATH: '/bin' } }])
    children[0]!.stderr.emit('data', Buffer.from('\nTo authenticate, visit:\n\n\thttps://login.tail'))
    children[0]!.stderr.emit('data', 'scale.com/a/abc\n\n')
    expect(await result).toEqual({ kind: 'url', url: 'https://login.tailscale.com/a/abc' })
    // Mientras sigue esperando, otro clic reutiliza el mismo `tailscale up`.
    expect(await ts.login()).toEqual({ kind: 'url', url: 'https://login.tailscale.com/a/abc' })
    expect(calls).toHaveLength(1)
    children[0]!.emit('exit', 0)
  })

  it('sale bien sin URL (ya había sesión y estaba parado): started; el siguiente lanza otro', async () => {
    const { ts, children, calls } = setup()
    const result = ts.login()
    await tick()
    children[0]!.emit('exit', 0)
    expect(await result).toEqual({ kind: 'started' })
    const again = ts.login()
    await tick()
    expect(calls).toHaveLength(2)
    children[1]!.emit('exit', 0)
    expect(await again).toEqual({ kind: 'started' })
  })

  it('sale con error: el motivo en español', async () => {
    const { ts, children } = setup()
    const result = ts.login()
    await tick()
    children[0]!.stderr.emit('data', 'failed to connect to local tailscaled\n')
    children[0]!.emit('exit', 1)
    expect(await result).toEqual({
      kind: 'error',
      message: 'No se pudo iniciar Tailscale: failed to connect to local tailscaled'
    })
  })

  it('ENOENT: not-installed; spawn que lanza: error', async () => {
    const { ts, children } = setup()
    const result = ts.login()
    await tick()
    children[0]!.emit('error', Object.assign(new Error('spawn tailscale ENOENT'), { code: 'ENOENT' }))
    expect(await result).toEqual({ kind: 'not-installed' })
    const broken = setup({ throws: new Error('EACCES') }).ts
    expect(await broken.login()).toEqual({ kind: 'error', message: 'No se pudo iniciar Tailscale: EACCES' })
  })

  it('sin URL ni final a tiempo: waiting; pasado el tope, se corta', async () => {
    vi.useFakeTimers()
    try {
      const { ts, children } = setup({ loginUrlWaitMs: 100, loginMaxMs: 1000 })
      const result = ts.login()
      await vi.advanceTimersByTimeAsync(150)
      expect(await result).toEqual({ kind: 'waiting' })
      expect(children[0]!.killed).toBe(false)
      await vi.advanceTimersByTimeAsync(1000)
      expect(children[0]!.killed).toBe(true)
      // El cortado ya terminó: el siguiente clic lanza otro.
      const again = ts.login()
      children[1]!.emit('exit', 0)
      expect(await again).toEqual({ kind: 'started' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('con el tailscale falso de verdad', () => {
  const dir = resolve(__dirname, '../../../e2e/fixtures/fake-tailscale')
  const script = join(dir, 'fake-tailscale.mjs')
  const tmps: string[] = []
  afterEach(() => {
    for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  /**
   * `execFile` real. En Windows `execFile` no puede lanzar `.cmd` sin shell, así que el ejecutable
   * falso (`tailscale.cmd` en el PATH) se ejecuta como `node fake-tailscale.mjs`, que es lo que hace el .cmd.
   */
  const realExecFile =
    (stateFile?: string): ExecFileFn =>
    (file, args, o) =>
      new Promise((res, rej) => {
        const isCmd = /\.(cmd|bat)$/i.test(file)
        const [cmd, argv] = isCmd ? [process.execPath, [script, ...args]] : [file, args]
        nodeExecFile(
          cmd,
          argv,
          { ...o, encoding: 'utf8', env: { ...process.env, ...(stateFile ? { ORQUESTA_FAKE_TAILSCALE_STATE: stateFile } : {}) } },
          (err, stdout, stderr) => (err ? rej(Object.assign(err, { stdout, stderr })) : res({ stdout, stderr }))
        )
      })

  const client = (stateFile?: string) =>
    createTailscale({
      execFile: realExecFile(stateFile),
      env: { PATH: dir, Path: dir },
      platform: process.platform,
      timeoutMs: 15000
    })

  const writeState = (state: unknown): string => {
    const d = mkdtempSync(join(tmpdir(), 'orq-fake-ts-'))
    tmps.push(d)
    const f = join(d, 'state.json')
    writeFileSync(f, JSON.stringify(state))
    return f
  }

  it('encuentra la CLI falsa en el PATH', () => {
    expect(client().findCli()).toMatch(/tailscale(\.cmd)?$/)
  })

  it('estado por defecto: Running con 127.0.0.1', async () => {
    const r = await client().status()
    expect(r.kind).toBe('running')
    if (r.kind !== 'running') return
    expect(r.status.self?.tailscaleIPs).toEqual(['127.0.0.1'])
    expect(listenAddresses(r.status)).toEqual(['127.0.0.1'])
    expect(r.status.self?.dnsName).toBe('fake-host.fake.ts.net')
    expect(r.version).toBe('1.80.0')
  })

  it('estado configurado desde el archivo', async () => {
    const f = writeState({ status: fixture('tailscale-status.json'), whois: { '100.64.0.7': fixture('tailscale-whois.json') } })
    const ts = client(f)
    const r = await ts.status()
    expect(r.kind === 'running' && r.status.peers.map((p) => p.hostName)).toEqual(['vps', 'movil'])
    expect((await ts.whois('100.64.0.7'))?.computedName).toBe('vps')
    expect(await ts.whois('100.64.0.99')).toBeNull()
  })

  it('whois por defecto', async () => {
    expect((await client().whois('127.0.0.1'))?.userLogin).toBe('fake@example.com')
  })

  it('con `cliPath` al .mjs y el execFile de verdad (lo que hace ORQUESTA_TAILSCALE_CLI)', async () => {
    const f = writeState({ status: { BackendState: 'Running', Self: { TailscaleIPs: ['127.0.0.1'] } } })
    const ts = createTailscale({ cliPath: script, env: { ...process.env, ORQUESTA_FAKE_TAILSCALE_STATE: f }, timeoutMs: 15000 })
    const r = await ts.status()
    expect(r.kind === 'running' && listenAddresses(r.status)).toEqual(['127.0.0.1'])
  })

  it('«Iniciar sesión» con el spawn de verdad: la página, o en marcha sin ella', async () => {
    const withUrl = writeState({ up: { url: 'https://login.tailscale.com/a/fake' } })
    const ts = createTailscale({ cliPath: script, env: { ...process.env, ORQUESTA_FAKE_TAILSCALE_STATE: withUrl } })
    expect(await ts.login()).toEqual({ kind: 'url', url: 'https://login.tailscale.com/a/fake' })
    const plain = createTailscale({ cliPath: script, env: { ...process.env, ORQUESTA_FAKE_TAILSCALE_STATE: writeState({}) } })
    expect(await plain.login()).toEqual({ kind: 'started' })
  })

  it('NeedsLogin desde el archivo', async () => {
    const f = writeState({ status: { BackendState: 'NeedsLogin' } })
    expect(await client(f).status()).toEqual({ kind: 'needs-login', machineAuth: false })
  })

  it('el estado puede pedir que falle', async () => {
    const f = writeState({ fail: 'tailscaled no está corriendo' })
    const r = await client(f).status()
    expect(r).toEqual({ kind: 'error', message: 'No se pudo consultar Tailscale: tailscaled no está corriendo' })
  })

  it('--fail sale con código 1', async () => {
    await expect(realExecFile()(client().findCli()!, ['--fail', 'status', '--json'], { timeout: 15000, windowsHide: true, maxBuffer: 1e6 })).rejects.toMatchObject({
      code: 1
    })
  })
})
