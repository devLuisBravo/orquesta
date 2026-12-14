// «Disponibilidad» en la salud de la máquina, con la disponibilidad falsa del anfitrión
// (`ORQUESTA_FAKE_AVAILABILITY`: un archivo JSON con lo que daría el PowerShell y el plan de energía, y un `powercfg`
// falso que escribe en él). Nunca se toca el plan de energía de verdad ni se lee el registro de eventos del equipo.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FakeAvailabilityState } from '../src/main/host/availability/fakeAvailability'
import { cleanupEnvs, close, createEnv, launch, stopHosts } from './helpers'
import type { Env } from './helpers'

const SCHEME = '381b4222-f694-41f0-9685-ff5bb260df2e'
const MIN = 60_000
const HOUR = 60 * MIN

let env: Env
let app: ElectronApplication | null = null

test.beforeEach(() => {
  env = createEnv()
})

test.afterEach(async () => {
  if (app) await close(app)
  app = null
  await stopHosts()
  cleanupEnvs()
})

/** Un portátil con el plan Equilibrado de fábrica, que volvió solo del último reinicio de Windows Update. */
function laptop(patch: Partial<FakeAvailabilityState> = {}): FakeAvailabilityState {
  const now = Date.now()
  const boot = now - 26 * HOUR
  return {
    probe: {
      reboot: [1, 0, 0],
      hours: [9, 0],
      arso: [-1, -1],
      bitlocker: 1,
      run: [1, -1],
      pwr: [1, 0.9, 9],
      ev: [
        ['b', now - 80 * HOUR, null],
        ['l', now - 72 * HOUR, null],
        ['r', boot - MIN, 'MoUsoCoreWorker.exe'],
        ['b', boot, null],
        ['l', boot + 2 * MIN, null],
        ['s', now - 5 * HOUR, 12],
        ['w', now - 2 * HOUR, null]
      ]
    },
    scheme: SCHEME,
    ac: { display: 1800, lockDisplay: 30, sleep: 10800, unattendedSleep: 120, lid: 1 },
    dc: { display: 300, lockDisplay: 30, sleep: 7200, unattendedSleep: 120, lid: 1 },
    tailscale: { unattended: true, keyExpiry: null, keyExpiryDisabled: true },
    ...patch
  }
}

function stateFile(state: FakeAvailabilityState): string {
  const file = join(env.base, 'fake-availability.json')
  writeFileSync(file, JSON.stringify(state, null, 2))
  return file
}

const readState = (file: string): FakeAvailabilityState => JSON.parse(readFileSync(file, 'utf8')) as FakeAvailabilityState

async function start(file: string): Promise<Page> {
  const launched = await launch(env, { ORQUESTA_FAKE_AVAILABILITY: file })
  app = launched.app
  return launched.page
}

/** El detalle de la salud de este equipo (clic en su icono de salud) y su sección «Disponibilidad». */
async function openAvailability(page: Page) {
  await page.getByRole('button', { name: /^Salud de / }).first().click()
  const section = page.getByRole('region', { name: 'Disponibilidad' })
  await expect(section).toBeVisible()
  return section
}

/** Las líneas de `logs/audit.log` del perfil de energía. */
function powerAudit(): Record<string, unknown>[] {
  const file = join(env.userData, 'logs', 'audit.log')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry['event'] === 'power-profile')
}

