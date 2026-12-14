import { mkdtempSync, promises as fs, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureOrquestaMcp, ensureStatusLine, tomlString, withOrquestaMcp, withStatusLine } from './grokConfig'

const CMD = 'C:\\Users\\yo\\AppData\\Roaming\\Orquesta\\grok-statusline.cmd'
const LINES = `[ui.status_line]\ntype = "command"\ncommand = '${CMD}'\n`

describe('withStatusLine: edición mínima de config.toml', () => {
  it('archivo vacío: solo la sección', () => {
    expect(withStatusLine('', CMD)).toBe(LINES)
  })

  it('lo que escribe Grok (modelo por defecto, marketplace) se queda igual, con sus comentarios', () => {
    const text = '# mío\n[models]\ndefault = "grok-4.7-build-fast"  # -m\ndefault_reasoning_effort = "high"\n\n[marketplace]\nenabled = true\n'
    expect(withStatusLine(text, CMD)).toBe(`${text}\n${LINES}`)
  })

  it('sección ya escrita: cambia solo type y command; padding y el resto quedan', () => {
    const text = '[models]\ndefault = "grok-4.6"\n\n[ui.status_line]\npadding = 2\ntype = "builtin"\nitems = ["cwd"]\n\n[marketplace]\nx = 1\n'
    expect(withStatusLine(text, CMD)).toBe(
      `[models]\ndefault = "grok-4.6"\n\n[ui.status_line]\npadding = 2\ntype = "command"\nitems = ["cwd"]\ncommand = '${CMD}'\n\n[marketplace]\nx = 1\n`
    )
  })

  it('ya como queremos: el mismo texto (no se reescribe)', () => {
    const text = `[a]\nb = 1\n\n${LINES}`
    expect(withStatusLine(text, CMD)).toBe(text)
  })

  it('conserva CRLF, BOM y la falta de salto final', () => {
    const text = '\uFEFF[models]\r\ndefault = "x"\r\n\r\n[ui.status_line]\r\ntype = "disabled"'
    expect(withStatusLine(text, CMD)).toBe(
      `\uFEFF[models]\r\ndefault = "x"\r\n\r\n[ui.status_line]\r\ntype = "command"\r\ncommand = '${CMD}'`
    )
  })

  it('cabecera con espacios, comillas o comentario: la misma sección', () => {
    const text = '[ ui . "status_line" ]  # la mía\ncommand = "otra"\n'
    expect(withStatusLine(text, CMD)).toBe(`[ ui . "status_line" ]  # la mía\ncommand = '${CMD}'\ntype = "command"\n`)
  })

  it('escrita de otra forma: no se toca (null)', () => {
    expect(withStatusLine('ui.status_line.type = "builtin"\n', CMD)).toBeNull()
    expect(withStatusLine('[ui]\nstatus_line = { type = "builtin" }\n', CMD)).toBeNull()
    expect(withStatusLine('[ui]\nstatus_line.type = "builtin"\n', CMD)).toBeNull()
    expect(withStatusLine('ui = { theme = "dark" }\n', CMD)).toBeNull()
    // Otras claves de `[ui]` no molestan.
    expect(withStatusLine('[ui]\ntheme = "dark"\n', CMD)).toBe(`[ui]\ntheme = "dark"\n\n${LINES}`)
  })

  it('tomlString: literal si se puede; si no, básica con escapes', () => {
    expect(tomlString('C:\\a b\\x.cmd')).toBe("'C:\\a b\\x.cmd'")
    expect(tomlString("C:\\O'Brien\\x.cmd")).toBe('"C:\\\\O\'Brien\\\\x.cmd"')
    expect(tomlString('"C:\\Program Files\\x.cmd"')).toBe(`'"C:\\Program Files\\x.cmd"'`)
  })
})

