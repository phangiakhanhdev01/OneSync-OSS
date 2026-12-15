import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const projectRoot = process.cwd()

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  root: projectRoot,
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/target/**'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-runtime',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 20,
              minSize: 40 * 1024,
              entriesAware: true,
            },
            {
              name: 'other-vendor',
              test: /node_modules[\\/]/,
              priority: 0,
              minSize: 40 * 1024,
              entriesAware: true,
            },
          ],
        },
      },
    },
  },
})
