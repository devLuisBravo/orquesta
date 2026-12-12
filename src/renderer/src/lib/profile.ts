// Ajustes → Perfil: el resumen (alias, GitHub, cuentas y máquinas). Textos, sin React. Funciones puras.
import type { AccountInfo } from '@shared/types'
import { accountSubtitle, isLoggingIn } from './account'

export type AccountWordTone = 'on' | 'off' | 'pending' | 'unknown'

/** El estado de una cuenta en una palabra (con el detalle para su tooltip). */
export interface AccountWord {
  word: string
  tone: AccountWordTone
  tip: string
}

/** «Conectada», «Desconectada», «Comprobando…», «Conectando…» o «Desconocida», con «Claude · plan Max · correo». */
export function accountWord(info: Pick<AccountInfo, 'auth' | 'login'>): AccountWord {
  const about = accountSubtitle(info)
  if (isLoggingIn(info)) return { word: 'Conectando…', tone: 'pending', tip: `Iniciando sesión…\n${about}` }
  if (info.auth === null) return { word: 'Comprobando…', tone: 'pending', tip: about }
  if (info.auth.loggedIn === true) return { word: 'Conectada', tone: 'on', tip: `Sesión iniciada\n${about}` }
  if (info.auth.loggedIn === false) return { word: 'Desconectada', tone: 'off', tip: `Sin sesión\n${about}` }
  return { word: 'Desconocida', tone: 'unknown', tip: `No se pudo comprobar la sesión\n${about}` }
}

/** El alias tal como se guarda: recortado; vacío, sin alias (null). */
export function aliasToSave(draft: string): string | null {
  const trimmed = draft.trim()
  return trimmed === '' ? null : trimmed
}
