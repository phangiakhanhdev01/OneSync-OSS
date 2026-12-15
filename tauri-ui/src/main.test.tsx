import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const boot = vi.hoisted(() => ({
  createRoot: vi.fn(),
  render: vi.fn(),
  app: vi.fn(() => null),
  getSettings: vi.fn(),
  isDesktopRuntime: vi.fn(),
  loadWdioPlugin: vi.fn(),
}))

vi.mock('react-dom/client', () => ({ createRoot: boot.createRoot }))
vi.mock('./App', () => ({ default: boot.app }))
vi.mock('./services/desktop', () => ({
  getSettings: boot.getSettings,
  isDesktopRuntime: boot.isDesktopRuntime,
}))
vi.mock('@wdio/tauri-plugin', () => {
  boot.loadWdioPlugin()
  return {}
})

import type { ReactElement } from 'react'
import type { SettingsSnapshot } from './services/desktop'

function renderedAppProps() {
  const strictModeTree = boot.render.mock.calls[0]?.[0] as ReactElement<{
    children: ReactElement<{ initialSettings?: SettingsSnapshot }>
  }>
  expect(strictModeTree.type).toBe(StrictMode)
  return strictModeTree.props.children.props
}

describe('Tauri entrypoint', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('VITE_WDIO_TEST', 'false')
    document.body.innerHTML = '<div id="root"></div>'
    boot.createRoot.mockReset().mockReturnValue({ render: boot.render })
    boot.render.mockReset()
    boot.app.mockClear()
    boot.getSettings.mockReset()
    boot.isDesktopRuntime.mockReset().mockReturnValue(false)
    boot.loadWdioPlugin.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    document.body.innerHTML = ''
  })

  async function startEntrypoint() {
    await import('./main')
    await vi.waitFor(() => expect(boot.render).toHaveBeenCalledOnce())
  }

  it('starts the web preview without requesting desktop settings', async () => {
    await startEntrypoint()

    expect(boot.createRoot).toHaveBeenCalledWith(document.getElementById('root'))
    expect(boot.getSettings).not.toHaveBeenCalled()
    expect(renderedAppProps().initialSettings).toBeUndefined()
  })

  it('loads desktop settings before rendering the app', async () => {
    const settings: SettingsSnapshot = {
      theme: 'dark',
      language: 'vi',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: true,
      startInTray: false,
      notificationsEnabled: true,
      formatLocale: 'vi-VN',
    }
    boot.isDesktopRuntime.mockReturnValue(true)
    boot.getSettings.mockResolvedValue(settings)

    await startEntrypoint()

    expect(boot.getSettings).toHaveBeenCalledOnce()
    expect(renderedAppProps().initialSettings).toEqual(settings)
  })

  it('continues with default app state if the initial settings request fails', async () => {
    boot.isDesktopRuntime.mockReturnValue(true)
    boot.getSettings.mockRejectedValue(new Error('settings unavailable'))

    await startEntrypoint()

    expect(renderedAppProps().initialSettings).toBeUndefined()
  })

  it('loads the WDIO Tauri bridge only in a WDIO test build', async () => {
    vi.stubEnv('VITE_WDIO_TEST', 'true')

    await startEntrypoint()

    expect(boot.loadWdioPlugin).toHaveBeenCalledOnce()
  })
})
