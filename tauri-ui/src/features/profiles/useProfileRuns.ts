import { useCallback, useState, type RefObject } from 'react'
import { runSyncProfile, stopSyncProfile, type SyncRunSummary } from '@/services/desktop'

export type ProfileRun = {
  running?: boolean
  stopping?: boolean
  paused?: boolean
  result?: {
    summary?: SyncRunSummary
    failed?: boolean
    issue?: ReturnType<typeof profilePathIssue>
  }
}

export function profilePathIssue(error: unknown) {
  const code = error instanceof Error ? error.message : error
  if (code === 'profile_volume_changed') return 'profile.volume_changed'
  return code === 'profile_path_unverified'
    ? 'profile.path_unverified'
    : code === 'profile_data_overlap'
      ? 'profile.data_overlap'
      : undefined
}

export function useProfileRuns(
  listenerReady: RefObject<Promise<void>>,
  onStopped: (profileId: string) => Promise<void>,
) {
  // A manual run can stay pending for the lifetime of its watcher. Its commands
  // and their outcomes must not replace another profile's pending work.
  const [runs, setRuns] = useState(() => new Map<string, ProfileRun>())
  const updateRun = useCallback((id: string, patch: ProfileRun) => {
    setRuns((current) => new Map(current).set(id, { ...current.get(id), ...patch }))
  }, [])

  const run = useCallback(
    async (id: string) => {
      updateRun(id, { running: true, result: undefined })
      try {
        await listenerReady.current
        const summary = await runSyncProfile(id)
        updateRun(id, { running: false, paused: summary.cancelled, result: { summary } })
      } catch (error) {
        updateRun(id, { running: false, result: { failed: true, issue: profilePathIssue(error) } })
      }
    },
    [listenerReady, updateRun],
  )

  const stop = useCallback(
    async (id: string) => {
      updateRun(id, { stopping: true, result: undefined })
      try {
        await listenerReady.current
        await stopSyncProfile(id)
        updateRun(id, { paused: true })
        await onStopped(id)
      } catch {
        updateRun(id, { result: { failed: true } })
      } finally {
        updateRun(id, { stopping: false })
      }
    },
    [listenerReady, onStopped, updateRun],
  )

  function forgetRun(id: string) {
    setRuns((current) => {
      const next = new Map(current)
      next.delete(id)
      return next
    })
  }

  function clearResults() {
    setRuns(
      (current) =>
        new Map(Array.from(current, ([id, state]) => [id, { ...state, result: undefined }])),
    )
  }

  return { runs, run, stop, updateRun, forgetRun, clearResults }
}
