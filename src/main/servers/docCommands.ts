// Comandos de servidor documentados en README.md, CLAUDE.md o AGENTS.md. Solo se lee el texto:
// nunca se ejecuta nada. Una línea cuenta si trae una URL local o si el comando es claramente de servidor.

export interface DocCommand {
  command: string
  port: number | null
  /** Nombre corto para mostrar ("python -m motor panel"). */
  name: string
}

const MAX_NAME = 50

/** Comando reconocible al principio de la línea (tras quitar el prompt). */
const COMMAND_START = new RegExp(
  [
    String.raw`(?:npm\s+run|pnpm|yarn|bun\s+run|npx)\s+\S`,
    String.raw`(?:python3?|py)\s+\S`,
    String.raw`\.?venv[\\/](?:Scripts|bin)[\\/]python3?(?:\.exe)?\s+\S`,
    String.raw`uvicorn\s+\S`,
    String.raw`flask\s+\S`,
    String.raw`streamlit\s+run\s+\S`,
    String.raw`docker[ -]compose\s+up\b`,
    String.raw`make\s+\S`
  ]
    .map((p) => `(?:${p})`)
    .join('|'),
  'i'
)

const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})\b/i
const VENV_PYTHON = /^(\.?venv)[\\/](?:Scripts|bin)[\\/](python3?)(?:\.exe)?(?=\s)/i

/** Ruta del python del entorno virtual según la plataforma (`.venv\Scripts\python` o `.venv/bin/python`). */
export function venvPython(dir: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? `${dir}\\Scripts\\python` : `${dir}/bin/python`
}

/** Convierte `.venv\Scripts\python` ↔ `.venv/bin/python` a la plataforma actual. */
export function adaptVenvPath(command: string, platform: NodeJS.Platform): string {
  return command.replace(VENV_PYTHON, (_m, dir: string) => venvPython(dir, platform))
}

/** Quita el comentario final (` # …` o ` // …`); `http://` no cuenta porque no lleva espacio delante. */
export function stripComment(line: string): string {
  const m = /\s(?:#|\/\/)/.exec(line)
  return (m ? line.slice(0, m.index) : line).trim()
}

const optPort = (command: string, re: RegExp): number | null => {
  const m = re.exec(command)
  if (!m) return null
  const n = Number(m[1])
  return n >= 1 && n <= 65535 ? n : null
}

/** Puerto por defecto si el comando es claramente de servidor; `undefined` si no lo es. */
export function serverCommandPort(command: string): number | null | undefined {
  const c = command.replace(VENV_PYTHON, 'python')
  if (/\brunserver\b/.test(c)) return optPort(c, /\brunserver\s+(?:[\w.:[\]]*:)?(\d{2,5})\b/) ?? 8000
  if (/\buvicorn\b/.test(c)) return optPort(c, /--port[=\s]+(\d{2,5})/) ?? 8000
  if (/\bflask\b.*\brun\b/.test(c)) return optPort(c, /(?:--port[=\s]+|\s-p\s+)(\d{2,5})/) ?? 5000
  if (/\bstreamlit\s+run\b/.test(c)) return optPort(c, /--server\.port[=\s]+(\d{2,5})/) ?? 8501
  if (/^(?:npm\s+run|pnpm(?:\s+run)?|yarn|bun\s+run)\s+(?:dev|start|serve)\b/.test(c)) {
    return optPort(c, /(?:--port[=\s]+|\s-p\s+|\bPORT=)(\d{2,5})/)
  }
  if (/^docker[ -]compose\s+up\b/.test(c)) return null
  return undefined
}

function shortName(command: string): string {
  const name = command.replace(VENV_PYTHON, 'python')
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name
}

/** Fragmentos de código de una línea: la línea entera dentro de ```, o cada `código` fuera de ellos. */
function codeSnippets(text: string): { snippet: string; line: string }[] {
  const out: { snippet: string; line: string }[] = []
  let inFence = false
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      out.push({ snippet: raw, line: raw })
      continue
    }
    for (const m of raw.matchAll(/`([^`]+)`/g)) out.push({ snippet: m[1] as string, line: raw })
  }
  return out
}

/** Comandos de servidor de un documento, sin repetir y en el orden en que aparecen. */
export function parseDocCommands(text: string, platform: NodeJS.Platform): DocCommand[] {
  const out: DocCommand[] = []
  const seen = new Set<string>()
  for (const { snippet, line } of codeSnippets(text)) {
    // Prompts habituales: `$ `, `> `, `PS> `, `PS C:\x> `.
    const trimmed = snippet.trim().replace(/^(?:\$|>|PS(?:\s+[^>]*)?>)\s+/, '')
    if (!COMMAND_START.test(trimmed) || trimmed.search(COMMAND_START) !== 0) continue
    const command = adaptVenvPath(stripComment(trimmed), platform)
    if (command === '' || command.length > 300) continue
    const url = LOCAL_URL.exec(snippet) ?? LOCAL_URL.exec(line)
    let port: number | null
    if (url) {
      port = Number(url[1])
    } else {
      const serverPort = serverCommandPort(command)
      if (serverPort === undefined) continue
      port = serverPort
    }
    if (seen.has(command)) continue
    seen.add(command)
    out.push({ command, port, name: shortName(command) })
  }
  return out
}

/** Clave para descartar un `npm run dev` documentado si `package.json` ya lo propone (con otro gestor). */
export function packageScriptKey(command: string): string | null {
  const m = /^(?:npm\s+run|pnpm(?:\s+run)?|yarn(?:\s+run)?|bun\s+run)\s+([\w:.-]+)\s*$/.exec(command.trim())
  return m ? (m[1] as string) : null
}
