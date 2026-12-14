import { describe, expect, it } from 'vitest'
import {
  BACKUP_REF_PREFIX,
  backupRefName,
  backupStatusText,
  detachedLabel,
  findSecret,
  isSecretFileName,
  isValidRefTail,
  machineRefKey,
  parseBackupRef,
  parseGithubRemote,
  restoreBranchName,
  retainBackupRefs
} from './backup'
import type { BackupRepoStatus, ParsedBackupRef } from './backup'

/** Muestras de secretos falsos, armadas por partes (que no parezcan secretos en el código). */
const FAKE = {
  privateKey: ['-----BEGIN', 'OPENSSH', 'PRIVATE', 'KEY-----'].join(' '),
  aws: ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join(''),
  github: ['gh', 'p_', 'a'.repeat(36)].join(''),
  anthropic: ['sk', '-ant-', 'x'.repeat(30)].join(''),
  url: ['postgres://admin', ':s3cr3tpass', '@db.example.com/app'].join('')
}

describe('refs de las copias', () => {
  const when = new Date('2026-12-14T10:30:05.123Z')

  it('ida y vuelta, también con ramas con `/` y HEAD suelto', () => {
    const key = machineRefKey('082782f1-e4f5-40b7-ac43-02fad082a7dd')
    expect(key).toBe('082782f1e4f5')
    for (const branch of ['main', 'feat/copia/uno', detachedLabel('agente 1')]) {
      const ref = backupRefName(key, when, branch)!
      expect(ref.startsWith(BACKUP_REF_PREFIX)).toBe(true)
      expect(ref).toContain('/20261214T103005Z/')
      const parsed = parseBackupRef(ref)!
      expect(parsed).toMatchObject({ machineKey: key, branch, stamp: '20261214T103005Z' })
      expect(parsed.date.toISOString()).toBe('2026-12-14T10:30:05.000Z')
    }
    expect(detachedLabel('agente 1')).toBe('-detached-agente-1')
  })

  it('rechaza ramas y refs que no valen', () => {
    for (const bad of ['a b', 'a..b', 'x~1', 'a:b', 'a/', '.oculta', 'a.lock', 'a@{1}', '']) {
      expect(isValidRefTail(bad)).toBe(false)
      expect(backupRefName('abc', when, bad)).toBeNull()
    }
    expect(parseBackupRef('refs/heads/main')).toBeNull()
    expect(parseBackupRef(`${BACKUP_REF_PREFIX}ABC/20261214T103005Z/main`)).toBeNull()
    expect(parseBackupRef(`${BACKUP_REF_PREFIX}abc/2026-12-14/main`)).toBeNull()
    expect(parseBackupRef(`${BACKUP_REF_PREFIX}abc/20261214T103005Z/a..b`)).toBeNull()
    expect(parseBackupRef(42)).toBeNull()
  })

  it('nombre de la rama recuperada', () => {
    const parsed = parseBackupRef(`${BACKUP_REF_PREFIX}abc123/20261214T103005Z/feat/x`)!
    expect(restoreBranchName(parsed)).toBe('recuperado/abc123-feat-x-20261214-1030')
  })
})

describe('retención', () => {
  const now = new Date('2026-12-14T12:00:00Z')
  const ref = (branch: string, iso: string): ParsedBackupRef => parseBackupRef(backupRefName('abc', new Date(iso), branch)!)!

  it('las 5 últimas y la última de cada uno de los 7 días anteriores', () => {
    const today = Array.from({ length: 8 }, (_, i) => ref('main', `2026-12-14T0${i}:00:00Z`))
    const yesterday = [ref('main', '2026-12-13T08:00:00Z'), ref('main', '2026-12-13T20:00:00Z')]
    const old = ref('main', '2026-12-01T08:00:00Z')
    const drop = retainBackupRefs([...today, ...yesterday, old], now).map((r) => r.ref)
    // Hoy: las 3 más viejas sobran (quedan 5); ayer, solo la última; la de hace 13 días, fuera.
    expect(drop).toHaveLength(3 + 1 + 1)
    expect(drop).toContain(yesterday[0]!.ref)
    expect(drop).not.toContain(yesterday[1]!.ref)
    expect(drop).toContain(old.ref)
  })

  it('las de una rama que ya no existe se borran pasados 30 días', () => {
    const gone = ref('vieja', '2026-11-01T08:00:00Z')
    const recent = ref('reciente', '2026-12-10T08:00:00Z')
    const drop = retainBackupRefs([gone, recent], now, new Set(['main'])).map((r) => r.ref)
    expect(drop).toEqual([gone.ref])
  })
})

