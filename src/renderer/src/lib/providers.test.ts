import { describe, expect, it } from 'vitest'
import { MODEL_ALIASES, unknownProviderMessage, type ProviderModelsResult } from '@shared/providers'
import type { HostInfo } from '@shared/types'
import {
  addableProviders,
  agentBlockedReason,
  agentFeatures,
  CUSTOM_MODEL_CHOICE,
  DEFAULT_MODEL_CHOICE,
  effortOptions,
  explicitLaunchFields,
  hostTooOldText,
  initialLaunchChoices,
  launchProviderField,
  modelChoiceOf,
  modelOptions,
  permissionOptions,
  providerInstallCommand,
  providerInstallTask
} from './providers'

const host: HostInfo = { platform: 'win32', appVersion: '1.4.0', claudePath: 'C:\\claude.exe', claudeVersion: '2.1' }

const grokModels: ProviderModelsResult = {
  provider: 'grok',
  models: [
    { id: 'grok-4.7-build', isDefault: false },
    { id: 'grok-4.7-build-fast', isDefault: true }
  ],
  defaultModel: 'grok-4.7-build-fast',
  loggedIn: true,
  error: null
}

describe('agentFeatures', () => {
  it('Claude: límites, dictado y respuestas desde Orquesta; sin aviso de ratón', () => {
    expect(agentFeatures('claude')).toEqual({ limits: true, voice: true, answerHere: true, mouseHint: false })
  })

  it('Grok: sin límites ni dictado, se responde en la terminal y avisa del ratón', () => {
    expect(agentFeatures('grok')).toEqual({ limits: false, voice: false, answerHere: false, mouseHint: true })
  })

  it('un proveedor desconocido no tiene nada', () => {
    expect(agentFeatures(null)).toEqual({ limits: false, voice: false, answerHere: false, mouseHint: false })
  })
})

describe('agentBlockedReason', () => {
  it('solo los de un proveedor desconocido', () => {
    expect(agentBlockedReason({})).toBeNull()
    expect(agentBlockedReason({ provider: 'grok' })).toBeNull()
    expect(agentBlockedReason({ provider: 'codex' })).toBe(unknownProviderMessage('codex'))
  })
})

describe('addableProviders', () => {
  const oldHost: HostInfo = { ...host, appVersion: '1.3.2' }
  const tower = { machineName: 'Torre', hostVersion: '1.3.2' }

  it('un anfitrión sin la lista (antiguo) y sin saber qué máquina es: solo Claude', () => {
    expect(addableProviders(oldHost).map((p) => p.id)).toEqual(['claude'])
  })

  it('un anfitrión antiguo: Grok desactivado con el motivo y la versión', () => {
    expect(addableProviders(oldHost, tower)).toEqual([
      { id: 'claude', name: 'Claude Code', installed: true, unavailable: null },
      {
        id: 'grok',
        name: 'Grok',
        installed: null,
        unavailable: 'Grok necesita Orquesta 1.4 o posterior en Torre (tiene 1.3.2). Actualízala desde su ventana.'
      }
    ])
  })

  it('sin saber su versión: el mismo motivo sin el paréntesis', () => {
    for (const hostVersion of [null, '', undefined]) {
      expect(addableProviders(oldHost, { machineName: 'Torre', hostVersion })[1].unavailable).toBe(
        'Grok necesita Orquesta 1.4 o posterior en Torre. Actualízala desde su ventana.'
      )
    }
    expect(hostTooOldText('grok', { machineName: 'Torre', hostVersion: '1.3.2 (dev)' })).toContain('(tiene 1.3.2)')
  })

  it('las que anuncia, con su CLI instalada o no, sin motivo', () => {
    const info: HostInfo = { ...host, providers: [{ id: 'claude', version: '2.1', path: 'C:\\claude.exe' }, { id: 'grok', version: null, path: null }] }
    const expected = [
      { id: 'claude', name: 'Claude Code', installed: true, unavailable: null },
      { id: 'grok', name: 'Grok', installed: false, unavailable: null }
    ]
    expect(addableProviders(info)).toEqual(expected)
    expect(addableProviders(info, tower)).toEqual(expected)
  })

  it('un anfitrión con la lista que no trae un proveedor: no sale', () => {
    const info: HostInfo = { ...host, providers: [{ id: 'claude', version: '2.1', path: 'C:\\claude.exe' }] }
    expect(addableProviders(info, tower).map((p) => p.id)).toEqual(['claude'])
  })

  it('aún sin saber nada de la máquina: Claude, sin saber si está', () => {
    const expected = [{ id: 'claude', name: 'Claude Code', installed: null, unavailable: null }]
    expect(addableProviders(null)).toEqual(expected)
    expect(addableProviders(null, tower)).toEqual(expected)
  })
})

