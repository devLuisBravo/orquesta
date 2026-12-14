// Comandos de un turno (`docs/rediseno/02-linea-de-tiempo.md` §4.3): tipo de comando por su primera línea, resumen
// de tests por runner a partir del final de su salida, saneado (ANSI, control y lo que parezca un secreto), «Exit
// code N» de Claude y lo que deja en git o en los archivos. Puro: unas pocas regex por comando.

import { MAX_COMMAND_TEXT, MAX_FAILURE_DETAIL, MAX_FAILURE_DETAIL_LINES } from '@shared/turn'
import type { CommandKind, TestOutcome } from '@shared/turn'

/** De la salida de un comando de tests solo se miran los últimos tantos caracteres. */
export const TEST_OUTPUT_TAIL = 4096

// ── Saneado ──

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

const MASK = '•••'
const SECRET_RES: RegExp[] = [
  /\b(?:sk|xai|rk|pk)-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g
]
/** `password=xxx`, `--token xxx`, `API_KEY: xxx`… (se conserva la clave y se tapa el valor). */
const KEY_VALUE_RE =
  /\b(authorization|password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key)(["']?\s*[:=]\s*["']?|\s+)(?!(?:bearer|basic|token)\b|•)([^\s"'&;,]{4,})/gi
/** `Bearer xxx`, `Basic xxx` */
const AUTH_SCHEME_RE = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi
/** `https://usuario:clave@host` */
const URL_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi

/** Quita ANSI y caracteres de control (salvo saltos de línea y tabuladores). */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '').replace(CONTROL_RE, '')
}

/** Tapa con `•••` lo que parezca un secreto. Es una red, no una garantía. */
export function maskSecrets(text: string): string {
  let out = text.replace(URL_CREDENTIALS_RE, `$1${MASK}@`)
  for (const re of SECRET_RES) out = out.replace(re, MASK)
  out = out.replace(AUTH_SCHEME_RE, `$1 ${MASK}`)
  out = out.replace(KEY_VALUE_RE, (_m, key: string, sep: string) => `${key}${sep}${MASK}`)
  return out
}

/** ANSI fuera, control fuera y secretos tapados. */
export function sanitize(text: string): string {
  return maskSecrets(stripAnsi(text))
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Primera línea no vacía de un comando, saneada y recortada. */
export function commandLine(command: string, max = MAX_COMMAND_TEXT): string {
  const line =
    command
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== '') ?? ''
  return clip(sanitize(line), max)
}

/** Últimas `MAX_FAILURE_DETAIL_LINES` líneas no vacías de una salida, saneadas y ≤ `MAX_FAILURE_DETAIL`. */
export function outputTail(output: string | null, maxLines = MAX_FAILURE_DETAIL_LINES, maxChars = MAX_FAILURE_DETAIL): string | null {
  if (!output) return null
  const lines = sanitize(output.slice(-maxChars * 4))
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== '')
  if (lines.length === 0) return null
  let text = lines.slice(-maxLines).join('\n')
  if (text.length > maxChars) text = `…${text.slice(text.length - maxChars + 1)}`
  return text
}

// ── Tipo de comando ──

