import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

export default tseslint.config(
  { ignores: ['out/**', 'dist/**', 'release/**', 'coverage/**', 'node_modules/**', '.claude/**', 'docs/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }
      ],
      '@typescript-eslint/consistent-type-imports': 'error'
    }
  },
  {
    files: ['e2e/**/*.{ts,mjs}', 'src/main/**/*.ts', 'src/preload/**/*.ts', '*.config.{ts,mts,mjs}'],
    languageOptions: { globals: { ...globals.node } }
  },
  {
    // El anfitrión y sus servicios corren sin Electron (más adelante, en un proceso aparte con Node): solo la
    // cáscara del visor puede importar `electron` (ventana, IPC, notificaciones e insignia, menú Inicio) ni los
    // módulos que lo importan. `updates/` no lo necesita: recibe `openExternal`, `spawn`… por parámetros.
    files: ['src/main/**/*.ts'],
    ignores: [
      'src/main/index.ts',
      'src/main/ipc.ts',
      'src/main/notify.ts',
      'src/main/startMenu.ts',
      'src/main/startMenu.test.ts',
      'src/main/client/**'
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: 'electron', message: 'Solo el visor (index, ipc, notify, startMenu, client/) importa Electron.' }],
          patterns: [
            { group: ['electron/*'], message: 'Solo el visor importa Electron.' },
            {
              regex: '^(\\.\\./)+(index|ipc|notify|startMenu)$|^(\\.\\./)+client(/|$)',
              message: 'Ese módulo es del visor e importa Electron: el anfitrión no puede depender de él.'
            }
          ]
        }
      ]
    }
  },
  {
    // Scripts de empaquetado en CommonJS (los ejecuta electron-builder o electron, no el bundle).
    files: ['build/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { '@typescript-eslint/no-require-imports': 'off' }
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules }
  }
)
