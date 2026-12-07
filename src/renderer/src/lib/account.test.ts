import { describe, expect, it } from 'vitest'
import type { AccountInfo, AccountsState, ClaudeAuthStatus, RateLimits, SetupTaskInfo } from '@shared/types'
import {
  accountChipTitle,
  accountEmailKey,
  accountKind,
  accountSubtitle,
  accountTooltip,
  agentAccount,
  authOverrideText,
  findAccount,
  footerRows,
  footerRowsAcross,
  globalAccount,
  inheritRepoLabel,
  inheritSpaceLabel,
  machineListText,
  newAgentAccount,
  originLabel,
  planLabel,
  removeBlockReason,
  repoAccountId,
  repoSpace,
  sessionCountText,
  sessionView,
  spaceExceptions,
  validateAccountName
} from './account'

const P = 'p0000000-0000-4000-8000-000000000000'
const W = 'w0000000-0000-4000-8000-000000000000'
const X = 'x0000000-0000-4000-8000-000000000000'

const ON: ClaudeAuthStatus = { loggedIn: true, method: 'claude.ai', email: 'luis@ejemplo.com', plan: 'max', orgName: null }
const OFF: ClaudeAuthStatus = { loggedIn: false, method: null, email: null, plan: null, orgName: null }
const UNKNOWN: ClaudeAuthStatus = { loggedIn: null, method: null, email: null, plan: null, orgName: null }

function account(id: string, name: string, patch: Partial<AccountInfo> = {}): AccountInfo {
  return { id, name, provider: 'claude', primary: false, auth: ON, limits: null, agents: 0, login: null, ...patch }
}

function state(patch: Partial<AccountsState> = {}): AccountsState {
  return {
    accounts: [
      account(P, 'Principal', { primary: true }),
      account(W, 'Trabajo', { auth: { ...ON, email: 'yo@empresa.com', plan: 'team' } }),
      account(X, 'Cliente', { auth: OFF })
    ],
    defaultAccountId: P,
    spaceAccounts: {},
    repoAccounts: {},
    authOverrides: [],
    versionWarning: null,
    ...patch
  }
}

const SPACES = [
  { id: 's1', path: 'C:/dev/trabajo', name: 'trabajo' },
  { id: 's2', path: 'C:/dev/personal', name: 'personal', extraProjects: ['D:/otros/suelto'] }
]

describe('planLabel', () => {
  it('capitaliza y quita el prefijo «claude»', () => {
    expect(planLabel('team')).toBe('Team')
    expect(planLabel('MAX')).toBe('Max')
    expect(planLabel('claude_max')).toBe('Max')
    expect(planLabel('enterprise-plus')).toBe('Enterprise Plus')
  })

  it('sin plan', () => {
    expect(planLabel(null)).toBeNull()
    expect(planLabel('  ')).toBeNull()
    expect(planLabel('claude')).toBeNull()
  })
})

describe('accountTooltip', () => {
  it('email, organización, método y plan', () => {
    expect(
      accountTooltip({ loggedIn: true, email: 'a@b.c', orgName: 'Acme', method: 'claude.ai', plan: 'team' })
    ).toBe('a@b.c\nOrganización: Acme\nMétodo: claude.ai\nPlan: team')
  })

  it('sin datos opcionales', () => {
    expect(accountTooltip({ loggedIn: true, email: null, orgName: null, method: null, plan: null })).toBe(
      'Cuenta sin email'
    )
  })
})

