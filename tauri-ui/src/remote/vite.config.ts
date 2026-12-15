import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const projectRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
const remoteRoot = path.join(projectRoot, 'src/remote')

// Sonner's distribution normally inserts a style tag at module evaluation.
// LAN uses an external, same-origin stylesheet (see main.tsx) so its static
// CSP can stay nonce-only for dynamic styles. Fail closed on bundle changes.
function sonnerStaticStyles(): Plugin {
  return {
    name: 'onesync-lan-sonner-static-styles',
    enforce: 'pre',
    transform(source, id) {
      if (!/[/\\]node_modules[/\\]sonner[/\\]dist[/\\]index\.mjs$/.test(id)) return
      const injection = /^__insertCSS\("(?:[^"\\]|\\[\s\S])*"\);?\r?$/gm
      const matches = [...source.matchAll(injection)]
      if (matches.length !== 1) this.error('Expected one Sonner CSS injector; recheck LAN CSP.')
      return source.replace(injection, '')
    },
  }
}

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('../', import.meta.url)) } },
  root: remoteRoot,
  plugins: [sonnerStaticStyles(), react(), tailwindcss()],
  optimizeDeps: { exclude: ['sonner'] },
  publicDir: false,
  build: {
    outDir: path.join(projectRoot, 'src-tauri/remote-assets'),
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        entryFileNames: 'app.js',
        chunkFileNames: 'chunks/[name].js',
        assetFileNames: (assetInfo) =>
          assetInfo.name?.endsWith('.css') ? 'styles.css' : 'assets/[name][extname]',
        codeSplitting: {
          groups: [
            {
              name: 'react-runtime',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 20,
              minSize: 24 * 1024,
              entriesAware: true,
            },
            {
              name: 'calendar-runtime',
              test: /node_modules[\\/](?:react-day-picker|date-fns|@date-fns)[\\/]/,
              priority: 12,
              minSize: 24 * 1024,
              entriesAware: true,
            },
            {
              name: 'input-runtime',
              test: /node_modules[\\/](?:@maskito[\\/]|zod[\\/])/,
              priority: 10,
              minSize: 24 * 1024,
              entriesAware: true,
            },
          ],
        },
      },
    },
  },
})
