import { renderHook, act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkSoftwareUpdate, installSoftwareUpdate } from '@/services/desktop'
import { useSoftwareUpdateCheck } from './useSoftwareUpdateCheck'

vi.mock('@/services/desktop', () => ({
  checkSoftwareUpdate: vi.fn(),
  installSoftwareUpdate: vi.fn(),
}))

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('background Setup updates', () => {
  it('prepares a signed offer after startup and never installs it automatically', async () => {
    vi.mocked(checkSoftwareUpdate).mockResolvedValue({ version: '1.0.8' })
    const { result } = renderHook(() => useSoftwareUpdateCheck(true))
    expect(checkSoftwareUpdate).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(result.current.version).toBe('1.0.8')
    expect(installSoftwareUpdate).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60 * 60_000)
    })
    expect(checkSoftwareUpdate).toHaveBeenCalledTimes(2)
    expect(installSoftwareUpdate).not.toHaveBeenCalled()
  })

  it('does not check Portable or development builds until requested', async () => {
    vi.mocked(checkSoftwareUpdate).mockResolvedValue(null)
    const { result } = renderHook(() => useSoftwareUpdateCheck(false))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8 * 60 * 60_000)
    })
    expect(checkSoftwareUpdate).not.toHaveBeenCalled()
    await act(async () => {
      await result.current.check()
    })
    expect(checkSoftwareUpdate).toHaveBeenCalledTimes(1)
  })

  it('retries a failed background check and coalesces a manual check while downloading', async () => {
    vi.mocked(checkSoftwareUpdate).mockRejectedValueOnce(new Error('offline'))
    let complete!: () => void
    vi.mocked(checkSoftwareUpdate).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = () => resolve({ version: '1.0.8' })
        }),
    )
    const { result } = renderHook(() => useSoftwareUpdateCheck(true))
    await act(async () => vi.advanceTimersByTimeAsync(5_000))
    expect(result.current.message).toBeUndefined()
    await act(async () => vi.advanceTimersByTimeAsync(15 * 60_000))
    expect(result.current.busy).toBe(true)
    await act(async () => {
      void result.current.check()
      complete()
    })
    expect(checkSoftwareUpdate).toHaveBeenCalledTimes(2)
    expect(result.current.version).toBe('1.0.8')
  })
})
