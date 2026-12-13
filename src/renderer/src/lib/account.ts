// Cuentas de cada IA (Claude, Grok; una o varias): lo que se muestra de cada una en el bloque «Cuentas» de abajo a la
// izquierda, en Ajustes → Cuentas, en el ⋯ de cada space, en los ajustes del repo y al crear un agente.
// Puro: sin DOM ni store. La cascada es la misma que usa main al lanzar (`resolveAccount`).
import { resolveAccount, type CascadeAccount } from '@shared/accounts'
import { PROVIDER_INFO } from '@shared/providers'
import {
  ACCOUNT_NAME_MAX,
  type AccountChoice,
  type AccountProvider,
  type AccountInfo,
  type AccountSource,
  type AccountsState,
  type AgentRecord,
  type ClaudeAuthStatus,
  type RateLimits
} from '@shared/types'
import { baseName } from './format'
import { noLimitsTooltip } from './limits'
import { normalizePath, samePath } from './paths'

/** `max`, `claude_max`, `team` → «Max», «Max», «Team». null si no hay plan. */
export function planLabel(plan: string | null): string | null {
  const words = (plan ?? '')
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean)
  if (words[0]?.toLowerCase() === 'claude') words.shift()
  if (words.length === 0) return null
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
}

/** Email, organización, método y plan, una línea cada uno (para el `title`). */
export function accountTooltip(auth: ClaudeAuthStatus): string {
  return [
    auth.email ?? 'Cuenta sin email',
    auth.orgName ? `Organización: ${auth.orgName}` : null,
    auth.method ? `Método: ${auth.method}` : null,
    auth.plan ? `Plan: ${auth.plan}` : null
  ]
    .filter(Boolean)
    .join('\n')
}

// ── Consultas ─────────────────────────────────────────────────────────────────────────────────────

export function findAccount(state: AccountsState | null, accountId: string | null | undefined): AccountInfo | null {
  if (!state || !accountId) return null
  return state.accounts.find((a) => a.id === accountId) ?? null
}

/** La cuenta global (la de los agentes nuevos si ni su repo ni su space tienen una); si faltara, la principal. */
export function globalAccount(state: AccountsState | null): AccountInfo | null {
  if (!state) return null
  return findAccount(state, state.defaultAccountId) ?? state.accounts.find((a) => a.primary) ?? state.accounts[0] ?? null
}

/** Cuenta de un agente: la de su registro; los anteriores a las cuentas son de la principal. */
export function agentAccount(state: AccountsState | null, record: Pick<AgentRecord, 'accountId'>): AccountInfo | null {
  if (!state) return null
  return record.accountId ? findAccount(state, record.accountId) : (state.accounts.find((a) => a.primary) ?? null)
}

export function hasSession(info: Pick<AccountInfo, 'auth'>): boolean {
  return info.auth?.loggedIn === true
}

/** Hay un inicio de sesión de esta cuenta en marcha (terminal visible). */
export function isLoggingIn(info: Pick<AccountInfo, 'login'>): boolean {
  return info.login?.status === 'running'
}

/** Cuenta con su proveedor; sin él (llamadas antiguas), de Claude. */
type WithProvider = { provider?: AccountProvider }

/** Nombre corto de la IA de una cuenta: «Claude», «Grok». */
export function providerShortName(provider: AccountProvider = 'claude'): string {
  return provider === 'claude' ? 'Claude' : PROVIDER_INFO[provider].name
}

/**
 * Texto de una cuenta en un `<select>` (sin logos): «✻ Trabajo» (la chispa de Claude) o «Trabajo · Grok».
 */
export function accountOptionLabel(info: Pick<AccountInfo, 'name'> & WithProvider): string {
  const provider = info.provider ?? 'claude'
  return provider === 'claude' ? `✻ ${info.name}` : `${info.name} · ${providerShortName(provider)}`
}

