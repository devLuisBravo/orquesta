// Cuenta de un agente nuevo, en cascada: elegida al crearlo > la del repo > la del space > la global.
// Pura (sin Node ni DOM): la usa main al lanzar y la usará el renderer para mostrar de dónde sale.

import type { AccountChoice, AccountSource } from './types'

export interface CascadeAccount {
  id: string
  /** true = sesión iniciada; false = sin sesión; null = no se pudo comprobar (o aún no). */
  loggedIn: boolean | null
}

export interface CascadeInput {
  /** Todas las cuentas, en el orden de la lista (la 1 primero): el orden decide el último recurso. */
  accounts: readonly CascadeAccount[]
  /** Elegida al crear el agente. */
  chosen?: string | null
  /** Fijada para el repo. */
  repo?: string | null
  /** Fijada para el space del repo. */
  space?: string | null
  /** La global. */
  global?: string | null
}

type ChainSource = Exclude<AccountSource, 'fallback'>

export const NO_ACCOUNT_WITH_SESSION_MESSAGE =
  'Ninguna cuenta de Claude tiene la sesión iniciada. Inicia sesión en una cuenta (abajo a la izquierda, en «Cuentas») y vuelve a intentarlo.'

/**
 * Elige la cuenta. Solo valen cuentas con sesión (`loggedIn === true`): si la de la cadena no la tiene,
 * sigue con la siguiente; si ninguna de la cadena, la primera de la lista con sesión (`fallback`).
 * Si ninguna tiene sesión confirmada pero alguna no se pudo comprobar (`null`: tiempo agotado, salida
 * rara…), se usa esa con `unverified` (mejor lanzar que bloquear por un fallo al comprobar). Si no, null.
 * `wanted` es la primera de la cadena cuando no es la elegida (para avisar de que no tiene sesión).
 * Los ids que no están en `accounts` se ignoran.
 */
export function resolveAccount(input: CascadeInput): AccountChoice | null {
  const byId = new Map(input.accounts.map((a) => [a.id, a]))
  const links: [ChainSource, string | null | undefined][] = [
    ['chosen', input.chosen],
    ['repo', input.repo],
    ['space', input.space],
    ['global', input.global]
  ]
  const chain: { accountId: string; source: ChainSource }[] = []
  for (const [source, id] of links) {
    if (id && byId.has(id)) chain.push({ accountId: id, source })
  }
  const wanted = chain[0]

  const result = (accountId: string, source: AccountSource, unverified = false): AccountChoice => {
    const choice: AccountChoice = { accountId, source }
    if (wanted && !(wanted.accountId === accountId && wanted.source === source)) choice.wanted = { ...wanted }
    if (unverified) choice.unverified = true
    return choice
  }

  for (const state of [true, null] as const) {
    const inChain = chain.find((link) => byId.get(link.accountId)?.loggedIn === state)
    if (inChain) return result(inChain.accountId, inChain.source, state === null)
    const any = input.accounts.find((a) => a.loggedIn === state)
    if (any) return result(any.id, 'fallback', state === null)
  }
  return null
}
