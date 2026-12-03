// `claude` falso para los tests e2e: sin red, sin credenciales.
import { appendFileSync } from 'node:fs'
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

if (args[0] === 'auth' && args[1] === 'status') {
  console.log(
    JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'e2e@example.com', subscriptionType: 'pro' })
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
