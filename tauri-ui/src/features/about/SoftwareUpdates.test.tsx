import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SoftwareUpdates } from './SoftwareUpdates'
import {
  checkSoftwareUpdate,
  installSoftwareUpdate,
  openSoftwareReleases,
} from '@/services/desktop'

vi.mock('@/services/desktop', () => ({
  checkSoftwareUpdate: vi.fn(),
  installSoftwareUpdate: vi.fn(),
  openSoftwareReleases: vi.fn(),
}))

beforeEach(() => vi.resetAllMocks())
afterEach(cleanup)

async function offer(portable: boolean) {
  vi.mocked(checkSoftwareUpdate).mockResolvedValue({ version: '1.1.0' })
  render(<SoftwareUpdates locale="en" portable={portable} />)
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
  await screen.findByText(
    portable ? 'Version 1.1.0 is available.' : 'Version 1.1.0 is downloaded and ready to install.',
  )
}

describe('OneSync software updates', () => {
  it('installs only after confirming the displayed Setup version', async () => {
    await offer(false)
    expect(installSoftwareUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Install update' }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(installSoftwareUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Install and restart' }))
    expect(installSoftwareUpdate).toHaveBeenCalledWith('1.1.0', expect.any(Function))
  })

  it('shows measured download progress and separates verification from installer handoff', async () => {
    let finish!: () => void
    vi.mocked(installSoftwareUpdate).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    let downloaded!: () => void
    vi.mocked(checkSoftwareUpdate).mockImplementation(
      () =>
        new Promise((resolve) => {
          downloaded = () => resolve({ version: '1.1.0' })
        }),
    )
    render(<SoftwareUpdates locale="en" portable={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(screen.queryByRole('progressbar')).toBeNull()
    const report = vi.mocked(checkSoftwareUpdate).mock.calls[0]![0]
    expect(report).toBeTypeOf('function')
    act(() => report?.({ phase: 'downloading', percent: 42 }))
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
    expect(screen.getByText('42%')).toBeTruthy()
    act(() => report?.({ phase: 'verifying' }))
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Verifying update signature')
    expect(installSoftwareUpdate).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Install update' })).toBeNull()
    await act(async () => downloaded())
    fireEvent.click(screen.getByRole('button', { name: 'Install update' }))
    fireEvent.click(screen.getByRole('button', { name: 'Install and restart' }))
    const reportInstall = vi.mocked(installSoftwareUpdate).mock.calls[0]![1]
    act(() => reportInstall({ phase: 'installing' }))
    expect(screen.getByRole('status').textContent).toContain('Opening the Windows installer')
    await act(async () => finish())
    expect(screen.getByRole('status').textContent).toContain('The installer has started.')
  })

  it('keeps the Setup offer after sync blocks installation so the user can retry', async () => {
    vi.mocked(installSoftwareUpdate).mockRejectedValueOnce('update_sync_running')
    await offer(false)
    fireEvent.click(screen.getByRole('button', { name: 'Install update' }))
    fireEvent.click(screen.getByRole('button', { name: 'Install and restart' }))
    await screen.findByText('Wait for the current sync to finish, then try installing again.')
    expect(screen.getByRole('button', { name: 'Install update' })).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })
  it('does not install when the user cancels', async () => {
    await offer(false)
    fireEvent.click(screen.getByRole('button', { name: 'Install update' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(installSoftwareUpdate).not.toHaveBeenCalled()
  })

  it('only opens the official Releases page for a Portable update', async () => {
    await offer(true)
    expect(screen.queryByRole('button', { name: 'Install update' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open Releases' }))
    expect(openSoftwareReleases).toHaveBeenCalledOnce()
    expect(installSoftwareUpdate).not.toHaveBeenCalled()
  })

  it('uses the preset spinner during a check without announcing a second status', async () => {
    let finish!: () => void
    vi.mocked(checkSoftwareUpdate).mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          finish = () => resolve(null)
        }),
    )
    const { container } = render(<SoftwareUpdates locale="vi" portable={false} />)
    const button = screen.getByRole('button', { name: 'Kiểm tra cập nhật' })
    fireEvent.click(button)
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(container.querySelector('[data-slot="spinner"]')?.getAttribute('aria-hidden')).toBe(
      'true',
    )
    expect(screen.getByRole('status').textContent).toContain('Đang kiểm tra cập nhật')
    await act(async () => finish())
    expect(container.querySelector('[data-slot="spinner"]')).toBeNull()
    expect((button as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByRole('status').textContent).toContain('Bạn đang dùng phiên bản mới nhất.')
  })
  it('distinguishes a failed check from already being up to date', async () => {
    vi.mocked(checkSoftwareUpdate).mockRejectedValueOnce('update_check_failed')
    vi.mocked(checkSoftwareUpdate).mockResolvedValueOnce(null)
    render(<SoftwareUpdates locale="en" portable={false} />)
    const check = screen.getByRole('button', { name: 'Check for updates' })
    fireEvent.click(check)
    await screen.findByText('Could not check for updates. Try again.')
    fireEvent.click(check)
    await screen.findByText('You have the latest version.')
  })
})
