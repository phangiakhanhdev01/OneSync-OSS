export type RemoteLocale = 'en' | 'vi'

export type RemoteTheme = 'system' | 'light' | 'dark'

export type RemoteApplication = {
  application: {
    name: string
    version: string
    portable: boolean
    developer: string
    releaseNotes: Array<{
      version: string
      date: string
      draft: boolean
      title?: Record<string, string>
      items?: Record<string, string[]>
    }>
  }
  hostPreferences: {
    theme: string
    language: string | null
    formatLocale: string | null
    launchAtLogin: boolean
    startInTray: boolean
    notificationsEnabled: boolean
    remoteAccessEnabled: boolean
  }
}