describe('remotos de GitHub', () => {
  it('https, ssh y forma scp → dueño/repo', () => {
    expect(parseGithubRemote('https://github.com/prueba/demo.git')).toBe('prueba/demo')
    expect(parseGithubRemote('https://usuario@github.com/prueba/demo')).toBe('prueba/demo')
    expect(parseGithubRemote('git@github.com:prueba/demo.git')).toBe('prueba/demo')
    expect(parseGithubRemote('ssh://git@github.com/prueba/demo.git')).toBe('prueba/demo')
  })

  it('otros hosts o formas → null', () => {
    for (const url of [
      'https://gitlab.com/a/b.git',
      'https://github.com.evil.com/a/b.git',
      'http://github.com/a/b.git',
      'git@bitbucket.org:a/b.git',
      'C:/repos/demo.git',
      'https://github.com/solo-dueño',
      'https://github.com/a/b/c'
    ]) {
      expect(parseGithubRemote(url)).toBeNull()
    }
  })
})

describe('secretos', () => {
  it('por el nombre', () => {
    for (const path of [
      '.env',
      '.env.local',
      'app/.env.production',
      '.envrc',
      'certs/server.pem',
      'tls.key',
      'id_rsa',
      'id_ed25519.pub',
      'gcp-service-account.json',
      'credentials.json',
      'config/application_default_credentials.json',
      '.aws/credentials',
      '.npmrc',
      'settings.local.json',
      '.claude/settings.local.json',
      'secrets.yaml',
      'infra/prod.tfvars',
      'terraform.tfstate.backup',
      'claves.kdbx'
    ]) {
      expect(isSecretFileName(path), path).toBe(true)
    }
  })

  it('las de ejemplo y lo normal, no', () => {
    for (const path of ['.env.example', '.env.sample', '.env.template', 'src/env.ts', 'README.md', 'package.json', 'keys.ts', 'monkey.json']) {
      expect(isSecretFileName(path), path).toBe(false)
    }
  })

  it('por el contenido', () => {
    expect(findSecret(`${FAKE.privateKey}\nabc`)).toBe('clave privada')
    expect(findSecret(`aws = ${FAKE.aws}`)).toBe('AWS')
    expect(findSecret(`token: ${FAKE.github}`)).toBe('GitHub')
    expect(findSecret(`API_KEY=${FAKE.anthropic}`)).toBe('Anthropic')
    expect(findSecret(`DATABASE_URL=${FAKE.url}`)).toBe('URL con contraseña')
  })

  it('sin falsos positivos con plantillas ni texto normal', () => {
    expect(findSecret('DATABASE_URL=postgres://user:${PASSWORD}@localhost/app')).toBeNull()
    expect(findSecret('const ghp = "ghp_corto"')).toBeNull()
    expect(findSecret('# Instalar\n\nnpm install && npm run dev\nhttps://github.com/prueba/demo')).toBeNull()
  })
})

describe('texto del estado', () => {
  const base: BackupRepoStatus = { projectPath: 'C:/r', enabled: true, state: 'ok', remote: null, targets: [], canCreateRepo: false }
  it('apagada, al día, con avisos y con error', () => {
    const now = Date.parse('2026-12-14T12:00:00Z')
    expect(backupStatusText({ ...base, enabled: false, state: 'off' }, now)).toBe('Copia desactivada')
    expect(backupStatusText({ ...base, lastCopyAt: '2026-12-14T11:58:00Z' }, now)).toBe('Copiado hace 2 min')
    expect(backupStatusText({ ...base, state: 'warning', lastCopyAt: '2026-12-14T09:00:00Z' }, now)).toBe('Copiado hace 3 h · con avisos')
    expect(backupStatusText({ ...base, state: 'error', problem: 'public' }, now)).toBe('Repo público: sin copia')
  })
})