/** «Claude · plan Max», «Grok» (el plan, si se conoce). */
export function accountKind(info: Pick<AccountInfo, 'auth'> & WithProvider): string {
  const name = providerShortName(info.provider)
  const plan = planLabel(info.auth?.plan ?? null)
  return plan ? `${name} · plan ${plan}` : name
}

/** «Claude · plan Max · luis@ejemplo.com» (plan y correo, si se conocen). */
export function accountSubtitle(info: Pick<AccountInfo, 'auth'> & WithProvider): string {
  const email = info.auth?.email
  return email ? `${accountKind(info)} · ${email}` : accountKind(info)
}

export type SessionTone = 'on' | 'off' | 'pending' | 'unknown'

export interface SessionView {
  text: string
  tone: SessionTone
}

/** Estado de la sesión de una cuenta tal como se lee en Ajustes → Cuentas. */
export function sessionView(info: Pick<AccountInfo, 'auth' | 'login'>): SessionView {
  if (isLoggingIn(info)) return { text: 'Iniciando sesión…', tone: 'pending' }
  if (info.auth === null) return { text: 'Comprobando…', tone: 'pending' }
  if (info.auth.loggedIn === true) return { text: 'Sesión iniciada', tone: 'on' }
  if (info.auth.loggedIn === false) return { text: 'Sin sesión', tone: 'off' }
  return { text: 'No se pudo comprobar la sesión', tone: 'unknown' }
}

/** El estado de una cuenta en una palabra (con el detalle para su tooltip), para el resumen de Ajustes → General. */
export interface AccountWord {
  word: string
  tone: SessionTone
  tip: string
}

/** «Conectada», «Desconectada», «Comprobando…», «Conectando…» o «Desconocida», con «Claude · plan Max · correo». */
export function accountWord(info: Pick<AccountInfo, 'auth' | 'login'> & WithProvider): AccountWord {
  const about = accountSubtitle(info)
  if (isLoggingIn(info)) return { word: 'Conectando…', tone: 'pending', tip: `Iniciando sesión…\n${about}` }
  if (info.auth === null) return { word: 'Comprobando…', tone: 'pending', tip: about }
  if (info.auth.loggedIn === true) return { word: 'Conectada', tone: 'on', tip: `Sesión iniciada\n${about}` }
  if (info.auth.loggedIn === false) return { word: 'Desconectada', tone: 'off', tip: `Sin sesión\n${about}` }
  return { word: 'Desconocida', tone: 'unknown', tip: `No se pudo comprobar la sesión\n${about}` }
}

/** «2 de 3 con sesión» (subtítulo de «Cuentas» en el menú de los ajustes). */
export function sessionCountText(state: AccountsState | null): string {
  if (!state) return 'Cargando…'
  const total = state.accounts.length
  const on = state.accounts.filter(hasSession).length
  return total === 1 ? (on === 1 ? 'Sesión iniciada' : 'Sin sesión') : `${on} de ${total} con sesión`
}

/**
 * Aviso si la shell exporta variables de credenciales: «Tu sistema define ANTHROPIC_API_KEY: Claude Code la usa
 * en vez del inicio de sesión de cualquier cuenta.» null si no hay ninguna.
 */
export function authOverrideText(vars: readonly string[]): string | null {
  if (vars.length === 0) return null
  const names = vars.length === 1 ? vars[0] : `${vars.slice(0, -1).join(', ')} y ${vars[vars.length - 1]}`
  const pronoun = vars.length === 1 ? 'la usa' : 'las usa'
  return `Tu sistema define ${names}: Claude Code ${pronoun} en vez del inicio de sesión de cualquier cuenta.`
}

// ── Cambios ───────────────────────────────────────────────────────────────────────────────────────

export const ACCOUNT_NAME_EMPTY = 'Ponle un nombre, por ejemplo «Trabajo».'
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/**
 * Nombre de una cuenta nueva o renombrada: obligatorio, como mucho `ACCOUNT_NAME_MAX`, sin caracteres de
 * control y sin repetir el de otra cuenta (sin distinguir mayúsculas). Devuelve el error o null.
 */
