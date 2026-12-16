import { useRef, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Spinner } from '@/components/ui/spinner'
import { t } from '@/i18n'
import {
  installSoftwareUpdate,
  openSoftwareReleases,
  type SoftwareUpdateProgress,
} from '@/services/desktop'
import { useSoftwareUpdateCheck, type SoftwareUpdateCheck } from './useSoftwareUpdateCheck'

export function SoftwareUpdates({
  locale,
  portable,
  updateCheck,
}: {
  locale: 'en' | 'vi'
  portable: boolean
  updateCheck?: SoftwareUpdateCheck
}) {
  const manualCheck = useSoftwareUpdateCheck(false)
  const checkState = updateCheck ?? manualCheck
  const [handledVersion, setHandledVersion] = useState<string>()
  const version = handledVersion === checkState.version ? undefined : checkState.version
  const [message, setMessage] = useState<Parameters<typeof t>[1]>()
  const [installBusy, setInstallBusy] = useState(false)
  const [installProgress, setInstallProgress] = useState<SoftwareUpdateProgress>()
  const pending = useRef(false)
  const busy = installBusy || checkState.busy
  const progress = installProgress ?? checkState.progress

  async function perform(operation: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setInstallBusy(true)
    try {
      await operation()
    } finally {
      pending.current = false
      setInstallBusy(false)
    }
  }

  function check() {
    setHandledVersion(undefined)
    setMessage(undefined)
    void checkState.check()
  }

  function install() {
    if (!version || portable || busy) return
    void perform(async () => {
      setMessage('updates.verifying')
      try {
        await installSoftwareUpdate(version, setInstallProgress)
        setHandledVersion(version)
        setMessage('updates.launched')
      } catch (error) {
        if (error === 'update_sync_running') {
          setMessage('updates.active')
        } else {
          if (error === 'update_offer_expired') setHandledVersion(version)
          setMessage('updates.install_error')
        }
      } finally {
        setInstallProgress(undefined)
      }
    })
  }

  function openReleases() {
    void perform(async () => {
      try {
        await openSoftwareReleases()
        setMessage('updates.available')
      } catch {
        setMessage('updates.release_error')
      }
    })
  }

  const status =
    progress?.phase === 'verifying'
      ? 'updates.verifying'
      : progress?.phase === 'installing'
        ? 'updates.installing'
        : progress?.phase === 'downloading'
          ? 'updates.downloading'
          : checkState.busy
            ? checkState.message
            : (message ?? (!portable && version ? 'updates.ready' : checkState.message))
  const percent = progress?.phase === 'downloading' ? progress.percent : undefined

  return (
    <section className="about-release-notes" aria-labelledby="software-updates-title">
      <h3 id="software-updates-title">{t(locale, 'updates.title')}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={busy} onClick={check}>
          {t(locale, 'updates.check')}
        </Button>
        {version && portable && (
          <Button disabled={busy} onClick={openReleases}>
            {t(locale, 'updates.releases')}
          </Button>
        )}
        {version && !portable && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button disabled={busy}>{t(locale, 'updates.install')}</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t(locale, 'updates.confirm_title', { version })}
                </AlertDialogTitle>
                <AlertDialogDescription>{t(locale, 'updates.confirm_body')}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t(locale, 'updates.cancel')}</AlertDialogCancel>
                <AlertDialogAction disabled={busy} onClick={install}>
                  {t(locale, 'updates.confirm')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      <div className="grid min-w-0 gap-2">
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          {busy && percent === undefined && (
            <Spinner aria-hidden="true" className="shrink-0 motion-reduce:animate-none" />
          )}
          {status && <span>{t(locale, status, { version: version ?? '' })}</span>}
        </p>
        {percent !== undefined && (
          <div className="flex min-w-0 items-center gap-2">
            <Progress
              aria-label={t(locale, 'updates.download_progress')}
              className="min-w-0 flex-1"
              value={percent}
            />
            <span aria-hidden="true" className="shrink-0 text-sm tabular-nums">
              {new Intl.NumberFormat(locale, { style: 'percent' }).format(percent / 100)}
            </span>
          </div>
        )}
      </div>
    </section>
  )
}
