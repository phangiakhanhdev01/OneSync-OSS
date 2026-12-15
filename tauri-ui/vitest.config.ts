import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    environment: 'jsdom',
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: process.env.CI ? { junit: '../dist/test-results/vitest/junit.xml' } : undefined,
    setupFiles: ['./scripts/setup-dom.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/**/vite.config.ts'],
      reportsDirectory: '../dist/coverage/tauri-ui',
      reporter: ['text', 'html', 'lcov', 'json-summary'],
    },
  },
})
