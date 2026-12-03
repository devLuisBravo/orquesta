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

  it('caso displaymedia-pulso-motor: primero el comando de CLAUDE.md con su URL, luego FastAPI por código', async () => {
    await write(
      'CLAUDE.md',
      [
        '# Pulso',
        '',
        '```',
        '.venv\\Scripts\\python -m motor panel            # http://127.0.0.1:8200',
        '.venv\\Scripts\\python -m pytest -q',
        '.venv\\Scripts\\python -m motor semanal          # recoger + clasificar + calcular (cron)',
        '```'
      ].join('\n')
    )
    await write(
      'README.md',
      [
        '```powershell',
        '.venv\\Scripts\\python -m motor panel',
        '```',
        'Abre http://127.0.0.1:8200.',
        '```',
        'python -m motor semanal                  # ciclo completo (para el cron)',
        'python -m motor recoger [--fuente ID]',
        '```'
      ].join('\n')
    )
    await write('requirements.txt', 'fastapi\nuvicorn\n')
    await write('motor/__init__.py', '')
    await write('motor/__main__.py', 'from motor.cli import main\nmain()\n')
    await write(
      'motor/web/app.py',
      'from fastapi import FastAPI\n\napp = FastAPI(title="Pulso · Panel", lifespan=lifespan, docs_url=None, redoc_url=None)\n'
    )
    await write('tests/test_api.py', 'from fastapi import FastAPI\nfake = FastAPI()\n')
    await fs.mkdir(join(root, '.venv', 'Scripts'), { recursive: true })

    const win = await detectServers(root, 'win32')
    expect(win[0]).toEqual({
      name: 'python -m motor panel',
      command: '.venv\\Scripts\\python -m motor panel',
      cwd: '',
      port: 8200,
      source: 'CLAUDE.md'
    })
    expect(win.slice(1)).toEqual([
      {
        name: 'uvicorn motor.web.app',
        command: '.venv\\Scripts\\python -m uvicorn motor.web.app:app --reload',
        cwd: '',
        port: 8000,
        source: 'motor/web/app.py · FastAPI'
      }
    ])
    // Ni `motor semanal` (sin URL ni comando de servidor) ni el README sin URL en la línea ni los tests.
    expect(win.some((s) => /semanal|recoger|pytest|tests/.test(s.command + s.source))).toBe(false)

    // En macOS/Linux, el python del entorno virtual va con su ruta.
    const mac = await detectServers(root, 'darwin')
    expect(mac.map((s) => s.command)).toEqual([
      '.venv/bin/python -m motor panel',
      '.venv/bin/python -m uvicorn motor.web.app:app --reload'
    ])
  })

  it('Python sin documentar: FastAPI, Flask y Streamlit (sin venv → python)', async () => {
    await write('main.py', 'import fastapi\napi: fastapi.FastAPI = fastapi.FastAPI()\n')
    await write('web/server.py', 'from flask import Flask\napp = Flask(__name__)\n')
    await write('dashboard.py', 'import streamlit as st\nst.title("x")\n')
    await write('pages/otra.py', 'import streamlit as st\n') // solo los .py de la raíz
    await write('env/lib/site.py', 'app = FastAPI()\n') // carpeta excluida (y no es un venv con su python)
    expect(await detectServers(root, 'linux')).toEqual([
      { name: 'streamlit dashboard.py', command: 'python -m streamlit run dashboard.py', cwd: '', port: 8501, source: 'dashboard.py · Streamlit' },
      { name: 'uvicorn main', command: 'python -m uvicorn main:api --reload', cwd: '', port: 8000, source: 'main.py · FastAPI' },
      { name: 'flask web.server', command: 'python -m flask --app web.server run --debug', cwd: '', port: 5000, source: 'web/server.py · Flask' }
    ])
  })

  it('excluye los worktrees de .claude, node_modules y entornos virtuales', async () => {
    await write('.claude/worktrees/x/CLAUDE.md', '```\nnpm run dev  # http://localhost:3000\n```\n')
    await write('.claude/worktrees/x/app.py', 'app = FastAPI()\n')
    await write('node_modules/pkg/app.py', 'app = FastAPI()\n')
    await write('.venv/Lib/site-packages/x/app.py', 'app = FastAPI()\n')
    expect(await detectServers(root, 'win32')).toEqual([])
  })

  it('documentados: URL o comando de servidor, comentario fuera, y sin duplicar package.json', async () => {
    await write('package.json', pkg({ dev: 'vite' }))
    await write('pnpm-lock.yaml', '')
    await write(
      'README.md',
      [
        'Arranca con `npm run dev` y abre la app.',
        '```bash',
        '$ npm install',
        '$ npm run storybook   // http://localhost:6006',
        'uvicorn api.main:app --port 9000',
        'flask --app web run',
        'streamlit run panel.py',
        'python manage.py runserver 0.0.0.0:8001',
        'docker compose up -d',
        'make build',
        'npx serve dist  # http://localhost:5000/',
        '```'
      ].join('\n')
    )
    expect(await detectServers(root, 'linux')).toEqual([
      { name: 'dev', command: 'pnpm dev', cwd: '', port: null, source: 'package.json · pnpm' },
      { name: 'npm run storybook', command: 'npm run storybook', cwd: '', port: 6006, source: 'README.md' },
      { name: 'uvicorn api.main:app --port 9000', command: 'uvicorn api.main:app --port 9000', cwd: '', port: 9000, source: 'README.md' },
      { name: 'flask --app web run', command: 'flask --app web run', cwd: '', port: 5000, source: 'README.md' },
      { name: 'streamlit run panel.py', command: 'streamlit run panel.py', cwd: '', port: 8501, source: 'README.md' },
      {
        name: 'python manage.py runserver 0.0.0.0:8001',
        command: 'python manage.py runserver 0.0.0.0:8001',
        cwd: '',
        port: 8001,
        source: 'README.md'
      },
      { name: 'docker compose up -d', command: 'docker compose up -d', cwd: '', port: null, source: 'README.md' },
      { name: 'npx serve dist', command: 'npx serve dist', cwd: '', port: 5000, source: 'README.md' }
    ])
  })

  it('documentados en una subcarpeta llevan su nombre y su cwd', async () => {
    await write('api/AGENTS.md', '```\npy -m app.server   # http://localhost:8080\n```\n')
    expect(await detectServers(root, 'win32')).toEqual([
      { name: 'api · py -m app.server', command: 'py -m app.server', cwd: 'api', port: 8080, source: 'AGENTS.md' }
    ])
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
