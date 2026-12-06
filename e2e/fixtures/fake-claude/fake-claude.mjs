// `claude` falso para los tests e2e: sin red, sin credenciales.
import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)

// Los tests no pueden leer el canvas de xterm: anotan aquí cada arranque interactivo.
const logArgs = () => {
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(args)}\n`)
}

if (args.includes('--version')) {
  console.log('9.9.9 (Claude Code)')
  process.exit(0)
}

// Cuentas: con `CLAUDE_CONFIG_DIR` (cuentas añadidas en Orquesta) la sesión es un archivo marcador en esa carpeta;
// sin la variable (la cuenta principal), siempre hay sesión.
const configDir = process.env.CLAUDE_CONFIG_DIR
const sessionMarker = configDir ? join(configDir, '.fake-claude-session') : null

if (args[0] === 'auth' && args[1] === 'status') {
  const loggedIn = sessionMarker === null || existsSync(sessionMarker)
  console.log(
    JSON.stringify(
      loggedIn
        ? { loggedIn: true, authMethod: 'claude.ai', email: 'e2e@example.com', subscriptionType: 'pro' }
        : { loggedIn: false }
    )
  )
  process.exit(loggedIn ? 0 : 1)
}

if (args[0] === 'auth' && args[1] === 'login') {
  if (sessionMarker) writeFileSync(sessionMarker, 'e2e')
  console.log('Login successful.')
  process.exit(0)
}

if (args[0] === 'auth' && args[1] === 'logout') {
  if (sessionMarker) rmSync(sessionMarker, { force: true })
  console.log('Successfully logged out.')
  process.exit(0)
}

// `claude -p /usage --output-format json`: el uso de la cuenta, local y sin modelo (lo consulta la app al arrancar).
if (args.includes('-p') && args.includes('/usage')) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const at = (hours) => {
    const d = new Date(Date.now() + hours * 3_600_000)
    const h = d.getHours()
    return `${months[d.getMonth()]} ${d.getDate()}, ${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'am' : 'pm'}`
  }
  const result = [
    'You are currently using your subscription to power your Claude Code usage',
    '',
    `Current session: 12% used · resets ${at(3)}`,
    `Current week (all models): 34% used · resets ${at(72)}`
  ].join('\n')
  console.log(
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0, local_command: 'usage', result })
  )
  process.exit(0)
}

logArgs()

// `--resume <id>` con un id que no existe (contiene «deadbeef»): falla como el Claude real.
const resumeAt = args.indexOf('--resume')
if (resumeAt !== -1 && String(args[resumeAt + 1] ?? '').includes('deadbeef')) {
  console.log(`No conversation found with session ID: ${args[resumeAt + 1]}`)
  process.exit(1)
}

console.log(`FAKE-CLAUDE ARGS ${JSON.stringify(args)}`)
process.stdout.write('> ')

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  console.log(`eco: ${line}`)
  process.stdout.write('> ')
})
rl.on('close', () => process.exit(0))
// Mantiene el proceso vivo aunque stdin no emita nada.
setInterval(() => {}, 1 << 30)
