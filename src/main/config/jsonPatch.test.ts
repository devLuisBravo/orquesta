// Ediciones estructuradas sobre JSON con formato «humano»: solo cambia el tramo tocado.

import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ConfigEdit } from '@shared/config'
import { ConfigService } from './configService'
import { detectIndent, rewriteJson } from './jsonPatch'

const crlf = (lines: string[]) => lines.join('\r\n') + '\r\n'

const SETTINGS = [
  '{',
  '    "zeta": true,',
  '    "permissions": { "allow": ["Bash(npm run test:*)", "Read"], "deny": [] },',
  '    "env": {',
  '        "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS": "5",',
  '        "A": "1"',
  '    },',
  '    "hooks": {',
  '        "Stop": [{ "hooks": [{ "type": "command", "command": "x" }] }],',
  '        "PreToolUse": [',
  '            {',
  '                "matcher": "Bash",',
  '                "hooks": [',
  '                    { "type": "command", "command": "a" },',
  '                    { "type": "command", "command": "b" }',
  '                ]',
  '            }',
  '        ]',
  '    },',
  '    "alpha": 1',
  '}'
]

const MCP = [
  '{',
  '    "mcpServers": {',
  '        "fs": { "command": "npx", "args": ["-y", "fs"], "note": "mía" },',
  '        "web": {',
  '            "type": "http",',
  '            "url": "https://a"',
  '        }',
  '    }',
  '}'
]

/** `lines` con el índice `i` sustituido por `replacement` (0, 1 o varias líneas). */
const splice = (lines: string[], i: number, remove: number, ...insert: string[]) => {
  const copy = [...lines]
  copy.splice(i, remove, ...insert)
  return copy
}

let tmp: string
let repo: string
let service: ConfigService

beforeEach(async () => {
  tmp = await fs.mkdtemp(join(tmpdir(), 'orq-jsonpatch-'))
  repo = join(tmp, 'repo')
  await fs.mkdir(join(repo, '.claude'), { recursive: true })
  let disabled: never[] = []
  service = new ConfigService({
    getDisabledHooks: () => disabled,
    setDisabledHooks: (list) => {
      disabled = list as never[]
    }
  })
})

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

async function applyTo(rel: string, initial: string, edit: ConfigEdit) {
  const file = join(repo, ...rel.split('/'))
  await fs.writeFile(file, initial, 'utf8')
  const preview = await service.preview(repo, edit)
  expect(preview.errors).toEqual([])
  await service.apply(repo, edit, preview.baseHashes)
  return { preview, text: await fs.readFile(file, 'utf8') }
}

const settings = (edit: ConfigEdit) => applyTo('.claude/settings.json', crlf(SETTINGS), edit)
const mcp = (edit: ConfigEdit) => applyTo('.mcp.json', crlf(MCP), edit)

describe('settings con formato humano', () => {
  it('5 → 3: una línea quitada, una añadida y el resto idéntico', async () => {
    const { preview, text } = await settings({
      kind: 'settingsSet',
      scope: 'shared',
      changes: [{ path: ['env', 'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS'], value: '3' }]
    })
    const diff = preview.changes[0]?.diff ?? []
    expect(diff.filter((l) => l.type === 'remove')).toHaveLength(1)
    expect(diff.filter((l) => l.type === 'add')).toHaveLength(1)
    expect(text).toBe(crlf(SETTINGS).replace('"5"', '"3"'))
  })

  it('una clave nueva va al final de su objeto, con la sangría del archivo', async () => {
    const { text } = await settings({ kind: 'settingsSet', scope: 'shared', changes: [{ path: ['env', 'B'], value: '2' }] })
    expect(text).toBe(crlf(splice(SETTINGS, 5, 1, '        "A": "1",', '        "B": "2"')))
  })

  it('hookAdd a un grupo multilínea y a un array compacto', async () => {
    let { text } = await settings({
      kind: 'hookAdd',
      scope: 'shared',
      event: 'PreToolUse',
      matcher: 'Bash',
      hook: { type: 'command', command: 'c' }
    })
    expect(text).toBe(
      crlf(
        splice(
          SETTINGS,
          14,
          1,
          '                    { "type": "command", "command": "b" },',
          '                    {',
          '                        "type": "command",',
          '                        "command": "c"',
          '                    }'
        )
      )
    )
    ;({ text } = await settings({ kind: 'hookAdd', scope: 'shared', event: 'Stop', matcher: '', hook: { type: 'command', command: 'y' } }))
    expect(text).toBe(
      crlf(
        splice(
          SETTINGS,
          8,
          1,
          '        "Stop": [{ "hooks": [{ "type": "command", "command": "x" }, { "type": "command", "command": "y" }] }],'
        )
      )
    )
  })

  it('hookAdd de un evento nuevo: va al final de hooks', async () => {
    const { text } = await settings({
      kind: 'hookAdd',
      scope: 'shared',
      event: 'SessionStart',
      matcher: '',
      hook: { type: 'command', command: 'z' }
    })
    expect(text).toBe(
      crlf(
        splice(
          SETTINGS,
          17,
          1,
          '        ],',
          '        "SessionStart": [',
          '            {',
          '                "hooks": [',
          '                    {',
          '                        "type": "command",',
          '                        "command": "z"',
          '                    }',
          '                ]',
          '            }',
          '        ]'
        )
      )
    )
  })

  it('hookDelete quita solo la línea del hook', async () => {
    const { text } = await settings({ kind: 'hookDelete', scope: 'shared', event: 'PreToolUse', groupIndex: 0, hookIndex: 0 })
    expect(text).toBe(crlf(splice(SETTINGS, 13, 1)))
    const last = await settings({ kind: 'hookDelete', scope: 'shared', event: 'PreToolUse', groupIndex: 0, hookIndex: 1 })
    expect(last.text).toBe(crlf(splice(SETTINGS, 13, 2, '                    { "type": "command", "command": "a" }')))
  })

  it('hookDisable del único hook de un evento quita el evento entero y nada más', async () => {
    const { text } = await settings({ kind: 'hookDisable', scope: 'shared', event: 'Stop', groupIndex: 0, hookIndex: 0 })
    expect(text).toBe(crlf(splice(SETTINGS, 8, 1)))
  })

  it('hookUpdate en su sitio cambia solo el valor tocado', async () => {
    const { text } = await settings({
      kind: 'hookUpdate',
      scope: 'shared',
      event: 'PreToolUse',
      groupIndex: 0,
      hookIndex: 1,
      matcher: 'Bash',
      hook: { type: 'command', command: 'b2' }
    })
    expect(text).toBe(crlf(splice(SETTINGS, 14, 1, '                    { "type": "command", "command": "b2" }')))
  })
})

