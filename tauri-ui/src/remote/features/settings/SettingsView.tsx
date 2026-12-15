import { Dropdown, Option, Text } from '@/components/primitives'
import type { RemoteApplication, RemoteLocale, RemoteTheme } from '../../application-types'
import { HelpPopover } from '../../components/RemoteHelpPopover'
import { EmptyState, SectionHeading } from '../../components/RemotePageParts'
import type { RemoteCopy } from '../../copy'

export function SettingsView({
  application,
  copy,
  locale,
  onLanguageChange,
  onThemeChange,
  theme,
}: {
  application: RemoteApplication | null
  copy: RemoteCopy
  locale: RemoteLocale
  onLanguageChange: (locale: RemoteLocale) => void
  onThemeChange: (theme: string) => void
  theme: RemoteTheme
}) {
  if (!application) return <EmptyState title={copy.genericError} description={copy.retry} />
  const preferences = application.hostPreferences
  const themeLabel =
    preferences.theme === 'dark'
      ? copy.themeDarkOption
      : preferences.theme === 'light'
        ? copy.themeLightOption
        : copy.themeSystem
  const languageLabel =
    preferences.language === 'vi'
      ? copy.languageVietnamese
      : preferences.language === 'en'
        ? copy.languageEnglish
        : copy.unset
  const enabledLabel = (value: boolean) => (value ? copy.enabled : copy.disabled)
  const hostValues: Array<[string, string]> = [
    [copy.hostTheme, themeLabel],
    [copy.hostLanguage, languageLabel],
    [copy.hostFormat, preferences.formatLocale || copy.unset],
    [copy.hostNotifications, enabledLabel(preferences.notificationsEnabled)],
    [copy.launchAtLogin, enabledLabel(preferences.launchAtLogin)],
    [copy.startInTray, enabledLabel(preferences.startInTray)],
    [copy.hostRemoteAccess, enabledLabel(preferences.remoteAccessEnabled)],
  ]
  return (
    <div className="remote-page remote-settings-page">
      <section className="remote-content-section">
        <SectionHeading
          actions={<HelpPopover label={copy.help} description={copy.browserPreference} />}
        >
          {copy.appearance}
        </SectionHeading>
        <div className="remote-settings-row">
          <div>
            <h3>{copy.themePreference}</h3>
            <Text className="remote-secondary-copy">{copy.browserPreference}</Text>
          </div>
          <Dropdown
            className="remote-settings-control"
            aria-label={copy.themePreference}
            value={
              theme === 'system'
                ? copy.themeSystem
                : theme === 'light'
                  ? copy.themeLightOption
                  : copy.themeDarkOption
            }
            selectedOptions={[theme]}
            onOptionSelect={(_, option) => onThemeChange(String(option.optionValue ?? 'system'))}
          >
            <Option value="system">{copy.themeSystem}</Option>
            <Option value="light">{copy.themeLightOption}</Option>
            <Option value="dark">{copy.themeDarkOption}</Option>
          </Dropdown>
        </div>
        <div className="remote-settings-row">
          <div>
            <h3>{copy.browserLanguage}</h3>
            <Text className="remote-secondary-copy">{copy.browserLanguageHelp}</Text>
          </div>
          <Dropdown
            className="remote-settings-control"
            aria-label={copy.browserLanguage}
            value={locale === 'vi' ? copy.languageVietnamese : copy.languageEnglish}
            selectedOptions={[locale]}
            onOptionSelect={(_, option) =>
              onLanguageChange(option.optionValue === 'vi' ? 'vi' : 'en')
            }
          >
            <Option value="en">{copy.languageEnglish}</Option>
            <Option value="vi">{copy.languageVietnamese}</Option>
          </Dropdown>
        </div>
      </section>

      <section className="remote-content-section">
        <SectionHeading
          actions={<HelpPopover label={copy.help} description={copy.hostSettingsValue} />}
        >
          {copy.hostPreferences}
        </SectionHeading>
        <dl className="remote-settings-list">
          {hostValues.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="remote-content-section">
        <SectionHeading>{copy.remoteAccessHeading}</SectionHeading>
        <dl className="remote-settings-list">
          <div>
            <dt>{copy.connectionLabel}</dt>
            <dd>{copy.connectionValue}</dd>
          </div>
          <div>
            <dt>{copy.hostLabel}</dt>
            <dd>
              <code>{window.location.hostname}</code>
            </dd>
          </div>
          <div>
            <dt>{copy.accessModeLabel}</dt>
            <dd>{copy.accessModeValue}</dd>
          </div>
          <div>
            <dt>{copy.availableDataLabel}</dt>
            <dd>{copy.availableDataValue}</dd>
          </div>
        </dl>
      </section>
    </div>
  )
}
