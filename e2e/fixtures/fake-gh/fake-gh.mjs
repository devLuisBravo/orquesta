#!/usr/bin/env node
// GitHub CLI (`gh`) falsa para los tests: sin red y sin credenciales (nunca imprime un token, ni enmascarado de
// verdad). Responde a `--version`, `auth status` (con `--json hosts` o en texto), `config get user` y
// `auth login --web`. Se usa con `ORQUESTA_GH_CLI=<ruta a este archivo>` (el anfitrión la ejecuta en modo Node).
//
// «No instalada»: `ORQUESTA_GH_CLI` apuntando a un archivo que no existe; `fake-winget.mjs` la «instala» copiando
// este script ahí.
//
// El estado sale del JSON cuya ruta llega en ORQUESTA_FAKE_GH_STATE (y `auth login` lo reescribe):
//   { "version": "2.106.1",
//     "login": "cuenta" | null,          // cuenta de github.com; null o ausente = sin sesión
//     "source": "keyring",               // tokenSource: keyring | oauth_token | GH_TOKEN
//     "check": "ok" | "invalid" | "offline" | "timeout" | "refresh-expired" | "hang",
//                                        // cómo sale la comprobación con la API; "hang" se queda colgada
//     "legacy": true,                    // como una versión sin `--json` (sale `unknown flag: --json`)
//     "device": { "code": "FAKE-1234", "url": "https://github.com/login/device", "loginAs": "cuenta",
//                 "exitCode": 0 },       // lo de `auth login`: código, página, la cuenta que queda y cómo sale
//     "repos": { "dueño/repo": { "visibility": "PRIVATE" | "PUBLIC" | "INTERNAL", "viewerPermission": "ADMIN",
//                "id": "R_1", "owner": "dueño" } },   // lo de `repo view`; `repo create` añade el suyo
//     "created": [ { "name", "source", "private" } ],  // cada `repo create`
//     "fail": true | "mensaje" }         // cualquier orden sale con 1 (y ese mensaje)
// Sin variable: versión 2.106.1-fake con sesión de `fake-user`; `auth login` funciona pero no guarda nada.
// Con `--fail` en los argumentos, sale con 1.
//
// `auth login` imprime en stderr, como la de verdad, `! First copy your one-time code: CÓDIGO` y
// `Press Enter to open URL in your browser... `; espera una línea (o el fin) de la entrada; con `GH_BROWSER`, como la
// de verdad, la parte como una shell y la ejecuta con la URL como un argumento más (sin shell; si falla, solo lo
// avisa) y apunta en el estado `browser` (`{ launcher, status }`; sin `GH_BROWSER`, `launcher: null` y no abre nada);
// con `device.exitCode` distinto de 0 sale así; si no, apunta en el estado `login` (= `device.loginAs` o
// `fake-user`), `loginArgs`, `loginCount` y `loginTelemetry` (el `GH_TELEMETRY` que recibió), y termina con
// `✓ Logged in as CUENTA`.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const HOST = 'github.com'
const MASKED_TOKEN = 'gho_************************************'
const args = process.argv.slice(2)
const stateFile = process.env.ORQUESTA_FAKE_GH_STATE

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

let state = { version: '2.106.1-fake', login: 'fake-user', check: 'ok', source: 'keyring' }
if (stateFile) {
  try {
    state = JSON.parse(readFileSync(stateFile, 'utf8'))
  } catch (e) {
    fail(`fake-gh: no se pudo leer el estado: ${e instanceof Error ? e.message : String(e)}`)
  }
}
const save = () => {
  if (stateFile) writeFileSync(stateFile, JSON.stringify(state, null, 2))
}

/** Como el `shlex` de gh: palabras separadas por espacios, con comillas simples (literales) y dobles (con `\`). */
function shellWords(text) {
  const words = []
  let word = null
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote === "'") {
      if (c === "'") quote = null
      else word += c
    } else if (quote === '"') {
      if (c === '"') quote = null
      else if (c === '\\' && i + 1 < text.length) word += text[++i]
      else word += c
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word)
      word = null
    } else if (c === "'" || c === '"') {
      quote = c
      word ??= ''
    } else if (c === '\\' && i + 1 < text.length) {
      word = (word ?? '') + text[++i]
    } else {
      word = (word ?? '') + c
    }
  }
  if (word !== null) words.push(word)
  return words
}

