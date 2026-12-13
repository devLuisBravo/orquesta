// Quién marca el tamaño del PTY de cada terminal de este anfitrión (como `window-size latest` de tmux): la conexión
// que mandó el último `agent:resize` / `proc:resize` que el anfitrión aplicó. Cada visor lo recibe visto desde su
// conexión (`you`, `other` o `none`) junto al tamaño, en `agent:size` / `proc:size` y en el `size` de `buf`: el
// dueño ajusta el PTY a su contenedor y los demás ponen su xterm en ese tamaño sin mandar `resize`
// (`renderer/src/lib/terminalSizing.ts`).
//
// Una conexión que se cierra deja de ser dueña (`none`) sin avisar a nadie: el PTY se queda con su tamaño hasta que
// alguien use una terminal. Así un corte breve del dueño no le cambia el tamaño a nadie. Un PTY que arranca (o vuelve
// a arrancar con el mismo id) no es de nadie hasta el primer `resize`.
//
// Genérico en la conexión y sin dependencias: lo usa `hostServer.ts`.

import type { TerminalSizeOwner } from '@shared/types'

export class SizeOwners<C> {
  private readonly owners = new Map<string, C>()

  /** `conn` acaba de marcar el tamaño de esa terminal (clave de `streamKey`). */
  claim(key: string, conn: C): void {
    this.owners.set(key, conn)
  }

  /** Nadie ha marcado el tamaño de esa terminal (su PTY acaba de arrancar). */
  clear(key: string): void {
    this.owners.delete(key)
  }

  /** Quién marcó el tamaño de esa terminal, visto desde `conn`. */
  ownerFor(key: string, conn: C): TerminalSizeOwner {
    const owner = this.owners.get(key)
    if (owner === undefined) return 'none'
    return owner === conn ? 'you' : 'other'
  }

  /** Esa conexión se cerró: deja de ser dueña de todo. Devuelve las claves que soltó. */
  release(conn: C): string[] {
    const released: string[] = []
    for (const [key, owner] of this.owners) {
      if (owner !== conn) continue
      this.owners.delete(key)
      released.push(key)
    }
    return released
  }
}