export function validateAccountName(
  input: string,
  accounts: readonly Pick<AccountInfo, 'id' | 'name'>[],
  exceptId?: string
): string | null {
  const name = input.trim()
  if (name === '') return ACCOUNT_NAME_EMPTY
  if (name.length > ACCOUNT_NAME_MAX) return `El nombre es demasiado largo (máx. ${ACCOUNT_NAME_MAX} caracteres).`
  if (CONTROL_CHARS.test(name)) return 'El nombre no puede tener saltos de línea ni caracteres de control.'
  const taken = accounts.some((a) => a.id !== exceptId && a.name.trim().toLowerCase() === name.toLowerCase())
  return taken ? `Ya tienes una cuenta llamada «${name}».` : null
}

/** Por qué no se puede quitar una cuenta (para el `title` del botón deshabilitado); null si se puede. */
export function removeBlockReason(info: Pick<AccountInfo, 'primary' | 'agents'>): string | null {
  if (info.primary) return 'La cuenta principal (la de tu entorno) no se puede quitar.'
  if (info.agents > 0) {
    const who = info.agents === 1 ? '1 agente' : `${info.agents} agentes`
    return `La usan ${who} (la cuenta de un agente no se cambia): elimínalos antes de quitarla.`
  }
  return null
}

/** `title` del chip de cuenta en la tarjeta de un agente. */
export function accountChipTitle(info: Pick<AccountInfo, 'name' | 'auth'> & WithProvider): string {
  return `Cuenta: ${info.name} (${accountKind(info)})`
}

// ── Cascada (agentes nuevos) ──────────────────────────────────────────────────────────────────────

export function cascadeAccounts(state: AccountsState): CascadeAccount[] {
  return state.accounts.map((a) => ({ id: a.id, loggedIn: a.auth?.loggedIn ?? null }))
}

interface SpaceLike {
  id: string
  path: string
  extraProjects?: readonly string[]
}

function parentOf(path: string, windows: boolean): string {
  const normalized = normalizePath(path, windows)
  const at = normalized.lastIndexOf('/')
  return at <= 0 ? normalized.slice(0, at + 1) : normalized.slice(0, at)
}

/**
 * Space de un repo para la cascada, como lo decide main (`findRegisteredRepoSpace`): el primero de la lista
 * del que es la carpeta, un hijo directo o un proyecto añadido a mano.
 */
export function repoSpace<T extends SpaceLike>(spaces: readonly T[], projectPath: string, windows: boolean): T | null {
  const parent = parentOf(projectPath, windows)
  for (const space of spaces) {
    if (samePath(projectPath, space.path, windows) || samePath(parent, space.path, windows)) return space
    if ((space.extraProjects ?? []).some((p) => samePath(p, projectPath, windows))) return space
  }
  return null
}

/** Cuenta fijada para un repo (comparando rutas como el resto de la app); null si hereda. */
export function repoAccountId(state: AccountsState, projectPath: string, windows: boolean): string | null {
  for (const [path, accountId] of Object.entries(state.repoAccounts)) {
    if (samePath(path, projectPath, windows)) return accountId
  }
  return null
}

/** Cuenta fijada para un space; null si hereda la global. */
export function spaceAccountId(state: AccountsState, spaceId: string | null | undefined): string | null {
  return spaceId ? (state.spaceAccounts[spaceId] ?? null) : null
}

/** Origen corto, para «con ✻ Trabajo · <origen>». */
export function originLabel(source: AccountSource, spaceName: string | null): string {
  switch (source) {
    case 'chosen':
      return 'elegida'
    case 'repo':
      return 'del repo'
    case 'space':
      return `del space «${spaceName ?? ''}»`
    case 'global':
      return 'global'
    case 'fallback':
      return 'única con sesión'
  }
}