if (args.includes('--fail') || state.fail) fail(typeof state.fail === 'string' ? state.fail : 'fake-gh: fallo pedido')

const version = state.version ?? '2.106.1'
const login = typeof state.login === 'string' && state.login ? state.login : null
const source = state.source ?? 'keyring'
const has = (flag) => args.includes(flag)
const valueOf = (flag) => {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}
const FLAGS_WITH_VALUE = ['--hostname', '-h', '--host', '--json', '--git-protocol', '-p', '--source', '-s', '--remote', '-r']
const positional = args.filter((a, i) => !a.startsWith('-') && !FLAGS_WITH_VALUE.includes(args[i - 1]))
const [cmd, sub] = positional

// ---------- gh --version ----------
if (has('--version') || cmd === 'version') {
  process.stdout.write(`gh version ${version} (2026-12-04)\nhttps://github.com/cli/cli/releases/tag/v${version}\n`)
  process.exit(0)
}

// ---------- gh config get user --host github.com ----------
if (cmd === 'config' && sub === 'get') {
  const key = positional[2]
  if (key === 'user' && login && (valueOf('--host') ?? valueOf('-h')) === HOST) {
    process.stdout.write(`${login}\n`)
    process.exit(0)
  }
  fail(`could not find key "${key}"`)
}

