// @vitest-environment node
import { expect, it } from 'vitest'
import target from './native-ui-page-url.cjs'

const { isOneSyncPageUrl } = target

it.each(['tauri://localhost/', 'http://tauri.localhost/settings?view=basic'])(
  'recognizes a packaged OneSync page: %s',
  (url) => expect(isOneSyncPageUrl(url, false)).toBe(true),
)

it('recognizes only the configured development server in dev mode', () => {
  expect(isOneSyncPageUrl('http://localhost:5173/', true)).toBe(true)
  expect(isOneSyncPageUrl('http://localhost:5174/', true)).toBe(false)
  expect(isOneSyncPageUrl('http://tauri.localhost/', true)).toBe(false)
})

it.each(['about:blank', 'not a URL', 'https://example.org/', 'http://tauri.localhost:8080/'])(
  'rejects other page targets: %s',
  (url) => expect(isOneSyncPageUrl(url, false)).toBe(false),
)
