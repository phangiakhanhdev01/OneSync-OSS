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
import { t } from '@/i18n'
import {
  checkSoftwareUpdate,
  installSoftwareUpdate,
  openSoftwareReleases,
} from '@/services/desktop'

export function SoftwareUpdates({ locale, portable }: { locale: 'en' | 'vi'; portable: boolean }) {
  const [version, setVersion] = useState<string>()
  const [message, setMessage] = useState<Parameters<typeof t>[1]>()
  const [busy, setBusy] = useState(false)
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
      setMessage('updates.working')
      try {
        await installSoftwareUpdate(version)
        setVersion(undefined)
        setMessage('updates.launched')
      } catch (error) {
        if (error === 'update_sync_running') {
          setMessage('updates.active')
        } else {
          setVersion(undefined)
          setMessage('updates.install_error')
        }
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
      <p role="status" className="text-sm text-muted-foreground">
        {message && t(locale, message, { version: version ?? '' })}
      </p>
    </section>
  )
}
