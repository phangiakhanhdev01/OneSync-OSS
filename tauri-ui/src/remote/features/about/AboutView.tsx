import { Info as InfoRegular } from 'lucide-react'
import { useState } from 'react'
import { Badge, Button, Text } from '@/components/primitives'
import type { RemoteApplication } from '../../application-types'
import { EmptyState, RemoteDialog, SectionHeading } from '../../components/RemotePageParts'
import type { RemoteCopy } from '../../copy'

export function AboutView({
  application,
  copy,
  locale,
}: {
  application: RemoteApplication | null
  copy: RemoteCopy
  locale: string
}) {
  const [guideOpen, setGuideOpen] = useState(false)
  if (!application) return <EmptyState title={copy.genericError} description={copy.retry} />
  const info = application.application
  const releaseNotes = (info.releaseNotes ?? []).filter((release) => !release.draft).slice(0, 3)
  const formatDate = (date: string) => {
    const parsed = new Date(date)
    return Number.isNaN(parsed.getTime())
      ? copy.unknown
      : new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(parsed)
  }
  const installMode = info.portable ? copy.portableInstall : copy.standardInstall
  const storageMode = info.portable ? copy.storagePortable : copy.storageInstalled
  return (
    <div className="remote-page remote-about-page">
      <section className="remote-content-section">
        <SectionHeading
          actions={
            <Button
              appearance="secondary"
              icon={<InfoRegular />}
              onClick={() => setGuideOpen(true)}
            >
              {copy.syncGuide}
            </Button>
          }
        >
          {info.name}
        </SectionHeading>
        <dl className="remote-settings-list">
          <div>
            <dt>{copy.version}</dt>
            <dd>{info.version}</dd>
          </div>
          <div>
            <dt>{copy.installMode}</dt>
            <dd>{installMode}</dd>
          </div>
          <div>
            <dt>{copy.storageLocation}</dt>
            <dd>{storageMode}</dd>
          </div>
          <div>
            <dt>{copy.developer}</dt>
            <dd>{info.developer}</dd>
          </div>
        </dl>
      </section>
      <section className="remote-content-section release-notes-section">
        <SectionHeading>{copy.releaseNotes}</SectionHeading>
        {releaseNotes.length === 0 ? (
          <EmptyState title={copy.noReleaseNotes} />
        ) : (
          <div className="remote-release-list">
            {releaseNotes.map((release) => {
              const releaseTitle =
                release.title?.[locale.startsWith('vi') ? 'vi' : 'en'] || release.version
              const items = release.items?.[locale.startsWith('vi') ? 'vi' : 'en'] ?? []
              return (
                <article className="remote-release-note" key={release.version}>
                  <div className="remote-release-note__heading flex min-w-0 items-baseline justify-between gap-3">
                    <h3>{releaseTitle}</h3>
                    <Badge appearance="outline">{release.version}</Badge>
                  </div>
                  <Text className="remote-secondary-copy">
                    {copy.releaseDate} · {formatDate(release.date)}
                  </Text>
                  <ul>
                    {items.map((item, index) => (
                      <li key={`${release.version}-${index}`}>{item}</li>
                    ))}
                  </ul>
                </article>
              )
            })}
          </div>
        )}
      </section>
      <RemoteDialog
        open={guideOpen}
        onOpenChange={setGuideOpen}
        title={copy.syncGuideTitle}
        className="remote-guide-dialog"
        closeLabel={copy.close}
      >
        <div className="remote-guide-items grid grid-cols-2 gap-y-4 gap-x-6">
          <section>
            <h3>{copy.guideProfile}</h3>
            <p>{copy.guideProfileBody}</p>
          </section>
          <section>
            <h3>{copy.guideModes}</h3>
            <p>{copy.guideModesBody}</p>
          </section>
          <section>
            <h3>{copy.guideFiles}</h3>
            <p>{copy.guideFilesBody}</p>
          </section>
          <section>
            <h3>{copy.guideRecovery}</h3>
            <p>{copy.guideRecoveryBody}</p>
          </section>
        </div>
      </RemoteDialog>
    </div>
  )
}
