import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectServers, makeTarget, portFromScript } from './detect'

let root: string

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'orquesta-detect-'))
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

async function write(rel: string, content: string): Promise<void> {
  const file = join(root, rel)
  await fs.mkdir(join(file, '..'), { recursive: true })
  await fs.writeFile(file, content)
}

const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: 'x', scripts })

describe('detectServers', () => {
  it('npm sin lockfile: dev y start, en ese orden, con puerto solo si el script lo dice', async () => {
    await write('package.json', pkg({ start: 'node server.js --port 4000', build: 'tsc', dev: 'next dev' }))
    expect(await detectServers(root)).toEqual([
      { name: 'dev', command: 'npm run dev', cwd: '', port: null, source: 'package.json · npm' },
      { name: 'start', command: 'npm run start', cwd: '', port: 4000, source: 'package.json · npm' }
    ])
  })

  it.each([
    ['pnpm-lock.yaml', 'pnpm dev', 'pnpm'],
    ['yarn.lock', 'yarn dev', 'yarn'],
    ['bun.lockb', 'bun run dev', 'bun'],
    ['bun.lock', 'bun run dev', 'bun'],
    ['package-lock.json', 'npm run dev', 'npm']
  ])('gestor por lockfile %s', async (lock, command, manager) => {
    await write('package.json', pkg({ dev: 'vite' }))
    await write(lock, '')
    expect(await detectServers(root)).toEqual([
      { name: 'dev', command, cwd: '', port: null, source: `package.json · ${manager}` }
    ])
  })

  it('monorepo: subcarpetas con su nombre delante y el lockfile de la raíz; ignora node_modules, ocultas, dist y build', async () => {
    await write('pnpm-lock.yaml', '')
    await write('package.json', pkg({ build: 'turbo build' }))
    await write('web/package.json', pkg({ dev: 'next dev -p 3001' }))
    await write('api/package.json', pkg({ start: 'PORT=8080 node index.js' }))
    await write('api/yarn.lock', '')
    await write('node_modules/x/package.json', pkg({ dev: 'x' }))
    await write('.cache/package.json', pkg({ dev: 'x' }))
    await write('dist/package.json', pkg({ dev: 'x' }))
    await write('build/package.json', pkg({ dev: 'x' }))
    await write('docs/README.md', '# docs')
    expect(await detectServers(root)).toEqual([
      { name: 'api · start', command: 'yarn start', cwd: 'api', port: 8080, source: 'package.json · yarn' },
      { name: 'web · dev', command: 'pnpm dev', cwd: 'web', port: 3001, source: 'package.json · pnpm' }
    ])
  })

  it('docker compose, Makefile y manage.py', async () => {
    await write('compose.yaml', 'services: {}')
    await write('Makefile', 'VAR := 1\nbuild:\n\tgo build\nserve:\n\tgo run .\nrun: build\n\t./app\n')
    await write('manage.py', '#!/usr/bin/env python')
    await write('infra/docker-compose.yml', 'services: {}')
    expect(await detectServers(root)).toEqual([
      { name: 'docker compose', command: 'docker compose up', cwd: '', port: null, source: 'compose.yaml' },
      { name: 'make run', command: 'make run', cwd: '', port: null, source: 'Makefile' },
      { name: 'django', command: 'python manage.py runserver', cwd: '', port: 8000, source: 'manage.py' },
      { name: 'infra · docker compose', command: 'docker compose up', cwd: 'infra', port: null, source: 'docker-compose.yml' }
    ])
  })

  it('package.json roto o sin scripts: nada', async () => {
    await write('package.json', '{roto')
    await write('a/package.json', JSON.stringify({ name: 'a' }))
    expect(await detectServers(root)).toEqual([])
  })

  it('portFromScript y makeTarget', () => {
    expect(portFromScript('vite --port 5174')).toBe(5174)
    expect(portFromScript('vite --port=5175')).toBe(5175)
    expect(portFromScript('next dev -p 3001')).toBe(3001)
    expect(portFromScript('cross-env PORT=4100 node x')).toBe(4100)
    expect(portFromScript('next dev')).toBeNull()
    expect(portFromScript('tool --pretty 3000')).toBeNull()
    expect(makeTarget('dev:\n\tx')).toBe('dev')
    expect(makeTarget('DEV := 1\nserve: deps\n')).toBe('serve')
    expect(makeTarget('dev := 1\n')).toBeNull()
  })
})
