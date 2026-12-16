import { CircleHelp as QuestionCircleRegular } from 'lucide-react'
import { useState } from 'react'
import oneSyncLogo from '@/assets/onesync.png'
import HelpPopover from '@/components/HelpPopover'
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
} from '@/components/primitives'
import { t } from '@/i18n'
import type { AppInfo } from '@/services/desktop'
import { SoftwareUpdates } from './SoftwareUpdates'
import type { SoftwareUpdateCheck } from './useSoftwareUpdateCheck'

export function AboutPage({
  appInfo,
  locale,
  formatLocale,
  updateCheck,
}: {
  appInfo: AppInfo | null
  locale: 'en' | 'vi'
  formatLocale: string | undefined
  updateCheck?: SoftwareUpdateCheck
}) {
  const [helpOpen, setHelpOpen] = useState(false)
  const appName = appInfo?.name ?? 'OneSync'
  const appVersion = appInfo?.version ?? '0.1.0'
  const installMode = appInfo?.portable ? t(locale, 'about.portable') : t(locale, 'about.installed')
  const storageLocation = appInfo?.portable
    ? t(locale, 'about.storage_portable')
    : t(locale, 'about.storage_installed')

  return (
    <section className="about-page" aria-labelledby="about-title">
      <div className="about-identity">
        <div className="about-brand flex items-center gap-4">
          <span className="brand-mark" aria-hidden="true">
            <img src={oneSyncLogo} alt="" />
          </span>
          <div className="about-brand__title">
            <h2 id="about-title">{appName}</h2>
            <HelpPopover
              label={t(locale, 'dialog.help_for', { label: appName })}
              description={t(locale, 'about.summary')}
            />
            <span>{t(locale, 'about.version', { version: appVersion })}</span>
          </div>
        </div>
        <Button
          appearance="secondary"
          className="about-help-toggle"
          icon={<QuestionCircleRegular />}
          aria-expanded={helpOpen}
          aria-controls="about-sync-guide"
          aria-haspopup="dialog"
          onClick={() => setHelpOpen(true)}
        >
          {t(locale, 'about.help_show')}
        </Button>
      </div>

      <dl className="about-details">
        <div>
          <dt>{t(locale, 'about.install_mode_label')}</dt>
          <dd>{installMode}</dd>
        </div>
        <div>
          <dt>{t(locale, 'about.storage_label')}</dt>
          <dd>{storageLocation}</dd>
        </div>
      </dl>

      <Dialog open={helpOpen} onOpenChange={(_, data) => setHelpOpen(data.open)}>
        <DialogSurface className="about-guide-dialog" id="about-sync-guide">
          <DialogBody className="onesync-dialog-body">
            <DialogTitle>{t(locale, 'about.help_title')}</DialogTitle>
            <DialogContent>
              <div className="about-sync-guide__items grid [grid-template-columns:repeat(auto-fit,_minmax(min(100%,_320px),_1fr))] gap-3 min-w-0">
                <section>
                  <h3>{t(locale, 'about.help_profile_heading')}</h3>
                  <p>{t(locale, 'about.help_profile_body')}</p>
                </section>
                <section>
                  <h3>{t(locale, 'about.help_modes_heading')}</h3>
                  <p>{t(locale, 'about.help_modes_body')}</p>
                </section>
                <section>
                  <h3>{t(locale, 'about.help_files_heading')}</h3>
                  <p>{t(locale, 'about.help_files_body')}</p>
                </section>
                <section>
                  <h3>{t(locale, 'about.help_recovery_heading')}</h3>
                  <p>{t(locale, 'about.help_recovery_body')}</p>
                </section>
              </div>
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" onClick={() => setHelpOpen(false)}>
                {t(locale, 'about.help_hide')}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {appInfo?.updateMode && (
        <SoftwareUpdates
          locale={locale}
          portable={appInfo.updateMode === 'portable'}
          updateCheck={updateCheck}
        />
      )}

      <section className="about-release-notes" aria-labelledby="about-release-notes-title">
        <h3 id="about-release-notes-title">{t(locale, 'about.release_notes')}</h3>
        {(appInfo?.releaseNotes ?? []).length === 0 ? (
          <p>{t(locale, 'about.release_notes_empty')}</p>
        ) : (
          <ol>
            {(appInfo?.releaseNotes ?? []).slice(0, 3).map((release) => (
              <li key={release.version}>
                <div className="about-release-heading">
                  <div className="about-release-meta">
                    <strong>{release.version}</strong>
                    <time dateTime={release.date}>
                      {formatReleaseDate(release.date, formatLocale)}
                    </time>
                    {release.draft && <span>{t(locale, 'about.draft')}</span>}
                  </div>
                  <h4>{release.title[locale]}</h4>
                </div>
                <ul>
                  {release.items[locale].map((item, index) => (
                    <li key={`${release.version}-${index}`}>{item}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  )
}

function formatReleaseDate(value: string, formatLocale?: string): string {
  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(formatLocale)
}