test('perfil oficina: antes → después, aplicar solo con corriente y restaurar los valores exactos', async () => {
  const original = laptop()
  const file = stateFile(original)
  const page = await start(file)
  const section = await openAvailability(page)

  await expect(section.getByText('Puede dormirse con corriente')).toBeVisible()
  await expect(section.getByText('Reinicio pendiente (fuera de 9:00–0:00)')).toBeVisible()
  await expect(section.getByText('Volvió solo en 2 min')).toBeVisible()
  await expect(section.getByRole('button', { name: 'Restaurar' })).toHaveCount(0)

  // Antes → después, ajuste a ajuste; cancelar no toca nada.
  await section.getByRole('button', { name: 'Aplicar perfil oficina' }).click()
  let confirm = page.getByRole('dialog', { name: 'Aplicar perfil oficina' })
  const rows = confirm.getByRole('list', { name: 'Cambios con corriente' }).getByRole('listitem')
  await expect(rows).toHaveCount(5)
  await expect(rows.nth(0)).toHaveText(/Apagar la pantalla\s*30 min\s*→\s*nunca/)
  await expect(rows.nth(1)).toHaveText(/Pantalla bloqueada\s*30 s\s*→\s*nunca/)
  await expect(rows.nth(4)).toHaveText(/Al cerrar la tapa\s*suspender\s*→\s*no hacer nada/)
  await confirm.getByRole('button', { name: 'Cancelar' }).click()
  await expect(confirm).toBeHidden()
  expect(readState(file).ac).toEqual(original.ac)

  await section.getByRole('button', { name: 'Aplicar perfil oficina' }).click()
  confirm = page.getByRole('dialog', { name: 'Aplicar perfil oficina' })
  await confirm.getByRole('button', { name: 'Aplicar', exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(section.getByText('Perfil oficina aplicado')).toBeVisible()
  await expect(section.getByText('No se dormirá con corriente')).toBeVisible()
  await expect(section.getByRole('button', { name: 'Aplicar perfil oficina' })).toHaveCount(0)
  // Solo con corriente: con batería, como estaba. La copia, en host.json; el cambio, en el registro de seguridad.
  expect(readState(file).ac).toEqual({ display: 0, lockDisplay: 0, sleep: 0, unattendedSleep: 0, lid: 0 })
  expect(readState(file).dc).toEqual(original.dc)
  const hostJson = JSON.parse(readFileSync(join(env.userData, 'host.json'), 'utf8')) as Record<string, unknown>
  expect(hostJson['powerBackup']).toMatchObject({ scheme: SCHEME, ac: original.ac })
  await expect.poll(powerAudit).toEqual([
    expect.objectContaining({
      action: 'apply',
      deviceId: null,
      changes: { display: '1800→0', lockDisplay: '30→0', sleep: '10800→0', unattendedSleep: '120→0', lid: '1→0' }
    })
  ])

  // Restaurar: otra vez antes → después y vuelve a los valores de antes.
  await section.getByRole('button', { name: 'Restaurar' }).click()
  confirm = page.getByRole('dialog', { name: 'Restaurar la energía' })
  await expect(confirm.getByRole('listitem')).toHaveCount(5)
  await expect(confirm.getByRole('listitem').nth(2)).toHaveText(/Suspender\s*nunca\s*→\s*3 h/)
  await confirm.getByRole('button', { name: 'Restaurar', exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(section.getByRole('button', { name: 'Aplicar perfil oficina' })).toBeVisible()
  await expect(section.getByRole('button', { name: 'Restaurar' })).toHaveCount(0)
  expect(readState(file).ac).toEqual(original.ac)
  expect(readState(file).dc).toEqual(original.dc)
  const restored = JSON.parse(readFileSync(join(env.userData, 'host.json'), 'utf8')) as Record<string, unknown>
  expect(restored).not.toHaveProperty('powerBackup')
  await expect.poll(() => powerAudit().map((entry) => entry['action'])).toEqual(['apply', 'restore'])
})

test('ya aplicado a mano: «Perfil oficina aplicado», sin aplicar ni restaurar; la tarjeta con sus iconos', async () => {
  const zero = { display: 0, lockDisplay: 0, sleep: 0, unattendedSleep: 0, lid: 0 }
  const page = await start(
    stateFile(laptop({ ac: zero, tailscale: { unattended: false, keyExpiry: null, keyExpiryDisabled: true } }))
  )

  // La tarjeta (al pasar el ratón): un icono por comprobación, con su texto como nombre.
  await page.getByRole('button', { name: /^Salud de / }).first().hover()
  await expect(page.getByRole('img', { name: 'Vuelve solo tras reiniciar' })).toBeVisible()
  await expect(page.getByRole('img', { name: 'No se dormirá con corriente' })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Tailscale sin modo desatendido' })).toBeVisible()

  const section = await openAvailability(page)
  await expect(section.getByText('Perfil oficina aplicado')).toBeVisible()
  await expect(section.getByRole('button', { name: 'Aplicar perfil oficina' })).toHaveCount(0)
  await expect(section.getByRole('button', { name: 'Restaurar' })).toHaveCount(0)
  await expect(section.getByText('Tras Windows Update: 1 de 1 volvió solo')).toBeVisible()
})
