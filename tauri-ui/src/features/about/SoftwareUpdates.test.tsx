import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
  await screen.findByText('Version 1.1.0 is available.')
}

describe('OneSync software updates', () => {
  it('installs only after confirming the displayed Setup version', async () => {
    await offer(false)
    expect(installSoftwareUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Install update' }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(installSoftwareUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Download and install' }))
    expect(installSoftwareUpdate).toHaveBeenCalledWith('1.1.0')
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
