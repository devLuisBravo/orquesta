// Ajustes → Máquinas con el Tailscale falso (`ORQUESTA_TAILSCALE_CLI`, 127.0.0.1 como IP de Tailscale): cambiar el
// nombre de este equipo, permitir conexiones, mostrar un código, emparejar otro equipo por TCP desde el test y ver (y
// revocar) el dispositivo.
import { expect, test } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HOST_CONFIG_FILE, readHostLock } from '../src/main/host/hostLock'
import { cleanupEnvs, close, createEnv, FAKE_TAILSCALE, launch, pairOverTcp, stopHosts } from './helpers'
import type { Env } from './helpers'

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

/** Los valores de la clave Run del usuario (Windows), para ver que los e2e no la tocan. */
function runKey(): string {
  if (process.platform !== 'win32') return ''
  try {
    return execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'], {
      encoding: 'utf8',
      windowsHide: true
    })
  } catch {
    return ''
  }
}

test('Este equipo: permitir conexiones, mostrar un código, emparejar por TCP y revocar', async () => {
  const runBefore = runKey()
  // Puerto libre cualquiera (0): nada de chocar con otra Orquesta o con otros e2e.
  writeFileSync(
    join(env.userData, HOST_CONFIG_FILE),
    JSON.stringify({ name: 'Sobremesa e2e', listen: { enabled: false, port: 0 } })
  )
  const savedName = (): unknown => JSON.parse(readFileSync(join(env.userData, HOST_CONFIG_FILE), 'utf8')).name
  const stateFile = join(env.base, 'fake-tailscale.json')
  writeFileSync(
    stateFile,
    JSON.stringify({
      status: {
        BackendState: 'Running',
        TailscaleIPs: ['127.0.0.1'],
        MagicDNSSuffix: 'fake.ts.net',
        Self: { HostName: 'fake-host', DNSName: 'fake-host.fake.ts.net.', OS: 'windows', TailscaleIPs: ['127.0.0.1'], Online: true }
      },
      whois: {
        '*': {
          Node: { Name: 'portatil.fake.ts.net.', ComputedName: 'portatil', Hostinfo: { Hostname: 'portatil', OS: 'windows' } },
          UserProfile: { LoginName: 'ana@example.com', DisplayName: 'Ana' }
        }
      }
    })
  )
  const launched = await launch(env, { ORQUESTA_TAILSCALE_CLI: FAKE_TAILSCALE, ORQUESTA_FAKE_TAILSCALE_STATE: stateFile })
  app = launched.app
  const page = launched.page

  await page.getByRole('banner').getByRole('button', { name: 'Ajustes de la app' }).click()
  const dialog = page.getByRole('dialog', { name: 'Ajustes de la app' })
  await dialog.getByRole('button', { name: /^Máquinas/ }).click()
  await expect(dialog.getByRole('heading', { name: 'Máquinas', exact: true })).toBeVisible()

  // Tailscale en marcha; sin dispositivos; el arranque con el sistema, bloqueado fuera de la app empaquetada.
  await expect(dialog.getByText('Tailscale detectado · 127.0.0.1 · fake-host.fake.ts.net', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Ningún dispositivo emparejado.', { exact: true })).toBeVisible()
  const autostart = dialog.getByRole('switch', { name: /^Arrancar con (Windows|el sistema)$/ })
  await expect(autostart).toBeDisabled()
  await expect(autostart).not.toBeChecked()

  // Nombre de este equipo desde «Tus máquinas»: «⋯» → «Renombrar»; vacío no vale y el campo sigue abierto.
  const machines = dialog.getByRole('list', { name: 'Tus máquinas' })
  const localRow = machines.getByRole('listitem', { name: 'Sobremesa e2e' })
  await expect(localRow.getByText('Este equipo', { exact: true }).first()).toBeVisible()
  await localRow.getByRole('button', { name: 'Más acciones de Sobremesa e2e' }).click()
  await page.getByRole('menu', { name: 'Acciones de Sobremesa e2e' }).getByRole('menuitem', { name: 'Renombrar' }).click()
  const rowInput = localRow.getByRole('textbox', { name: 'Nuevo nombre de Sobremesa e2e' })
  await rowInput.fill('')
  await rowInput.press('Enter')
  await expect(localRow.getByRole('alert')).toHaveText('Escribe un nombre.')
  await expect(rowInput).toBeVisible()
  await rowInput.fill('  Estudio e2e ')
  await rowInput.press('Enter')
  // Lo guarda el anfitrión en `host.json` y llega a la fila y al subtítulo de «Este equipo».
  const renamedRow = machines.getByRole('listitem', { name: 'Estudio e2e' })
  await expect(renamedRow.getByText('Este equipo', { exact: true }).first()).toBeVisible()
  const subtitle = dialog.locator('[data-this-machine-name]')
  await expect(subtitle.getByText('Estudio e2e', { exact: true })).toBeVisible()
  await expect.poll(savedName).toBe('Estudio e2e')
  // En el subtítulo, doble clic y Esc: se queda como estaba (y los ajustes siguen abiertos).
  await subtitle.getByText('Estudio e2e', { exact: true }).dblclick()
  const subtitleInput = subtitle.getByRole('textbox', { name: 'Nuevo nombre de Estudio e2e' })
  await subtitleInput.fill('Otro nombre')
  await subtitleInput.press('Escape')
  await expect(subtitleInput).toBeHidden()
  await expect(subtitle.getByText('Estudio e2e', { exact: true })).toBeVisible()
  await expect(dialog).toBeVisible()
  expect(savedName()).toBe('Estudio e2e')

  // Icono: clic en el de la fila → «Torre»; lo guarda el anfitrión en `host.json` y «Restablecer» lo devuelve.
  const savedIcon = (): unknown => JSON.parse(readFileSync(join(env.userData, HOST_CONFIG_FILE), 'utf8')).icon ?? null
  const iconButton = renamedRow.getByRole('button', { name: 'Cambiar el icono de Estudio e2e' })
  await iconButton.click()
  const picker = page.getByRole('dialog', { name: 'Icono de Estudio e2e' })
  const tower = picker.getByRole('button', { name: 'Torre', exact: true })
  await expect(tower).toHaveAttribute('aria-pressed', 'false')
  await expect(picker.getByRole('button', { name: 'Restablecer' })).toBeDisabled()
  await expect(picker.getByText(/^Detectado: /)).toBeVisible()
  await tower.click()
  await expect(picker).toHaveCount(0)
  await expect(iconButton).toBeFocused()
  await expect.poll(savedIcon).toBe('tower')
  await iconButton.click()
  await expect(tower).toHaveAttribute('aria-pressed', 'true')
  await picker.getByRole('button', { name: 'Restablecer' }).click()
  await expect(picker).toHaveCount(0)
  await expect.poll(savedIcon).toBeNull()
  // También desde «⋯» → «Cambiar icono»; Esc lo cierra sin cambiar nada (ni cerrar los ajustes).
  await renamedRow.getByRole('button', { name: 'Más acciones de Estudio e2e' }).click()
  await page.getByRole('menuitem', { name: 'Cambiar icono' }).click()
  await expect(tower).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await expect(dialog).toBeVisible()
  expect(savedIcon()).toBeNull()

  // Permitir conexiones: escucha en la IP de Tailscale (la falsa) con un puerto libre.
  const listen = dialog.getByRole('switch', { name: 'Permitir conexiones por Tailscale' })
  await expect(listen).toBeEnabled()
  await expect(listen).not.toBeChecked()
  await listen.click()
  await expect(listen).toBeChecked()
  await expect(dialog.getByText(/^Escuchando en 127\.0\.0\.1:\d+$/)).toBeVisible()
  await expect.poll(async () => (await readHostLock(env.userData))?.tcp?.port ?? 0, { timeout: 15_000 }).toBeGreaterThan(0)
  const port = (await readHostLock(env.userData))!.tcp!.port

  // Mostrar código: dos grupos de tres, con la cuenta atrás.
  await dialog.getByRole('button', { name: 'Mostrar código', exact: true }).click()
  const pairDialog = page.getByRole('dialog', { name: 'Código para emparejar' })
  await expect(pairDialog).toBeVisible()
  const codeBox = pairDialog.getByLabel('Código de emparejamiento')
  await expect(codeBox).toHaveText(/^[0-9A-Z]{3} [0-9A-Z]{3}$/)
  await expect(pairDialog.getByText(/^Caduca en [45]:\d\d · vale una sola vez$/)).toBeVisible()
  const code = (await codeBox.textContent())!.trim()

  // El otro equipo se empareja por TCP con lo que pone en la pantalla (con el espacio, como lo teclearía).
  const deviceId = randomUUID()
  const paired = await pairOverTcp(port, { code, deviceId, deviceName: 'Portátil e2e', kind: 'desktop' })
  expect(paired).toMatchObject({ t: 'paired', deviceId })

  // El diálogo dice quién se emparejó y se cierra solo; el dispositivo sale en la lista.
  await expect(pairDialog).toBeHidden({ timeout: 10_000 })
  const devices = dialog.getByRole('list', { name: 'Dispositivos emparejados' })
  await expect(devices.getByText('Portátil e2e', { exact: true })).toBeVisible()
  await expect(devices.getByText('portatil · ana@example.com · conectado ahora', { exact: true })).toBeVisible()

  // Revocar (con confirmación en la fila): la lista vuelve a estar vacía.
  await devices.getByRole('button', { name: 'Revocar Portátil e2e' }).click()
  await devices.getByRole('alert').getByRole('button', { name: 'Revocar', exact: true }).click()
  await expect(dialog.getByText('Ningún dispositivo emparejado.', { exact: true })).toBeVisible()

  // «Cancelar» anula el código: ya no vale para emparejar.
  await dialog.getByRole('button', { name: 'Mostrar código', exact: true }).click()
  await expect(pairDialog.getByLabel('Código de emparejamiento')).toHaveText(/^[0-9A-Z]{3} [0-9A-Z]{3}$/)
  const cancelled = (await pairDialog.getByLabel('Código de emparejamiento').textContent())!.trim()
  await pairDialog.getByRole('button', { name: 'Cancelar', exact: true }).click()
  await expect(pairDialog).toBeHidden()
  await expect(
    pairOverTcp(port, { code: cancelled, deviceId: randomUUID(), deviceName: 'Intruso', kind: 'desktop' })
  ).rejects.toThrow(/Código incorrecto o caducado/)
  await expect(dialog.getByText('Ningún dispositivo emparejado.', { exact: true })).toBeVisible()

  // Nada de esto toca el arranque con Windows.
  expect(runKey()).toBe(runBefore)
})
