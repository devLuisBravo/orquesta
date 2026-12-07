import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shared = resolve(__dirname, 'src/shared')

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
    build: {
      rolldownOptions: {
        // Dos entradas: la ventana (`out/main/index.js`, el `main` de package.json) y el anfitrión sin ventana
        // (`out/main/host.js`, con `ELECTRON_RUN_AS_NODE=1`). Lo común va a `out/main/chunks/`; `__dirname` solo se
        // usa en las entradas, que se quedan en `out/main`.
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          host: resolve(__dirname, 'src/main/host/main.ts')
        }
      }
    }
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    // Preload con sandbox: no puede hacer require de node_modules, así que se empaqueta todo.
    build: { externalizeDeps: false }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': shared,
        '@renderer': resolve(__dirname, 'src/renderer/src')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
