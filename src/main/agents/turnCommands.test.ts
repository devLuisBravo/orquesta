import { describe, expect, it } from 'vitest'
import {
  classifyCommand,
  commandLine,
  deletedPaths,
  gitEffect,
  maskSecrets,
  outputTail,
  parseExitCode,
  parseTestSummary,
  sanitize
} from './turnCommands'

describe('classifyCommand', () => {
  it.each([
    ['npm test', 'test'],
    ['npm run test:unit -- --watch=false', 'test'],
    ['pnpm test', 'test'],
    ['yarn test src/a.test.ts', 'test'],
    ['bun test', 'test'],
    ['npx vitest run src/x', 'test'],
    ['npx jest', 'test'],
    ['npx playwright test e2e/app.spec.ts', 'test'],
    ['npm run test:e2e', 'test'],
    ['pytest -q', 'test'],
    ['python -m pytest tests/', 'test'],
    ['go test ./...', 'test'],
    ['cargo test', 'test'],
    ['dotnet test', 'test'],
    ['mvn -q test', 'test'],
    ['./gradlew test', 'test'],
    ['cd app && npm test', 'test'],
    ['CI=1 npm test', 'test'],
    ['$env:CI = "1"; npm test', 'test'],
    ['npx tsc --noEmit', 'typecheck'],
    ['npm run typecheck', 'typecheck'],
    ['npx eslint .', 'lint'],
    ['npm run lint', 'lint'],
    ['ruff check .', 'lint'],
    ['npm i', 'install'],
    ['npm install zod', 'install'],
    ['pnpm add -D vitest', 'install'],
    ['pip install requests', 'install'],
    ['npm run build', 'build'],
    ['cargo build --release', 'build'],
    ['git status', 'git'],
    ['git commit -m "x"', 'git'],
    ['gh pr create --fill', 'git'],
    ['ls -la', 'other'],
    ['echo test', 'other'],
    ['node scripts/test-data.mjs', 'other'],
    ['', 'other']
  ])('%s → %s', (command, kind) => {
    expect(classifyCommand(command)).toBe(kind)
  })

  it('solo mira la primera línea', () => {
    expect(classifyCommand('ls\nnpm test')).toBe('other')
  })
})

describe('saneado', () => {
  it('quita ANSI y control', () => {
    expect(sanitize('\u001b[31mrojo\u001b[0m\u0007 ok')).toBe('rojo ok')
  })

  it('tapa lo que parece un secreto', () => {
    const fake = 'sk-' + 'a'.repeat(24)
    expect(maskSecrets(`curl -H "Authorization: Bearer abcdefghijkl" x ${fake}`)).not.toMatch(/abcdefghijkl|aaaaaaaa/)
    expect(maskSecrets('ghp_' + 'B'.repeat(30))).toBe('•••')
    expect(maskSecrets('github_pat_' + 'C'.repeat(30))).toBe('•••')
    expect(maskSecrets('AKIA' + 'D'.repeat(16))).toBe('•••')
    expect(maskSecrets('xai-' + 'e'.repeat(20))).toBe('•••')
    expect(maskSecrets('password=hunter22 other')).toBe('password=••• other')
    expect(maskSecrets('API_KEY: zzzzzzzz')).toBe('API_KEY: •••')
    expect(maskSecrets('git clone https://user:pass1234@example.com/r.git')).toBe('git clone https://•••@example.com/r.git')
    expect(maskSecrets('npm test')).toBe('npm test')
  })

  it('commandLine: primera línea, saneada y recortada', () => {
    expect(commandLine('\n  npm test  \nmás')).toBe('npm test')
    expect(commandLine('x'.repeat(300)).length).toBe(120)
  })

  it('outputTail: últimas líneas con tope', () => {
    const out = Array.from({ length: 50 }, (_, i) => `línea ${i}`).join('\n')
    const tail = outputTail(out) as string
    expect(tail.split('\n')).toHaveLength(20)
    expect(tail.endsWith('línea 49')).toBe(true)
    expect(outputTail('x'.repeat(5000), 20, 1500)?.length).toBe(1500)
    expect(outputTail('   \n')).toBeNull()
    expect(outputTail(null)).toBeNull()
  })
})

describe('parseExitCode', () => {
  it('lee «Exit code N» de la primera línea', () => {
    expect(parseExitCode('Exit code 1\nnpm ERR! algo')).toBe(1)
    expect(parseExitCode('Exit code 127')).toBe(127)
    expect(parseExitCode('Error: algo\nExit code 2')).toBeNull()
    expect(parseExitCode(null)).toBeNull()
  })
})

