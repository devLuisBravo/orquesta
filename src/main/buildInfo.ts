// Identificador de esta compilación. Lo pone `electron.vite.config.ts` (`define` del main: fecha y hora de la
// compilación y algo aleatorio), así que la ventana (`out/main/index.js`) y el anfitrión (`out/main/host.js`) de
// un mismo build tienen el mismo. Sirve para que el visor note un anfitrión de otro build aunque la versión sea la
// misma (en desarrollo, `package.json` no cambia y un anfitrión viejo seguiría vivo con código viejo).
// Sin `define` (vitest), `'dev'`.

declare global {
  /** Lo sustituye `define` al compilar; sin compilar no existe. */
  const __ORQUESTA_BUILD_ID__: string | undefined
}

export const DEV_BUILD_ID = 'dev'

export const BUILD_ID: string =
  typeof __ORQUESTA_BUILD_ID__ === 'string' && __ORQUESTA_BUILD_ID__ ? __ORQUESTA_BUILD_ID__ : DEV_BUILD_ID