describe('consultas', () => {
  it('global: la de `defaultAccountId`; si falta, la principal', () => {
    expect(globalAccount(state({ defaultAccountId: W }))?.name).toBe('Trabajo')
    expect(globalAccount(state({ defaultAccountId: 'no-existe' }))?.name).toBe('Principal')
    expect(globalAccount(null)).toBeNull()
  })

  it('cuenta de un agente: la suya; los antiguos, la principal', () => {
    expect(agentAccount(state(), { accountId: W })?.name).toBe('Trabajo')
    expect(agentAccount(state(), {})?.name).toBe('Principal')
    expect(agentAccount(state(), { accountId: 'borrada' })).toBeNull()
    expect(findAccount(state(), null)).toBeNull()
  })

  it('«Claude · plan X · correo»', () => {
    expect(accountKind(account(P, 'P'))).toBe('Claude · plan Max')
    expect(accountSubtitle(account(P, 'P'))).toBe('Claude · plan Max · luis@ejemplo.com')
    expect(accountSubtitle(account(P, 'P', { auth: OFF }))).toBe('Claude')
    expect(accountSubtitle(account(P, 'P', { auth: null }))).toBe('Claude')
  })

  it('estado de la sesión', () => {
    const running: SetupTaskInfo = { id: 't', task: 'login', status: 'running', exitCode: null, accountId: P }
    expect(sessionView(account(P, 'P'))).toEqual({ text: 'Sesión iniciada', tone: 'on' })
    expect(sessionView(account(P, 'P', { auth: OFF }))).toEqual({ text: 'Sin sesión', tone: 'off' })
    expect(sessionView(account(P, 'P', { auth: null }))).toEqual({ text: 'Comprobando…', tone: 'pending' })
    expect(sessionView(account(P, 'P', { auth: UNKNOWN })).tone).toBe('unknown')
    expect(sessionView(account(P, 'P', { auth: OFF, login: running }))).toEqual({
      text: 'Iniciando sesión…',
      tone: 'pending'
    })
    expect(sessionView(account(P, 'P', { auth: OFF, login: { ...running, status: 'exited' } })).tone).toBe('off')
  })

  it('subtítulo del menú: cuántas tienen sesión', () => {
    expect(sessionCountText(state())).toBe('2 de 3 con sesión')
    expect(sessionCountText(state({ accounts: [account(P, 'P')] }))).toBe('Sesión iniciada')
    expect(sessionCountText(state({ accounts: [account(P, 'P', { auth: OFF })] }))).toBe('Sin sesión')
    expect(sessionCountText(null)).toBe('Cargando…')
  })

  it('aviso de variables de credenciales de la shell', () => {
    expect(authOverrideText([])).toBeNull()
    expect(authOverrideText(['ANTHROPIC_API_KEY'])).toBe(
      'Tu sistema define ANTHROPIC_API_KEY: Claude Code la usa en vez del inicio de sesión de cualquier cuenta.'
    )
    expect(authOverrideText(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'])).toBe(
      'Tu sistema define ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN y CLAUDE_CODE_OAUTH_TOKEN: Claude Code las usa en vez del inicio de sesión de cualquier cuenta.'
    )
  })
})

describe('validateAccountName', () => {
  const list = state().accounts

  it('obligatorio y sin pasarse de largo', () => {
    expect(validateAccountName('', list)).toBe('Ponle un nombre, por ejemplo «Trabajo».')
    expect(validateAccountName('   ', list)).toBe('Ponle un nombre, por ejemplo «Trabajo».')
    expect(validateAccountName('x'.repeat(41), list)).toMatch(/demasiado largo/)
    expect(validateAccountName('a\tb', list)).toMatch(/caracteres de control/)
  })

  it('sin repetir el de otra cuenta (sin distinguir mayúsculas)', () => {
    expect(validateAccountName(' trabajo ', list)).toBe('Ya tienes una cuenta llamada «trabajo».')
    expect(validateAccountName('Personal', list)).toBeNull()
    // Renombrar una cuenta con su propio nombre (otra capitalización) vale.
    expect(validateAccountName('TRABAJO', list, W)).toBeNull()
  })
})

describe('removeBlockReason', () => {
  it('ni la principal ni una con agentes', () => {
    expect(removeBlockReason({ primary: true, agents: 0 })).toMatch(/principal/)
    expect(removeBlockReason({ primary: false, agents: 1 })).toMatch(/^La usan 1 agente /)
    expect(removeBlockReason({ primary: false, agents: 3 })).toMatch(/^La usan 3 agentes /)
    expect(removeBlockReason({ primary: false, agents: 0 })).toBeNull()
  })

  it('title del chip de un agente', () => {
    expect(accountChipTitle(account(W, 'Trabajo', { auth: { ...ON, plan: 'team' } }))).toBe(
      'Cuenta: Trabajo (Claude · plan Team). La cuenta de un agente no se cambia: crea uno nuevo con otra cuenta.'
    )
  })
})

describe('cascada de los agentes nuevos', () => {
  it('space de un repo como main: carpeta, hijo directo o añadido a mano', () => {
    expect(repoSpace(SPACES, 'C:/dev/trabajo/api', true)?.id).toBe('s1')
    expect(repoSpace(SPACES, 'c:\\dev\\trabajo', true)?.id).toBe('s1')
    expect(repoSpace(SPACES, 'D:/otros/suelto', true)?.id).toBe('s2')
    expect(repoSpace(SPACES, 'C:/dev/trabajo/a/b', true)).toBeNull()
    expect(repoSpace(SPACES, 'C:/dev/Trabajo/api', false)).toBeNull()
  })

  it('cuenta del repo comparando rutas', () => {
    const s = state({ repoAccounts: { 'C:\\dev\\trabajo\\api': W } })
    expect(repoAccountId(s, 'c:/dev/trabajo/api', true)).toBe(W)
    expect(repoAccountId(s, 'c:/dev/trabajo/web', true)).toBeNull()
  })

  it('repo > space > global, con su origen', () => {
    const input = { projectPath: 'C:/dev/trabajo/api', spaces: SPACES, windows: true }
    const named = { ...input, spaceName: (id: string) => SPACES.find((s) => s.id === id)?.name ?? null }
    expect(newAgentAccount(state(), input)).toMatchObject({ account: { id: P }, origin: 'global', note: null })
    expect(newAgentAccount(state({ spaceAccounts: { s1: W } }), named)).toMatchObject({
      account: { id: W },
      origin: 'del space «trabajo»'
    })
    expect(
      newAgentAccount(state({ spaceAccounts: { s1: W }, repoAccounts: { 'C:/dev/trabajo/api': P } }), input)
    ).toMatchObject({ account: { id: P }, origin: 'del repo' })
    expect(newAgentAccount(state(), { ...input, chosen: W })).toMatchObject({ account: { id: W }, origin: 'elegida' })
  })

  it('sin nombre del space, el de su carpeta', () => {
    const r = newAgentAccount(state({ spaceAccounts: { s1: W } }), {
      projectPath: 'C:/dev/trabajo/api',
      spaces: SPACES,
      windows: true
    })
    expect(r?.origin).toBe('del space «trabajo»')
  })

  it('la que toca sin sesión: la siguiente, y lo avisa', () => {
    const r = newAgentAccount(state({ spaceAccounts: { s1: X } }), {
      projectPath: 'C:/dev/trabajo/api',
      spaces: SPACES,
      windows: true
    })
    expect(r).toMatchObject({ account: { id: P }, origin: 'global', note: '(Cliente no tiene sesión)' })
    expect(r?.title).toMatch(/^La cuenta global \(Cliente no tiene sesión\)\./)
  })

  it('única con sesión y ninguna', () => {
    const s = state({
      defaultAccountId: X,
      accounts: [account(P, 'Principal', { primary: true, auth: OFF }), account(X, 'Cliente', { auth: OFF }), account(W, 'Trabajo')]
    })
    const input = { projectPath: 'C:/dev/trabajo/api', spaces: SPACES, windows: true }
    expect(newAgentAccount(s, input)).toMatchObject({ account: { id: W }, origin: 'única con sesión' })
    const none = state({ accounts: [account(P, 'Principal', { primary: true, auth: OFF })] })
    expect(newAgentAccount(none, input)).toBeNull()
  })

  it('etiquetas de origen', () => {
    expect(originLabel('chosen', null)).toBe('elegida')
    expect(originLabel('repo', null)).toBe('del repo')
    expect(originLabel('space', 'self')).toBe('del space «self»')
    expect(originLabel('global', null)).toBe('global')
    expect(originLabel('fallback', null)).toBe('única con sesión')
  })

  it('«Heredar…» del repo y del space', () => {
    const space = { id: 's1', name: 'trabajo' }
    expect(inheritRepoLabel(state(), space)).toBe('Heredar (global: Principal)')
    expect(inheritRepoLabel(state({ spaceAccounts: { s1: W } }), space)).toBe('Heredar del space «trabajo» (Trabajo)')
    expect(inheritRepoLabel(state({ defaultAccountId: W }), null)).toBe('Heredar (global: Trabajo)')
    expect(inheritSpaceLabel(state({ defaultAccountId: W }))).toBe('Heredar la global (Trabajo)')
  })

  it('repos de un space con cuenta propia', () => {
    const s = state({ repoAccounts: { 'C:/dev/trabajo/web': W, 'C:/dev/trabajo/api': P, 'D:/otros/suelto': W } })
    expect(spaceExceptions(s, 's1', SPACES, true)).toEqual(['api', 'web'])
    expect(spaceExceptions(s, 's2', SPACES, true)).toEqual(['suelto'])
  })
})

describe('footerRows', () => {
  const limits: RateLimits = { fiveHour: { usedPercentage: 30, resetsAt: 1 }, sevenDay: null, updatedAt: null }

  it('una fila por cuenta: con sesión, sin sesión o comprobando', () => {
    const rows = footerRows(
      state({
        accounts: [
          account(P, 'Principal', { primary: true, limits }),
          account(X, 'Cliente', { auth: OFF }),
          account(W, 'Trabajo', { auth: null })
        ]
      }),
      true
    )
    expect(rows.map((r) => [r.name, r.state])).toEqual([
      ['Principal', 'on'],
      ['Cliente', 'off'],
      ['Trabajo', 'pending']
    ])
    expect(rows[0]?.limits).toBe(limits)
    expect(rows[0]?.title).toBe('Principal (Claude · plan Max)\nluis@ejemplo.com\nMétodo: claude.ai\nPlan: max')
    expect(rows[1]?.title).toBe('Cliente · sin sesión\nInicia sesión en Ajustes → Cuentas')
    expect(rows[1]?.noData).toMatch(/Sin sesión/)
    expect(rows[2]?.noData).toBe('Consultando los límites…')
  })

  it('sesión sin comprobar: barras (sin cifras) y el motivo', () => {
    const [row] = footerRows(state({ accounts: [account(P, 'Principal', { auth: UNKNOWN })] }), true)
    expect(row?.state).toBe('on')
    expect(row?.title).toBe('Principal · no se pudo comprobar la sesión')
  })

  it('sin cuentas todavía', () => {
    expect(footerRows(null, true)).toEqual([])
  })
})

describe('footerRowsAcross (varias máquinas)', () => {
  const old: RateLimits = { fiveHour: { usedPercentage: 10, resetsAt: 1 }, sevenDay: null, updatedAt: '2026-12-07T10:00:00Z' }
  const fresh: RateLimits = { fiveHour: { usedPercentage: 70, resetsAt: 2 }, sevenDay: null, updatedAt: '2026-12-07T11:00:00Z' }
  const V = 'v0000000-0000-4000-8000-000000000000'

  it('con una sola máquina, lo mismo que footerRows (ids sin máquina ni «where»)', () => {
    const local = state()
    expect(footerRowsAcross([{ machineId: 'm1', machineName: 'Este equipo', state: local, claudeFound: true }])).toEqual(
      footerRows(local, true)
    )
    // Una máquina sin cuentas cargadas no cuenta.
    expect(
      footerRowsAcross([
        { machineId: 'm1', machineName: 'Este equipo', state: local, claudeFound: true },
        { machineId: 'm2', machineName: 'vps', state: null, claudeFound: null }
      ])
    ).toEqual(footerRows(local, true))
    expect(footerRowsAcross([])).toEqual([])
  })

  it('la misma cuenta (mismo email, sin distinguir mayúsculas) en dos máquinas: una sola fila con los límites más recientes', () => {
    const local = state({ accounts: [account(P, 'Principal', { primary: true, limits: old })] })
    const vps = state({
      accounts: [
        account(V, 'Personal', { primary: true, limits: fresh, auth: { ...ON, email: 'Luis@Ejemplo.com' } }),
        account(W, 'Trabajo', { auth: { ...ON, email: 'yo@empresa.com' } })
      ],
      defaultAccountId: V
    })
    const rows = footerRowsAcross([
      { machineId: 'm1', machineName: 'Este equipo', state: local, claudeFound: true },
      { machineId: 'm2', machineName: 'vps', state: vps, claudeFound: true }
    ])
    expect(rows.map((r) => [r.id, r.name, r.where])).toEqual([
      [`m1|${P}`, 'Principal', 'Este equipo y vps'],
      [`m2|${W}`, 'Trabajo', 'vps']
    ])
    expect(rows[0]?.limits).toBe(fresh)
    expect(rows[0]?.title).toMatch(/\nEn Este equipo y vps$/)
  })

  it('sin sesión o sin email no se juntan: cada una con su máquina', () => {
    const local = state({ accounts: [account(X, 'Cliente', { auth: OFF })] })
    const vps = state({
      accounts: [account(X, 'Cliente', { auth: OFF }), account(V, 'Sin email', { auth: { ...ON, email: null } })]
    })
    const nas = state({ accounts: [account(V, 'Sin email', { auth: { ...ON, email: null } })] })
    const rows = footerRowsAcross([
      { machineId: 'm1', machineName: 'Este equipo', state: local, claudeFound: true },
      { machineId: 'm2', machineName: 'vps', state: vps, claudeFound: true },
      { machineId: 'm3', machineName: 'nas', state: nas, claudeFound: true }
    ])
    expect(rows.map((r) => [r.name, r.where, r.state])).toEqual([
      ['Cliente', 'Este equipo', 'off'],
      ['Cliente', 'vps', 'off'],
      ['Sin email', 'vps', 'on'],
      ['Sin email', 'nas', 'on']
    ])
  })

  it('machineListText y accountEmailKey', () => {
    expect(machineListText(['Este equipo'])).toBe('Este equipo')
    expect(machineListText(['Este equipo', 'vps', 'nas'])).toBe('Este equipo, vps y nas')
    expect(accountEmailKey({ auth: OFF })).toBeNull()
    expect(accountEmailKey({ auth: { ...ON, email: ' Yo@X.com ' } })).toBe('yo@x.com')
  })
})
