import { useCallback, useEffect, useRef, useState } from 'react'
import type { t } from '@/i18n'
import { checkSoftwareUpdate, type SoftwareUpdateProgress } from '@/services/desktop'

const CHECK_STARTUP_DELAY = 5_000
const CHECK_INTERVAL = 6 * 60 * 60_000
const RETRY_INTERVAL = 15 * 60_000

export function useSoftwareUpdateCheck(automatic: boolean) {
  const [version, setVersion] = useState<string>()
  const [message, setMessage] = useState<Parameters<typeof t>[1]>()
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<SoftwareUpdateProgress>()
  const pending = useRef<Promise<boolean> | null>(null)

  const check = useCallback((background = false): Promise<boolean> => {
    if (pending.current) return pending.current
    setBusy(true)
    setMessage('updates.checking')
    const request = checkSoftwareUpdate(setProgress)
      .then((result) => {
        if (result && result !== 'unavailable') {
          setVersion(result.version)
          setMessage('updates.available')
        } else {
          setVersion(undefined)
          setMessage(
            result === 'unavailable'
              ? background
                ? undefined
                : 'updates.no_release'
              : 'updates.current',
          )
        }
        return true
      })
      .catch(() => {
        setMessage(background ? undefined : 'updates.check_error')
        return false
      })
      .finally(() => {
        pending.current = null
        setProgress(undefined)
        setBusy(false)
      })
    pending.current = request
    return request
  }, [])

  useEffect(() => {
    if (!automatic) return
    let timer: number
    let disposed = false
    async function run() {
      const succeeded = await check(true)
      if (!disposed) timer = window.setTimeout(run, succeeded ? CHECK_INTERVAL : RETRY_INTERVAL)
    }
    timer = window.setTimeout(run, CHECK_STARTUP_DELAY)
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [automatic, check])

  return { version, message, busy, progress, check }
}

export type SoftwareUpdateCheck = ReturnType<typeof useSoftwareUpdateCheck>
