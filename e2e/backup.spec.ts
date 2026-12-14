// Copia continua en GitHub sin GitHub: el repo tiene `origin = https://github.com/prueba/demo.git` y el anfitrión lleva
// `url.<carpeta local>/.insteadOf=https://github.com/` (por `GIT_CONFIG_COUNT/KEY/VALUE`), así que los push y los
// `ls-remote` van a remotos bare locales. La `gh` falsa del perfil responde `repo view` (privado o público).
// - Activar en «Copia en GitHub», «Copiar ahora» → «Copiado…»: la copia está en `refs/orquesta/backup/…` del remoto, sin
//   el `.env`, y el repo (índice, HEAD, refs, estado y archivos) queda igual.
// - En otro perfil (otra máquina): «Recuperar…» → «Rama nueva» → la rama existe con lo que no estaba commiteado.
// - Un repo público nunca se copia.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrquestaApi } from '@shared/ipc'
import { cleanupEnvs, close, createEnv, launch, selectProject, stopHost, stopHosts } from './helpers'
import type { Env, FakeGhState } from './helpers'

type Bridge = { orquesta: OrquestaApi }

let app: ElectronApplication | null = null

test.afterEach(async () => {
  if (app) await close(app)
  app = null
  await stopHosts()
  cleanupEnvs()
})

