#!/usr/bin/env node
// Tailscale falso para los e2e: responde a `status --json` y `whois --json <ip>`.
// El estado sale del JSON cuya ruta llega en ORQUESTA_FAKE_TAILSCALE_STATE:
//   { "fail": true | "mensaje", "status": { ...como `tailscale status --json` },
//     "whois": { "<ip>": { ...como `tailscale whois --json` }, "*": { ... } } }
// Sin variable, devuelve un estado `Running` con Self.TailscaleIPs = ["127.0.0.1"].
// Con `--fail` en los argumentos, o con "fail" en el estado, sale con código 1.
import { readFileSync } from 'node:fs'

const DEFAULT_STATUS = {
  Version: '1.80.0-fake',
  BackendState: 'Running',
  TailscaleIPs: ['127.0.0.1'],
  MagicDNSSuffix: 'fake.ts.net',
  CurrentTailnet: { Name: 'fake.ts.net', MagicDNSSuffix: 'fake.ts.net', MagicDNSEnabled: true },
  Self: {
    ID: 'nFAKESELF',
    HostName: 'fake-host',
    DNSName: 'fake-host.fake.ts.net.',
    OS: 'windows',
    UserID: 1,
    TailscaleIPs: ['127.0.0.1'],
    Online: true
  },
  Peer: {},
  User: { 1: { ID: 1, LoginName: 'fake@example.com', DisplayName: 'Fake User' } }
}

const DEFAULT_WHOIS = {
  Node: {
    Name: 'fake-peer.fake.ts.net.',
    ComputedName: 'fake-peer',
    Hostinfo: { Hostname: 'fake-peer', OS: 'windows' }
  },
  UserProfile: { ID: 1, LoginName: 'fake@example.com', DisplayName: 'Fake User' }
}

function fail(message) {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

let state = {}
const file = process.env.ORQUESTA_FAKE_TAILSCALE_STATE
if (file) {
  try {
    state = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    fail(`fake-tailscale: no se pudo leer el estado: ${e instanceof Error ? e.message : String(e)}`)
  }
}

const args = process.argv.slice(2)
if (args.includes('--fail') || state.fail) {
  fail(typeof state.fail === 'string' ? state.fail : "failed to connect to local tailscaled; it doesn't appear to be running")
}

const json = args.includes('--json')
const positional = args.filter((a) => !a.startsWith('-'))
const command = positional[0]

if (command === 'status' && json) {
  process.stdout.write(JSON.stringify(state.status ?? DEFAULT_STATUS))
} else if (command === 'whois' && json) {
  const ip = positional[1]
  const table = state.whois
  const entry = table ? (table[ip] ?? table['*']) : DEFAULT_WHOIS
  if (!entry) fail(`no match for IP ${ip}`)
  process.stdout.write(JSON.stringify(entry))
} else {
  fail(`fake-tailscale: comando no soportado: ${args.join(' ')}`)
}
