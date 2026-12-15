import babelParser from '@babel/eslint-parser'
import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import globals from 'globals'

const tsRules = {
  // Babel parses TypeScript syntax here; tsc remains the type checker.
  'no-debugger': 'error',
  'no-control-regex': 'warn',
  'no-dupe-else-if': 'error',
  'no-unsafe-finally': 'error',
  'use-isnan': 'error',
}

function typescript(files, { jsx = false, runtimeGlobals = globals.browser } = {}) {
  return {
    files,
    languageOptions: {
      parser: babelParser,
      globals: runtimeGlobals,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          babelrc: false,
          configFile: false,
          parserOpts: { plugins: jsx ? ['typescript', 'jsx'] : ['typescript'] },
        },
      },
    },
    rules: tsRules,
  }
}

export default defineConfig([
  globalIgnores(['dist/**', '.vitest/**', 'logs/**', 'src-tauri/**']),
  {
    files: ['**/*.{cjs,mjs,js}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    // These harnesses run in Node and pass browser callbacks to Playwright/WebDriver.
    files: [
      'scripts/benchmark-profile-list.cjs',
      'scripts/test-*-ui.cjs',
      'scripts/test-package-*.cjs',
      'scripts/theme-contrast.cjs',
      'wdio/specs/**/*.cjs',
    ],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['scripts/benchmark-profile-list.cjs', 'scripts/test-native-ui.cjs', 'wdio.conf.cjs'],
    rules: { 'no-empty': ['error', { allowEmptyCatch: true }] },
  },
  {
    files: ['scripts/test-native-ui.cjs'],
    rules: { 'no-useless-assignment': 'warn', 'no-unsafe-finally': 'warn' },
  },
  {
    files: ['wdio/specs/**/*.cjs'],
    rules: { 'preserve-caught-error': 'warn' },
  },
  {
    files: ['wdio/specs/**/*.cjs'],
    languageOptions: {
      globals: { ...globals.mocha, browser: 'readonly', $: 'readonly', $$: 'readonly' },
    },
  },
  {
    files: ['wdio.conf.cjs'],
    languageOptions: { globals: { browser: 'readonly' } },
  },
  typescript(['src/**/*.ts']),
  typescript(['src/**/*.tsx'], { jsx: true }),
  typescript(['*.config.ts', 'src/**/vite.config.ts', 'scripts/**/*.ts'], {
    runtimeGlobals: globals.node,
  }),
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    files: ['src/**/*.tsx'],
    plugins: { 'react-refresh': reactRefresh },
    rules: {
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
])
