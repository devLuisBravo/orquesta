import { defineConfig } from '@playwright/test'

// Tests e2e de Orquesta: lanzan la app compilada (`out/`) con Electron y un `claude` falso.
export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  timeout: 60_000,
  // El primer arranque en frío (sobre todo en la CI) puede tardar más de los 5 s por defecto en pintar la interfaz.
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: 'list'
})