// ---------- gh auth status ----------
if (cmd === 'auth' && sub === 'status') {
  if (has('--show-token') || has('-t')) fail('fake-gh: --show-token no está permitido en los tests')
  const json = has('--json')
  if (json && state.legacy) fail('unknown flag: --json\n\nUsage:  gh auth status [flags]\n')
  const hostname = valueOf('--hostname') ?? valueOf('-h')
  if (!login || (hostname && hostname !== HOST)) {
    process.stderr.write(
      hostname && login
        ? `You are not logged into any accounts on ${hostname}\n`
        : 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n'
    )
    if (json) {
      process.stdout.write('{"hosts":{}}\n')
      process.exit(0)
    }
    process.exit(1)
  }
  const check = state.check ?? 'ok'
  if (check === 'hang') {
    // Como una red colgada: hasta que la maten.
    setInterval(() => undefined, 60_000)
  } else {
    const entry = { state: 'success', active: true, host: HOST, login, tokenSource: source, gitProtocol: 'https' }
    const API = 'Get "https://api.github.com/"'
    const failures = {
      invalid: { state: 'error', error: 'HTTP 401: Bad credentials (https://api.github.com/)' },
      offline: { state: 'error', error: `${API}: dial tcp: lookup api.github.com: no such host` },
      timeout: { state: 'timeout', error: `${API}: context deadline exceeded (Client.Timeout exceeded while awaiting headers)` },
      'refresh-expired': {
        state: 'refresh_expired',
        error: 'refresh token for github.com was rejected; the stored credential was removed',
        tokenSource: ''
      }
    }
    if (failures[check]) Object.assign(entry, failures[check])
    if (check === 'ok') entry.scopes = 'gist, read:org, repo, workflow'
    if (json) {
      process.stdout.write(`${JSON.stringify({ hosts: { [HOST]: [entry] } })}\n`)
      process.exit(0)
    }
    const lines = [HOST]
    if (entry.state === 'success') {
      lines.push(
        `  ✓ Logged in to ${HOST} account ${login} (${source})`,
        '  - Active account: true',
        '  - Git operations protocol: https',
        `  - Token: ${MASKED_TOKEN}`,
        "  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'"
      )
    } else if (entry.state === 'timeout') {
      lines.push(`  X Timeout trying to log in to ${HOST} account ${login} (${source})`, '  - Active account: true')
    } else if (entry.state === 'refresh_expired') {
      lines.push(`  X Refresh token for ${HOST} account ${login} was rejected`, '  - Active account: true')
    } else {
      lines.push(
        `  X Failed to log in to ${HOST} account ${login} (${source})`,
        '  - Active account: true',
        `  - The token in ${source} is invalid.`,
        `  - To re-authenticate, run: gh auth login -h ${HOST}`,
        `  - To forget about this account, run: gh auth logout -h ${HOST} -u ${login}`
      )
    }
    if (entry.error) lines.push(`  - Error: ${entry.error}`)
    const text = `${lines.join('\n')}\n\n`
    if (entry.state === 'success') {
      process.stdout.write(text)
      process.exit(0)
    }
    process.stderr.write(text)
    process.exit(1)
  }
} else if (cmd === 'auth' && sub === 'login') {
  // ---------- gh auth login --web ----------
  if (!has('--web') && !has('-w')) fail('fake-gh: solo se admite `auth login --web`')
  const device = state.device ?? {}
  const code = device.code ?? 'FAKE-1234'
  const url = device.url ?? 'https://github.com/login/device'
  const tty = process.stderr.isTTY === true
  const bold = (s) => (tty ? `\x1b[1m${s}\x1b[0m` : s)
  process.stderr.write(`\n${tty ? '\x1b[33m!\x1b[0m' : '!'} First copy your one-time code: ${bold(code)}\n`)
  process.stderr.write(`${bold('Press Enter')} to open ${url} in your browser... `)
  await new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin })
    rl.once('line', () => {
      rl.close()
      resolve()
    })
    rl.once('close', resolve)
  })
  process.stderr.write('\n')
  const launcher = process.env.GH_BROWSER || null
  state.browser = { launcher, status: null }
  if (launcher) {
    const [file, ...rest] = shellWords(launcher)
    const opened = spawnSync(file, [...rest, url], { stdio: 'inherit', windowsHide: true })
    state.browser.status = opened.error ? String(opened.error.message) : opened.status
    if (opened.error || opened.status !== 0) {
      process.stderr.write(`! Failed opening a web browser at ${url}\n  Please try entering the URL in your browser manually\n`)
    }
  }
  state.loginTelemetry = process.env.GH_TELEMETRY ?? null
  save()
  if (typeof device.exitCode === 'number' && device.exitCode !== 0) {
    fail('error: authorization was denied by the user (fake)', device.exitCode)
  }
  const account = device.loginAs ?? 'fake-user'
  state.login = account
  state.check = 'ok'
  state.loginArgs = args
  state.loginCount = (state.loginCount ?? 0) + 1
  save()
  const ok = tty ? '\x1b[32m✓\x1b[0m' : '✓'
  process.stderr.write(`${ok} Authentication complete.\n- gh config set -h ${HOST} git_protocol https\n`)
  process.stderr.write(`${ok} Configured git protocol\n${ok} Logged in as ${bold(account)}\n`)
  process.exit(0)
} else if (cmd === 'repo' && sub === 'view') {
  // ---------- gh repo view <dueño/repo> --json … ----------
  if (!login) fail('To get started with GitHub CLI, please run:  gh auth login')
  const name = positional[2]
  const repo = state.repos?.[name]
  if (!repo) fail(`GraphQL: Could not resolve to a Repository with the name '${name}'. (repository)`)
  const fields = (valueOf('--json') ?? '').split(',').filter(Boolean)
  const full = {
    id: repo.id ?? `R_${name}`,
    visibility: repo.visibility ?? 'PRIVATE',
    viewerPermission: repo.viewerPermission ?? 'ADMIN',
    owner: { id: 'U_1', login: repo.owner ?? name.split('/')[0] },
    nameWithOwner: name
  }
  const out = Object.fromEntries(fields.map((f) => [f, full[f]]))
  process.stdout.write(`${JSON.stringify(out)}\n`)
  process.exit(0)
} else if (cmd === 'repo' && sub === 'create') {
  // ---------- gh repo create <nombre> --private --source <carpeta> --remote origin ----------
  if (!login) fail('To get started with GitHub CLI, please run:  gh auth login')
  const name = positional[2]
  const source = valueOf('--source') ?? valueOf('-s')
  const remote = valueOf('--remote') ?? valueOf('-r') ?? 'origin'
  if (!name || !source) fail('fake-gh: falta el nombre o --source')
  if (has('--push')) fail('fake-gh: --push no está permitido en los tests')
  const full = `${login}/${name}`
  state.repos = { ...(state.repos ?? {}), [full]: { visibility: has('--private') ? 'PRIVATE' : 'PUBLIC', viewerPermission: 'ADMIN', id: `R_${name}`, owner: login } }
  state.created = [...(state.created ?? []), { name, source, private: has('--private') }]
  save()
  execFileSync('git', ['-C', source, 'remote', 'add', remote, `https://github.com/${full}.git`], { stdio: 'ignore' })
  process.stdout.write(`✓ Created repository ${full} on GitHub\n  https://github.com/${full}\n✓ Added remote https://github.com/${full}.git\n`)
  process.exit(0)
} else {
  fail(`fake-gh: comando no soportado: ${args.join(' ')}`)
}
