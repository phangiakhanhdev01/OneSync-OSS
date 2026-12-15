// @vitest-environment node

import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const source = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

it('keeps the main window resizable and narrow enough for Windows Snap zones', () => {
  const [window] = JSON.parse(source('src-tauri/tauri.conf.json')).app.windows
  expect(window.resizable).toBe(true)
  expect(window.decorations).toBe(false)
  expect(window.minWidth).toBeLessThanOrEqual(330)
  expect(window.minHeight).toBeLessThanOrEqual(360)
})

it('binds only the dedicated maximize target and enables IPC only for the main local window', () => {
  const capabilities = JSON.parse(source('src-tauri/capabilities/default.json'))
  expect(capabilities.windows).toEqual(['main'])
  expect(capabilities.remote).toBeUndefined()
  expect(capabilities.permissions).toEqual(
    expect.arrayContaining([
      'snap-layout:allow-update-snap-bounds',
      'snap-layout:allow-detach-snap-bounds',
    ]),
  )
  expect(source('src-tauri/src/lib.rs')).toContain('.button_id("onesync-snap-maximize")')
})

it('centers the initial window in the native work area and fits small screens', () => {
  const [window] = JSON.parse(source('src-tauri/tauri.conf.json')).app.windows
  expect(window.visible).toBe(false)
  expect(window.center).toBe(true)
  expect(window.preventOverflow).toBe(true)
})
