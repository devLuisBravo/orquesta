// «Arrancar con el sistema» con lo de Electron: la clave Run (`app.get/setLoginItemSettings`), si la app está
// empaquetada y si se abrió con otra carpeta de datos. La lógica está en `autostart.ts` (sin Electron, con tests).

import { app } from 'electron'
import { HOST_LOCAL_INVOKE } from '@shared/ipc'
import type { HostAutostart } from '@shared/types'
import { AutostartController } from './autostart'
import type { ClientStore } from './clientStore'
import type { LocalHost } from './localHost'

async function callHost<T>(promise: Promise<{ ok: true; value: T } | { ok: false; error: string }>): Promise<T> {
  const result = await promise
  if (!result.ok) throw new Error(result.error)
  return result.value
}

/** El arranque con el sistema de esta máquina: su anfitrión (`host` local) y la clave Run de este visor. */
export function createAutostart(options: {
  store: ClientStore
  host: LocalHost
  userDataDir: string
}): AutostartController {
  const { store, host } = options
  return new AutostartController({
    platform: process.platform,
    isPackaged: app.isPackaged,
    env: process.env,
    customUserDataDir: app.commandLine.hasSwitch('user-data-dir'),
    execPath: process.execPath,
    userDataDir: options.userDataDir,
    loginItems: {
      get: (query) => app.getLoginItemSettings(query),
      set: (item) => app.setLoginItemSettings(item)
    },
    host: {
      get: (): Promise<HostAutostart> => callHost(host.dispatch(HOST_LOCAL_INVOKE.autostartGet, [])),
      set: (enabled): Promise<HostAutostart> => callHost(host.dispatch(HOST_LOCAL_INVOKE.autostartSet, [enabled]))
    },
    marks: {
      offerAnswered: () => store.getMarks().autostartOfferAnswered,
      markOfferAnswered: () => store.markAutostartOfferAnswered()
    },
    installKind: store.installKind
  })
}
