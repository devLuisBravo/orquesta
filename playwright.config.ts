import { defineConfig } from '@playwright/test'

// Tests e2e de Orquesta: lanzan la app compilada (`out/`) con Electron y un `claude` falso.
export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  timeout: 60_000,
  retries: 0,
  reporter: 'list'
})