describe('mcpSet con formato humano', () => {
  it('alta al final', async () => {
    const { text } = await mcp({ kind: 'mcpSet', name: 'x', server: { command: 'node', args: ['s.js'] } })
    expect(text).toBe(
      crlf(
        splice(
          MCP,
          6,
          1,
          '        },',
          '        "x": {',
          '            "command": "node",',
          '            "args": [',
          '                "s.js"',
          '            ]',
          '        }'
        )
      )
    )
  })

  it('edición: solo cambia el valor, el objeto compacto sigue compacto', async () => {
    const { text } = await mcp({ kind: 'mcpSet', name: 'fs', server: { command: 'node', args: ['-y', 'fs'] } })
    expect(text).toBe(crlf(MCP).replace('"command": "npx"', '"command": "node"'))
  })

  it('renombrado: solo cambia la clave, en su sitio', async () => {
    const { text } = await mcp({
      kind: 'mcpSet',
      name: 'files',
      previousName: 'fs',
      server: { command: 'npx', args: ['-y', 'fs'] }
    })
    expect(text).toBe(crlf(MCP).replace('"fs": {', '"files": {'))
  })

  it('borrado del primero y del último', async () => {
    const first = await mcp({ kind: 'mcpSet', name: 'fs', server: null })
    expect(first.text).toBe(crlf(splice(MCP, 2, 1)))
    const last = await mcp({ kind: 'mcpSet', name: 'web', server: null })
    expect(last.text).toBe(crlf(splice(MCP, 2, 5, '        "fs": { "command": "npx", "args": ["-y", "fs"], "note": "mía" }')))
  })
})

describe('rewriteJson', () => {
  it('detecta tabuladores; un JSONC con comentarios no se reescribe (las ediciones estructuradas exigen JSON)', () => {
    expect(detectIndent('{\n\t"a": 1\n}')).toBe('\t')
    expect(detectIndent('{"a":1}')).toBe('  ')
    const text = '{\n\t// comentario\n\t"a": 1,\n\t"b": [1, 2, 3]\n}\n'
    expect(rewriteJson(text, { a: 1, b: [1, 2, 3] }, { a: 1, b: [1, 3], c: {} })).toBeNull()
  })

  it('quitar el último elemento de un array compacto no rompe el JSON', () => {
    const text = '{ "allow": ["a", "b"] }'
    expect(rewriteJson(text, { allow: ['a', 'b'] }, { allow: ['a'] })).toBe('{ "allow": ["a"] }')
    expect(rewriteJson(text, { allow: ['a', 'b'] }, { allow: ['b'] })).toBe('{ "allow": ["b"] }')
    expect(rewriteJson(text, { allow: ['a', 'b'] }, { allow: [] })).toBe('{ "allow": [] }')
  })

  it('mantiene el BOM y la falta de salto final', () => {
    expect(rewriteJson('\uFEFF{\n  "a": 1\n}', { a: 1 }, { a: 2 })).toBe('\uFEFF{\n  "a": 2\n}')
  })
})
