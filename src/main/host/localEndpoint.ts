// Dónde escucha el anfitrión para el visor de su misma máquina, sin red: uno por carpeta de datos.
// - Windows: pipe con nombre `\\.\pipe\orquesta-host-<sha256(userData)[:16]>`. El bind es el exclusivo real: un
//   segundo anfitrión con la misma carpeta recibe `EADDRINUSE`. La DACL por defecto del pipe deja leer a todos los
//   usuarios, por eso además hace falta el token local (`hostLock.ts`).
// - macOS y Linux: socket unix `<userData>/host.sock`.

import { createHash } from 'node:crypto'
import type { Server } from 'node:net'
import { posix, win32 } from 'node:path'

export const LOCAL_SOCKET_FILE = 'host.sock'
const PIPE_PREFIX = 'orquesta-host-'

/** Endpoint local del anfitrión de esa carpeta de datos (absoluta). */
export function localEndpoint(userDataDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    // Rutas de Windows: sin distinguir mayúsculas ni separadores, la misma carpeta da el mismo pipe.
    const normalized = win32.resolve(userDataDir).toLowerCase()
    const hash = createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16)
    return `\\\\.\\pipe\\${PIPE_PREFIX}${hash}`
  }
  // TODO(macOS/Linux): si la ruta pasa de ~100 bytes, `os.tmpdir()/orq-<hash>.sock` en una carpeta 0700; y antes de
  // escuchar, si conectar da `ECONNREFUSED`, borrar el socket viejo.
  return posix.join(userDataDir, LOCAL_SOCKET_FILE)
}

/**
 * Escucha en el endpoint. Rechaza con el error del sistema (`EADDRINUSE` si ya hay un anfitrión en él) y quita
 * sus escuchas al terminar, para no dejar nada colgado si se vuelve a intentar.
 */
export function listenExclusive(server: Server, endpoint: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen({ path: endpoint, exclusive: true })
  })
}
