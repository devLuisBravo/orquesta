import { describe, expect, it } from 'vitest'
import type { GithubStatus } from '@shared/github'
import type { HostInfo } from '@shared/types'
import { githubVersion, tailscaleVersion, versionRows } from './versions'

const appInfo: HostInfo = {
  platform: 'win32',
  appVersion: '1.2.0',
  claudePath: 'C:\\claude.exe',
  claudeVersion: '2.1.335 (Claude Code)',
  providers: [
    { id: 'claude', version: '2.1.335 (Claude Code)', path: 'C:\\claude.exe' },
    { id: 'grok', version: 'grok 1.0.112 (87734434fd21)', path: 'C:\\grok.exe' }
  ]
}
const gh: GithubStatus = { installed: true, version: '2.106.1', loggedIn: false, host: 'github.com' }

describe('versionRows', () => {
  it('Orquesta, cada proveedor de IA, GitHub CLI y Tailscale, en orden', () => {
    const rows = versionRows({ appInfo, github: gh, tailscale: { kind: 'stopped', version: '1.80.2' } })
    expect(rows.map((r) => [r.name, r.state, r.text])).toEqual([
      ['Orquesta', 'version', '1.2.0'],
      ['Claude Code', 'version', '2.1.335'],
      ['Grok', 'version', '1.0.112'],
      ['GitHub CLI', 'version', '2.106.1'],
      ['Tailscale', 'version', '1.80.2']
    ])
  })

  it('mientras no se sabe nada: «—»', () => {
    const rows = versionRows({ appInfo: null, github: null, tailscale: null })
    expect(rows.every((r) => r.state === 'pending' && r.text === '—')).toBe(true)
  })

  it('Claude Code: no instalado sin `claude`; instalado si no da versión', () => {
    const claude = (info: HostInfo): string | undefined =>
      versionRows({ appInfo: info, github: null, tailscale: null }).find((r) => r.id === 'claude')?.text
    expect(claude({ ...appInfo, claudePath: null, claudeVersion: null })).toBe('no instalado')
    expect(claude({ ...appInfo, claudeVersion: null })).toBe('instalado')
  })
})

describe('versionRows: Grok', () => {
  const grok = (info: HostInfo): string | undefined =>
    versionRows({ appInfo: info, github: null, tailscale: null }).find((r) => r.id === 'grok')?.text

  it('no instalado si el anfitrión no encontró su CLI', () => {
    expect(grok({ ...appInfo, providers: [{ id: 'grok', version: null, path: null }] })).toBe('no instalado')
    expect(grok({ ...appInfo, providers: [] })).toBe('no instalado')
  })

  it('un anfitrión anterior a los proveedores no lo dice: «—»', () => {
    expect(grok({ ...appInfo, providers: undefined })).toBe('—')
  })
})

describe('githubVersion y tailscaleVersion', () => {
  it('sin la herramienta: no instalado', () => {
    expect(githubVersion({ installed: false, loggedIn: false, host: 'github.com' })).toEqual({
      state: 'missing',
      text: 'no instalado'
    })
    expect(tailscaleVersion({ kind: 'not-installed' })).toEqual({ state: 'missing', text: 'no instalado' })
  })

  it('instalada sin versión conocida (p. ej. Tailscale sin su servicio): instalado', () => {
    expect(githubVersion({ ...gh, version: undefined })).toEqual({ state: 'installed', text: 'instalado' })
    expect(tailscaleVersion({ kind: 'error', message: 'No responde.' })).toEqual({
      state: 'installed',
      text: 'instalado'
    })
  })
})
