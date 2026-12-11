#!/usr/bin/env node
// winget falso para los tests de «Instalar GitHub CLI» (`ORQUESTA_WINGET_CLI=<ruta a este archivo>`): no instala
// nada de verdad. Solo acepta `install --id GitHub.cli -e --source winget …`; imprime algo parecido a winget y
// «instala» la gh falsa copiando `fake-gh.mjs` a la ruta de ORQUESTA_FAKE_GH_INSTALL_TO (la misma que
// `ORQUESTA_GH_CLI`, que hasta entonces no existe: «no instalada»).
// ORQUESTA_FAKE_WINGET_EXIT: código de salida (0 por defecto; con otro, no copia nada).
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const id = args[args.indexOf('--id') + 1]
if (args[0] !== 'install' || !args.includes('--id') || id !== 'GitHub.cli') {
  process.stdout.write('No se encontró ningún paquete que coincida con los criterios de entrada.\n')
  process.exit(1)
}
process.stdout.write('Encontrado GitHub CLI [GitHub.cli] Versión 2.106.1\n')
process.stdout.write('Descargando https://github.com/cli/cli/releases/download/v2.106.1/gh_2.106.1_windows_amd64.msi\n')
const exitCode = Number(process.env.ORQUESTA_FAKE_WINGET_EXIT ?? '0')
if (exitCode !== 0) {
  process.stdout.write('Error del instalador con el código de salida: 1602\n')
  process.exit(Number.isInteger(exitCode) ? exitCode : 1)
}
const target = process.env.ORQUESTA_FAKE_GH_INSTALL_TO
if (target) {
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fake-gh.mjs'), target)
}
process.stdout.write('Instalado correctamente\n')