const ORIGIN_LONG: Record<AccountSource, (space: string) => string> = {
  chosen: () => 'Elegida para este agente',
  repo: () => 'La cuenta para nuevos agentes de este repositorio',
  space: (space) => `Heredada del space «${space}»`,
  global: () => 'La cuenta global',
  fallback: () => 'La primera cuenta con sesión iniciada'
}

export interface NewAgentAccount {
  choice: AccountChoice
  account: AccountInfo
  /** «del space «x»», «global»… */
  origin: string
  /** «(Trabajo no tiene sesión)» si la que tocaba no tiene sesión; null si no. */
  note: string | null
  /** Explicación larga (para el `title`). */
  title: string
}

export interface NewAgentAccountInput {
  projectPath: string
  spaces: readonly SpaceLike[]
  spaceName?: (spaceId: string) => string | null
  windows: boolean
  /** Elegida en el diálogo. */
  chosen?: string | null
  /** Con ajustes por nivel, la del space se cambia en sus ajustes (no en su ⋯). */
  levels?: boolean
}

/**
 * Con qué cuenta se lanzaría ahora un agente nuevo en ese repo y de dónde sale (misma cascada que main:
 * elegida > repo > space > global, solo cuentas con sesión). null si ninguna tiene sesión.
 */
export function newAgentAccount(state: AccountsState, input: NewAgentAccountInput): NewAgentAccount | null {
  const space = repoSpace(input.spaces, input.projectPath, input.windows)
  const choice = resolveAccount({
    accounts: cascadeAccounts(state),
    chosen: input.chosen ?? null,
    repo: repoAccountId(state, input.projectPath, input.windows),
    space: spaceAccountId(state, space?.id),
    global: state.defaultAccountId
  })
  const account = choice ? findAccount(state, choice.accountId) : null
  if (!choice || !account) return null
  const spaceName = space ? (input.spaceName?.(space.id) ?? baseName(space.path)) : null
  const wanted = choice.wanted ? findAccount(state, choice.wanted.accountId) : null
  const note = wanted ? `(${wanted.name} no tiene sesión)` : null
  const long = ORIGIN_LONG[choice.source](spaceName ?? '')
  const title = [
    `${long}${wanted ? ` (${wanted.name} no tiene sesión)` : ''}.`,
    choice.unverified ? 'No se pudo comprobar su sesión.' : null,
    input.levels
      ? 'Se cambia en los ajustes del repo o del space.'
      : 'Se cambia en los ajustes del repo o en el ⋯ del space.'
  ]
    .filter(Boolean)
    .join(' ')
  return { choice, account, origin: originLabel(choice.source, spaceName), note, title }
}

/** Primera opción del selector del repo: «Heredar del space «x» (Trabajo)» o «Heredar (global: Principal)». */
export function inheritRepoLabel(state: AccountsState, space: { id: string; name: string } | null): string {
  const fromSpace = space ? findAccount(state, spaceAccountId(state, space.id)) : null
  if (space && fromSpace) return `Heredar del space «${space.name}» (${fromSpace.name})`
  return `Heredar (global: ${globalAccount(state)?.name ?? 'ninguna'})`
}

/** Primera opción del ⋯ de un space: «Heredar la global (Principal)». */
export function inheritSpaceLabel(state: AccountsState): string {
  return `Heredar la global (${globalAccount(state)?.name ?? 'ninguna'})`
}

/** Cuenta de un nivel para sus agentes nuevos (sección «Cuenta» de sus ajustes). */
export interface LevelAccount {
  /** La fijada en ese nivel; null = hereda. En la máquina, la global. */
  current: string | null
  /** Primera opción del selector, «Heredar…»; null en la máquina (no hereda de nadie). */
  inheritLabel: string | null
  /** La que tendría un agente nuevo de ese nivel (la fijada o la heredada), sin mirar sesiones. */
  effective: AccountInfo | null
}