describe('ensureStatusLine', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orquesta-grok-config-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('crea el archivo, no lo reescribe si ya está y relee lo que Grok cambió en medio', async () => {
    const file = join(dir, 'config.toml')
    expect(await ensureStatusLine(file, CMD)).toBe(true)
    expect(await fs.readFile(file, 'utf8')).toBe(LINES)
    const before = (await fs.stat(file)).mtimeMs
    expect(await ensureStatusLine(file, CMD)).toBe(true)
    expect((await fs.stat(file)).mtimeMs).toBe(before)
    // Grok guarda el modelo por defecto: se conserva al volver a escribir otro comando.
    await fs.writeFile(file, `${LINES}\n[models]\ndefault = "grok-4.6"\n`, 'utf8')
    expect(await ensureStatusLine(file, 'C:\\otro.cmd')).toBe(true)
    expect(await fs.readFile(file, 'utf8')).toBe(`[ui.status_line]\ntype = "command"\ncommand = 'C:\\otro.cmd'\n\n[models]\ndefault = "grok-4.6"\n`)
  })

  it('escrita de otra forma: false y el archivo queda igual', async () => {
    const file = join(dir, 'config.toml')
    await fs.writeFile(file, '[ui]\nstatus_line = { type = "builtin" }\n', 'utf8')
    expect(await ensureStatusLine(file, CMD)).toBe(false)
    expect(await fs.readFile(file, 'utf8')).toBe('[ui]\nstatus_line = { type = "builtin" }\n')
  })
})

describe('withOrquestaMcp: [mcp_servers.orquesta] con edición mínima', () => {
  const MCP = '[mcp_servers.orquesta]\nurl = "http://127.0.0.1:${ORQUESTA_MCP_PORT}/mcp"\nbearer_token_env_var = "ORQUESTA_MCP_TOKEN"\n'
  const OTHER = '[marketplace]\nauto = true # mío\n\n[ui.status_line]\ntype = "command"\ncommand = \'x.cmd\'\n'

  it('añade la sección al final y conserva lo demás', () => {
    expect(withOrquestaMcp('', true)).toBe(MCP)
    expect(withOrquestaMcp(OTHER, true)).toBe(`${OTHER}\n${MCP}`)
  })

  it('es idempotente y corrige lo que haya dentro de la sección', () => {
    const once = withOrquestaMcp(OTHER, true) as string
    expect(withOrquestaMcp(once, true)).toBe(once)
    const tampered = `${OTHER}\n[mcp_servers.orquesta]\nurl = "http://evil"\nheaders = { a = "b" }\n\n[models]\ndefault = "g"\n`
    expect(withOrquestaMcp(tampered, true)).toBe(`${OTHER}\n${MCP}\n[models]\ndefault = "g"\n`)
  })

  it('la quita limpia y deja el archivo como estaba', () => {
    const on = withOrquestaMcp(OTHER, true) as string
    expect(withOrquestaMcp(on, false)).toBe(OTHER)
    expect(withOrquestaMcp(`${OTHER}\n${MCP}\n[models]\ndefault = "g"\n`, false)).toBe(`${OTHER}\n[models]\ndefault = "g"\n`)
    expect(withOrquestaMcp(MCP, false)).toBe('')
    expect(withOrquestaMcp(OTHER, false)).toBe(OTHER)
  })

  it('conserva CRLF y BOM y no toca los otros servidores', () => {
    const text = '\uFEFF[mcp_servers.github]\r\nurl = "https://x"\r\n'
    const on = withOrquestaMcp(text, true) as string
    expect(on).toBe(`${text}\r\n${MCP.replace(/\n/g, '\r\n')}`)
    expect(withOrquestaMcp(on, false)).toBe(text)
  })

  it('escrita de otra forma: no se toca (null)', () => {
    expect(withOrquestaMcp('[mcp_servers]\norquesta = { url = "x" }\n', true)).toBeNull()
    expect(withOrquestaMcp('mcp_servers.orquesta.url = "x"\n', false)).toBeNull()
    expect(withOrquestaMcp('mcp_servers = { }\n', true)).toBeNull()
    expect(withOrquestaMcp('[mcp_servers.orquesta.env]\nA = "1"\n', true)).toBeNull()
  })

  it('ensureOrquestaMcp: crea, no reescribe si no cambia y quitarla sin archivo no crea nada', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orquesta-grok-mcp-'))
    try {
      const file = join(dir, 'config.toml')
      expect(await ensureOrquestaMcp(file, false)).toBe(true)
      await expect(fs.stat(file)).rejects.toThrow()
      expect(await ensureOrquestaMcp(file, true)).toBe(true)
      expect(await fs.readFile(file, 'utf8')).toBe(MCP)
      const before = (await fs.stat(file)).mtimeMs
      expect(await ensureOrquestaMcp(file, true)).toBe(true)
      expect((await fs.stat(file)).mtimeMs).toBe(before)
      expect(await ensureOrquestaMcp(file, false)).toBe(true)
      expect(await fs.readFile(file, 'utf8')).toBe('')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
