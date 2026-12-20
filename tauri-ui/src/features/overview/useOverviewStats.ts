import { useCallback, useEffect, useRef, useState } from 'react'
import { getDashboardStats, onSyncStats, type DashboardStats } from '@/services/desktop'

type StatsView =
  { status: 'loading' | 'unavailable'; stats: null } | { status: 'ready'; stats: DashboardStats }

export function useOverviewStats(
  enabled: boolean,
  reportDiagnostic: (context: string, error: unknown) => void,
) {
  const [view, setView] = useState<StatsView>(() => ({
    status: enabled ? 'loading' : 'unavailable',
    stats: null,
  }))
  const latestRead = useRef<symbol | null>(null)
  const liveSequence = useRef(0)
  const latestKnownTotal = useRef<number | null>(null)

  const readDashboardStats = useCallback(async () => {
    const read = Symbol()
    latestRead.current = read
    const liveAtStart = liveSequence.current
    try {
      const snapshot = await getDashboardStats()
      if (read === latestRead.current) {
        const latestTotal = latestKnownTotal.current
        // When a live event overlaps the read, only a higher cumulative
        // count proves the snapshot is newer. Equal totals can straddle
        // midnight, and the snapshot has no date to break the tie.
        const keepLiveCounts =
          liveSequence.current !== liveAtStart &&
          latestTotal !== null &&
          snapshot.totalFiles <= latestTotal
        if (!keepLiveCounts) latestKnownTotal.current = snapshot.totalFiles
        setView((current) => ({
          status: 'ready',
          stats:
            keepLiveCounts && current.stats
              ? { ...current.stats, daysStored: snapshot.daysStored }
              : snapshot,
        }))
      }
      return { ok: true }
    } catch {
      if (read === latestRead.current)
        setView((current) =>
          current.status === 'ready' ? current : { status: 'unavailable', stats: null },
        )
      return { ok: false }
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    let lastReadDay = new Date().toDateString()
    let pendingDay: string | null = null
    let timer: ReturnType<typeof setTimeout>
    function checkDate() {
      const now = new Date()
      const today = now.toDateString()
      if (today !== lastReadDay && today !== pendingDay) {
        pendingDay = today
        void readDashboardStats().then(({ ok }) => {
          if (pendingDay !== today) return
          pendingDay = null
          if (ok) lastReadDay = today
        })
      }
      clearTimeout(timer)
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      timer = setTimeout(checkDate, tomorrow.getTime() - now.getTime())
    }
    const onVisible = () => {
      if (!document.hidden) checkDate()
    }
    checkDate()
    window.addEventListener('focus', checkDate)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      pendingDay = null
      latestRead.current = null
      clearTimeout(timer)
      window.removeEventListener('focus', checkDate)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, readDashboardStats])

  useEffect(() => {
    if (!enabled) return
    let active = true
    let unsubscribe: (() => void) | undefined
    void onSyncStats((stats) => {
      if (!active) return
      // Several profiles can publish simultaneously. The cumulative copy count
      // cannot fall after native copying starts, but the daily count can reset.
      if (latestKnownTotal.current !== null && stats.totalFilesSynced < latestKnownTotal.current)
        return
      latestKnownTotal.current = stats.totalFilesSynced
      liveSequence.current += 1
      setView((current) => ({
        status: 'ready',
        stats: {
          filesToday: stats.filesSyncedToday,
          totalFiles: stats.totalFilesSynced,
          daysStored: current.stats?.daysStored ?? 0,
        },
      }))
    })
      .then((dispose) => {
        if (active) unsubscribe = dispose
        else dispose?.()
      })
      .catch((error: unknown) => reportDiagnostic('listen_sync_stats', error))

    return () => {
      active = false
      unsubscribe?.()
    }
  }, [enabled, reportDiagnostic])

  return {
    dashboardStats: view.stats,
    dashboardStatsLoadState: view.status,
    readDashboardStats,
  }
}
