import { StrictMode, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const entryMocks = vi.hoisted(() => ({ createRoot: vi.fn(), setNonce: vi.fn(), render: vi.fn() }))
vi.mock('react-dom/client', () => ({ createRoot: entryMocks.createRoot }))
vi.mock('get-nonce', () => ({ setNonce: entryMocks.setNonce }))
vi.mock('./RemoteApp', () => ({ default: () => null }))

beforeEach(() => {
  vi.resetModules()
  document.head.innerHTML = ''
  document.body.innerHTML = '<div id="app"></div>'
  entryMocks.setNonce.mockReset()
  entryMocks.render.mockReset()
  entryMocks.createRoot.mockReset().mockReturnValue({ render: entryMocks.render })
})
afterEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

describe('remote renderer entrypoint', () => {
  it('sets the Radix style nonce and mounts the app in StrictMode', async () => {
    document.head.innerHTML = '<meta name="onesync-csp-nonce" content="nonce-123">'
    const root = document.getElementById('app')
    await import('./main')
    expect(entryMocks.setNonce).toHaveBeenCalledWith('nonce-123')
    expect(entryMocks.createRoot).toHaveBeenCalledWith(root)
    const tree = entryMocks.render.mock.calls[0]?.[0] as ReactElement<{
      children: ReactElement<{ cspNonce: string }>
    }>
    expect(tree.type).toBe(StrictMode)
    expect(tree.props.children.props.cspNonce).toBe('nonce-123')
  })

  it('does not set a style nonce when none was issued', async () => {
    await import('./main')
    expect(entryMocks.setNonce).not.toHaveBeenCalled()
    expect(entryMocks.createRoot).toHaveBeenCalledWith(document.getElementById('app'))
    expect(entryMocks.render).toHaveBeenCalledOnce()
  })

  it('fails clearly when the remote app mount node is missing', async () => {
    document.body.innerHTML = ''
    await expect(import('./main')).rejects.toThrow('Remote app root is missing.')
    expect(entryMocks.setNonce).not.toHaveBeenCalled()
    expect(entryMocks.createRoot).not.toHaveBeenCalled()
  })
})