describe('parseTestSummary', () => {
  it('vitest', () => {
    const out = ' Test Files  1 failed | 40 passed (41)\n      Tests  2 failed | 155 passed | 1 skipped (158)\n   Start at  10:00:00\n'
    expect(parseTestSummary(out, 1)).toEqual({ runner: 'vitest', outcome: 'failed', passed: 155, failed: 2, skipped: 1 })
    expect(parseTestSummary('      Tests  157 passed (157)\n', 0)).toMatchObject({ outcome: 'passed', passed: 157, failed: 0 })
  })

  it('jest', () => {
    const out = 'Test Suites: 1 failed, 3 passed, 4 total\nTests:       1 failed, 2 skipped, 40 passed, 43 total\nTime: 3 s\n'
    expect(parseTestSummary(out, 1)).toEqual({ runner: 'jest', outcome: 'failed', passed: 40, failed: 1, skipped: 2 })
  })

  it('pytest', () => {
    expect(parseTestSummary('===== 3 failed, 10 passed, 1 skipped in 2.31s =====\n', 1)).toEqual({
      runner: 'pytest',
      outcome: 'failed',
      passed: 10,
      failed: 3,
      skipped: 1
    })
    expect(parseTestSummary('============ 12 passed in 0.50s ============\n', 0)).toMatchObject({ outcome: 'passed', passed: 12 })
  })

  it('cargo suma los crates', () => {
    const out =
      'test result: ok. 5 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out\n' +
      'test result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out\n'
    expect(parseTestSummary(out, 101)).toEqual({ runner: 'cargo', outcome: 'failed', passed: 8, failed: 1, skipped: 1 })
  })

  it('dotnet', () => {
    const out = 'Failed!  - Failed:     1, Passed:    41, Skipped:     0, Total:    42, Duration: 1 s\n'
    expect(parseTestSummary(out, 1)).toEqual({ runner: 'dotnet', outcome: 'failed', passed: 41, failed: 1, skipped: 0 })
  })

  it('playwright', () => {
    const out = '\n  2 failed\n    [chromium] › a.spec.ts:3:1 › algo\n  1 skipped\n  40 passed (12.3s)\n'
    expect(parseTestSummary(out, 1)).toEqual({ runner: 'playwright', outcome: 'failed', passed: 40, failed: 2, skipped: 1 })
  })

  it('go', () => {
    expect(parseTestSummary('ok  \tex.com/a\t0.01s\nok  \tex.com/b\t(cached)\n', 0)).toMatchObject({ runner: 'go', outcome: 'passed' })
    const out = '--- FAIL: TestX (0.00s)\nFAIL\nFAIL\tex.com/a\t0.02s\nok  \tex.com/b\t0.01s\n'
    expect(parseTestSummary(out, 1)).toMatchObject({ runner: 'go', outcome: 'failed', failed: 1 })
  })

  it('sin runner: el código de salida', () => {
    expect(parseTestSummary('todo bien', 0)).toEqual({ runner: null, outcome: 'passed', passed: null, failed: null, skipped: null })
    expect(parseTestSummary('mal', 2).outcome).toBe('failed')
    expect(parseTestSummary(null, null).outcome).toBe('unknown')
  })

  it('«todo pasa» con un código distinto de 0 cuenta como fallo', () => {
    expect(parseTestSummary('      Tests  10 passed (10)\n', 1).outcome).toBe('failed')
  })

  it('ANSI en la salida', () => {
    expect(parseTestSummary('\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m7 passed\u001b[39m\u001b[22m (7)\n', 0)).toMatchObject({
      runner: 'vitest',
      passed: 7
    })
  })
})

describe('git y borrados', () => {
  it('commit, push y PR', () => {
    expect(gitEffect('git add -A && git commit -m "x"', null)).toMatchObject({ commit: true, push: false })
    expect(gitEffect('git push -u origin feat', null)).toMatchObject({ push: true, commit: false })
    const pr = gitEffect('gh pr create --fill', 'Creating pull request\nhttps://github.com/acme/app/pull/42\n')
    expect(pr).toMatchObject({ prCreate: true, pr: { number: 42, url: 'https://github.com/acme/app/pull/42' } })
    expect(gitEffect('git status', null)).toMatchObject({ commit: false, push: false, prCreate: false, pr: null })
  })

  it('rutas borradas', () => {
    expect(deletedPaths('rm -rf dist/old.js src/a.ts')).toEqual(['dist/old.js', 'src/a.ts'])
    expect(deletedPaths('git rm "src/b c.ts"')).toEqual(['src/b c.ts'])
    expect(deletedPaths('Remove-Item -Recurse -Force tmp')).toEqual(['tmp'])
    expect(deletedPaths('del /q x.txt')).toEqual(['x.txt'])
    expect(deletedPaths('rm *.log')).toEqual([])
    expect(deletedPaths('npm test')).toEqual([])
  })
})
