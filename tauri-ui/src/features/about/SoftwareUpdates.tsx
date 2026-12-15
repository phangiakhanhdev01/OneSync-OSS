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
  checkSoftwareUpdate,
  installSoftwareUpdate,
  openSoftwareReleases,
  type SoftwareUpdateProgress,
} from '@/services/desktop'

export function SoftwareUpdates({ locale, portable }: { locale: 'en' | 'vi'; portable: boolean }) {
  const [version, setVersion] = useState<string>()
  const [message, setMessage] = useState<Parameters<typeof t>[1]>()
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<SoftwareUpdateProgress>()
  const pending = useRef(false)

  async function perform(operation: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      await operation()
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function check() {
    void perform(async () => {
      setVersion(undefined)
      setMessage('updates.checking')
      try {
        const result = await checkSoftwareUpdate()
        if (result && result !== 'unavailable') {
          setVersion(result.version)
          setMessage('updates.available')
        } else {
          setMessage(result === 'unavailable' ? 'updates.no_release' : 'updates.current')
        }
      } catch {
        setMessage('updates.check_error')
      }
    })
  }

  function install() {
    if (!version || portable) return
    void perform(async () => {
      setMessage('updates.downloading')
      try {
        await installSoftwareUpdate(version, setProgress)
        setVersion(undefined)
        setMessage('updates.launched')
      } catch (error) {
        if (error === 'update_sync_running') {
          setMessage('updates.active')
        } else {
          setVersion(undefined)
          setMessage('updates.install_error')
        }
      } finally {
        setProgress(undefined)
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
        : message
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
                <AlertDialogAction onClick={install}>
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