/** Quita prefijos que no cambian qué es: `cd x &&`, variables `A=b`, `npx`, `sudo`, `time`… */
function core(line: string): string {
  let s = line.trim()
  for (let i = 0; i < 6; i++) {
    const before = s
    s = s.replace(/^(?:cd|pushd|set-location)\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;|\|\|)\s*/i, '')
    s = s.replace(/^(?:[A-Z_][A-Z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '')
    s = s.replace(/^\$env:[A-Za-z_][A-Za-z0-9_]*\s*=\s*(?:"[^"]*"|'[^']*'|\S+)\s*;\s*/i, '')
    s = s.replace(/^(?:sudo|time|npx|pnpx|bunx|env|exec|call|&)\s+/i, '')
    s = s.replace(/^(?:npm|pnpm|yarn|bun)\s+exec\s+(?:--\s+)?/i, '')
    if (s === before) break
  }
  return s
}

const PM = String.raw`(?:npm|pnpm|yarn|bun)`
const KIND_RULES: [CommandKind, RegExp][] = [
  [
    'test',
    new RegExp(
      String.raw`^(?:${PM}\s+(?:run\s+)?test(?:[:\w-]*)?\b|${PM}\s+run\s+(?:test|e2e|spec)[\w:-]*\b|${PM}\s+t\b|vitest\b|jest\b|mocha\b|ava\b|playwright\s+test\b|cypress\s+run\b|pytest\b|python\d?(?:\.\d+)?\s+-m\s+(?:pytest|unittest)\b|go\s+test\b|cargo\s+(?:test|nextest)\b|dotnet\s+test\b|mvn\w*\s+(?:\S+\s+)*test\b|\.?\/?gradlew?\s+(?:\S+\s+)*test\b|rspec\b|bundle\s+exec\s+rspec\b|phpunit\b|deno\s+test\b|swift\s+test\b|mix\s+test\b|tox\b|nox\b|make\s+test\b)`,
      'i'
    )
  ],
  [
    'typecheck',
    new RegExp(String.raw`^(?:tsc\b|vue-tsc\b|${PM}\s+(?:run\s+)?(?:typecheck|type-check|tsc|check-types|types)[\w:-]*\b|mypy\b|pyright\b|cargo\s+check\b)`, 'i')
  ],
  [
    'lint',
    new RegExp(
      String.raw`^(?:eslint\b|biome\s+(?:lint|check)\b|oxlint\b|prettier\s+(?:--check|-c)\b|stylelint\b|${PM}\s+(?:run\s+)?lint[\w:-]*\b|ruff\b|flake8\b|pylint\b|black\s+--check\b|golangci-lint\b|cargo\s+clippy\b|rubocop\b|shellcheck\b)`,
      'i'
    )
  ],
  [
    'install',
    new RegExp(
      String.raw`^(?:${PM}\s+(?:i|install|add|ci)\b|${PM}$|pip\d?\s+install\b|python\d?(?:\.\d+)?\s+-m\s+pip\s+install\b|uv\s+(?:pip\s+install|sync|add)\b|poetry\s+(?:install|add)\b|cargo\s+(?:add|install|fetch)\b|go\s+(?:get|mod\s+(?:download|tidy))\b|dotnet\s+(?:restore|add)\b|bundle\s+install\b|gem\s+install\b|composer\s+(?:install|require)\b|brew\s+install\b|winget\s+install\b|choco\s+install\b|apt(?:-get)?\s+install\b)`,
      'i'
    )
  ],
  [
    'build',
    new RegExp(
      String.raw`^(?:${PM}\s+(?:run\s+)?(?:build|dist|pack|compile|bundle)[\w:-]*\b|vite\s+build\b|electron-vite\s+build\b|next\s+build\b|webpack\b|rollup\b|esbuild\b|tsup\b|cargo\s+build\b|go\s+build\b|dotnet\s+(?:build|publish)\b|mvn\w*\s+(?:\S+\s+)*(?:package|install|compile)\b|\.?\/?gradlew?\s+(?:\S+\s+)*(?:build|assemble)\b|make\b|cmake\b|electron-builder\b|docker\s+build\b)`,
      'i'
    )
  ],
  ['git', /^(?:git|gh)\b/i]
]

/** Tipo de un comando por su primera línea. */
export function classifyCommand(command: string): CommandKind {
  const line = core(commandLine(command, 400))
  for (const [kind, re] of KIND_RULES) if (re.test(line)) return kind
  return 'other'
}

// ── Exit code ──

/** «Exit code N» de la primera línea del `error` de `PostToolUseFailure` de Claude; null si no viene. */
export function parseExitCode(error: string | null): number | null {
  if (!error) return null
  const first = error.split(/\r?\n/, 1)[0] ?? ''
  const m = /exit(?:ed with)?\s*code[:\s]+(-?\d{1,10})/i.exec(first)
  if (!m) return null
  const n = Number(m[1])
  return Number.isSafeInteger(n) ? n : null
}

// ── Tests ──

export interface TestSummary {
  outcome: TestOutcome
  passed: number | null
  failed: number | null
  skipped: number | null
  /** null = no se reconoció ningún runner: el resultado sale del código de salida. */
  runner: string | null
}

function num(value: string | undefined): number | null {
  if (value === undefined) return null
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : null
}

/** Último resultado de una regex global (los runners con varios proyectos imprimen varios resúmenes; vale el último). */
function lastMatch(re: RegExp, text: string): RegExpExecArray | null {
  let last: RegExpExecArray | null = null
  for (const m of text.matchAll(re)) last = m as RegExpExecArray
  return last
}

function countIn(line: string, word: RegExp): number | null {
  const m = new RegExp(String.raw`(\d+)\s+(?:${word.source})`, 'i').exec(line)
  return m ? num(m[1]) : null
}

function summary(runner: string, passed: number | null, failed: number | null, skipped: number | null): TestSummary {
  const outcome: TestOutcome = failed !== null && failed > 0 ? 'failed' : passed !== null ? 'passed' : 'unknown'
  return { runner, passed, failed, skipped, outcome }
}

type RunnerParser = (tail: string) => TestSummary | null

const RUNNERS: RunnerParser[] = [
  // vitest: « Tests  157 passed (157)» / « Tests  2 failed | 155 passed (157)»
  (t) => {
    const m = lastMatch(/^\s*Tests\s{2,}(.+)$/gm, t)
    if (!m) return null
    const line = m[1] as string
    if (!/passed|failed|skipped|todo/i.test(line) || /total/i.test(line)) return null
    return summary('vitest', countIn(line, /passed/), countIn(line, /failed/) ?? 0, countIn(line, /skipped|todo/))
  },
  // jest: «Tests:       1 failed, 2 skipped, 40 passed, 43 total»
  (t) => {
    const m = lastMatch(/^\s*Tests:\s+(.+total.*)$/gm, t)
    if (!m) return null
    const line = m[1] as string
    return summary('jest', countIn(line, /passed/) ?? 0, countIn(line, /failed/) ?? 0, countIn(line, /skipped|pending|todo/))
  },
  // pytest: «==== 3 failed, 10 passed, 1 skipped in 2.31s ====»
  (t) => {
    const m = lastMatch(/^=+ (.*(?:passed|failed|error|no tests ran).*) in [\d.]+m?s(?: \([^)]*\))? =+\s*$/gm, t)
    if (!m) return null
    const line = m[1] as string
    const failed = (countIn(line, /failed/) ?? 0) + (countIn(line, /errors?/) ?? 0)
    return summary('pytest', countIn(line, /passed/) ?? 0, failed, countIn(line, /skipped|xfailed/))
  },
  // cargo: «test result: FAILED. 8 passed; 1 failed; 0 ignored; …» (varios crates: se suman)
  (t) => {
    const all = [...t.matchAll(/test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/g)]
    if (all.length === 0) return null
    let p = 0
    let f = 0
    let s = 0
    for (const m of all) {
      p += num(m[1]) ?? 0
      f += num(m[2]) ?? 0
      s += num(m[3]) ?? 0
    }
    return summary('cargo', p, f, s)
  },
  // dotnet: «Failed!  - Failed:     1, Passed:    41, Skipped:     0, Total:    42»
  (t) => {
    const m = lastMatch(/(Passed|Failed)!\s+-\s+Failed:\s+(\d+),\s+Passed:\s+(\d+),\s+Skipped:\s+(\d+)/g, t)
    if (!m) return null
    return summary('dotnet', num(m[3]), num(m[2]), num(m[4]))
  },
  // playwright: «  2 failed» … «  40 passed (12.3s)» en líneas sueltas
  (t) => {
    const passed = lastMatch(/^\s+(\d+) passed \([\d.]+m?s\)\s*$/gm, t)
    if (!passed && !/^\s+\d+ failed\s*$/m.test(t)) return null
    const failed = lastMatch(/^\s+(\d+) failed\s*$/gm, t)
    const skipped = lastMatch(/^\s+(\d+) skipped\s*$/gm, t)
    const flaky = lastMatch(/^\s+(\d+) flaky\s*$/gm, t)
    const p = passed ? (num(passed[1]) ?? 0) + (flaky ? (num(flaky[1]) ?? 0) : 0) : 0
    return summary('playwright', p, failed ? num(failed[1]) : 0, skipped ? num(skipped[1]) : null)
  },
  // go: «ok  	pkg	0.01s» / «FAIL	pkg	0.02s» / «--- FAIL: TestX»
  (t) => {
    const ok = [...t.matchAll(/^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/gm)].length
    const failPkgs = [...t.matchAll(/^FAIL\s+\S+\s+[\d.]+s/gm)].length
    if (ok === 0 && failPkgs === 0) return null
    const failedTests = [...t.matchAll(/^\s*--- FAIL: /gm)].length
    return { runner: 'go', passed: null, failed: failedTests || failPkgs, skipped: null, outcome: failPkgs > 0 ? 'failed' : 'passed' }
  }
]

/**
 * Resumen de un run de tests con el final de su salida (sin ANSI). Sin runner reconocido, el resultado sale del código
 * de salida (`exitCode` 0 → `passed`; otro → `failed`; null → `unknown`).
 */
export function parseTestSummary(output: string | null, exitCode: number | null): TestSummary {
  const tail = output ? stripAnsi(output.slice(-TEST_OUTPUT_TAIL)).replace(/\r\n?/g, '\n') : ''
  for (const parse of RUNNERS) {
    const found = tail ? parse(tail) : null
    if (!found) continue
    // Un runner que dice «todo bien» con un código distinto de 0 (p. ej. umbral de cobertura) cuenta como fallo.
    if (found.outcome === 'passed' && exitCode !== null && exitCode !== 0) return { ...found, outcome: 'failed' }
    return found
  }
  const outcome: TestOutcome = exitCode === null ? 'unknown' : exitCode === 0 ? 'passed' : 'failed'
  return { runner: null, passed: null, failed: null, skipped: null, outcome }
}

// ── Git y borrados ──

export interface GitEffect {
  commit: boolean
  push: boolean
  /** `gh pr create`: lo que dé la salida; null si no se ve. */
  pr: { number: number; url: string } | null
  prCreate: boolean
}

const PR_URL_RE = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/

/** Lo que hace en git un comando que acabó bien (mira todos sus trozos `&&`, `;`). */
export function gitEffect(command: string, output: string | null): GitEffect {
  const parts = command.split(/&&|\|\||;|\r?\n/).map((p) => core(p.trim()))
  const commit = parts.some((p) => /^git\s+(?:-c\s+\S+\s+)*commit\b/i.test(p))
  const push = parts.some((p) => /^git\s+(?:-c\s+\S+\s+)*push\b/i.test(p))
  const prCreate = parts.some((p) => /^gh\s+pr\s+create\b/i.test(p))
  let pr: GitEffect['pr'] = null
  if (prCreate && output) {
    const m = PR_URL_RE.exec(output)
    const n = m ? num(m[1]) : null
    if (m && n) pr = { number: n, url: m[0] }
  }
  return { commit, push, pr, prCreate }
}

/** Rutas que un comando borra (`rm`, `git rm`, `del`, `Remove-Item`), tal como vienen; sin opciones ni comodines. */
export function deletedPaths(command: string): string[] {
  const out: string[] = []
  for (const raw of command.split(/&&|\|\||;|\r?\n/)) {
    const p = core(raw.trim())
    const m = /^(?:git\s+rm|rm|del|erase|rmdir|rd|remove-item|ri)\s+(.+)$/i.exec(p)
    if (!m) continue
    const args = (m[1] as string).match(/"[^"]*"|'[^']*'|\S+/g) ?? []
    for (const a of args) {
      // Opciones: `-rf`, `--force`, `-Recurse` y las de cmd (`/s`, `/q`).
      if (/^-/.test(a) || /^\/[a-z]$/i.test(a)) continue
      const clean = a.replace(/^["']|["']$/g, '')
      if (clean === '' || /[*?]/.test(clean)) continue
      out.push(clean)
      if (out.length >= 50) return out
    }
  }
  return out
}
