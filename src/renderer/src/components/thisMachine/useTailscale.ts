import { useCallback, useEffect, useRef, useState } from 'react'
import type { TailscaleLoginResult, TailscaleResult } from '@shared/types'
import { errorMessage, getApi } from '@renderer/lib/api'
import { TAILSCALE_POLL_MS, tailscaleReady } from '@renderer/lib/thisMachine'

export interface TailscaleState {
  /** null mientras se mira por primera vez. */
  result: TailscaleResult | null
  refresh(): Promise<void>
  /** «Iniciar sesión»: `tailscale up` en este equipo (main abre la página, si la da). Luego vuelve a mirar. */
  login(): Promise<void>
  loggingIn: boolean
  /** Qué pasó con el último «Iniciar sesión» (null si nada que contar). */
  loginNote: { tone: 'normal' | 'error'; text: string } | null
}

function loginNote(result: TailscaleLoginResult): TailscaleState['loginNote'] {
  switch (result.kind) {
    case 'url':
      return { tone: 'normal', text: 'Se ha abierto el navegador: inicia sesión en Tailscale y vuelve aquí.' }
    case 'waiting':
      return { tone: 'normal', text: 'Tailscale se está poniendo en marcha…' }
    case 'started':
    case 'not-installed':
      return null
    case 'error':
      return { tone: 'error', text: result.message }
  }
}

/** Tailscale de este equipo. Mientras no esté en marcha se vuelve a mirar cada 5 s (sin animaciones: solo el texto). */
export function useTailscale(): TailscaleState {
  const [result, setResult] = useState<TailscaleResult | null>(null)
  const [loggingIn, setLoggingIn] = useState(false)
  const [note, setNote] = useState<TailscaleState['loginNote']>(null)
  const alive = useRef(true)

  const refresh = useCallback(async () => {
    let next: TailscaleResult
    try {
      next = await getApi().thisMachine.tailscale()
    } catch (err) {
      next = { kind: 'error', message: errorMessage(err) }
    }
    if (alive.current) setResult(next)
  }, [])

  useEffect(() => {
    alive.current = true
    void refresh()
    return () => {
      alive.current = false
    }
  }, [refresh])

  const ready = tailscaleReady(result)
  useEffect(() => {
    if (ready) return
    const timer = setInterval(() => void refresh(), TAILSCALE_POLL_MS)
    return () => clearInterval(timer)
  }, [ready, refresh])

  const login = useCallback(async () => {
    setLoggingIn(true)
    setNote(null)
    try {
      const outcome = await getApi().thisMachine.tailscaleLogin()
      if (alive.current) setNote(loginNote(outcome))
    } catch (err) {
      if (alive.current) setNote({ tone: 'error', text: errorMessage(err) })
    } finally {
      if (alive.current) setLoggingIn(false)
    }
    await refresh()
  }, [refresh])

  // Ya en marcha, lo que se dijo al iniciar sesión sobra.
  return { result, refresh, login, loggingIn, loginNote: ready ? null : note }
}
