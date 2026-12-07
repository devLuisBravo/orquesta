// «Arrancar con el sistema» visto desde el anfitrión: lo guardado en `host.json` (`autostart.enabled`). La clave Run
// de Windows la escribe el visor; el anfitrión solo necesita saberlo para no apagarse a los 10 minutos sin visores
// (`hostProcess.ts`). Se lee una vez al arrancar y se cambia con el canal de ámbito `local` `autostart:set`.

import type { HostAutostart } from '@shared/types'
import { readAutostart, updateAutostart } from '../hostLock'

/** Lo que usan los canales `autostart:get`/`autostart:set` (`handlers.ts`). */
export interface HostAutostartApi {
  get(): HostAutostart
  set(enabled: boolean): Promise<HostAutostart>
}

export class AutostartFlag implements HostAutostartApi {
  private constructor(
    private readonly userDataDir: string,
    private value: HostAutostart
  ) {}

  /** Lee `host.json`; si no se puede, sin decidir. */
  static async load(userDataDir: string): Promise<AutostartFlag> {
    const value = await readAutostart(userDataDir).catch((error: unknown) => {
      console.warn('[host] No se pudo leer el arranque con el sistema de host.json:', error)
      return { enabled: null }
    })
    return new AutostartFlag(userDataDir, value)
  }

  /** ¿Arranca con el sistema? Sin decidir cuenta como no. */
  get enabled(): boolean {
    return this.value.enabled === true
  }

  get(): HostAutostart {
    return { ...this.value }
  }

  async set(enabled: boolean): Promise<HostAutostart> {
    const before = this.value.enabled
    this.value = await updateAutostart(this.userDataDir, enabled)
    if (before !== enabled) {
      console.info(
        enabled
          ? '[host] Arranque con el sistema activado: sin visores, el anfitrión ya no se apaga solo.'
          : '[host] Arranque con el sistema desactivado.'
      )
    }
    return this.get()
  }
}