/** La cuenta de la máquina (la global), de un space o de un repo, con la misma cascada que main. */
export function levelAccount(
  state: AccountsState,
  level: { kind: 'machine' } | { kind: 'space'; spaceId: string } | { kind: 'repo'; projectPath: string },
  ctx: { spaces: readonly (SpaceLike & { name: string })[]; windows: boolean }
): LevelAccount {
  switch (level.kind) {
    case 'machine':
      return { current: state.defaultAccountId, inheritLabel: null, effective: globalAccount(state) }
    case 'space': {
      const current = spaceAccountId(state, level.spaceId)
      return {
        current,
        inheritLabel: inheritSpaceLabel(state),
        effective: findAccount(state, current) ?? globalAccount(state)
      }
    }
    case 'repo': {
      const current = repoAccountId(state, level.projectPath, ctx.windows)
      const space = repoSpace(ctx.spaces, level.projectPath, ctx.windows)
      return {
        current,
        inheritLabel: inheritRepoLabel(state, space),
        effective:
          findAccount(state, current) ?? findAccount(state, spaceAccountId(state, space?.id)) ?? globalAccount(state)
      }
    }
  }
}

/** Estado de la sección «Cuenta» en el índice: «Trabajo» o «heredada · Principal». */
export function levelAccountStatus(account: LevelAccount): string {
  const name = account.effective?.name ?? 'ninguna'
  return account.current !== null || account.inheritLabel === null ? name : `heredada · ${name}`
}

/** Repos de un space con cuenta propia (no heredan la del space), por nombre de carpeta. */
export function spaceExceptions(
  state: AccountsState,
  spaceId: string,
  spaces: readonly SpaceLike[],
  windows: boolean
): string[] {
  return Object.keys(state.repoAccounts)
    .filter((path) => repoSpace(spaces, path, windows)?.id === spaceId)
    .map((path) => baseName(path))
    .sort((a, b) => a.localeCompare(b))
}

// ── Bloque «Cuentas» (abajo a la izquierda) ──────────────────────────────────────────────────────

export interface FooterRow {
  id: string
  name: string
  provider: AccountProvider
  /** Su IA informa de límites de 5 h y 7 d (`rateLimits`); si no, esas columnas van vacías. */
  hasLimits: boolean
  /** `on`: con sesión (barras); `off`: sin sesión (fila atenuada); `pending`: aún comprobándose. */
  state: 'on' | 'off' | 'pending'
  /** `title` del nombre. */
  title: string
  limits: RateLimits | null
  /** Motivo si no hay cifras (para el `title` de las barras). */
  noData: string
}

/**
 * Una fila por cuenta, en el orden de la lista (la principal primero). `claudeFound` es si está la CLI: con una
 * función, la de cada proveedor.
 */
export function footerRows(
  state: AccountsState | null,
  claudeFound: boolean | null | ((provider: AccountProvider) => boolean | null)
): FooterRow[] {
  if (!state) return []
  return state.accounts.map((account) => {
    const loggedIn = account.auth?.loggedIn
    const rowState = loggedIn === false ? 'off' : account.auth === null ? 'pending' : 'on'
    const title =
      rowState === 'off'
        ? `${account.name} · sin sesión\nInicia sesión en Ajustes → Cuentas de IA`
        : rowState === 'pending'
          ? `${account.name} · comprobando la sesión…`
          : account.auth && loggedIn === true
            ? `${account.name} (${accountKind(account)})\n${accountTooltip(account.auth)}`
            : `${account.name} · no se pudo comprobar la sesión`
    const found = typeof claudeFound === 'function' ? claudeFound(account.provider) : claudeFound
    return {
      id: account.id,
      name: account.name,
      provider: account.provider,
      hasLimits: PROVIDER_INFO[account.provider].capabilities.rateLimits,
      state: rowState,
      title,
      limits: account.limits,
      noData: noLimitsTooltip(found, account.auth === null ? undefined : loggedIn, account.provider)
    }
  })
}
