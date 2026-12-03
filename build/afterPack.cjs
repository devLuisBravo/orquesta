// Windows: deja como Orquesta.exe el electron.exe oficial, sin modificar.
//
// electron-builder renombra el ejecutable y le cambia recursos (icono, versión, integridad del asar):
// el resultado es un .exe sin firma y con un hash que nadie más tiene. Con Smart App Control activado,
// Windows lo bloquea por falta de reputación. El electron.exe oficial es el mismo archivo en millones
// de equipos y sí la tiene. Electron carga igualmente resources/app.asar; el icono de la ventana y
// del acceso del menú Inicio salen de resources/icon.ico.
//
// Cuando haya firma de código, este paso sobra (y hay que quitarlo: firmar y luego sustituir no sirve).
const { copyFileSync, existsSync } = require('node:fs')
const { join } = require('node:path')

const X64 = 1 // Arch.x64 de electron-builder

/** El electron.exe que resuelve Node (en un worktree, `node_modules` puede estar en el repo de arriba). */
function electronExe() {
  try {
    const path = require('electron')
    return typeof path === 'string' ? path : null
  } catch {
    return null
  }
}

exports.electronExe = electronExe

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return
  const source = electronExe() ?? join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe')
  if (context.arch !== X64 || process.arch !== 'x64' || !existsSync(source)) {
    console.warn('  • afterPack: se mantiene el ejecutable de electron-builder (arquitectura distinta o sin electron.exe)')
    return
  }
  const target = join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`)
  copyFileSync(source, target)
  console.log(`  • afterPack: ${target} = electron.exe oficial sin modificar`)
}