const GH_STATE: FakeGhState = {
  login: 'prueba',
  check: 'ok',
  repos: {
    'prueba/demo': { visibility: 'PRIVATE', viewerPermission: 'ADMIN', id: 'R_demo', owner: 'prueba' },
    'prueba/publico': { visibility: 'PUBLIC', viewerPermission: 'ADMIN', id: 'R_publico', owner: 'prueba' }
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' })
}

/** Un «GitHub» local: `<carpeta>/prueba/<repo>.git` (bare) y el `insteadOf` que lo hace pasar por github.com. */
function fakeGithub(base: string, repos: string[]): { dir: string; env: Record<string, string> } {
  const dir = join(base, 'github')
  for (const name of repos) {
    mkdirSync(join(dir, 'prueba'), { recursive: true })
    git(base, 'init', '-q', '--bare', '-b', 'main', join(dir, 'prueba', `${name}.git`))
  }
  return {
    dir,
    env: {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${dir.replace(/\\/g, '/')}/.insteadOf`,
      GIT_CONFIG_VALUE_0: 'https://github.com/'
    }
  }
}

function backupRefs(bare: string): string[] {
  return git(bare, 'for-each-ref', '--format=%(refname)', 'refs/orquesta').split('\n').filter(Boolean)
}

/** Lo que el usuario vería cambiado en su repo. */
function repoState(dir: string): Record<string, string> {
  return {
    index: readFileSync(join(dir, '.git', 'index')).toString('base64'),
    head: git(dir, 'rev-parse', 'HEAD'),
    refs: git(dir, 'for-each-ref'),
    status: execFileSync('git', ['status', '--porcelain', '-uall'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    }),
    readme: readFileSync(join(dir, 'README.md'), 'utf8')
  }
}

async function openBackupSection(page: Page): Promise<void> {
  await selectProject(page)
  await page.getByRole('button', { name: /^Copia en GitHub:/ }).click()
  await expect(page.getByRole('heading', { name: 'Copia en GitHub' }).first()).toBeVisible()
}

test('Copia: activar y «Copiar ahora» sube lo no commiteado sin el .env ni tocar el repo; otra máquina lo recupera', async () => {
  test.setTimeout(180_000)
  const env1: Env = createEnv([], { github: { state: GH_STATE } })
  const github = fakeGithub(env1.base, ['demo'])
  const bare = join(github.dir, 'prueba', 'demo.git')
  git(env1.repoDir, 'remote', 'add', 'origin', 'https://github.com/prueba/demo.git')
  writeFileSync(join(env1.repoDir, 'README.md'), '# repo-e2e\n\ncambio sin commit\n')
  writeFileSync(join(env1.repoDir, 'nuevo.txt'), 'trabajo de un agente\n')
  writeFileSync(join(env1.repoDir, '.env'), 'API_KEY=no-debe-salir\n')
  const before = repoState(env1.repoDir)

  const first = await launch(env1, github.env)
  app = first.app
  const page = first.page
  await openBackupSection(page)
  const state = page.getByTestId('backup-state')
  await expect(state).toHaveText('Copia desactivada')
  await page.getByRole('switch', { name: 'Copia en GitHub' }).click()
  await page.getByRole('button', { name: 'Copiar ahora' }).click()
  await expect(state).toHaveText(/^Copiado/, { timeout: 60_000 })
  await expect(page.getByText('prueba/demo')).toBeVisible()
  // El `.env` sale como excluido.
  await expect(page.getByText('1 archivo', { exact: true })).toBeVisible()

  const refs = backupRefs(bare)
  expect(refs).toHaveLength(1)
  expect(refs[0]).toMatch(/^refs\/orquesta\/backup\/[a-z0-9]{12}\/\d{8}T\d{6}Z\/(main|master)$/)
  const files = git(bare, 'ls-tree', '-r', '--name-only', refs[0]!).split('\n').filter(Boolean)
  expect(files).toEqual(expect.arrayContaining(['README.md', 'nuevo.txt']))
  expect(files).not.toContain('.env')
  expect(git(bare, 'show', `${refs[0]}:README.md`)).toContain('cambio sin commit')
  // Nada del usuario cambió y no hay refs locales de la copia.
  expect(repoState(env1.repoDir)).toEqual(before)
  expect(git(env1.repoDir, 'for-each-ref', 'refs/orquesta')).toBe('')

  await close(app)
  app = null
  await stopHost(env1.userData)

  // Otra máquina: otro perfil con su clon (sin las copias) del mismo repo.
  const env2: Env = createEnv([], { github: { state: GH_STATE } })
  git(env2.repoDir, 'remote', 'add', 'origin', 'https://github.com/prueba/demo.git')
  const second = await launch(env2, github.env)
  app = second.app
  const page2 = second.page
  await openBackupSection(page2)
  await page2.getByRole('button', { name: 'Recuperar…' }).click()
  const copies = page2.getByRole('list', { name: 'Copias' })
  await expect(copies).toBeVisible({ timeout: 30_000 })
  await expect(copies.getByText(/^Otro equipo/)).toBeVisible()
  await copies.getByRole('button', { name: 'Rama nueva' }).first().click()
  const created = page2.getByRole('status').filter({ hasText: 'Rama creada' })
  await expect(created).toBeVisible({ timeout: 30_000 })
  const branch = (await created.locator('.font-mono').textContent())!.trim()
  expect(branch).toMatch(/^recuperado\/[a-z0-9]{12}-(main|master)-\d{8}-\d{4}$/)
  expect(git(env2.repoDir, 'show', `${branch}:nuevo.txt`)).toBe('trabajo de un agente\n')
  expect(git(env2.repoDir, 'show', `${branch}:README.md`)).toContain('cambio sin commit')
  // La carpeta de esta máquina no cambia.
  expect(readFileSync(join(env2.repoDir, 'README.md'), 'utf8')).toBe('# repo-e2e\n')
})

test('Copia: un repo público nunca se copia', async () => {
  test.setTimeout(90_000)
  const env: Env = createEnv([], { github: { state: GH_STATE } })
  const github = fakeGithub(env.base, ['publico'])
  const bare = join(github.dir, 'prueba', 'publico.git')
  git(env.repoDir, 'remote', 'add', 'origin', 'https://github.com/prueba/publico.git')
  writeFileSync(join(env.repoDir, 'nuevo.txt'), 'no debe salir\n')
  const launched = await launch(env, github.env)
  app = launched.app
  const page = launched.page
  const status = await page.evaluate(async (repo) => {
    const o = (globalThis as unknown as Bridge).orquesta
    const api = o.machine(o.localMachineId)
    await api.backup.set(repo, { enabled: true })
    return api.backup.runNow(repo)
  }, env.repoDir)
  expect(status).toMatchObject({ enabled: true, state: 'error', problem: 'public', remote: { nameWithOwner: 'prueba/publico' } })
  expect(backupRefs(bare)).toEqual([])

  await openBackupSection(page)
  await expect(page.getByTestId('backup-state')).toHaveText('Repo público: sin copia')
})
