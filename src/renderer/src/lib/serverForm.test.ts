import { describe, expect, it } from 'vitest'
import { formFromConfig, validateServerForm } from './serverForm'

const base = { name: 'web', command: 'npm run dev', cwd: '', port: '', env: [] }

describe('validateServerForm', () => {
  it('construye la entrada', () => {
    const result = validateServerForm(
      {
        ...base,
        cwd: '/apps/web',
        port: '3000',
        env: [
          { key: 'NODE_ENV', value: 'development' },
          { key: '', value: '' }
        ]
      },
      '/dev/repo'
    )
    expect(result).toEqual({
      ok: true,
      input: {
        projectPath: '/dev/repo',
        name: 'web',
        command: 'npm run dev',
        cwd: 'apps/web',
        port: 3000,
        env: { NODE_ENV: 'development' }
      }
    })
  })

  it('detecta errores', () => {
    const result = validateServerForm(
      {
        name: ' ',
        command: '',
        cwd: '../fuera',
        port: '70000',
        env: [
          { key: '1X', value: 'a' },
          { key: 'A', value: '1' },
          { key: 'A', value: '2' }
        ]
      },
      '/dev/repo'
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors).toHaveLength(6)
  })

  it('conserva el id al editar', () => {
    const values = formFromConfig({ id: 'abc', name: 'api', command: 'go run .', cwd: '', port: null, env: { A: '1' } })
    expect(values.port).toBe('')
    const result = validateServerForm(values, '/r')
    expect(result.ok && result.input.id).toBe('abc')
  })
})