describe('modelOptions', () => {
  it('Claude: el de su CLI, los alias y «Otro»', () => {
    const options = modelOptions('claude', null)
    expect(options.map((o) => o.value)).toEqual([DEFAULT_MODEL_CHOICE, ...MODEL_ALIASES, CUSTOM_MODEL_CHOICE])
    expect(options[0].label).toBe('El de Claude Code')
  })

  it('Grok: «Por defecto (<modelo>)», los de su CLI y texto libre', () => {
    const options = modelOptions('grok', grokModels)
    expect(options.map((o) => o.label)).toEqual([
      'Por defecto (grok-4.7-build-fast)',
      'grok-4.7-build',
      'grok-4.7-build-fast',
      'Otro (ID)…'
    ])
  })

  it('Grok sin lista todavía (o sin CLI): por defecto y texto libre', () => {
    expect(modelOptions('grok', null).map((o) => o.value)).toEqual([DEFAULT_MODEL_CHOICE, CUSTOM_MODEL_CHOICE])
  })

  it('modelChoiceOf: el de la lista, «Otro» o el por defecto', () => {
    const options = modelOptions('grok', grokModels)
    expect(modelChoiceOf(options, 'grok-4.7-build')).toBe('grok-4.7-build')
    expect(modelChoiceOf(options, 'grok-5')).toBe(CUSTOM_MODEL_CHOICE)
    expect(modelChoiceOf(options, null)).toBe(DEFAULT_MODEL_CHOICE)
    expect(modelChoiceOf(modelOptions('claude', null), 'opus')).toBe('opus')
  })
})

describe('catálogos y valores de partida', () => {
  it('cada proveedor, sus esfuerzos y modos', () => {
    expect(effortOptions('grok')).toContain('none')
    expect(effortOptions('claude')).not.toContain('none')
    expect(permissionOptions('grok')).toContain('bypassPermissions')
    expect(permissionOptions('grok')).not.toContain('acceptEdits')
    expect(permissionOptions('claude')).not.toContain('bypassPermissions')
  })

  it('sin launchDefaults (Grok) no se rellenan los «Nuevos agentes» de Claude', () => {
    const prefs = { model: 'opus', effort: 'high' as const, permissionMode: 'acceptEdits' as const }
    expect(initialLaunchChoices('claude', prefs)).toEqual(prefs)
    expect(initialLaunchChoices('grok', prefs)).toEqual({ model: null, effort: null, permissionMode: null })
  })

  it('lo elegido tal cual: solo lo que tiene valor', () => {
    expect(explicitLaunchFields({ model: null, effort: 'none', permissionMode: null, orchestrate: true })).toEqual({
      orchestrate: true,
      effort: 'none'
    })
  })

  it('el proveedor viaja en la petición salvo en Claude', () => {
    expect(launchProviderField('claude')).toEqual({})
    expect(launchProviderField('grok')).toEqual({ provider: 'grok' })
  })
})

describe('providerInstallCommand', () => {
  it('el comando oficial de cada IA, según el sistema', () => {
    expect(providerInstallCommand('claude', 'win32')).toBe('irm https://claude.ai/install.ps1 | iex')
    expect(providerInstallCommand('grok', 'win32')).toBe('irm https://x.ai/cli/install.ps1 | iex')
    expect(providerInstallCommand('grok', 'darwin')).toBe('curl -fsSL https://x.ai/cli/install.sh | bash')
  })
})

describe('providerInstallTask', () => {
  it('Claude siempre; Grok solo si su anfitrión anuncia `install-grok`', () => {
    expect(providerInstallTask('claude', undefined)).toBe('install-claude')
    expect(providerInstallTask('grok', undefined)).toBeNull()
    expect(providerInstallTask('grok', ['config-levels'])).toBeNull()
    expect(providerInstallTask('grok', ['config-levels', 'install-grok'])).toBe('install-grok')
  })
})
