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

function expectShellMounted() {
  const strictModeTree = boot.render.mock.calls[0]?.[0] as ReactElement<{
    children: ReactElement
  }>
  expect(strictModeTree.type).toBe(StrictMode)
  expect(strictModeTree.props.children.type).toBe(boot.app)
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
    expectShellMounted()
  })

  it('mounts the desktop shell without waiting for preferences', async () => {
    boot.isDesktopRuntime.mockReturnValue(true)
    boot.getSettings.mockReturnValue(new Promise(() => {}))
    await startEntrypoint()
    expectShellMounted()
  })

  it('loads the WDIO Tauri bridge only in a WDIO test build', async () => {
    vi.stubEnv('VITE_WDIO_TEST', 'true')

    await startEntrypoint()

    expect(boot.loadWdioPlugin).toHaveBeenCalledOnce()
  })
})
