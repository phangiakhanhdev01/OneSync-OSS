import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DashboardStats, SyncStatsSnapshot } from '@/services/desktop'
import { useOverviewStats } from './useOverviewStats'

const services = vi.hoisted(() => ({
  getDashboardStats: vi.fn<() => Promise<DashboardStats>>(),
  onSyncStats: vi.fn<(listener: (event: SyncStatsSnapshot) => void) => Promise<() => void>>(),
}))
vi.mock('@/services/desktop', () => services)

function readCopyCount(total: number): DashboardStats {
  return { filesToday: total, totalFiles: total, daysStored: 1 }
}

afterEach(cleanup)

beforeEach(() => {
  services.getDashboardStats.mockReset()
  services.onSyncStats.mockReset().mockResolvedValue(() => {})
})

it('ignores an older concurrent read even when it returns last', async () => {
  let finishOld: (snapshot: DashboardStats) => void = () => {}
  services.getDashboardStats
    .mockImplementationOnce(() => new Promise((resolve) => (finishOld = resolve)))
    .mockResolvedValueOnce(readCopyCount(21))
  const { result } = renderHook(() => useOverviewStats(true, vi.fn()))

  let oldRead: Promise<{ ok: boolean }> | undefined
  await act(async () => {
    oldRead = result.current.readDashboardStats()
    await result.current.readDashboardStats()
  })
  expect(result.current.dashboardStats).toEqual(readCopyCount(21))
  await act(async () => {
    finishOld(readCopyCount(19))
    await oldRead
  })
  expect(result.current.dashboardStats).toEqual(readCopyCount(21))
})

it('discards a pending snapshot when the desktop listener is disabled', async () => {
  let finish!: (snapshot: DashboardStats) => void
  services.getDashboardStats.mockImplementationOnce(
    () => new Promise((resolve) => (finish = resolve)),
  )
  const reportDiagnostic = vi.fn()
  const { result, rerender } = renderHook(
    (enabled) => useOverviewStats(enabled, reportDiagnostic),
    { initialProps: true },
  )
  const pending = result.current.readDashboardStats()
  rerender(false)
  await act(async () => {
    finish(readCopyCount(13))
    await pending
  })
  expect(result.current.dashboardStats).toBeNull()
})

it('ignores late events older than a server snapshot but lets the daily count reset', async () => {
  services.getDashboardStats.mockResolvedValue(readCopyCount(21))
  const reportDiagnostic = vi.fn()
  const { result } = renderHook(() => useOverviewStats(true, reportDiagnostic))
  await act(async () => result.current.readDashboardStats())
  const emit = services.onSyncStats.mock.calls[0][0]
  act(() => emit({ date: '2026-12-13', filesSyncedToday: 20, totalFilesSynced: 20 }))
  expect(result.current.dashboardStats).toEqual(readCopyCount(21))
  act(() => emit({ date: '2026-12-14', filesSyncedToday: 1, totalFilesSynced: 22 }))
  expect(result.current.dashboardStats).toEqual({ filesToday: 1, totalFiles: 22, daysStored: 1 })
})

it.each([
  ['newer', 21, 1, 21],
  ['older', 19, 12, 20],
  ['same-total', 20, 12, 20],
] as const)(
  'merges a %s snapshot with a concurrent day-rollover event',
  async (_, total, daily, expected) => {
    let finish: (snapshot: DashboardStats) => void = () => {}
    services.getDashboardStats.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    )
    const { result } = renderHook(() => useOverviewStats(true, vi.fn()))

    let pending: Promise<{ ok: boolean }> | undefined
    act(() => {
      pending = result.current.readDashboardStats()
    })
    const emit = services.onSyncStats.mock.calls[0][0]
    act(() => emit({ date: '2026-12-14', filesSyncedToday: 0, totalFilesSynced: 20 }))
    await act(async () => {
      finish({ totalFiles: total, filesToday: daily, daysStored: 4 })
      await pending
    })
    const expectedStats = {
      totalFiles: expected,
      filesToday: total > 20 ? daily : 0,
      daysStored: 4,
    }
    expect(result.current.dashboardStats).toEqual(expectedStats)
    act(() => emit({ date: '2026-12-13', filesSyncedToday: 18, totalFilesSynced: expected - 1 }))
    expect(result.current.dashboardStats).toEqual(expectedStats)
  },
)

it('accepts a day rollover from an uncontended snapshot even without a copy event', async () => {
  const nextDay = { filesToday: 0, totalFiles: 20, daysStored: 2 }
  services.getDashboardStats.mockResolvedValueOnce(readCopyCount(20)).mockResolvedValueOnce(nextDay)
  const { result } = renderHook(() => useOverviewStats(true, vi.fn()))

  await act(async () => result.current.readDashboardStats())
  expect(result.current.dashboardStats).toEqual(readCopyCount(20))
  await act(async () => result.current.readDashboardStats())
  expect(result.current.dashboardStats).toEqual(nextDay)
})

it('refreshes today at local midnight and again after sleeping past midnight', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date(2026, 2, 22, 23, 59, 59))
    services.getDashboardStats.mockResolvedValue(readCopyCount(0))
    const { unmount } = renderHook(() => useOverviewStats(true, vi.fn()))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100)
    })
    expect(services.getDashboardStats).toHaveBeenCalledTimes(1)
    vi.setSystemTime(new Date(2026, 2, 25, 10))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(services.getDashboardStats).toHaveBeenCalledTimes(2)
    unmount()
    await vi.advanceTimersByTimeAsync(86400000)
    expect(services.getDashboardStats).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it('retries a failed day rollover on focus without overlapping rapid resume events', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date(2026, 2, 22, 23, 59, 59))
    let finish!: (snapshot: DashboardStats) => void
    services.getDashboardStats
      .mockRejectedValueOnce(new Error('temporarily unavailable'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
    const { result, unmount } = renderHook(() => useOverviewStats(true, vi.fn()))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100)
    })
    expect(services.getDashboardStats).toHaveBeenCalledTimes(1)
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(services.getDashboardStats).toHaveBeenCalledTimes(2)
    const today = { filesToday: 0, totalFiles: 5, daysStored: 2 }
    await act(async () => finish(today))
    expect(result.current.dashboardStats).toEqual(today)
    window.dispatchEvent(new Event('focus'))
    expect(services.getDashboardStats).toHaveBeenCalledTimes(2)
    unmount()
  } finally {
    vi.useRealTimers()
  }
})
