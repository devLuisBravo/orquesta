// Avisos del sistema: notificación si la ventana no tiene el foco, parpadeo y contador en el icono. Las alertas de
// salud de las máquinas (`system`), siempre: son raras (una por cruce de umbral) y no tienen sonido en la app.

import { app, nativeImage, Notification } from 'electron'
import type { BrowserWindow } from 'electron'
import type { AgentAlertKind, AgentInfo, AgentRef } from '@shared/types'
import { notificationText } from './client/alertText'
import { APP_ID } from './nsisInstall'

export { notificationText }

/**
 * `setAppUserModelId`: sin él, Windows no muestra las notificaciones ni enlaza el clic. Empaquetada, el `appId` (el
 * mismo que llevan el acceso del menú Inicio de la versión en ZIP y los del Setup).
 */
export function appUserModelId(isPackaged: boolean, execPath: string): string {
  return isPackaged ? APP_ID : execPath
}

export function badgeDescription(count: number): string {
  return count === 1 ? '1 agente te necesita' : `${count} agentes te necesitan`
}

export interface NotifierDeps {
  getWindow(): BrowserWindow | null
  /** Pide al renderer que active el agente (clic en la notificación). */
  focusAgent(target: AgentRef): void
  platform?: NodeJS.Platform
}

export class Notifier {
  /** Referencias vivas: si la notificación se recoge, Windows pierde el clic. */
  private readonly active = new Set<Notification>()
  private readonly platform: NodeJS.Platform

  constructor(private readonly deps: NotifierDeps) {
    this.platform = deps.platform ?? process.platform
  }

  /** Engancha a la ventana: deja de parpadear al recibir el foco. */
  attach(win: BrowserWindow): void {
    win.on('focus', () => {
      if (!win.isDestroyed()) win.flashFrame(false)
    })
  }

  private hasFocus(win: BrowserWindow | null): boolean {
    return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()
  }

  /**
   * Aviso de un agente de esa máquina (`machineName`: la de otra, para el texto; null en la de esta ventana). Solo
   * actúa si la ventana no tiene el foco.
   */
  alert(info: AgentInfo, kind: AgentAlertKind, machineId: string, machineName: string | null = null): void {
    const win = this.deps.getWindow()
    if (this.hasFocus(win)) return
    if (kind === 'attention' && win && !win.isDestroyed()) win.flashFrame(true)
    if (!Notification.isSupported()) return
    const { title, body } = notificationText(info, kind, machineName)
    // silent: el sonido lo pone el renderer (y respeta el volumen y el silencio de la app).
    const n = new Notification({ title, body, silent: true })
    const release = (): void => {
      this.active.delete(n)
    }
    n.on('click', () => {
      release()
      const w = this.deps.getWindow()
      if (w && !w.isDestroyed()) {
        if (w.isMinimized()) w.restore()
        w.show()
        w.focus()
      }
      this.deps.focusAgent({ machineId, agentId: info.record.id })
    })
    n.on('close', release)
    n.on('failed', release)
    this.active.add(n)
    n.show()
  }

  /** Notificación suelta (alertas de salud de una máquina), también con la ventana en primer plano. El clic la trae. */
  system(title: string, body: string): void {
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body, silent: true })
    const release = (): void => {
      this.active.delete(n)
    }
    n.on('click', () => {
      release()
      const w = this.deps.getWindow()
      if (w && !w.isDestroyed()) {
        if (w.isMinimized()) w.restore()
        w.show()
        w.focus()
      }
    })
    n.on('close', release)
    n.on('failed', release)
    this.active.add(n)
    n.show()
  }

  /** Contador de agentes que te necesitan. `pngDataUrl` solo se usa en Windows. */
  setBadge(count: number, pngDataUrl: string | null): void {
    if (this.platform === 'win32') {
      const win = this.deps.getWindow()
      if (!win || win.isDestroyed()) return
      if (count > 0 && pngDataUrl) {
        const image = nativeImage.createFromDataURL(pngDataUrl)
        win.setOverlayIcon(image.isEmpty() ? null : image, badgeDescription(count))
      } else {
        win.setOverlayIcon(null, '')
      }
      return
    }
    if (this.platform === 'darwin') {
      app.dock?.setBadge(count > 0 ? String(count) : '')
      return
    }
    app.setBadgeCount(count)
  }
}
