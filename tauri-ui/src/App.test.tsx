import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import type {
  DashboardStats,
  RemoteAccessSnapshot,
  SettingsSnapshot,
  SyncCopyEvent,
  SyncHistoryErrorEvent,
  SyncProgressEvent,
} from './services/desktop'
import { t } from './i18n'

const desktopApi = vi.hoisted(() => ({
  isDesktopRuntime: vi.fn(() => false),
  getAppInfo: vi.fn(),
  getRuntimeStatus: vi.fn(),
  getDashboardStats: vi.fn(),
  getSyncStatus: vi.fn(),
  onSyncProgress: vi.fn(),
  onSyncStats: vi.fn(
    (
      _callback: (stats: {
        totalFilesSynced: number
        filesSyncedToday: number
        date: string
      }) => void,
    ) => Promise.resolve(() => {}),
  ),
  onHistoryError: vi.fn((_callback: (event: { code: string }) => void) =>
    Promise.resolve(() => {}),
  ),
  logDiagnostic: vi.fn(() => Promise.resolve()),
  startAllSyncProfiles: vi.fn(),
  stopAllSyncProfiles: vi.fn(),
  getSettings: vi.fn(),
  getRemoteAccessStatus: vi.fn<() => Promise<RemoteAccessSnapshot>>(() =>
    Promise.resolve({
      enabled: false,
      url: null,
      pairingCode: null,
      pairingCodeExpiresAt: null,
      certificateAuthorityFingerprint: null,
      certificateAuthorityUrl: null,
      activeSessions: 0,
    }),
  ),
  getRemoteAccountStatus: vi.fn(() =>
    Promise.resolve({
      administratorExists: true,
      selfRegistrationEnabled: false,
      accountCount: 1,
    }),
  ),
  createInitialRemoteAdministrator: vi.fn(),
  resetRemoteAdministratorPassword: vi.fn(),
  setRemoteAccessEnabled: vi.fn(),
  refreshRemoteAccessPairing: vi.fn(),
  revokeRemoteAccessSessions: vi.fn(),
  getLegacySettingsPath: vi.fn<() => Promise<string | null>>(() => Promise.resolve(null)),
  openDataFolder: vi.fn(),
  openSyncedFile: vi.fn(),
  onCopyActivity: vi.fn(),
  previewHistoryDeletion: vi.fn(),
  deleteHistory: vi.fn(),
  updateLanguage: vi.fn(),
  updateTheme: vi.fn(),
  updateApplicationPreferences: vi.fn(),
  updateUserPreferences: vi.fn(),
  listProfiles: vi.fn(),
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
  deleteProfile: vi.fn(),
  queryHistory: vi.fn(),
  importLegacySettings: vi.fn(),
  runSyncProfile: vi.fn(),
  stopSyncProfile: vi.fn(),
}))

const dialogApi = vi.hoisted(() => ({
  open: vi.fn(),
}))

const notificationApi = vi.hoisted(() => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}))

const windowApi = vi.hoisted(() => {
  const currentWindow = {
    isMaximized: vi.fn().mockResolvedValue(false),
    onResized: vi.fn().mockResolvedValue(() => {}),
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
    minimize: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  }
  return {
    getCurrentWindow: vi.fn(() => currentWindow),
    currentWindow,
  }
})

vi.mock('./services/desktop', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./services/desktop')>()),
  ...desktopApi,
}))

vi.mock('@tauri-apps/api/window', () => windowApi)
vi.mock('@tauri-apps/plugin-dialog', () => dialogApi)
vi.mock('@tauri-apps/plugin-notification', () => notificationApi)

beforeEach(() => {
  // Supply the layout measurements Tabster needs to find dialog focus targets in jsdom.
  vi.spyOn(document.body, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1024, 768))
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.isConnected ? this.parentElement : null
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  notificationApi.isPermissionGranted.mockReset()
  notificationApi.requestPermission.mockReset()
  notificationApi.sendNotification.mockReset()
  window.localStorage.removeItem('onesync.ui.density')
  window.localStorage.removeItem('onesync.ui.sidebarCollapsed')
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true })
  document.documentElement.removeAttribute('data-density')
  desktopApi.onSyncProgress.mockReset()
  desktopApi.onSyncStats.mockReset().mockImplementation(() => Promise.resolve(() => {}))
  desktopApi.onHistoryError.mockReset().mockResolvedValue(() => {})
  desktopApi.onCopyActivity.mockReset()
  desktopApi.getLegacySettingsPath.mockReset().mockResolvedValue(null)
  dialogApi.open.mockReset()
  window.localStorage.removeItem('onesync.ui.historyDensity')
  window.localStorage.removeItem('onesync.ui.historyColumnWidths')
})

function configureHistoryDesktop(items: unknown[] = []) {
  desktopApi.isDesktopRuntime.mockReturnValue(true)
  desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
  desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
  desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
  desktopApi.getSyncStatus.mockResolvedValue([])
  desktopApi.getSettings.mockResolvedValue({
    theme: 'light',
    language: 'en',
    lastSyncRunId: null,
    imported: null,
    launchAtLogin: false,
    startInTray: false,
    notificationsEnabled: false,
    formatLocale: 'en-US',
  })
  desktopApi.getLegacySettingsPath.mockResolvedValue(null)
  desktopApi.listProfiles.mockResolvedValue([])
  desktopApi.onSyncProgress.mockResolvedValue(() => {})
  desktopApi.onSyncStats.mockResolvedValue(() => {})
  desktopApi.onHistoryError.mockResolvedValue(() => {})
  desktopApi.onCopyActivity.mockResolvedValue(() => {})
  desktopApi.queryHistory.mockResolvedValue({
    items,
    summary: {
      events: items.length,
      files: items.length,
      bytes: 0,
      unknownByteFiles: 0,
      issues: 0,
    },
    page: 1,
    limit: 50,
    sortKey: 'time',
    sortDirection: 'desc',
    totalPages: items.length ? 1 : 0,
    firstItem: items.length ? 1 : 0,
    lastItem: items.length,
  } as never)
}

describe('OneSync application shell', () => {
  it('uses the system format when a saved regional tag is unusable', async () => {
    configureHistoryDesktop()
    const snapshot = await desktopApi.getSettings()
    desktopApi.getSettings.mockResolvedValue({ ...snapshot, formatLocale: 'en_US' })
    render(<App />)
    await screen.findByRole('heading', { name: 'No profiles configured' })
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(screen.getByRole('combobox', { name: 'Date and number format' }).textContent).toContain(
      t('en', 'setting.format_locale_system'),
    )
    expect(desktopApi.updateUserPreferences).not.toHaveBeenCalled()
  })

  it('loads profiles and preferences while an unrelated startup read is pending', async () => {
    configureHistoryDesktop()
    desktopApi.getLegacySettingsPath.mockImplementationOnce(() => new Promise(() => {}))
    render(<App />)
    await screen.findByRole('heading', { name: 'No profiles configured' })
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect((screen.getByRole('combobox', { name: 'Theme' }) as HTMLButtonElement).disabled).toBe(
      false,
    )
  })

  it('shows automatic startup failures as localized activity on Overview and History', async () => {
    configureHistoryDesktop([
      {
        eventId: 'autostart',
        time: '2026-12-14T08:00:00Z',
        level: 'error',
        messageKey: 'autoStartFailed',
        message: 'autoStartFailed',
        isImported: false,
      },
    ])
    render(<App />)
    const recent = await screen.findByRole('list', { name: 'Recent activity' })
    expect(within(recent).getByText('Automatic sync could not start')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByText('Automatic sync could not start')).toBeTruthy()
    expect(screen.queryByText('autoStartFailed')).toBeNull()
  })

  it('renders the primary navigation and overview by default', () => {
    render(<App />)

    const navigation = screen.getByRole('navigation', { name: 'Primary navigation' })
    expect(within(navigation).queryByText(/^workspace$/i)).toBeNull()
    expect(screen.getByRole('button', { name: 'Overview' }).getAttribute('aria-current')).toBe(
      'page',
    )
    expect(document.querySelector('.app-titlebar__identity .app-titlebar__name')?.textContent).toBe(
      'OneSync',
    )
    const toggle = screen.getByRole('button', { name: 'Collapse navigation' })
    expect(toggle.closest('.app-titlebar__leading')).toBeTruthy()
    expect(navigation.contains(toggle)).toBe(false)
    expect(toggle.getAttribute('aria-controls')).toBe(navigation.querySelector('ul')?.id)
    expect(document.querySelector('.app-sidebar .brand-mark')).toBeNull()
    expect(document.querySelector('.app-sidebar .brand-name')).toBeNull()
    expect(document.querySelector('.overview-sync-card [data-slot=card-preview]')).toBeTruthy()
    expect(document.querySelector('.overview-sync-card__banner')?.getAttribute('alt')).toBe('')
    expect(document.querySelector('.dashboard-metrics-hint')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Dark theme' })).toBeNull()
    expect(document.querySelector('.topbar [data-slot=switch]')).toBeNull()
  })

  it('renders localized native window controls only in the desktop runtime', () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)

    render(<App />)

    expect(screen.getByRole('group', { name: 'Window controls' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Minimize window' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Maximize window' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Maximize window' }).id).toBe('onesync-snap-maximize')
    expect(screen.getByRole('button', { name: 'Close window' })).toBeTruthy()
    expect(windowApi.getCurrentWindow).toHaveBeenCalled()
  })

  it('invokes the native minimize, maximize/restore, and close controls', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    let maximized = false
    windowApi.currentWindow.isMaximized.mockImplementation(async () => maximized)
    windowApi.currentWindow.toggleMaximize.mockImplementation(async () => {
      maximized = !maximized
    })

    render(<App />)
    const collapse = screen.getByRole('button', { name: 'Collapse navigation' })
    fireEvent.doubleClick(collapse.querySelector('svg') ?? collapse)
    expect(windowApi.currentWindow.toggleMaximize).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Minimize window' }))
    expect(windowApi.currentWindow.minimize).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', { name: 'Maximize window' }))
    expect(await screen.findByRole('button', { name: 'Restore window' })).toBeTruthy()
    expect((await screen.findByRole('button', { name: 'Restore window' })).id).toBe(
      'onesync-snap-maximize',
    )
    expect(windowApi.currentWindow.toggleMaximize).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', { name: 'Restore window' }))
    expect(await screen.findByRole('button', { name: 'Maximize window' })).toBeTruthy()
    expect(windowApi.currentWindow.toggleMaximize).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Close window' }))
    expect(windowApi.currentWindow.close).toHaveBeenCalledOnce()
  })

  it('applies saved theme and language when preferences arrive', async () => {
    configureHistoryDesktop()
    let deliverSettings!: () => void
    desktopApi.getSettings.mockReturnValue(
      new Promise((resolve) => {
        deliverSettings = () => resolve({ theme: 'dark', language: 'vi' })
      }),
    )
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy()
    expect(document.documentElement.lang).toBe('en')

    // Flush the settings update and its document-language effect before checking either.
    await act(async () => deliverSettings())
    expect(screen.getByRole('heading', { name: 'Tổng quan' })).toBeTruthy()
    expect(document.querySelector('.app-frame')?.getAttribute('data-theme')).toBe('dark')
    expect(document.documentElement.lang).toBe('vi')
  })

  it('renders_dashboard_file_metrics', async () => {
    let deliverStats!: () => void
    const dashboardStats = new Promise<DashboardStats>((resolve) => {
      deliverStats = () => resolve({ filesToday: 3, totalFiles: 28, daysStored: 9 })
    })
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockReturnValue(dashboardStats)
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.queryHistory.mockResolvedValue({ items: [] } as never)
    desktopApi.onSyncStats.mockResolvedValue(() => {})

    const { container } = render(<App />)

    function copyMetric(label: string) {
      const card = screen.getByText(label).closest<HTMLElement>('.dashboard-metric-card')
      if (!card) throw new Error(`Missing dashboard metric: ${label}`)
      return within(card)
    }

    const filesToday = copyMetric('Files copied today')
    const totalFiles = copyMetric('Total file copies')
    const loadingCount = t('en', 'overview.metric_loading')
    expect(filesToday.getByText(loadingCount)).toBeTruthy()
    expect(totalFiles.getByText(loadingCount)).toBeTruthy()
    expect(screen.getByText('Active profiles')).toBeTruthy()
    expect(screen.getByText('Total profiles')).toBeTruthy()
    expect(container.querySelectorAll('.dashboard-metric-card')).toHaveLength(4)
    expect(container.querySelector('.overview-sync-card__label')).toBeNull()

    await act(async () => deliverStats())
    expect(filesToday.getByText('3')).toBeTruthy()
    expect(totalFiles.getByText('28')).toBeTruthy()

    const emptyHeading = await screen.findByRole('heading', { name: 'No recent activity' })
    expect(
      emptyHeading.closest('[data-slot="empty-title"]')?.closest('[data-slot="empty"]'),
    ).toBeTruthy()
    const emitSyncStats = desktopApi.onSyncStats.mock.lastCall?.[0]
    if (!emitSyncStats) throw new Error('Dashboard did not subscribe to sync stats')
    await act(async () =>
      emitSyncStats({ totalFilesSynced: 32, filesSyncedToday: 4, date: '2026-11-12' }),
    )
    expect(filesToday.getByText('4')).toBeTruthy()
    expect(totalFiles.getByText('32')).toBeTruthy()
  })

  it('retries profile loading directly from the Overview global alert', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles
      .mockRejectedValueOnce(new Error('initial profile load failed'))
      .mockResolvedValueOnce([])
    desktopApi.queryHistory.mockResolvedValue({ items: [] } as never)

    render(<App />)

    expect(await screen.findByText('Profiles are unavailable')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(desktopApi.listProfiles).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    await screen.findByRole('heading', { name: 'No profiles configured' })
    expect(screen.queryByText('Could not connect to the OneSync app')).toBeNull()
    const setup = screen.getByRole('group', { name: 'Current synchronization status' })
    expect(within(setup).getByText('No profiles configured')).toBeTruthy()
    expect(within(setup).getByRole('button', { name: 'Add profile' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Add profile' })).toHaveLength(1)
    expect(setup.querySelector('.overview-sync-card__banner')).toBeNull()
  })

  it('keeps the application status bar visible across pages and reports network changes', async () => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true })
    const { container } = render(<App />)

    const statusBar = screen.getByRole('group', { name: 'Application status' })
    expect(statusBar.textContent).toContain('Network signal: online')
    expect(statusBar.textContent).toContain('No active profiles')
    expect(statusBar.textContent).toContain('No issues')
    expect(screen.getByRole('status', { name: 'Network signal: online' })).toBeTruthy()
    expect(container.querySelector('.app-status-bar + .visually-hidden')?.textContent).toContain(
      'No issues',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    expect(screen.getByRole('group', { name: 'Application status' })).toBeTruthy()

    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false })
    fireEvent(window, new Event('offline'))
    await waitFor(() => expect(statusBar.textContent).toContain('Network signal: offline'))
    const offlineAlert = await screen.findByRole('group', {
      name: 'Internet connection unavailable',
    })
    expect(offlineAlert.textContent).toContain('Local folder sync can continue')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss alert' }))
    expect(screen.queryByRole('group', { name: 'Internet connection unavailable' })).toBeNull()

    fireEvent(window, new Event('online'))
    fireEvent(window, new Event('offline'))
    expect(
      await screen.findByRole('group', { name: 'Internet connection unavailable' }),
    ).toBeTruthy()
  })

  it('shows a primary folder setup action in the empty Profiles state', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'dark', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
    } as never)

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))

    const emptyHeading = await screen.findByRole('heading', { name: 'No profiles configured' })
    expect(
      emptyHeading.closest('[data-slot="empty-header"]')?.closest('[data-slot="empty"]'),
    ).toBeTruthy()
    expect(document.querySelector('.app-frame')?.getAttribute('data-theme')).toBe('dark')
    expect(screen.queryByRole('button', { name: 'Start all' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pause all' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('paginates large Profiles lists without hiding the final profile', async () => {
    const profiles = Array.from({ length: 51 }, (_, index) => ({
      id: `profile-${index + 1}`,
      name: `Profile ${String(index + 1).padStart(4, '0')}`,
      source: `C:/Source/${index + 1}`,
      destination: `D:/Destination/${index + 1}`,
      mode: 'one-way' as const,
      status: 'idle' as const,
      includeSubfolders: true,
      exclusions: '',
      includePatterns: '',
      maxFileSizeMB: 0,
      includeHidden: false,
      conflictPolicy: 'newest' as const,
      compareMode: 'fast' as const,
      autoStart: false,
      maxConcurrentFiles: 4,
    }))
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({
      profiles: profiles.length,
      running: 0,
      lastUpdated: null,
    })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue(profiles)
    desktopApi.queryHistory.mockResolvedValue({
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
    } as never)

    const { container } = render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))

    expect(await screen.findByText('Profile 0050')).toBeTruthy()
    expect(container.querySelectorAll('.profile-card-grid > .profile-card')).toHaveLength(50)
    expect(screen.getByText('Showing 1–50 of 51 profiles')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(
      true,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('Profile 0051')).toBeTruthy()
    expect(container.querySelectorAll('.profile-card-grid > .profile-card')).toHaveLength(1)
    expect(screen.getByText('Showing 51–51 of 51 profiles')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.input(screen.getByRole('textbox', { name: 'Page number' }), {
      target: { value: '1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Go to page' }))
    expect(await screen.findByText('Profile 0050')).toBeTruthy()
    expect(container.querySelectorAll('.profile-card-grid > .profile-card')).toHaveLength(50)

    fireEvent.click(screen.getByRole('button', { name: 'Last page' }))
    expect(await screen.findByText('Profile 0051')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'First page' }))
    expect(await screen.findByText('Profile 0050')).toBeTruthy()
  })

  it('searches and sorts large Profiles lists by localized names and folder paths', async () => {
    const makeProfile = (id: string, name: string, source: string, destination: string) => ({
      id,
      name,
      source,
      destination,
      mode: 'one-way' as const,
      status: 'idle' as const,
      includeSubfolders: true,
      exclusions: '',
      includePatterns: '',
      maxFileSizeMB: 0,
      includeHidden: false,
      conflictPolicy: 'newest' as const,
      compareMode: 'fast' as const,
      autoStart: false,
      maxConcurrentFiles: 4,
    })
    const profiles = [
      makeProfile('vietnam-profile', 'Tài liệu cá nhân', 'C:/Users/Tài liệu', 'D:/Lưu trữ'),
      ...Array.from({ length: 50 }, (_, index) => {
        const suffix = String(index + 1).padStart(4, '0')
        return makeProfile(
          `profile-${suffix}`,
          `Archive ${suffix}`,
          `C:/Source/${suffix}`,
          `D:/Destination/${suffix}`,
        )
      }),
    ]
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({
      profiles: profiles.length,
      running: 0,
      lastUpdated: null,
    })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue(profiles)
    desktopApi.queryHistory.mockResolvedValue({
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
    } as never)

    const { container } = render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    expect(await screen.findByText('Archive 0050')).toBeTruthy()
    const searchSortGroup = screen.getByRole('group', { name: 'Search and sort profiles' })
    expect(searchSortGroup).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Page number' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('Tài liệu cá nhân')).toBeTruthy()

    fireEvent.click(screen.getByRole('combobox', { name: 'Sort profiles' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Name Z–A' }))
    expect(container.querySelector('.profile-card h2')?.textContent).toBe('Tài liệu cá nhân')
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(
      true,
    )

    const search = screen.getByRole('textbox', { name: 'Search profiles' })
    fireEvent.change(search, { target: { value: 'tai lieu' } })
    expect(await screen.findByText('Tài liệu cá nhân')).toBeTruthy()
    expect(container.querySelectorAll('.profile-card-grid > .profile-card')).toHaveLength(1)
    expect(screen.getByText('Showing 1–1 of 1 profiles')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'd:/luu tru' } })
    expect(await screen.findByText('Tài liệu cá nhân')).toBeTruthy()
    expect(container.querySelectorAll('.profile-card-grid > .profile-card')).toHaveLength(1)

    fireEvent.change(search, { target: { value: 'missing folder' } })
    expect(await screen.findByText('No profiles match this search.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(container.querySelectorAll('.profile-card-grid > .profile-card')).toHaveLength(50)
  })

  it('truncates profile paths and reveals history paths on demand in dark theme', async () => {
    const longName = `Archive ${'very-long-profile-name-'.repeat(5)}`
    const longSource = `C:/Sync/${'long-source-folder/'.repeat(8)}Source`
    const longDestination = `D:/Archive/${'long-destination-folder/'.repeat(8)}Destination`
    const longFilePath = `C:/Sync/${'deep-folder-name/'.repeat(8)}${'very-long-file-name-'.repeat(5)}.txt`
    const longProfile = {
      id: 'long-profile',
      name: longName,
      source: longSource,
      destination: longDestination,
      mode: 'one-way' as const,
      status: 'idle' as const,
      includeSubfolders: true,
      exclusions: '',
      includePatterns: '',
      maxFileSizeMB: 0,
      includeHidden: false,
      conflictPolicy: 'newest' as const,
      compareMode: 'fast' as const,
      autoStart: false,
      maxConcurrentFiles: 8,
    }
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'dark', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([longProfile])
    desktopApi.queryHistory.mockResolvedValue({
      items: [
        {
          eventId: 'long-file-event',
          time: '2026-11-12T12:00:00.000Z',
          syncId: longProfile.id,
          syncName: longName,
          level: 'success',
          operation: 'copy',
          messageKey: 'copiedFile',
          filePath: longFilePath,
          bytes: 12,
        },
      ],
      summary: { events: 1, files: 1, bytes: 12, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 1,
      firstItem: 1,
      lastItem: 1,
    } as never)

    const { container } = render(<App />)
    await screen.findByRole('heading', { name: 'Overview' })
    expect(container.querySelector('.app-frame')?.getAttribute('data-theme')).toBe('dark')
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))

    const profileHeading = await screen.findByRole('heading', { name: longName })
    expect(
      profileHeading.querySelector('.profile-card__name')?.classList.contains('truncate'),
    ).toBe(true)
    const sourcePath = screen.getByRole('button', { name: 'View full path: Source folder' })
    expect(sourcePath.textContent).toContain('…')
    expect(sourcePath.textContent).toContain('Source')
    expect(sourcePath.textContent).not.toBe(longSource)
    fireEvent.click(sourcePath)
    expect(await screen.findByText(longSource)).toBeTruthy()
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Copy path' }))
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(longSource))
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Full path: Source folder' }), {
      key: 'Escape',
    })

    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByRole('heading', { name: 'History' })).toBeTruthy()
    await waitFor(() => expect(container.querySelector('.history-file-open')).toBeTruthy())
    expect(
      container.querySelector('.history-file-path-label')?.classList.contains('truncate'),
    ).toBe(true)
    const historyFileButton = container.querySelector<HTMLElement>('.history-file-open')!
    expect(historyFileButton.textContent).toBe(longFilePath.split('/').at(-1))
    expect(container.querySelector('.history-file-toggle')).toBeNull()
    fireEvent.focus(historyFileButton)
    expect((await screen.findByRole('tooltip')).textContent).toBe(longFilePath)
    expect(container.querySelector('.history-file-full-path')).toBeNull()
  })

  it('surfaces profile errors in the application status bar', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Broken profile',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'error',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])

    render(<App />)

    const issuesButton = await screen.findByRole('button', {
      name: 'Review one item that needs attention',
    })
    expect(issuesButton.getAttribute('aria-label')).toBe('Review one item that needs attention')
    fireEvent.click(issuesButton)
    expect(await screen.findByText('Profiles and sync')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Profiles' }))
    expect(await screen.findByRole('heading', { name: 'Profiles' })).toBeTruthy()
  })

  it('keeps_profile_help_on_demand_and_advanced_fields_in_a_fixed_tab', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({ items: [] } as never)

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    expect(
      document.querySelector('.profile-editor-surface form')?.getAttribute('autocomplete'),
    ).toBe('off')
    const basicsTab = screen.getByRole('tab', { name: 'Basics' })
    const basicsPanel = screen.getByRole('tabpanel', { name: 'Basics' })
    expect(basicsTab.getAttribute('aria-controls')).toBe(basicsPanel.id)
    expect(basicsPanel.getAttribute('data-slot')).toBe('tabs-content')
    expect(
      basicsPanel.querySelector('#profile-editor-panel-basic')?.getAttribute('data-slot'),
    ).toBe('field-group')
    expect(screen.queryByText('OneSync does not sync deletions or empty folders.')).toBeNull()
    const modeHelp = screen.getByRole('button', { name: 'Help for Synchronization mode' })
    fireEvent.click(modeHelp)
    expect(await screen.findByText(/Copy changes from the source folder/)).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Conflict policy' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Compare mode' })).toBeNull()

    const advancedTab = screen.getByRole('tab', { name: 'Advanced' })
    fireEvent.mouseDown(advancedTab, { button: 0 })
    const advancedPanel = screen.getByRole('tabpanel', { name: 'Advanced' })
    expect(advancedTab.getAttribute('aria-controls')).toBe(advancedPanel.id)
    expect(advancedPanel.parentElement).toBe(basicsPanel.parentElement)
    expect(screen.queryByRole('tabpanel', { name: 'Basics' })).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Compare mode' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Help for Compare mode' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Maximum file size (MB)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Help for Maximum file size (MB)' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Files to process at once' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Help for Files to process at once' }))
    expect(await screen.findByText(/16 files at once per profile/i)).toBeTruthy()
    expect(screen.getByText(/32 files at once/i)).toBeTruthy()

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Basics' }), { button: 0 })
    fireEvent.click(screen.getByRole('combobox', { name: 'Synchronization mode' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Two-way' }))
    expect(screen.queryByText('OneSync does not sync deletions or empty folders.')).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Conflict policy' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Help for Conflict policy' })).toBeTruthy()
  })

  it('refreshes History when a file sync activity arrives', async () => {
    const copyListeners: Array<(event: SyncCopyEvent) => void> = []
    let historyVersion = 0
    const historyItem = (filePath: string) => ({
      eventId: `event-${historyVersion}`,
      time: '2026-11-12T12:00:00.000Z',
      syncId: 'profile-1',
      syncName: 'Archive',
      level: 'success',
      operation: 'copy',
      messageKey: 'copiedFile',
      filePath,
      bytes: 12,
    })

    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 1, totalFiles: 1, daysStored: 1 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      notificationsEnabled: false,
    })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.queryHistory.mockImplementation(
      async () =>
        ({
          items: [historyItem(historyVersion === 0 ? 'C:/old.txt' : 'C:/new.txt')],
          summary: { events: 1, files: 1, bytes: 12, unknownByteFiles: 0, issues: 0 },
          page: 1,
          limit: 50,
          sortKey: 'time',
          sortDirection: 'desc',
          totalPages: 1,
          firstItem: 1,
          lastItem: 1,
        }) as never,
    )
    desktopApi.onCopyActivity.mockImplementation((callback) => {
      copyListeners.push(callback)
      return Promise.resolve(() => {})
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    expect(await screen.findByText('old.txt')).toBeTruthy()
    await waitFor(() => expect(copyListeners.length).toBeGreaterThan(0))

    historyVersion = 1
    act(() => {
      for (const listener of copyListeners) {
        listener({ profileId: 'profile-1', messageKey: 'copiedFile', detail: 'new.txt' })
      }
    })

    expect(await screen.findByText('new.txt')).toBeTruthy()
    expect(screen.queryByText('old.txt')).toBeNull()
  })

  it('shows a dismissible global MessageBar for each new saved conflict copy', async () => {
    const copyListeners: Array<(event: SyncCopyEvent) => void> = []
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      notificationsEnabled: false,
    })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
    } as never)
    desktopApi.onCopyActivity.mockImplementation((callback) => {
      copyListeners.push(callback)
      return Promise.resolve(() => {})
    })

    render(<App />)
    await waitFor(() => expect(copyListeners.length).toBeGreaterThan(0))

    act(() => {
      for (const listener of copyListeners) {
        listener({
          profileId: 'profile-1',
          messageKey: 'savedConflict',
          detail: 'C:/Archive/report-conflict.txt',
        })
      }
    })
    const firstAlert = await screen.findByRole('group', { name: 'A conflict copy was saved' })
    expect(firstAlert.textContent).toContain(
      'Saved a conflict copy of C:/Archive/report-conflict.txt',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss alert' }))
    expect(screen.queryByRole('group', { name: 'A conflict copy was saved' })).toBeNull()

    act(() => {
      for (const listener of copyListeners) {
        listener({
          profileId: 'profile-1',
          messageKey: 'savedConflict',
          detail: 'C:/Archive/second-conflict.txt',
        })
      }
    })
    const nextAlert = await screen.findByRole('group', { name: 'A conflict copy was saved' })
    expect(nextAlert.textContent).toContain(
      'Saved a conflict copy of C:/Archive/second-conflict.txt',
    )
  })

  it('reports_saved_settings_read_failures_without_showing_an_empty_workspace_silently', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockRejectedValue(new Error('settings_invalid'))
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({ items: [] } as never)

    render(<App />)

    const settingsAlert = await screen.findByRole('group', { name: 'Settings need attention' })
    expect(settingsAlert.textContent).toContain(
      'Saved settings could not be read. OneSync left the file unchanged. Open Settings and choose Open data folder to locate the settings file, then try again.',
    )
  })

  it('shows_a_localized_alert_when_Tauri_reports_a_History_write_failure', async () => {
    let emitHistoryError: ((event: SyncHistoryErrorEvent) => void) | undefined
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.onHistoryError.mockImplementation(
      (callback: (event: SyncHistoryErrorEvent) => void) => {
        emitHistoryError = callback
        return Promise.resolve(() => {})
      },
    )

    render(<App />)
    await waitFor(() => expect(desktopApi.onHistoryError).toHaveBeenCalled())
    act(() => emitHistoryError?.({ code: 'historyWriteFailed' }))

    const historyAlert = await screen.findByRole('group', { name: 'History could not be saved' })
    expect(historyAlert.textContent).toContain(
      'OneSync could not save activity to History. See the diagnostic log for details.',
    )
  })

  it('shows_the_preserved_settings_backup_path_after_startup_recovery', async () => {
    const backupPath =
      'C:/Users/Ada/AppData/Roaming/com.onesync.desktop/settings.json.corrupt-1.bak'
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      recoveryBackup: backupPath,
    })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)

    const settingsAlert = await screen.findByRole('group', { name: 'Settings need attention' })
    expect(settingsAlert.textContent).toContain(
      `Saved settings could not be read. OneSync loaded defaults and preserved the original file at: ${backupPath}`,
    )
  })

  it('starts_all_idle_profiles', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.startAllSyncProfiles.mockResolvedValue([{ profileId: 'profile-1', started: true }])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Start all' }))

    await waitFor(() => expect(desktopApi.startAllSyncProfiles).toHaveBeenCalled())
  })

  it('waits_for_progress_subscription_before_starting_profiles', async () => {
    let resolveSubscription: ((unsubscribe: () => void) => void) | undefined
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.startAllSyncProfiles.mockResolvedValue([{ profileId: 'profile-1', started: true }])
    desktopApi.onSyncProgress.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSubscription = resolve
        }),
    )

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Start all' }))
    await waitFor(() => expect(desktopApi.onSyncProgress).toHaveBeenCalled())
    expect(desktopApi.startAllSyncProfiles).not.toHaveBeenCalled()

    await act(async () => resolveSubscription?.(() => {}))
    await waitFor(() => expect(desktopApi.startAllSyncProfiles).toHaveBeenCalled())
  })

  it('reports a partial start failure returned for one profile', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 2, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'bad-profile',
        name: 'Broken profile',
        source: 'C:/Bad',
        destination: 'D:/Bad',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
      {
        id: 'good-profile',
        name: 'Working profile',
        source: 'C:/Good',
        destination: 'D:/Good',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.startAllSyncProfiles.mockResolvedValue([
      { profileId: 'bad-profile', error: 'profile_invalid' },
      { profileId: 'good-profile', started: true },
    ])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Start all' }))

    expect(await screen.findByText('Some profiles could not be updated.')).toBeTruthy()
    expect(desktopApi.startAllSyncProfiles).toHaveBeenCalled()
  })

  it('pauses_all_running_profiles', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 1, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([
      {
        profileId: 'profile-1',
        runId: 'run-1',
        phase: 'scanning',
        scanned: 1,
        copied: 0,
      },
    ])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'running',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.stopAllSyncProfiles.mockResolvedValue([{ profileId: 'profile-1', stopped: true }])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pause all' }))

    await waitFor(() => expect(desktopApi.stopAllSyncProfiles).toHaveBeenCalled())
  })

  it('subscribes_to_sync_progress_and_ignores_stale_runs', async () => {
    let emitProgress: ((event: SyncProgressEvent) => void) | undefined
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 1, lastUpdated: null })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.onSyncProgress.mockImplementation((callback: (event: SyncProgressEvent) => void) => {
      emitProgress = callback
      return Promise.resolve(() => {})
    })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'running',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    act(() =>
      emitProgress?.({
        profileId: 'profile-1',
        runId: 'run-new',
        scanId: 0,
        phase: 'started',
        scanned: 0,
        copied: 0,
      }),
    )
    const copyingProgress: SyncProgressEvent = {
      profileId: 'profile-1',
      runId: 'run-new',
      scanId: 1,
      phase: 'copying',
      scanned: 5,
      processed: 3,
      total: 4,
      copied: 1,
      unchanged: 1,
      timestampUpdated: 0,
      skipped: 0,
      filtered: 0,
      oversized: 0,
      errors: 0,
      bytesCopied: 1024,
    }
    act(() => emitProgress?.(copyingProgress))
    expect(
      await screen.findByText(
        'Copying: 3/4 checked, 1 copied, 1 unchanged, 0 skipped, 0 filtered, 0 oversized, 0 errors, 1 KB transferred',
      ),
    ).toBeTruthy()
    const progressBar = screen.getByRole('progressbar', {
      name: 'Sync progress: 3 of 4 files checked',
    })
    expect(progressBar.getAttribute('aria-valuenow')).toBe('3')
    expect(progressBar.getAttribute('aria-valuemax')).toBe('4')
    act(() => emitProgress?.({ ...copyingProgress, watchersDegraded: 1 }))
    expect(
      await screen.findByText('File watching stopped. OneSync is trying to restore it.'),
    ).toBeTruthy()

    act(() =>
      emitProgress?.({
        profileId: 'profile-1',
        runId: 'run-old',
        scanId: 0,
        phase: 'started',
        scanned: 0,
        copied: 0,
      }),
    )

    expect(
      screen.getByText(
        'Copying: 3/4 checked, 1 copied, 1 unchanged, 0 skipped, 0 filtered, 0 oversized, 0 errors, 1 KB transferred',
      ),
    ).toBeTruthy()
  })

  it('retains the final counts when a profile finishes before Start all returns', async () => {
    configureHistoryDesktop()
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
      },
    ])
    desktopApi.startAllSyncProfiles.mockImplementationOnce(async () => {
      desktopApi.onSyncProgress.mock.calls[0][0]({
        profileId: 'profile-1',
        runId: 'run-1',
        scanId: 1,
        phase: 'completed',
        scanned: 25,
        copied: 25,
      })
      return [{ profileId: 'profile-1', started: true }]
    })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    await screen.findByRole('button', { name: 'Run sync for Archive' })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start all' }))
    })
    expect(desktopApi.getSyncStatus).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Sync complete: 25 copied, 0 unchanged, 0 skipped')).toBeTruthy()
  })

  it('shows_final_counts_for_a_bulk_run_that_finishes_before_intermediate_progress_is_published', async () => {
    let emitProgress: ((event: SyncProgressEvent) => void) | undefined
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: true })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.queryHistory.mockResolvedValue({
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
    } as never)
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.startAllSyncProfiles.mockResolvedValue([{ profileId: 'profile-1', started: true }])
    desktopApi.onSyncProgress.mockImplementation((callback: (event: SyncProgressEvent) => void) => {
      emitProgress = callback
      return Promise.resolve(() => {})
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Start all' }))
    await waitFor(() => expect(desktopApi.startAllSyncProfiles).toHaveBeenCalled())

    act(() =>
      emitProgress?.({
        profileId: 'profile-1',
        runId: 'run-1',
        scanId: 0,
        phase: 'started',
        scanned: 0,
        copied: 0,
      }),
    )
    act(() =>
      emitProgress?.({
        profileId: 'profile-1',
        runId: 'run-1',
        scanId: 1,
        phase: 'completed',
        scanned: 25,
        processed: 25,
        total: 25,
        copied: 25,
        unchanged: 0,
        timestampUpdated: 0,
        skipped: 0,
        filtered: 0,
        oversized: 0,
        errors: 0,
        bytesCopied: 850,
      }),
    )

    expect(await screen.findByText('Sync complete: 25 copied, 0 unchanged, 0 skipped')).toBeTruthy()

    act(() =>
      emitProgress?.({
        profileId: 'profile-1',
        runId: 'run-1',
        scanId: 1,
        phase: 'copying',
        scanned: 25,
        copied: 12,
      }),
    )
    expect(screen.getByText('Sync complete: 25 copied, 0 unchanged, 0 skipped')).toBeTruthy()
  })

  it('refreshes_profile_progress_from_the_backend_while_a_fast_run_is_active', async () => {
    let emitProgress: ((event: SyncProgressEvent) => void) | undefined
    const initialProgress: SyncProgressEvent = {
      profileId: 'profile-1',
      runId: 'run-1',
      scanId: 1,
      phase: 'copying',
      scanned: 1,
      processed: 1,
      total: 25,
      copied: 1,
      unchanged: 0,
      timestampUpdated: 0,
      skipped: 0,
      filtered: 0,
      oversized: 0,
      errors: 0,
      bytesCopied: 34,
    }
    const completedBatch: SyncProgressEvent = {
      ...initialProgress,
      scanned: 25,
      processed: 25,
      copied: 25,
      bytesCopied: 850,
    }
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: true })
    desktopApi.getRuntimeStatus
      .mockResolvedValueOnce({ profiles: 1, running: 0, lastUpdated: null })
      .mockResolvedValue({ profiles: 1, running: 1, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([initialProgress])
      .mockResolvedValue([completedBatch])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.queryHistory.mockResolvedValue({
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
    } as never)
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.startAllSyncProfiles.mockResolvedValue([{ profileId: 'profile-1', started: true }])
    desktopApi.onSyncProgress.mockImplementation((callback: (event: SyncProgressEvent) => void) => {
      emitProgress = callback
      return Promise.resolve(() => {})
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Start all' }))
    act(() => emitProgress?.(completedBatch))

    expect(await screen.findByText(/Copying: 25\/25 checked, 25 copied/)).toBeTruthy()
  })

  it('keeps Pause all enabled when an idle startup snapshot arrives after a run starts', async () => {
    configureHistoryDesktop()
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
      },
    ])
    let finishStartup!: () => void
    desktopApi.getRuntimeStatus
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStartup = () => resolve({ profiles: 1, running: 0, lastUpdated: null })
          }),
      )
      .mockResolvedValue({ profiles: 1, running: 1, lastUpdated: null })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    const pauseAll = await screen.findByRole('button', { name: 'Pause all' })
    await act(async () => {
      desktopApi.onSyncProgress.mock.calls[0][0]({
        profileId: 'profile-1',
        runId: 'run-1',
        scanId: 0,
        phase: 'started',
        scanned: 0,
        copied: 0,
      })
    })
    expect(pauseAll.hasAttribute('disabled')).toBe(false)
    await act(async () => finishStartup())
    expect(pauseAll.hasAttribute('disabled')).toBe(false)
  })

  it('enables Pause all after a live sync run starts', async () => {
    let emitProgress: ((event: SyncProgressEvent) => void) | undefined
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus
      .mockResolvedValueOnce({ profiles: 1, running: 0, lastUpdated: null })
      .mockResolvedValue({ profiles: 1, running: 1, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.onSyncProgress.mockImplementation((callback: (event: SyncProgressEvent) => void) => {
      emitProgress = callback
      return Promise.resolve(() => {})
    })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))
    const pauseAll = await screen.findByRole('button', { name: 'Pause all' })
    expect((pauseAll as HTMLButtonElement).disabled).toBe(true)
    act(() =>
      emitProgress?.({
        profileId: 'profile-1',
        runId: 'run-1',
        scanId: 0,
        phase: 'started',
        scanned: 0,
        copied: 0,
      }),
    )

    await waitFor(() => expect((pauseAll as HTMLButtonElement).disabled).toBe(false))
  })

  it('cleans_up_sync_event_listeners', async () => {
    const unsubscribe = vi.fn()
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.onSyncProgress.mockResolvedValue(unsubscribe)

    const app = render(<App />)
    await waitFor(() => expect(desktopApi.onSyncProgress).toHaveBeenCalled())
    app.unmount()

    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('renders the app shell in Vietnamese when the saved locale is Vietnamese', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'vi',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: false,
      startInTray: false,
    })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Tổng quan' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hồ sơ' })).toBeTruthy()
  })

  it('shows recent History activity on Overview when events are available', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [
        {
          eventId: 'recent-event-1',
          time: '2026-04-05T06:07:08Z',
          syncId: 'profile-1',
          syncName: 'Archive',
          level: 'success',
          messageKey: 'copiedFile',
          message: 'Copied report.txt',
          filePath: 'C:/Source/report.txt',
          bytes: 12,
        },
      ],
      summary: { events: 1, files: 1, bytes: 12, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 5,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 1,
      firstItem: 1,
      lastItem: 1,
    })

    render(<App />)

    expect(await screen.findAllByText('Copied file', { exact: true })).toHaveLength(2)
    expect(screen.getByText('report.txt', { exact: true })).toBeTruthy()
    expect(document.querySelector('.recent-activity-full-path-popover')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show full path' }))
    expect(document.querySelector('.recent-activity-full-path-popover')).toBeTruthy()
    expect(document.querySelector('.recent-activity-full-path')?.textContent).toBe(
      'C:/Source/report.txt',
    )
    expect(
      document.querySelector('.recent-activity-path-control .recent-activity-full-path'),
    ).toBeNull()
    expect(
      document.querySelector('.recent-activity-full-path-popover [data-onesync-arrow]'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hide full path' }))
    expect(document.querySelector('.recent-activity-full-path-popover')).toBeNull()
    expect(screen.queryByText('History storage is not connected')).toBeNull()
  })

  it('keeps live copy totals when an older startup snapshot arrives late', async () => {
    configureHistoryDesktop()
    let resolveOld: (stats: {
      filesToday: number
      totalFiles: number
      daysStored: number
    }) => void = () => {}
    desktopApi.getDashboardStats.mockImplementationOnce(
      () => new Promise((resolve) => (resolveOld = resolve)),
    )

    render(<App />)
    await waitFor(() => expect(desktopApi.onSyncStats).toHaveBeenCalled())
    const emitStats = desktopApi.onSyncStats.mock.calls[0][0]
    act(() => emitStats({ filesSyncedToday: 81, totalFilesSynced: 173, date: '2026-12-13' }))
    expect(await screen.findByText('173', { exact: true })).toBeTruthy()
    await act(async () => resolveOld({ filesToday: 80, totalFiles: 172, daysStored: 2 }))
    expect(screen.getByText('173', { exact: true })).toBeTruthy()
    expect(screen.queryByText('172', { exact: true })).toBeNull()
  })

  it('keeps live recent activity when the startup History read arrives late', async () => {
    configureHistoryDesktop([
      {
        eventId: 'live-copy',
        time: '2026-11-12T08:00:00Z',
        syncId: 'profile-1',
        level: 'success',
        messageKey: 'copiedFile',
        filePath: 'C:/Source/report.txt',
      },
    ])
    let finishStartup!: (value: { items: [] }) => void
    desktopApi.queryHistory.mockImplementationOnce(
      () => new Promise((resolve) => (finishStartup = resolve)),
    )
    render(<App />)
    const emitProgress = desktopApi.onSyncProgress.mock.calls[0][0]
    act(() =>
      emitProgress({
        profileId: 'profile-1',
        runId: 'run-live-copy',
        scanId: 1,
        phase: 'copying',
        scanned: 1,
        copied: 1,
      }),
    )
    expect(await screen.findByText('report.txt')).toBeTruthy()
    await act(async () => finishStartup({ items: [] }))
    expect(screen.getByText('report.txt')).toBeTruthy()
  })

  it('refreshes Overview metrics and recent activity after live sync progress', async () => {
    let emitProgress: ((event: SyncProgressEvent) => void) | undefined
    const emptyHistory = {
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 5,
      sortKey: 'time',
      sortDirection: 'desc' as const,
      totalPages: 0,
      firstItem: 0,
      lastItem: 0,
    }
    const refreshedHistory = {
      ...emptyHistory,
      items: [
        {
          eventId: 'live-copy-1',
          time: '2026-11-12T08:00:00Z',
          syncId: 'profile-1',
          syncName: 'Archive',
          level: 'success',
          messageKey: 'copiedFile',
          message: 'Copied report.txt',
          filePath: 'C:/Source/report.txt',
          bytes: 12,
        },
      ],
      summary: { events: 1, files: 1, bytes: 12, unknownByteFiles: 0, issues: 0 },
    }
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats
      .mockResolvedValueOnce({ filesToday: 0, totalFiles: 0, daysStored: 0 })
      .mockResolvedValue({ filesToday: 1, totalFiles: 1, daysStored: 1 })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValueOnce(emptyHistory).mockResolvedValue(refreshedHistory)
    desktopApi.onSyncProgress.mockImplementation((callback: (event: SyncProgressEvent) => void) => {
      emitProgress = callback
      return Promise.resolve(() => {})
    })

    render(<App />)
    expect(await screen.findByText('No recent activity')).toBeTruthy()
    act(() =>
      emitProgress?.({
        profileId: 'profile-1',
        runId: 'run-live-copy',
        scanId: 1,
        phase: 'copying',
        scanned: 1,
        copied: 1,
      }),
    )

    expect(await screen.findByText(/Copying · 1 entries scanned · 1 copied/)).toBeTruthy()

    expect(await screen.findByText(/Copied file/)).toBeTruthy()
    expect(screen.getByText('report.txt', { exact: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show full path' }))
    expect(document.querySelector('.recent-activity-full-path-popover')).toBeTruthy()
    expect(document.querySelector('.recent-activity-full-path')?.textContent).toBe(
      'C:/Source/report.txt',
    )
    expect(
      document.querySelector('.recent-activity-path-control .recent-activity-full-path'),
    ).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hide full path' }))
    expect(document.querySelector('.recent-activity-full-path-popover')).toBeNull()
    await waitFor(() => expect(desktopApi.getDashboardStats).toHaveBeenCalledTimes(2))
  })

  it('localizes profile editing controls using the saved Vietnamese locale', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'vi' })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Hồ sơ' }))
    fireEvent.click(screen.getByRole('button', { name: 'Thêm hồ sơ' }))

    expect(await screen.findByRole('heading', { name: 'Tạo hồ sơ' })).toBeTruthy()
    expect(screen.getByLabelText('Tên hồ sơ')).toBeTruthy()
    expect(screen.getByLabelText('Thư mục nguồn')).toBeTruthy()
    expect(screen.getByText('Chế độ đồng bộ')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Lưu hồ sơ' })).toBeTruthy()
  })

  it('localizes Settings copy using the saved Vietnamese locale', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'vi' })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt' }))

    expect(screen.queryByText('ỨNG DỤNG')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'OneSync desktop' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Chủ đề' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Chủ đề' })).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Khởi chạy khi đăng nhập' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Nhập cài đặt' })).toBeTruthy()
  })

  it('persists a selected language and applies it to the app immediately', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.updateLanguage.mockResolvedValue({ theme: 'light', language: 'vi' })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Language' }))
    fireEvent.click(screen.getByRole('option', { name: 'Tiếng Việt' }))

    await waitFor(() => expect(desktopApi.updateLanguage).toHaveBeenCalledWith('vi'))
    expect(await screen.findByRole('heading', { name: 'Cài đặt' })).toBeTruthy()
  })

  it('renders_theme_instead_of_density_with_other_application_preferences', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      notificationsEnabled: true,
      formatLocale: 'en-GB',
    })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))

    expect(screen.getByRole('switch', { name: 'Copy notifications' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Theme' })).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Display density' })).toBeNull()
    expect(
      screen.queryByText('Choose Light or Dark, or follow Windows appearance with System.'),
    ).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Date and number format' })).toBeTruthy()
    expect(screen.getByText('English (United Kingdom)')).toBeTruthy()
  })

  it('disables_persistent_preference_controls_until_saved_settings_load', async () => {
    let resolveSettings!: (settings: SettingsSnapshot) => void
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve
        }),
    )
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))

    const themeDropdown = screen.getByRole('combobox', { name: 'Theme' }) as HTMLButtonElement
    const languageDropdown = screen.getByRole('combobox', { name: 'Language' }) as HTMLButtonElement
    const formatDropdown = screen.getByRole('combobox', {
      name: 'Date and number format',
    }) as HTMLButtonElement
    const notifications = screen.getByRole('switch', {
      name: 'Copy notifications',
    }) as HTMLButtonElement
    const launchAtLogin = screen.getByRole('switch', {
      name: 'Launch at sign-in',
    }) as HTMLButtonElement
    const startInTray = screen.getByRole('switch', {
      name: 'Hide to tray when closing',
    }) as HTMLButtonElement
    expect(screen.getByText('Loading saved preferences…')).toBeTruthy()
    expect(themeDropdown.disabled).toBe(true)
    expect(languageDropdown.disabled).toBe(true)
    expect(formatDropdown.disabled).toBe(true)
    expect(notifications.disabled).toBe(true)
    expect(launchAtLogin.disabled).toBe(true)
    expect(startInTray.disabled).toBe(true)

    fireEvent.click(themeDropdown)
    fireEvent.click(notifications)
    expect(desktopApi.updateTheme).not.toHaveBeenCalled()
    expect(desktopApi.updateUserPreferences).not.toHaveBeenCalled()

    await act(async () => {
      resolveSettings({
        theme: 'light',
        language: 'en',
        lastSyncRunId: null,
        imported: null,
        launchAtLogin: false,
        startInTray: false,
        notificationsEnabled: false,
        formatLocale: null,
      })
    })

    await waitFor(() => {
      expect((screen.getByRole('combobox', { name: 'Theme' }) as HTMLButtonElement).disabled).toBe(
        false,
      )
      expect(
        (screen.getByRole('combobox', { name: 'Language' }) as HTMLButtonElement).disabled,
      ).toBe(false)
      expect(
        (screen.getByRole('combobox', { name: 'Date and number format' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false)
      expect(
        (screen.getByRole('switch', { name: 'Copy notifications' }) as HTMLButtonElement).disabled,
      ).toBe(false)
      expect(
        (screen.getByRole('switch', { name: 'Launch at sign-in' }) as HTMLButtonElement).disabled,
      ).toBe(false)
      expect(
        (screen.getByRole('switch', { name: 'Hide to tray when closing' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false)
    })
    expect(screen.queryByText('Loading saved preferences…')).toBeNull()
  })

  it('does not reapply old settings after a confirmed language edit', async () => {
    configureHistoryDesktop()
    let finish!: () => void
    desktopApi.getAppInfo.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ name: 'OneSync', version: '1.0.8' })
        }),
    )
    desktopApi.updateLanguage.mockResolvedValue({ language: 'vi' })
    render(<App />)
    await screen.findByRole('heading', { name: 'No profiles configured' })
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Language' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Tiếng Việt' }))
    expect(await screen.findByRole('heading', { name: 'Cài đặt' })).toBeTruthy()
    await act(async () => finish())
    expect(document.documentElement.lang).toBe('vi')
    expect(screen.getByRole('heading', { name: 'Cài đặt' })).toBeTruthy()
  })

  it('persists_the_system_theme_preference_from_settings', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.updateTheme.mockResolvedValue({ theme: 'system', language: 'en' })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Theme' }))
    fireEvent.click(await screen.findByRole('option', { name: 'System' }))

    await waitFor(() => expect(desktopApi.updateTheme).toHaveBeenCalledWith('system'))
    expect(screen.getByRole('combobox', { name: 'Theme' }).textContent).toBe('System')
    expect(document.documentElement.hasAttribute('data-density')).toBe(false)
  })

  it('persists_format_locale_independently_of_language', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      notificationsEnabled: false,
      formatLocale: 'en-US',
    })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.updateUserPreferences.mockResolvedValue({
      theme: 'light',
      language: 'en',
      notificationsEnabled: false,
      formatLocale: 'de-DE',
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Date and number format' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Deutsch (Deutschland)' }))

    await waitFor(() =>
      expect(desktopApi.updateUserPreferences).toHaveBeenCalledWith(false, 'de-DE'),
    )
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Date and number format' }).textContent).toBe(
      'Deutsch (Deutschland)',
    )
  })

  it('preserves_region_when_language_changes', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      notificationsEnabled: false,
      formatLocale: 'en-GB',
    })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.updateLanguage.mockResolvedValue({
      theme: 'light',
      language: 'vi',
      notificationsEnabled: false,
      formatLocale: 'en-GB',
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Language' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Tiếng Việt' }))

    await waitFor(() => expect(desktopApi.updateLanguage).toHaveBeenCalledWith('vi'))
    expect(await screen.findByRole('heading', { name: 'Cài đặt' })).toBeTruthy()
    expect(screen.getByText('English (United Kingdom)')).toBeTruthy()
  })

  it('rolls_back_preferences_on_save_failure', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      notificationsEnabled: false,
      formatLocale: null,
    })
    desktopApi.listProfiles.mockResolvedValue([])
    notificationApi.isPermissionGranted.mockResolvedValue(true)
    desktopApi.updateUserPreferences.mockRejectedValue(new Error('save failed'))

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    const notifications = screen.getByRole('switch', {
      name: 'Copy notifications',
    }) as HTMLInputElement
    fireEvent.click(notifications)

    await screen.findByRole('alert')
    expect(notifications.getAttribute('aria-checked')).toBe('false')
  })

  it('does not replay copies made while settings were unavailable after an import', async () => {
    configureHistoryDesktop()
    desktopApi.getSettings.mockRejectedValueOnce(new Error('unavailable'))
    dialogApi.open.mockResolvedValue('C:/Fixtures/import.json')
    desktopApi.importLegacySettings.mockResolvedValue({
      settings: { theme: 'light', language: 'en', notificationsEnabled: true },
      profilesImported: 0,
      historyEventsImported: 0,
    })
    await act(async () => {
      render(<App />)
    })
    const emitCopy = () =>
      desktopApi.onCopyActivity.mock.calls[0][0]({
        profileId: 'profile-1',
        messageKey: 'copiedFile',
        detail: 'report.txt',
      })
    act(emitCopy)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Import settings' }))
    })
    expect(notificationApi.sendNotification).not.toHaveBeenCalled()
    act(emitCopy)
    expect(notificationApi.sendNotification).toHaveBeenCalledTimes(1)
  })

  it('shows a localized OS notification for an enabled successful copy event', async () => {
    let emitCopy: ((event: SyncCopyEvent) => void) | undefined
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'vi',
      notificationsEnabled: true,
      formatLocale: 'en-GB',
    })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.onCopyActivity.mockImplementation((callback: (event: SyncCopyEvent) => void) => {
      emitCopy = callback
      return Promise.resolve(() => {})
    })

    render(<App />)
    await waitFor(() => expect(emitCopy).toBeTruthy())
    act(() =>
      emitCopy?.({
        profileId: 'profile-1',
        messageKey: 'copiedFile',
        detail: 'report.txt',
      }),
    )

    await waitFor(() =>
      expect(notificationApi.sendNotification).toHaveBeenCalledWith({
        title: 'OneSync',
        body: 'Đã sao chép report.txt',
      }),
    )
  })

  it('offers a detected Electron Setup directory for explicit import', async () => {
    const legacySettingsPath = 'C:/Users/Ada/AppData/Roaming/onesync/settings.json'
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(legacySettingsPath)
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.importLegacySettings.mockResolvedValue({
      settings: { theme: 'light', language: 'en' },
      profilesImported: 2,
      historyEventsImported: 3,
      syncStatsImported: true,
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))

    expect(await screen.findByText(legacySettingsPath)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Import previous data' }))

    await waitFor(() =>
      expect(desktopApi.importLegacySettings).toHaveBeenCalledWith(legacySettingsPath),
    )
    expect(dialogApi.open).not.toHaveBeenCalled()
  })

  it('opens the Profiles view from primary navigation', () => {
    render(<App />)

    const profilesButton = screen.getByRole('button', { name: 'Profiles' })

    const navigation = screen.getByRole('navigation')
    const menu = navigation.querySelector('[data-slot="sidebar-menu"]')
    expect(menu?.parentElement).toBe(navigation)
    expect(menu?.querySelectorAll(':scope > [data-slot="sidebar-menu-item"]')).toHaveLength(5)
    expect(profilesButton.getAttribute('data-slot')).toBe('sidebar-menu-button')
    expect(profilesButton.getAttribute('data-active')).toBe('false')
    expect(profilesButton.getAttribute('value')).toBe('profiles')
    fireEvent.click(profilesButton)

    expect(screen.getByRole('heading', { name: 'Profiles' })).toBeTruthy()
    expect(profilesButton.getAttribute('aria-current')).toBe('page')
    expect(profilesButton.getAttribute('data-active')).toBe('true')
    expect(navigation.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
  })

  it('collapses and expands the sidebar while keeping navigation labels accessible', async () => {
    const matchMedia = window.matchMedia.bind(window)
    const media = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((query) =>
        matchMedia(query === '(761px <= width <= 1024px)' ? '(max-width: 0px)' : query),
      )
    try {
      const initial = render(<App />)

      fireEvent.click(screen.getByRole('button', { name: 'Collapse navigation' }))

      expect(
        document.querySelector('.app-frame')?.classList.contains('app-frame--sidebar-collapsed'),
      ).toBe(true)
      expect(screen.getByRole('button', { name: 'Overview' })).toBeTruthy()
      await waitFor(() =>
        expect(window.localStorage.getItem('onesync.ui.sidebarCollapsed')).toBe('true'),
      )

      initial.unmount()
      render(<App />)
      const expand = screen.getByRole('button', { name: 'Expand navigation' })
      expect(expand.getAttribute('aria-expanded')).toBe('false')
      expect(document.getElementById(expand.getAttribute('aria-controls') ?? '')).toBeTruthy()
      fireEvent.click(expand)
      expect(
        document.querySelector('.app-frame')?.classList.contains('app-frame--sidebar-collapsed'),
      ).toBe(false)
    } finally {
      media.mockRestore()
    }
  })

  it('shows a small recent activity list and opens History from its header action', async () => {
    const items = Array.from({ length: 5 }, (_, index) => ({
      eventId: `recent-${index}`,
      time: `2026-11-1${index}T12:00:00.000Z`,
      syncId: 'profile-1',
      syncName: 'Archive',
      level: index === 0 ? 'warning' : 'success',
      operation: index === 0 ? 'sync' : 'copy',
      messageKey: index === 0 ? 'syncStreamMetadataWarning' : 'copiedFile',
      filePath: index === 0 ? '' : `C:/Source/file-${index}.txt`,
      detail: '',
      bytes: index === 0 ? 0 : 12,
    }))
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 5, totalFiles: 5, daysStored: 1 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items,
      summary: { events: 5, files: 4, bytes: 48, unknownByteFiles: 0, issues: 1 },
    } as never)

    const { container } = render(<App />)

    await waitFor(() =>
      expect(container.querySelectorAll('.recent-activity-list > li')).toHaveLength(3),
    )
    expect(
      within(screen.getByRole('list', { name: 'Recent activity' })).getByText(
        /additional file data/,
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View history' }))
    expect(await screen.findByRole('heading', { name: 'History' })).toBeTruthy()
    const warning = await screen.findByRole('row', { name: /additional file data/ })
    expect(
      within(warning).queryByRole('button', { name: /Open file with the default app/ }),
    ).toBeNull()
  })

  it('keeps the active sync spinner outside its status badge', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 1, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([
      {
        profileId: 'profile-1',
        runId: 'run-1',
        phase: 'copying',
        scanned: 1,
        processed: 1,
        total: 2,
        copied: 1,
      },
    ])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'running',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.queryHistory.mockResolvedValue({ items: [] } as never)

    const { container } = render(<App />)

    const syncSpinner = await waitFor(() => {
      const element = container.querySelector(
        '.overview-sync-card__status :is([data-slot=spinner],[data-slot=labeled-spinner])',
      )
      expect(element).toBeTruthy()
      return element
    })
    expect(syncSpinner?.closest('[data-slot=badge]')).toBeNull()
  })

  it('shows a profile spinner outside its badge while files are copying', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 1, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([
      {
        profileId: 'profile-1',
        runId: 'run-1',
        phase: 'copying',
        scanned: 2,
        processed: 1,
        total: 2,
        copied: 1,
      },
    ])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'running',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.queryHistory.mockResolvedValue({ items: [] } as never)

    const { container } = render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))

    const status = await waitFor(() => {
      const element = container.querySelector('.profile-card__status')
      expect(element).toBeTruthy()
      return element
    })
    const spinner = status?.querySelector(':is([data-slot=spinner],[data-slot=labeled-spinner])')
    expect(spinner).toBeTruthy()
    expect(spinner?.parentElement).toBe(status)
    expect(spinner?.closest('.profile-badge')).toBeNull()
  })

  it('does not show a spinner while a profile is steadily monitoring folders', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 1, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([
      {
        profileId: 'profile-1',
        runId: 'run-1',
        phase: 'watching',
        scanned: 1,
        copied: 1,
      },
    ])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'running',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.queryHistory.mockResolvedValue({ items: [] } as never)

    const { container } = render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))

    const status = await waitFor(() => {
      const element = container.querySelector('.profile-card__status')
      expect(element).toBeTruthy()
      return element
    })
    const spinner = status?.querySelector(':is([data-slot=spinner],[data-slot=labeled-spinner])')
    expect(spinner).toBeNull()
    expect(status?.querySelector('.profile-badge')?.textContent).toBe('Monitoring')
  })

  it('keeps the Profiles search and sort toolbar visible for a short list', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.queryHistory.mockResolvedValue({ items: [] } as never)
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))

    expect(await screen.findByRole('heading', { name: 'Archive' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Search and sort profiles' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Search profiles' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Sort profiles' })).toBeTruthy()
  })

  it('keeps_tauri_package_version_separate_from_release_history', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({
      name: 'OneSync',
      version: '0.3.0',
      portable: false,
      developer: 'OneSync Team',
      releaseNotes: [
        {
          version: '1.0.5',
          date: '2026-10-22',
          draft: false,
          title: { en: 'Interface and synchronization fixes', vi: 'Sửa lỗi giao diện và đồng bộ' },
          items: {
            en: ['Default to English while preserving saved language and regional preferences.'],
            vi: [
              'Mặc định dùng tiếng Anh, đồng thời giữ lựa chọn ngôn ngữ và định dạng vùng đã lưu.',
            ],
          },
        },
      ],
    })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: false,
      startInTray: false,
    })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: 'About' }))

    expect(await screen.findByRole('heading', { name: 'OneSync' })).toBeTruthy()
    expect(screen.getByText('Version 0.3.0')).toBeTruthy()
    expect(screen.getByText('Installed mode')).toBeTruthy()
    expect(screen.queryByText('OneSync app data folder')).toBeNull()
    expect(document.querySelector('.about-card')).toBeNull()
    expect(document.querySelector('.about-info-grid')).toBeNull()
    expect(
      screen.getByRole('heading', { name: 'Interface and synchronization fixes' }),
    ).toBeTruthy()
    expect(
      screen.getByText(
        'Default to English while preserving saved language and regional preferences.',
      ),
    ).toBeTruthy()
  })

  it('does not invent About metadata when app information is unavailable', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockRejectedValueOnce(new Error('unavailable'))
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'About' }))
    await screen.findByText('Install mode')
    expect(screen.queryByText('Installed mode')).toBeNull()
    expect(screen.queryByText('Version 0.1.0')).toBeNull()
    expect(screen.getByText('Version Unknown')).toBeTruthy()
  })

  it('does not display data-folder information in About', async () => {
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.7', portable: true })
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'About' }))
    expect(await screen.findByText('Portable mode')).toBeTruthy()
    expect(screen.queryByText('Data folder')).toBeNull()
    expect(screen.queryByText('OneSyncData beside the app')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Help for OneSync' })).toBeNull()
  })

  it('offers a discoverable on-demand sync guide in About', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'About' }))
    const guideToggle = screen.getByRole('button', { name: 'Sync guide' })
    expect(guideToggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(guideToggle)

    expect(await screen.findByRole('heading', { name: 'Quick guide to OneSync' })).toBeTruthy()
    expect(screen.getByText(/OneSync does not copy deletions or empty folders/)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hide sync guide' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('uses the localized sync-mode labels in the Vietnamese guide', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'vi' })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Giới thiệu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hướng dẫn đồng bộ' }))

    expect(
      await screen.findByText(/Một chiều lấy thư mục nguồn làm chuẩn\. Hai chiều kiểm tra/),
    ).toBeTruthy()
    expect(screen.queryByText(/One-way|Two-way/)).toBeNull()
  })

  it('about_renders_unboxed_metadata_and_localized_release_notes', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({
      name: 'OneSync',
      version: '0.3.0',
      portable: false,
      developer: 'OneSync Team',
      releaseNotes: [
        {
          version: '1.0.5',
          date: '2026-10-22',
          draft: false,
          title: { en: 'Interface and synchronization fixes', vi: 'Sửa lỗi giao diện và đồng bộ' },
          items: {
            en: ['Default to English while preserving saved language and regional preferences.'],
            vi: [
              'Mặc định dùng tiếng Anh, đồng thời giữ lựa chọn ngôn ngữ và định dạng vùng đã lưu.',
            ],
          },
        },
      ],
    })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'vi' })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Giới thiệu' }))

    expect(
      await screen.findByRole('heading', { name: 'Sửa lỗi giao diện và đồng bộ' }),
    ).toBeTruthy()
    expect(screen.queryByText('Thư mục dữ liệu ứng dụng OneSync')).toBeNull()
    expect(
      screen.getByText(
        'Mặc định dùng tiếng Anh, đồng thời giữ lựa chọn ngôn ngữ và định dạng vùng đã lưu.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('Phiên bản 0.3.0')).toBeTruthy()
  })

  it('keeps_about_metadata_when_dashboard_stats_fail', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({
      name: 'OneSync',
      version: '0.3.0',
      portable: false,
      developer: 'OneSync Team',
      releaseNotes: [
        {
          version: '1.0.5',
          date: '2026-10-22',
          draft: false,
          title: { en: 'Interface and synchronization fixes', vi: 'Sửa lỗi giao diện và đồng bộ' },
          items: { en: ['A release item'], vi: ['Một ghi chú phát hành'] },
        },
      ],
    })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockRejectedValue(new Error('dashboard unavailable'))
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'About' }))

    expect(await screen.findByText('Installed mode')).toBeTruthy()
    expect(
      screen.getByRole('heading', { name: 'Interface and synchronization fixes' }),
    ).toBeTruthy()
  })

  it('opens profile creation from the Overview first-run card', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)

    await screen.findByRole('heading', { name: 'No profiles configured' })
    fireEvent.click(await screen.findByRole('button', { name: 'Add profile' }))
    expect(await screen.findByRole('heading', { name: 'Create profile' })).toBeTruthy()
    expect((screen.getByLabelText('Profile name') as HTMLInputElement).placeholder).toBe(
      'e.g., Work backup',
    )
    expect((screen.getByLabelText('Source folder') as HTMLInputElement).placeholder).toBe(
      'Choose or enter a folder path',
    )
    expect((screen.getByLabelText('Destination folder') as HTMLInputElement).placeholder).toBe(
      'Choose or enter a folder path',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))

    expect(screen.getByRole('button', { name: 'Add profile' })).toBeTruthy()
  })

  it.each([
    [
      'en',
      'A file from the source can overwrite a file at the same path in the destination, even if the destination copy is newer.',
    ],
    [
      'vi',
      'Tệp từ thư mục nguồn có thể ghi đè tệp ở cùng đường dẫn trong thư mục đích, ngay cả khi bản ở thư mục đích mới hơn.',
    ],
  ] as const)(
    'explains one-way overwrites beside the mode control in %s',
    async (locale, warning) => {
      desktopApi.isDesktopRuntime.mockReturnValue(true)
      desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.0' })
      desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
      desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: locale })
      desktopApi.listProfiles.mockResolvedValue([])
      render(<App />)

      fireEvent.click(await screen.findByRole('button', { name: t(locale, 'nav.profiles') }))
      const add = await screen.findByRole<HTMLButtonElement>('button', {
        name: t(locale, 'button.add_profile'),
      })
      await waitFor(() => expect(add.disabled).toBe(false))
      fireEvent.click(add)
      const mode = await screen.findByRole('combobox', { name: t(locale, 'dialog.mode') })
      const notice = screen.getByText(warning)
      expect(mode.getAttribute('aria-describedby')?.split(' ')).toContain(notice.id)

      fireEvent.click(mode)
      fireEvent.click(
        await screen.findByRole('option', { name: t(locale, 'profile.mode_two_way') }),
      )
      expect(screen.queryByText(warning)).toBeNull()
    },
  )

  it('creates a profile with selected folders and all sync options', async () => {
    const profile = {
      id: 'profile-1',
      name: 'Archive',
      source: 'C:/Source',
      destination: 'D:/Destination',
      mode: 'one-way' as const,
      status: 'idle' as const,
      includeSubfolders: true,
      exclusions: 'node_modules, .git, Thumbs.db, *.tmp',
      includePatterns: '',
      maxFileSizeMB: 0,
      includeHidden: false,
      conflictPolicy: 'newest' as const,
      compareMode: 'fast' as const,
      autoStart: false,
      maxConcurrentFiles: 8,
    }
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
    })
    desktopApi.listProfiles.mockResolvedValueOnce([]).mockResolvedValueOnce([profile])
    desktopApi.createProfile.mockResolvedValue(profile)
    dialogApi.open.mockResolvedValueOnce('C:/Source').mockResolvedValueOnce('D:/Destination')

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    await screen.findByRole('button', { name: 'Add profile' })
    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: 'Add profile' }) as HTMLButtonElement).disabled,
      ).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Archive' } })
    for (const label of ['Source folder', 'Destination folder']) {
      const input = screen.getByRole('textbox', { name: label })
      const browse = screen.getByRole('button', { name: `Browse for ${label.toLowerCase()}` })
      expect(input.closest('[data-slot="input-group"]')).toBe(
        browse.closest('.profile-folder-field'),
      )
      expect(browse.closest('[data-slot="input-group-addon"]')?.getAttribute('data-align')).toBe(
        'inline-end',
      )
      fireEvent.click(browse)
    }
    await waitFor(() => {
      expect((screen.getByLabelText('Source folder') as HTMLInputElement).value).toBe('C:/Source')
      expect((screen.getByLabelText('Destination folder') as HTMLInputElement).value).toBe(
        'D:/Destination',
      )
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    await waitFor(() =>
      expect(desktopApi.createProfile).toHaveBeenCalledWith({
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        includeSubfolders: true,
        exclusions: 'node_modules, .git, Thumbs.db, *.tmp',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      }),
    )
    expect(await screen.findByRole('heading', { name: 'Archive' })).toBeTruthy()
  })

  it('updates a saved profile through the desktop service', async () => {
    const profile = {
      id: 'profile-1',
      name: 'Archive',
      source: 'C:/Source',
      destination: 'D:/Destination',
      mode: 'one-way' as const,
      status: 'idle' as const,
      includeSubfolders: true,
      exclusions: '',
      includePatterns: '',
      maxFileSizeMB: 0,
      includeHidden: false,
      conflictPolicy: 'newest' as const,
      compareMode: 'fast' as const,
      autoStart: false,
      maxConcurrentFiles: 8,
    }
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
    })
    desktopApi.listProfiles.mockResolvedValue([profile])
    desktopApi.updateProfile.mockResolvedValue({ ...profile, name: 'Archive 2026' })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Archive' }))
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Basics' }), { button: 0 })
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Archive 2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    await waitFor(() =>
      expect(desktopApi.updateProfile).toHaveBeenCalledWith(
        'profile-1',
        expect.objectContaining({
          name: 'Archive 2026',
          source: 'C:/Source',
          destination: 'D:/Destination',
        }),
      ),
    )
  })

  it('deletes a saved profile only after confirmation', async () => {
    const profile = {
      id: 'profile-1',
      name: 'Archive',
      source: 'C:/Source',
      destination: 'D:/Destination',
      mode: 'one-way' as const,
      status: 'idle' as const,
      includeSubfolders: true,
      exclusions: '',
      includePatterns: '',
      maxFileSizeMB: 0,
      includeHidden: false,
      conflictPolicy: 'newest' as const,
      compareMode: 'fast' as const,
      autoStart: false,
      maxConcurrentFiles: 8,
    }
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
    })
    desktopApi.listProfiles.mockResolvedValue([profile])
    desktopApi.getSyncStatus.mockResolvedValue([])
    let resolveDeleteProfile!: () => void
    desktopApi.deleteProfile.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveDeleteProfile = resolve
      }),
    )

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    const deleteTrigger = await screen.findByRole('button', { name: 'Delete Archive' })
    expect(
      deleteTrigger.closest('[data-slot="card"]')?.querySelector('[data-slot="card-content"]'),
    ).toBeTruthy()
    fireEvent.click(deleteTrigger)

    const alertDialog = screen.getByRole('alertdialog')
    const description = document.getElementById(alertDialog.getAttribute('aria-describedby')!)
    expect(description?.textContent).toContain('Your folders, files, and sync history will stay.')
    const cancelDelete = within(alertDialog).getByRole('button', { name: 'Cancel' })
    expect(document.activeElement).toBe(cancelDelete)
    fireEvent.click(cancelDelete)
    await waitFor(() => expect(document.activeElement).toBe(deleteTrigger))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(desktopApi.deleteProfile).not.toHaveBeenCalled()

    fireEvent.click(deleteTrigger)

    expect(
      screen.getByText('Delete Archive? Your folders, files, and sync history will stay.'),
    ).toBeTruthy()
    expect(desktopApi.deleteProfile).not.toHaveBeenCalled()
    const confirmDelete = screen.getByRole('button', { name: 'Delete profile' })
    expect(confirmDelete.getAttribute('data-destructive-action')).toBe('true')
    expect(confirmDelete.getAttribute('data-variant')).toBe('destructive')
    fireEvent.click(confirmDelete)
    const deletingButton = screen.getByRole('button', { name: 'Deleting…' }) as HTMLButtonElement
    expect(deletingButton.disabled).toBe(true)
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(desktopApi.deleteProfile).toHaveBeenCalledTimes(1)
    resolveDeleteProfile()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add profile' })),
    )

    await waitFor(() => expect(desktopApi.deleteProfile).toHaveBeenCalledWith('profile-1'))
  })

  it('describes profile deletion failures and keeps the retry action available', async () => {
    const profile = {
      id: 'profile-1',
      name: 'Archive',
      source: 'C:/Source',
      destination: 'D:/Destination',
      mode: 'one-way' as const,
      status: 'idle' as const,
      includeSubfolders: true,
      exclusions: '',
      includePatterns: '',
      maxFileSizeMB: 0,
      includeHidden: false,
      conflictPolicy: 'newest' as const,
      compareMode: 'fast' as const,
      autoStart: false,
      maxConcurrentFiles: 4,
    }
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([profile])
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.deleteProfile.mockRejectedValueOnce(new Error('permission denied'))

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Archive' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete profile' }))

    const deletionAlert = await screen.findByRole('alert')
    expect(deletionAlert.textContent).toBe('Profile could not be deleted. Try again.')
    expect(screen.getByRole('button', { name: 'Delete profile' })).toBeTruthy()
    expect(screen.queryByText('Importing')).toBeNull()
  })

  it('queries and renders a server-paged History result', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      formatLocale: 'de-DE',
    })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Archive',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.queryHistory.mockResolvedValue({
      items: [
        {
          eventId: 'history-1',
          time: '2026-04-05T06:07:08Z',
          syncId: 'profile-1',
          syncName: 'Archive',
          level: 'success',
          operation: 'copy',
          messageKey: 'copiedFile',
          filePath: 'C:/Source/report.txt',
          bytes: 1.5 * 1024 ** 3,
        },
      ],
      summary: { events: 1, files: 1, bytes: 1.5 * 1024 ** 3, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 1,
      firstItem: 1,
      lastItem: 1,
    })

    const { container } = render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))

    expect(screen.queryByText('Search', { exact: true })).toBeNull()
    const historyFileButton = await screen.findByRole('button', {
      name: 'Open file with the default app: C:/Source/report.txt',
    })
    expect(historyFileButton.textContent).toContain('report.txt')
    expect(screen.getByRole('button', { name: 'History actions' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show full path' })).toBeNull()
    fireEvent.focus(historyFileButton)
    expect((await screen.findByRole('tooltip')).textContent).toBe('C:/Source/report.txt')
    expect(screen.getByText('Copied file')).toBeTruthy()
    expect(
      within(container.querySelector<HTMLElement>('.history-pagination')!).getByText(
        'Showing 1–1 of 1',
      ),
    ).toBeTruthy()
    expect(screen.getByText('1,5 GB copied')).toBeTruthy()
    expect(screen.getByText('1,5 GB')).toBeTruthy()
    expect(container.querySelector('th[aria-sort="descending"]')?.textContent).toContain('Time')
    const fileResizer = screen.getByRole('separator', { name: 'Resize the File column' })
    fireEvent.keyDown(fileResizer, { key: 'ArrowRight' })
    expect(
      JSON.parse(window.localStorage.getItem('onesync.ui.historyColumnWidths') ?? '{}').file,
    ).toBe(176)
    expect(container.querySelectorAll('.history-table-scroll thead button')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Sort' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Sort by' }))
    fireEvent.click(await screen.findByRole('option', { name: 'File' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Order' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Ascending' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply sort' }))
    await waitFor(() =>
      expect(
        container.querySelector('th[data-history-column="file"][aria-sort="ascending"]'),
      ).toBeTruthy(),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    expect(screen.queryByRole('switch', { name: 'Include activity without a profile' })).toBeNull()
    fireEvent.click(screen.getByRole('combobox', { name: 'History profile filter' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Archive' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Help for Include activity without a profile' }),
    )
    expect(
      screen.getByText(
        'When a profile is selected, also show matching activity that has no profile assigned.',
      ),
    ).toBeTruthy()
    const includeUnassignedSwitch = screen.getByRole('switch', {
      name: 'Include activity without a profile',
    }) as HTMLInputElement
    expect(includeUnassignedSwitch.disabled).toBe(false)
    fireEvent.click(includeUnassignedSwitch)
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await waitFor(() =>
      expect(desktopApi.queryHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncId: 'profile-1' }),
        expect.objectContaining({ includeUnassigned: true }),
      ),
    )

    fireEvent.keyDown(screen.getByRole('button', { name: 'History actions' }), {
      key: 'Enter',
    })
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Spacious' }))
    expect(container.querySelector('.history-page')?.getAttribute('data-history-density')).toBe(
      'spacious',
    )
    expect(container.querySelector('.history-profile-name-wrap')?.textContent).toBe('Archive')
    expect(
      container.querySelector('.history-file-open--wrap .history-file-path-label--wrap')
        ?.textContent,
    ).toBe('report.txt')
    expect(window.localStorage.getItem('onesync.ui.historyDensity')).toBe('spacious')
  })

  it('renders History pagination when the result is empty', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '1.0.5', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 0,
      firstItem: 0,
      lastItem: 0,
    })

    const { container } = render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))

    expect(await screen.findByText('No history events yet.')).toBeTruthy()
    const pagination = container.querySelector('.page-content--history .history-pagination')
    expect(pagination).toBeTruthy()
    expect(pagination?.parentElement?.classList.contains('history-page')).toBe(true)
    expect(pagination?.querySelector('.page-navigation')).toBeNull()
  })

  async function historyDeletionMenuItem() {
    fireEvent.keyDown(screen.getByRole('button', { name: 'History actions' }), { key: 'Enter' })
    const item = await screen.findByRole('menuitem', { name: 'Clear history' })
    await waitFor(() => expect(item.getAttribute('aria-disabled')).not.toBe('true'))
    return item
  }

  it('requires_confirmation_before_deleting_history', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [
        {
          eventId: 'history-delete-1',
          time: '2026-04-05T06:07:08Z',
          syncId: null,
          syncName: null,
          level: 'success',
          messageKey: 'copiedFile',
          filePath: 'C:/Source/report.txt',
          bytes: 12,
        },
      ],
      summary: { events: 1, files: 1, bytes: 12, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 1,
      firstItem: 1,
      lastItem: 1,
    })
    desktopApi.previewHistoryDeletion.mockImplementation(async (scope) => ({
      scope,
      count: 1,
      throughId: '12',
    }))
    desktopApi.deleteHistory.mockResolvedValue({ deleted: 1, legacyCleanup: 'failed' })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByText('report.txt')).toBeTruthy()
    fireEvent.click(await historyDeletionMenuItem())
    fireEvent.click(screen.getByRole('combobox', { name: 'History deletion period' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Any date' }))
    expect(screen.getByRole('combobox', { name: 'History deletion period' }).textContent).toContain(
      'Any date',
    )

    await waitFor(() => expect(desktopApi.previewHistoryDeletion).toHaveBeenCalled())
    const startDeletion = screen.getByRole('button', { name: 'Review deletion' })
    expect(startDeletion.getAttribute('data-destructive-action')).toBe('true')
    fireEvent.click(startDeletion)
    expect(desktopApi.deleteHistory).not.toHaveBeenCalled()
    const confirmDeletion = screen.getByRole('button', { name: 'Delete history' })
    expect(confirmDeletion.getAttribute('data-destructive-action')).toBe('true')
    fireEvent.click(confirmDeletion)

    await waitFor(() =>
      expect(desktopApi.deleteHistory).toHaveBeenCalledWith({
        scope: {
          startMs: null,
          endExclusiveMs: null,
          types: ['success', 'warning', 'error', 'info'],
        },
        count: 1,
        throughId: '12',
      }),
    )
    expect(await screen.findByText(/Deleted 1 history events/)).toBeTruthy()
    expect(screen.getByText(/legacy History file could not be removed/)).toBeTruthy()
    expect(screen.queryByText('History could not be deleted.')).toBeNull()
  })

  it('previews_history_deletion_before_enabling_delete', async () => {
    const localStart = new Date()
    localStart.setHours(0, 0, 0, 0)
    const nextLocalStart = new Date(localStart)
    nextLocalStart.setDate(nextLocalStart.getDate() + 1)
    nextLocalStart.setHours(0, 0, 0, 0)
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [
        {
          eventId: 'history-delete-preview',
          time: '2026-11-14T04:00:00.000Z',
          syncId: null,
          syncName: null,
          level: 'success',
          operation: 'copy',
          messageKey: 'copiedFile',
          message: 'Fixture copied',
          copied: 1,
          bytes: 5,
          filePath: null,
        },
      ],
      summary: { events: 1, files: 1, bytes: 5, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 0,
      firstItem: 0,
      lastItem: 0,
    })
    desktopApi.previewHistoryDeletion.mockImplementation(async (scope) => ({
      scope,
      count: 0,
      throughId: '0',
    }))

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    fireEvent.click(await historyDeletionMenuItem())
    fireEvent.click(screen.getByRole('combobox', { name: 'History deletion period' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Today' }))

    await waitFor(() =>
      expect(desktopApi.previewHistoryDeletion).toHaveBeenCalledWith({
        startMs: localStart.getTime(),
        endExclusiveMs: nextLocalStart.getTime(),
        types: ['success', 'warning', 'error', 'info'],
      }),
    )
    expect(
      (screen.getByRole('button', { name: 'Review deletion' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('refreshes history after deletion without resetting cumulative copies', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats
      .mockResolvedValueOnce({ filesToday: 1, totalFiles: 1, daysStored: 1 })
      .mockResolvedValue({ filesToday: 1, totalFiles: 1, daysStored: 0 })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    const historyBeforeDeletion = {
      items: [
        {
          eventId: 'history-delete-confirm',
          time: '2026-11-14T04:00:00.000Z',
          syncId: null,
          syncName: null,
          level: 'success',
          operation: 'copy',
          messageKey: 'copiedFile',
          message: 'Fixture copied',
          copied: 1,
          bytes: 5,
          filePath: null,
        },
      ],
      summary: { events: 1, files: 1, bytes: 5, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 0,
      firstItem: 0,
      lastItem: 0,
    }
    const emptyHistory = {
      ...historyBeforeDeletion,
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
      totalPages: 0,
      firstItem: 0,
      lastItem: 0,
    }
    desktopApi.queryHistory
      .mockResolvedValueOnce(historyBeforeDeletion)
      .mockResolvedValueOnce(historyBeforeDeletion)
      .mockResolvedValue(emptyHistory)
    desktopApi.previewHistoryDeletion.mockImplementation(async (scope) => ({
      scope,
      count: 1,
      throughId: '12',
    }))
    desktopApi.deleteHistory.mockResolvedValue({ deleted: 1, legacyCleanup: 'notNeeded' })

    const { container } = render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    fireEvent.click(await historyDeletionMenuItem())
    fireEvent.click(screen.getByRole('combobox', { name: 'History deletion period' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Any date' }))
    const deleteSelection = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Review deletion',
    })
    await waitFor(() => expect(deleteSelection.disabled).toBe(false))
    fireEvent.click(deleteSelection)
    const callsBeforeConfirmation = desktopApi.queryHistory.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Delete history' }))

    await waitFor(() =>
      expect(desktopApi.queryHistory.mock.calls.length).toBeGreaterThan(callsBeforeConfirmation),
    )
    await waitFor(() => expect(desktopApi.getDashboardStats).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }))
    await waitFor(() =>
      expect(
        container.querySelectorAll('.dashboard-metric-card')[2]?.querySelector('dd')?.textContent,
      ).toContain('1'),
    )
    expect(
      container.querySelectorAll('.dashboard-metric-card')[3]?.querySelector('dd')?.textContent,
    ).toContain('1')
  })

  it('opens_recorded_history_files', async () => {
    const filePath = 'C:/Source/report.txt'
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [
        {
          eventId: 'history-open-1',
          time: '2026-04-05T06:07:08Z',
          syncId: 'profile-1',
          syncName: 'Archive',
          level: 'success',
          operation: 'copy',
          messageKey: 'copiedFile',
          filePath,
          bytes: 12,
        },
      ],
      summary: { events: 1, files: 1, bytes: 12, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 1,
      firstItem: 1,
      lastItem: 1,
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    fireEvent.click(
      await screen.findByRole('button', { name: `Open file with the default app: ${filePath}` }),
    )

    await waitFor(() => expect(desktopApi.openSyncedFile).toHaveBeenCalledWith(filePath))
  })

  it('opens_data_folder_from_settings', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.openDataFolder.mockResolvedValue(undefined)

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open data folder' }))

    await waitFor(() => expect(desktopApi.openDataFolder).toHaveBeenCalled())
  })

  it('localizes History filters and table labels using the saved Vietnamese locale', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'vi' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [
        {
          eventId: 'history-vi',
          time: '2026-04-05T06:07:08Z',
          syncId: null,
          syncName: null,
          level: 'info',
          filePath: null,
          bytes: null,
        },
      ],
      summary: { events: 1, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 1,
      firstItem: 1,
      lastItem: 1,
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Lịch sử' }))

    expect(await screen.findByRole('heading', { name: 'Lịch sử' })).toBeTruthy()
    await waitFor(() =>
      expect(document.querySelector('.history-table-scroll tbody tr')).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Lọc' }))
    expect(screen.getByRole('searchbox', { name: 'Tìm kiếm lịch sử' })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: /Thời gian/ })).toBeTruthy()
    expect(
      await within(document.querySelector<HTMLElement>('.history-pagination')!).findByText(
        'Đang hiển thị 1–1 / 1',
      ),
    ).toBeTruthy()
  })

  it('renders History timestamps as semantic time values', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [
        {
          eventId: 'history-time',
          time: '2026-04-05T06:07:08Z',
          syncId: null,
          syncName: null,
          level: 'info',
          operation: 'sync',
          messageKey: 'legacyNotice',
          message: 'Imported event',
          filePath: null,
          bytes: null,
        },
      ],
      summary: { events: 1, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 1,
      firstItem: 1,
      lastItem: 1,
    } as never)

    const { container } = render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))

    await waitFor(() => expect(container.querySelector('.history-time-cell')).toBeTruthy())
    expect(container.querySelector('.history-time-cell')?.tagName).toBe('TIME')
    expect(container.querySelector('.history-time-cell')?.getAttribute('datetime')).toBe(
      '2026-04-05T06:07:08Z',
    )
  })

  it('requests the next History page from the backend', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
    })
    desktopApi.listProfiles.mockResolvedValue([])
    const makePage = (page: number, eventId: string) => ({
      items: [
        {
          eventId,
          time: '2026-04-05T06:07:08Z',
          syncId: 'profile-1',
          syncName: 'Archive',
          level: 'success',
          filePath: `C:/Source/${eventId}.txt`,
          bytes: 12,
        },
      ],
      summary: { events: 26, files: 26, bytes: 312, unknownByteFiles: 0, issues: 0 },
      page,
      limit: 25,
      sortKey: 'time',
      sortDirection: 'desc' as const,
      totalPages: 2,
      firstItem: page === 1 ? 1 : 26,
      lastItem: page === 1 ? 25 : 26,
    })
    desktopApi.queryHistory
      .mockResolvedValueOnce({
        items: [],
        summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
        page: 1,
        limit: 5,
        sortKey: 'time',
        sortDirection: 'desc',
        totalPages: 1,
        firstItem: 0,
        lastItem: 0,
      })
      .mockResolvedValueOnce(makePage(1, 'report-first'))
      .mockResolvedValueOnce(makePage(2, 'report-last'))
      .mockResolvedValue(makePage(1, 'report-first-again'))

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByText('report-first.txt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    expect(await screen.findByText('report-last.txt')).toBeTruthy()
    await waitFor(() =>
      expect(desktopApi.queryHistory).toHaveBeenLastCalledWith(
        { level: null, syncId: null, query: '', from: null, to: null },
        { page: 2, limit: 50, sortKey: 'time', sortDirection: 'desc', includeUnassigned: false },
      ),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(await screen.findByText('report-first-again.txt')).toBeTruthy()
    await waitFor(() =>
      expect(desktopApi.queryHistory).toHaveBeenLastCalledWith(expect.anything(), {
        page: 1,
        limit: 50,
        sortKey: 'time',
        sortDirection: 'desc',
        includeUnassigned: false,
      }),
    )

    fireEvent.input(screen.getByRole('textbox', { name: 'Page number' }), {
      target: { value: '2' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Go to page' }))
    await waitFor(() =>
      expect(desktopApi.queryHistory).toHaveBeenLastCalledWith(expect.anything(), {
        page: 2,
        limit: 50,
        sortKey: 'time',
        sortDirection: 'desc',
        includeUnassigned: false,
      }),
    )

    fireEvent.click(screen.getByRole('combobox', { name: 'History page size' }))
    fireEvent.click(await screen.findByRole('option', { name: '25 rows' }))
    await waitFor(() =>
      expect(desktopApi.queryHistory).toHaveBeenLastCalledWith(expect.anything(), {
        page: 1,
        limit: 25,
        sortKey: 'time',
        sortDirection: 'desc',
        includeUnassigned: false,
      }),
    )
  })

  it('sends the localized History activity key with a translated search', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: false })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getDashboardStats.mockResolvedValue({ filesToday: 0, totalFiles: 0, daysStored: 0 })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'vi',
      lastSyncRunId: null,
      imported: null,
    })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.queryHistory.mockResolvedValue({
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      totalPages: 1,
      firstItem: 0,
      lastItem: 0,
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Lịch sử' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Lọc' }))
    const search = await screen.findByRole('searchbox', { name: 'Tìm kiếm lịch sử' })
    fireEvent.change(search, { target: { value: 'Đã sao chép tệp' } })
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng bộ lọc' }))

    await waitFor(() =>
      expect(desktopApi.queryHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: 'Đã sao chép tệp', localizedMessageKeys: ['copiedFile'] }),
        expect.objectContaining({ page: 1, includeUnassigned: false }),
      ),
    )
  })

  it('offers a run action for a saved profile', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
    })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Work backup',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
      },
    ])
    desktopApi.runSyncProfile.mockResolvedValue({
      scanned: 1,
      copied: 1,
      unchanged: 0,
      timestampUpdated: 0,
      skipped: 0,
      errors: 1,
      cancelled: false,
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Run sync for Work backup' }))

    await waitFor(() => expect(desktopApi.runSyncProfile).toHaveBeenCalledWith('profile-1'))
    expect(
      await screen.findByText('Sync finished with issues: 1 copied, 1 file errors'),
    ).toBeTruthy()
  })

  it('keeps manual runs, pauses and results independent while another profile is watching', async () => {
    configureHistoryDesktop()
    desktopApi.listProfiles.mockResolvedValue(
      ['Archive', 'Work'].map((name) => ({
        id: name,
        name,
        source: `C:/${name}`,
        destination: `D:/${name}`,
        mode: 'one-way',
        status: 'idle',
      })),
    )
    function deferred<T>() {
      let resolve!: (value: T) => void
      const promise = new Promise<T>((done) => {
        resolve = done
      })
      return { promise, resolve }
    }
    const archive = deferred<unknown>()
    const work = deferred<unknown>()
    const stop = deferred<boolean>()
    desktopApi.runSyncProfile.mockReturnValueOnce(archive.promise).mockReturnValueOnce(work.promise)
    desktopApi.stopSyncProfile.mockReturnValueOnce(stop.promise)
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Run sync for Archive' }))
    await waitFor(() => expect(desktopApi.runSyncProfile).toHaveBeenCalledWith('Archive'))
    act(() =>
      desktopApi.onSyncProgress.mock.calls[0][0]({
        profileId: 'Archive',
        runId: 'run-a',
        phase: 'watching',
        scanned: 1,
        copied: 1,
      }),
    )
    const startWork = screen.getByRole('button', { name: 'Run sync for Work' })
    expect(startWork.hasAttribute('disabled')).toBe(false)
    fireEvent.click(startWork)
    await waitFor(() => expect(desktopApi.runSyncProfile).toHaveBeenCalledWith('Work'))
    const pauseArchive = screen.getByRole('button', { name: 'Pause sync for Archive' })
    fireEvent.click(pauseArchive)
    await waitFor(() => expect(desktopApi.stopSyncProfile).toHaveBeenCalledWith('Archive'))
    await act(async () => work.resolve({ copied: 2, unchanged: 0, skipped: 0, errors: 0 }))
    expect(pauseArchive.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText('Sync complete: 2 copied, 0 unchanged, 0 skipped')).toBeTruthy()
    await act(async () => {
      stop.resolve(true)
      archive.resolve({ cancelled: true })
      desktopApi.onSyncProgress.mock.calls[0][0]({
        profileId: 'Archive',
        runId: 'run-a',
        phase: 'cancelled',
      })
    })
    expect(screen.getByRole('button', { name: 'Resume sync for Archive' })).toBeTruthy()
    expect(screen.getByText('Sync cancelled')).toBeTruthy()
    expect(screen.getByText('Sync complete: 2 copied, 0 unchanged, 0 skipped')).toBeTruthy()
  })

  it('pauses an active profile and offers resume after cancellation', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
    })
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Work backup',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
      },
    ])
    let resolveRun!: (summary: {
      scanned: number
      copied: number
      unchanged: number
      timestampUpdated: number
      skipped: number
      cancelled: boolean
    }) => void
    desktopApi.runSyncProfile.mockReturnValue(
      new Promise((resolve) => {
        resolveRun = resolve
      }),
    )
    desktopApi.stopSyncProfile.mockResolvedValue(true)

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Run sync for Work backup' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pause sync for Work backup' }))

    await waitFor(() => expect(desktopApi.stopSyncProfile).toHaveBeenCalledWith('profile-1'))
    resolveRun({
      scanned: 0,
      copied: 0,
      unchanged: 0,
      timestampUpdated: 0,
      skipped: 0,
      cancelled: true,
    })
    expect(await screen.findByText('Sync cancelled')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Resume sync for Work backup' })).toBeTruthy()
    expect(screen.getByText('Paused')).toBeTruthy()

    desktopApi.runSyncProfile.mockResolvedValueOnce({
      scanned: 1,
      copied: 1,
      unchanged: 0,
      timestampUpdated: 0,
      skipped: 0,
      cancelled: false,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Resume sync for Work backup' }))

    await waitFor(() => expect(desktopApi.runSyncProfile).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('Sync complete: 1 copied, 0 unchanged, 0 skipped')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Resume sync for Work backup' })).toBeNull()
  })

  it('releases profile actions when a cancelled run arrives over a stale running profile', async () => {
    let emitProgress: ((event: SyncProgressEvent) => void) | undefined
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 1, running: 1, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.getSyncStatus.mockResolvedValue([])
    desktopApi.getLegacySettingsPath.mockResolvedValue(null)
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'profile-1',
        name: 'Work backup',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'running',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 8,
      },
    ])
    desktopApi.onSyncProgress.mockImplementation((callback: (event: SyncProgressEvent) => void) => {
      emitProgress = callback
      return Promise.resolve(() => {})
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Profiles' }))

    const editButton = await screen.findByRole('button', { name: 'Edit Work backup' })
    const deleteButton = screen.getByRole('button', { name: 'Delete Work backup' })
    expect((editButton as HTMLButtonElement).disabled).toBe(true)
    expect((deleteButton as HTMLButtonElement).disabled).toBe(true)

    act(() =>
      emitProgress?.({
        profileId: 'profile-1',
        runId: 'run-1',
        scanId: 1,
        phase: 'cancelled',
        scanned: 1,
        processed: 1,
        total: 1,
        copied: 0,
        unchanged: 0,
        timestampUpdated: 0,
        skipped: 0,
        filtered: 0,
        oversized: 0,
        errors: 0,
        bytesCopied: 0,
        watchersDegraded: 0,
      }),
    )

    expect(await screen.findByRole('button', { name: 'Resume sync for Work backup' })).toBeTruthy()
    await waitFor(() => {
      expect((editButton as HTMLButtonElement).disabled).toBe(false)
      expect((deleteButton as HTMLButtonElement).disabled).toBe(false)
    })
    expect(screen.getByText('Paused')).toBeTruthy()
  })

  it('imports a selected legacy settings file and reports imported profiles', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus
      .mockResolvedValueOnce({ profiles: 0, running: 0, lastUpdated: null })
      .mockResolvedValueOnce({ profiles: 1, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
    })
    desktopApi.listProfiles.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: 'profile-1',
        name: 'Work backup',
        source: 'C:/Source',
        destination: 'D:/Destination',
        mode: 'one-way',
        status: 'idle',
      },
    ])
    dialogApi.open.mockResolvedValue('C:/OneSyncData/settings.json')
    desktopApi.importLegacySettings.mockResolvedValue({
      settings: {
        theme: 'dark',
        language: 'vi',
        lastSyncRunId: null,
        imported: null,
      },
      profilesImported: 1,
      historyEventsImported: 5,
      syncStatsImported: false,
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(screen.getByRole('heading', { name: 'Import old data' })).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Import settings' }))

    expect(dialogApi.open).toHaveBeenCalled()
    expect(
      await screen.findByText(
        'Đã nhập cài đặt, 1 hồ sơ và 5 sự kiện lịch sử. Bộ đếm: đã giữ lại bộ đếm đồng bộ.',
      ),
    ).toBeTruthy()
    expect(desktopApi.importLegacySettings).toHaveBeenCalledWith('C:/OneSyncData/settings.json')
  })

  it('reports a partial legacy import, refreshes profiles, and offers the same file for retry', async () => {
    configureHistoryDesktop()
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    const sourcePath = 'C:/Legacy/settings.json'
    dialogApi.open.mockResolvedValue(sourcePath)
    desktopApi.importLegacySettings.mockResolvedValue({
      settings: { theme: 'light', language: 'en' },
      profilesImported: 1,
      historyEventsImported: 2,
      syncStatsImported: false,
      historyImportIncomplete: true,
      lifecycleApplyFailed: true,
      historyRowsRejected: 2,
      historyJsonRowsAlreadyProcessed: 1,
      syncStatsStatus: 'failed',
    })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    desktopApi.listProfiles.mockRejectedValueOnce(new Error('refresh failed after import'))
    fireEvent.click(await screen.findByRole('button', { name: 'Import settings' }))
    expect(await screen.findByText(/Invalid history entries skipped: 2/)).toBeTruthy()
    expect(screen.getByText(/saved sync totals could not be imported/)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain(
      'The launch-at-sign-in preference was saved but could not be applied.',
    )
    expect(screen.getByText(/JSON history entries already processed: 1/)).toBeTruthy()

    expect(
      await screen.findByText(/Settings were saved.*History could not be fully imported/),
    ).toBeTruthy()
    expect(screen.queryByText('Settings import failed')).toBeNull()
    expect(desktopApi.listProfiles.mock.calls.length).toBeGreaterThan(1)

    fireEvent.click(await screen.findByRole('button', { name: 'Import previous data' }))
    await waitFor(() => expect(desktopApi.importLegacySettings).toHaveBeenCalledTimes(2))
    expect(desktopApi.importLegacySettings).toHaveBeenLastCalledWith(sourcePath)
  })

  it('keeps imported preferences when the original startup settings arrive late', async () => {
    configureHistoryDesktop()
    let finish!: (snapshot: SettingsSnapshot) => void
    const oldSettings = await desktopApi.getSettings()
    desktopApi.getSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    dialogApi.open.mockResolvedValue('C:/Fixtures/import.json')
    desktopApi.importLegacySettings.mockResolvedValue({
      settings: { ...oldSettings, language: 'vi' },
      profilesImported: 0,
      historyEventsImported: 0,
    })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Import settings' }))
    await screen.findByRole('heading', { name: 'Cài đặt' })
    await act(async () => finish(oldSettings))
    expect(screen.getByRole('heading', { name: 'Cài đặt' })).toBeTruthy()
  })

  it('groups Remote access separately from Appearance in Settings', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    const appearance = screen.getByRole('region', { name: 'Appearance' })
    const remoteAccess = screen.getByRole('region', { name: 'Remote access' })
    expect(within(appearance).getByRole('combobox', { name: 'Theme' })).toBeTruthy()
    expect(within(remoteAccess).getByRole('switch', { name: 'Remote access' })).toBeTruthy()
    expect(within(remoteAccess).getByRole('heading', { name: 'Remote accounts' })).toBeTruthy()
    expect(
      appearance.compareDocumentPosition(remoteAccess) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('switches the shadcn theme from Settings', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    const { container } = render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('combobox', { name: 'Theme' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Dark' }))

    expect(container.querySelector('[data-theme="dark"]')).toBeTruthy()
  })

  it('persists theme changes through the desktop settings command', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
    })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.updateTheme.mockResolvedValue({
      theme: 'dark',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Theme' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Dark' }))

    await waitFor(() => expect(desktopApi.updateTheme).toHaveBeenCalledWith('dark'))
  })

  it('accepts a slow Remote status read without overlapping polls', async () => {
    configureHistoryDesktop()
    let resolveStatus!: (value: RemoteAccessSnapshot) => void
    desktopApi.getRemoteAccessStatus.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve
        }),
    )
    vi.useFakeTimers()
    try {
      await act(async () => {
        render(<App />)
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000)
      })
      expect(desktopApi.getRemoteAccessStatus).toHaveBeenCalledTimes(1)
      await act(async () => {
        resolveStatus({
          enabled: true,
          url: 'https://onesync.test/',
          pairingCode: null,
          pairingCodeExpiresAt: null,
          certificateAuthorityFingerprint: null,
          certificateAuthorityUrl: null,
          activeSessions: 0,
        })
      })
      expect(screen.getByRole('link', { name: 'https://onesync.test/' })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('explains an unverified folder from another running profile', async () => {
    configureHistoryDesktop()
    desktopApi.listProfiles.mockResolvedValue([
      {
        id: 'work',
        name: 'Work',
        source: 'C:/from',
        destination: 'D:/to',
        mode: 'one-way',
        status: 'idle',
      },
    ])
    desktopApi.runSyncProfile.mockRejectedValue('profile_path_unverified')
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Run sync for Work' }))
    expect(await screen.findByText(/reconnect.*folder.*pause.*profile/i)).toBeTruthy()
  })

  it.each(['manual', 'watcher'] as const)(
    'explains a volume mismatch from a %s run',
    async (source) => {
      configureHistoryDesktop()
      desktopApi.listProfiles.mockResolvedValue([
        {
          id: 'work',
          name: 'Work',
          source: 'C:/from',
          destination: 'D:/to',
          mode: 'one-way',
          status: 'idle',
        },
      ])
      let emit: ((event: SyncProgressEvent) => void) | undefined
      desktopApi.onSyncProgress.mockImplementation((callback) => {
        emit = callback
        return Promise.resolve(() => {})
      })
      desktopApi.runSyncProfile.mockRejectedValue('profile_volume_changed')
      render(<App />)
      fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
      const start = await screen.findByRole('button', { name: 'Run sync for Work' })
      if (source === 'manual') fireEvent.click(start)
      else
        act(() =>
          emit?.({
            profileId: 'work',
            runId: 'watcher',
            scanId: 2,
            phase: 'failed',
            scanned: 0,
            copied: 0,
            errorCode: 'profile_volume_changed',
          }),
        )
      expect(await screen.findByText(/reconnect the original drive/i)).toBeTruthy()
    },
  )

  it('distinguishes a saved Remote preference from an inactive listener and ignores an older read', async () => {
    configureHistoryDesktop()
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      remoteAccessEnabled: true,
    })
    const stopped = {
      enabled: false,
      url: null,
      pairingCode: null,
      pairingCodeExpiresAt: null,
      certificateAuthorityFingerprint: null,
      certificateAuthorityUrl: null,
      activeSessions: 0,
    }
    let resolvePoll!: (result: RemoteAccessSnapshot) => void
    desktopApi.getRemoteAccessStatus.mockResolvedValueOnce(stopped).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePoll = resolve
        }),
    )
    desktopApi.setRemoteAccessEnabled.mockResolvedValue({
      ...stopped,
      enabled: true,
      url: 'https://onesync.test/',
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    expect(
      await screen.findByText(
        'Remote access is enabled in saved settings, but the listener is not running.',
      ),
    ).toBeTruthy()
    expect(desktopApi.setRemoteAccessEnabled).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    const toggle = screen.getByRole('switch', { name: 'Remote access' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(await screen.findByRole('link', { name: 'https://onesync.test/' })).toBeTruthy()
    await act(async () => resolvePoll(stopped))
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('warns that Remote access can restart when disabling the saved preference fails', async () => {
    configureHistoryDesktop()
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      remoteAccessEnabled: true,
    })
    desktopApi.getRemoteAccessStatus.mockResolvedValue({
      enabled: false,
      url: null,
      pairingCode: null,
      pairingCodeExpiresAt: null,
      certificateAuthorityFingerprint: null,
      certificateAuthorityUrl: null,
      activeSessions: 0,
    })
    desktopApi.setRemoteAccessEnabled.mockRejectedValue(new Error('settings_update_failed'))

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off in saved settings' }))
    expect(
      await screen.findByText(
        'Could not turn off Remote access in saved settings. If it is still enabled there, Remote access can start again when OneSync opens.',
      ),
    ).toBeTruthy()
    expect(desktopApi.setRemoteAccessEnabled).toHaveBeenCalledWith(false)
    expect(screen.queryByText(t('en', 'setting.remote_access_failed'))).toBeNull()
  })

  it('creates pairing codes without revoking sessions and exposes session revocation separately', async () => {
    configureHistoryDesktop()
    const disabledRemoteAccess = {
      enabled: false,
      url: null,
      pairingCode: null,
      pairingCodeExpiresAt: null,
      certificateAuthorityFingerprint: null,
      certificateAuthorityUrl: null,
      activeSessions: 0,
    }
    const enabledRemoteAccess = {
      enabled: true,
      url: 'https://192.168.1.12:53124/',
      pairingCode: 'AB12-CD34-EF56',
      pairingCodeExpiresAt: '2026-11-17T09:00:00Z',
      certificateAuthorityFingerprint: 'AA:BB:CC:DD',
      certificateAuthorityUrl: 'https://onesync.local/onesync-root-ca.crt',
      activeSessions: 0,
    }
    desktopApi.getRemoteAccessStatus.mockResolvedValue(disabledRemoteAccess)
    desktopApi.setRemoteAccessEnabled.mockResolvedValue(enabledRemoteAccess)
    desktopApi.refreshRemoteAccessPairing.mockResolvedValue({
      ...enabledRemoteAccess,
      pairingCode: '1234-ABCD-5678',
      activeSessions: 1,
    })
    desktopApi.revokeRemoteAccessSessions.mockResolvedValue({
      ...enabledRemoteAccess,
      pairingCode: '1234-ABCD-5678',
      activeSessions: 0,
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const remoteSwitch = await screen.findByRole('switch', { name: 'Remote access' })
    expect(desktopApi.getRemoteAccessStatus).toHaveBeenCalled()
    fireEvent.click(remoteSwitch)

    expect(await screen.findByText('AB12-CD34-EF56')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Help for Pairing code' }))
    expect(
      screen.getByText(
        'The code changes every 5 minutes without ending existing sessions. A session lasts 12 hours, even if you close the browser. Using a new code replaces the session in that browser.',
      ),
    ).toBeTruthy()
    expect(desktopApi.setRemoteAccessEnabled).toHaveBeenCalledWith(true)
    expect(screen.getByRole('link', { name: enabledRemoteAccess.url })).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Download OneSync root certificate' }).getAttribute('href'),
    ).toBe(enabledRemoteAccess.certificateAuthorityUrl)
    expect(screen.getByText(/Trusted Root Certification Authorities/)).toBeTruthy()
    expect(screen.getByText('Remote access active')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Create code' }))
    expect(await screen.findByText('1234-ABCD-5678')).toBeTruthy()
    expect(desktopApi.refreshRemoteAccessPairing).toHaveBeenCalledOnce()
    expect(await screen.findByText('Active browser sessions: 1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Revoke sessions' }))
    expect(await screen.findByText('Active browser sessions: 0')).toBeTruthy()
    expect(desktopApi.revokeRemoteAccessSessions).toHaveBeenCalledOnce()
  })

  it('reports failed pairing and revocation separately without implying Remote could not start', async () => {
    configureHistoryDesktop()
    desktopApi.getRemoteAccessStatus.mockResolvedValue({
      enabled: true,
      url: 'https://onesync.test/',
      pairingCode: 'ABCD',
      pairingCodeExpiresAt: null,
      certificateAuthorityFingerprint: null,
      certificateAuthorityUrl: null,
      activeSessions: 1,
    })
    desktopApi.refreshRemoteAccessPairing.mockRejectedValue('remote_failed')
    desktopApi.revokeRemoteAccessSessions.mockRejectedValue('remote_failed')
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Create code' }))
    expect(await screen.findByText(t('en', 'setting.remote_pairing_failed'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Revoke sessions' }))
    expect(await screen.findByText(t('en', 'setting.remote_revoke_failed'))).toBeTruthy()
    expect(screen.queryByText(t('en', 'setting.remote_access_failed'))).toBeNull()
  })

  it('creates the first remote Administrator locally before account login is available', async () => {
    configureHistoryDesktop()
    desktopApi.getRemoteAccountStatus
      .mockResolvedValueOnce({
        administratorExists: false,
        selfRegistrationEnabled: false,
        accountCount: 0,
      })
      .mockResolvedValue({
        administratorExists: true,
        selfRegistrationEnabled: false,
        accountCount: 1,
      })
    desktopApi.createInitialRemoteAdministrator.mockResolvedValue({
      administratorExists: true,
      selfRegistrationEnabled: false,
      accountCount: 1,
    })
    desktopApi.resetRemoteAdministratorPassword.mockResolvedValue({
      administratorExists: true,
      selfRegistrationEnabled: false,
      accountCount: 1,
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Create admin' }))
    const createDialog = await screen.findByRole('dialog')
    expect(
      (
        within(createDialog).getByRole('textbox', {
          name: 'Username',
        }) as HTMLInputElement
      ).placeholder,
    ).toBe('e.g., onesync-admin')
    expect((within(createDialog).getByLabelText('Password') as HTMLInputElement).placeholder).toBe(
      'Enter a password',
    )
    expect(
      (within(createDialog).getByLabelText('Confirm password') as HTMLInputElement).placeholder,
    ).toBe('Enter password again')
    fireEvent.click(within(createDialog).getByRole('button', { name: 'Create admin' }))
    expect(await within(createDialog).findByRole('alert')).toBeTruthy()

    fireEvent.change(within(createDialog).getByRole('textbox', { name: 'Username' }), {
      target: { value: 'owner' },
    })
    fireEvent.change(within(createDialog).getByLabelText('Password'), {
      target: { value: 'correct horse battery staple' },
    })
    fireEvent.change(within(createDialog).getByLabelText('Confirm password'), {
      target: { value: 'correct horse battery staple' },
    })
    fireEvent.click(within(createDialog).getByRole('button', { name: 'Create admin' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    expect(desktopApi.createInitialRemoteAdministrator).toHaveBeenCalledWith(
      'owner',
      'correct horse battery staple',
    )
    expect(await screen.findByText(/An admin account is ready/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Help for Remote accounts' }))
    expect(screen.getByText(/Guests use a pairing code/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }))
    const resetDialog = await screen.findByRole('dialog')
    expect(
      (within(resetDialog).getByLabelText('New password') as HTMLInputElement).placeholder,
    ).toBe('Enter a new password')
    expect(
      (within(resetDialog).getByLabelText('Confirm password') as HTMLInputElement).placeholder,
    ).toBe('Enter password again')
    fireEvent.change(within(resetDialog).getByRole('textbox', { name: 'Username' }), {
      target: { value: 'owner' },
    })
    fireEvent.change(within(resetDialog).getByLabelText('New password'), {
      target: { value: 'a replacement long password' },
    })
    fireEvent.change(within(resetDialog).getByLabelText('Confirm password'), {
      target: { value: 'a replacement long password' },
    })
    fireEvent.click(within(resetDialog).getByRole('button', { name: 'Reset password' }))
    expect(desktopApi.resetRemoteAdministratorPassword).toHaveBeenCalledWith(
      'owner',
      'a replacement long password',
    )
  })

  it('localizes remote Administrator placeholders in Vietnamese', () => {
    expect(t('vi', 'setting.remote_admin_username_placeholder')).toBe('Ví dụ: onesync-admin')
    expect(t('vi', 'setting.remote_admin_password_placeholder')).toBe('Nhập mật khẩu')
    expect(t('vi', 'setting.remote_admin_new_password_placeholder')).toBe('Nhập mật khẩu mới')
    expect(t('vi', 'setting.remote_admin_confirm_password_placeholder')).toBe('Nhập lại mật khẩu')
  })

  it('reports folder picker failures and keeps manual path entry available', async () => {
    configureHistoryDesktop()
    dialogApi.open.mockRejectedValue(new Error('folder picker unavailable'))

    render(<App />)
    await screen.findByRole('heading', { name: 'No profiles configured' })
    fireEvent.click(await screen.findByRole('button', { name: 'Add profile' }))
    fireEvent.click(screen.getByRole('button', { name: 'Browse for source folder' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Folder selection failed.')
    expect(desktopApi.logDiagnostic).toHaveBeenCalledWith(
      'folder_picker',
      expect.stringContaining('folder picker unavailable'),
    )

    const source = screen.getByLabelText('Source folder') as HTMLInputElement
    fireEvent.change(source, { target: { value: 'C:/Manually entered source' } })
    expect(source.value).toBe('C:/Manually entered source')
    expect(screen.queryByText('Folder selection failed.')).toBeNull()
  })

  it('reports data folder open failures and records a diagnostic', async () => {
    configureHistoryDesktop()
    desktopApi.openDataFolder.mockRejectedValue(new Error('shell open failed'))

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open data folder' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'The data folder could not be opened.',
    )
    expect(desktopApi.logDiagnostic).toHaveBeenCalledWith(
      'open_data_folder',
      expect.stringContaining('shell open failed'),
    )
  })

  it('saves the Start in tray preference independently from launch at sign-in', async () => {
    configureHistoryDesktop()
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: false,
      startInTray: false,
    })
    desktopApi.updateApplicationPreferences.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: false,
      startInTray: true,
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('switch', { name: 'Hide to tray when closing' }))

    await waitFor(() =>
      expect(desktopApi.updateApplicationPreferences).toHaveBeenCalledWith(false, true),
    )
  })

  it('records clipboard errors when copying the remote access URL', async () => {
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    configureHistoryDesktop()
    desktopApi.getRemoteAccessStatus.mockResolvedValue({
      enabled: true,
      url: 'https://192.168.1.12:53124/',
      pairingCode: 'AB12-CD34-EF56',
      pairingCodeExpiresAt: null,
      certificateAuthorityFingerprint: null,
      certificateAuthorityUrl: null,
      activeSessions: 0,
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('clipboard access denied')) },
    })

    try {
      render(<App />)
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Copy link' }))

      await waitFor(() =>
        expect(desktopApi.logDiagnostic).toHaveBeenCalledWith(
          'remote_access_copy_link',
          expect.stringContaining('clipboard access denied'),
        ),
      )
    } finally {
      if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('explains that History is unavailable outside the desktop runtime', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(false)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))

    expect(await screen.findByText('History is available in the desktop app')).toBeTruthy()
  })

  it('resizes a History column with a pointer and persists the final width', async () => {
    configureHistoryDesktop([
      {
        eventId: 'pointer-resize',
        time: '2026-11-18T10:00:00.000Z',
        syncId: null,
        syncName: null,
        level: 'success',
        operation: 'copy',
        messageKey: 'copiedFile',
        filePath: 'C:/Source/item.txt',
        bytes: 12,
      },
    ])
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    await screen.findByText('item.txt')
    const resizer = screen.getByRole('separator', { name: 'Resize the File column' })
    Object.defineProperty(resizer, 'setPointerCapture', { configurable: true, value: vi.fn() })

    fireEvent.pointerDown(resizer, { pointerId: 7, clientX: 100 })
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 140 })
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 140 })

    expect(window.localStorage.getItem('onesync.ui.historyColumnWidths')).toContain('"file"')
  })

  it('falls back to the system number format when the saved-locale formatter rejects', async () => {
    configureHistoryDesktop([
      {
        eventId: 'invalid-locale',
        time: 'not-a-time',
        syncId: null,
        syncName: null,
        level: 'success',
        operation: 'copy',
        messageKey: 'copiedFile',
        filePath: 'C:/Source/locale.txt',
        bytes: 2048,
      },
    ])
    const originalNumberFormat = Intl.NumberFormat
    const numberFormatDescriptor = Object.getOwnPropertyDescriptor(Intl, 'NumberFormat')
    const failingNumberFormat = function (
      locales?: Intl.LocalesArgument,
      options?: Intl.NumberFormatOptions,
    ) {
      if (locales === 'en-US') throw new RangeError('simulated invalid locale')
      return new originalNumberFormat(locales, options)
    } as typeof Intl.NumberFormat

    try {
      render(<App />)
      Object.defineProperty(Intl, 'NumberFormat', {
        configurable: true,
        value: failingNumberFormat,
      })
      fireEvent.click(await screen.findByRole('button', { name: 'History' }))

      expect(await screen.findByText('locale.txt')).toBeTruthy()
      expect(screen.getByText(/2 KB/)).toBeTruthy()
    } finally {
      if (numberFormatDescriptor)
        Object.defineProperty(Intl, 'NumberFormat', numberFormatDescriptor)
    }
  })

  it('opens and closes the About synchronization guide dialog', async () => {
    configureHistoryDesktop()
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'About' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sync guide' }))

    const guide = await screen.findByRole('dialog', { name: 'Quick guide to OneSync' })
    expect(
      within(guide).getByText(
        'Add a profile on the Profiles page with a name, source folder, and destination folder.',
      ),
    ).toBeTruthy()
    fireEvent.click(within(guide).getByRole('button', { name: 'Hide sync guide' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('keeps concurrent theme and language saves when responses arrive out of order', async () => {
    let resolveTheme!: (settings: { theme: string; language: string }) => void
    let resolveLanguage!: (settings: { theme: string; language: string }) => void
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({ theme: 'light', language: 'en' })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.updateTheme.mockReturnValue(
      new Promise((resolve) => {
        resolveTheme = resolve
      }),
    )
    desktopApi.updateLanguage.mockReturnValue(
      new Promise((resolve) => {
        resolveLanguage = resolve
      }),
    )

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Theme' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Dark' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Language' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Tiếng Việt' }))

    await waitFor(() => {
      expect(desktopApi.updateTheme).toHaveBeenCalledWith('dark')
      expect(desktopApi.updateLanguage).toHaveBeenCalledWith('vi')
    })
    await act(async () => {
      resolveLanguage({ theme: 'light', language: 'vi' })
    })
    await screen.findByRole('heading', { name: 'Cài đặt' })
    await act(async () => {
      resolveTheme({ theme: 'dark', language: 'en' })
    })

    expect(screen.getByRole('heading', { name: 'Cài đặt' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Ngôn ngữ' }).textContent).toBe('Tiếng Việt')
  })

  it('renders_lifecycle_preferences_from_settings', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: false,
      startInTray: true,
    })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    expect(
      (await screen.findByRole('switch', { name: 'Launch at sign-in' })).getAttribute(
        'aria-checked',
      ),
    ).toBe(String(false))
    await waitFor(() => {
      expect(
        screen
          .getByRole('switch', { name: 'Hide to tray when closing' })
          .getAttribute('aria-checked'),
      ).toBe(String(true))
    })
  })

  it('disables_launch_at_login_for_portable_app', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0', portable: true })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: false,
      startInTray: false,
    })
    desktopApi.listProfiles.mockResolvedValue([])

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    expect(
      ((await screen.findByRole('switch', { name: 'Launch at sign-in' })) as HTMLInputElement)
        .disabled,
    ).toBe(true)
    expect(
      screen.getByText(
        'Disabled because Portable mode does not register OneSync with Windows startup.',
      ),
    ).toBeTruthy()
    expect(
      (screen.getByRole('switch', { name: 'Hide to tray when closing' }) as HTMLInputElement)
        .disabled,
    ).toBe(false)
  })

  it('updates_lifecycle_preferences_through_desktop_service', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: false,
      startInTray: true,
    })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.updateApplicationPreferences.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: true,
      startInTray: true,
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('switch', { name: 'Launch at sign-in' }))

    await waitFor(() =>
      expect(desktopApi.updateApplicationPreferences).toHaveBeenCalledWith(true, true),
    )
  })

  it('keeps lifecycle preferences unchanged when saving fails', async () => {
    desktopApi.isDesktopRuntime.mockReturnValue(true)
    desktopApi.getAppInfo.mockResolvedValue({ name: 'OneSync', version: '0.1.0' })
    desktopApi.getRuntimeStatus.mockResolvedValue({ profiles: 0, running: 0, lastUpdated: null })
    desktopApi.getSettings.mockResolvedValue({
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: false,
      startInTray: true,
    })
    desktopApi.listProfiles.mockResolvedValue([])
    desktopApi.updateApplicationPreferences.mockRejectedValue(new Error('settings write failed'))

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const launchAtLogin = await screen.findByRole('switch', { name: 'Launch at sign-in' })
    fireEvent.click(launchAtLogin)

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Application preferences could not be saved.',
    )
    expect(launchAtLogin.getAttribute('aria-checked')).toBe(String(false))
    expect(
      screen
        .getByRole('switch', { name: 'Hide to tray when closing' })
        .getAttribute('aria-checked'),
    ).toBe(String(true))
  })

  it('renders every localized history activity, safe file names, dates and byte sizes', async () => {
    const makeItem = (
      eventId: string,
      messageKey: string | null,
      extra: Record<string, unknown> = {},
    ) => ({
      eventId,
      time: 'not a valid timestamp',
      syncId: null,
      syncName: null,
      level: 'info',
      messageKey,
      message: null,
      detail: null,
      filePath: null,
      bytes: null,
      ...extra,
    })
    const items = [
      makeItem('copy', 'copiedFile', {
        level: 'success',
        operation: 'copy',
        filePath: 'C:/Source/report.txt',
        syncName: 'A deliberately long profile name',
        bytes: 0,
      }),
      makeItem('conflict', 'savedConflict'),
      makeItem('recovered', 'settingsRecovered'),
      makeItem('file-error', 'syncFileFailed'),
      makeItem('folder-error', 'syncFolderFailed'),
      makeItem('watch-lost', 'watchLost'),
      makeItem('cancelled', 'syncCancelled'),
      makeItem('completed-errors', 'syncCompletedWithErrors', { copied: 2, errors: 1 }),
      makeItem('completed', 'syncCompleted', { copied: 3, skipped: 2 }),
      makeItem('legacy-message', null, { message: 'Legacy activity message' }),
      makeItem('legacy-key', 'legacyActivityKey'),
      makeItem('legacy-detail', null, { detail: 'Legacy activity detail' }),
      makeItem('directory', null, { filePath: 'C:/Archive/', message: 'Directory activity' }),
      makeItem('root-path', null, { filePath: '/', message: 'Root path activity' }),
      makeItem('unknown-size', null, { bytes: null, message: 'Unknown-size activity' }),
      makeItem('invalid-size', null, {
        bytes: Number.POSITIVE_INFINITY,
        message: 'Invalid-size activity',
      }),
      makeItem('huge-size', null, {
        bytes: Number.MAX_SAFE_INTEGER,
        message: 'Huge-size activity',
      }),
    ]
    configureHistoryDesktop(items)
    desktopApi.openSyncedFile.mockRejectedValue(new Error('file unavailable'))

    const { container } = render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    await waitFor(() => expect(container.querySelector('.history-table-scroll')).toBeTruthy())
    const tableText = container.querySelector('.history-table-scroll')?.textContent ?? ''

    for (const label of [
      'Copied file',
      'Conflict copy saved',
      'Saved settings were recovered from a backup.',
      'Could not sync file',
      'Could not scan folder',
      'File watching stopped. OneSync is trying to restore it.',
      'Sync paused',
      'Sync completed with 1 file errors: 2 copied',
      'Sync completed: 3 copied, 2 skipped',
      'Legacy activity message',
      'legacyActivityKey',
      'Legacy activity detail',
      'report.txt',
      'Archive',
      '/',
      'Unknown',
      '8 PB',
      'not a valid timestamp',
    ]) {
      expect(tableText).toContain(label)
    }
    expect(container.querySelector('.history-profile-cell .truncate')?.textContent).toBe(
      'A deliberately long profile name',
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Open file with the default app: C:/Source/report.txt' }),
    )
    expect((await screen.findByRole('alert')).textContent).toBe('File could not be opened.')
  })

  it('shows query failures with a retry path and reloads History successfully', async () => {
    const row = {
      eventId: 'retry-row',
      time: '2026-11-16T08:00:00.000Z',
      syncId: null,
      syncName: null,
      level: 'info',
      messageKey: 'legacyActivity',
      message: 'Recovered after retry',
      detail: null,
      filePath: null,
      bytes: null,
    }
    configureHistoryDesktop([row])
    const emptyPage = {
      items: [],
      summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc' as const,
      totalPages: 0,
      firstItem: 0,
      lastItem: 0,
    }
    const page = {
      ...emptyPage,
      items: [row],
      summary: { events: 1, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
      totalPages: 1,
      firstItem: 1,
      lastItem: 1,
    }
    desktopApi.queryHistory
      .mockResolvedValueOnce(emptyPage as never)
      .mockRejectedValueOnce(new Error('history database unavailable'))
      .mockResolvedValueOnce(page as never)

    render(<App />)
    await waitFor(() => expect(desktopApi.queryHistory).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect((await screen.findByRole('alert')).textContent).toContain('History could not be loaded.')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('Recovered after retry')).toBeTruthy()
    expect(desktopApi.queryHistory).toHaveBeenCalledTimes(3)
  })

  it('blocks invalid History date and size ranges, then reloads after clearing filters', async () => {
    configureHistoryDesktop([
      {
        eventId: 'filter-row',
        time: '2026-11-16T08:00:00.000Z',
        syncId: null,
        syncName: null,
        level: 'info',
        messageKey: 'legacyActivity',
        message: 'Filter fixture',
        detail: null,
        filePath: null,
        bytes: 5,
      },
    ])

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    expect(await screen.findByText('Filter fixture')).toBeTruthy()
    let callCount = desktopApi.queryHistory.mock.calls.length

    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.input(screen.getByLabelText('From'), { target: { value: '0999-12-31' } })
    expect(screen.getByText('Enter a complete, valid date in the displayed format.')).toBeTruthy()
    expect(desktopApi.queryHistory).toHaveBeenCalledTimes(callCount)
    fireEvent.input(screen.getByLabelText('From'), { target: { value: '2026-11-12' } })
    fireEvent.input(screen.getByLabelText('To'), { target: { value: '2026-11-02' } })
    expect(screen.getByRole('alert').textContent).toBe('Start date must not be after end date.')
    expect(desktopApi.queryHistory).toHaveBeenCalledTimes(callCount)
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(desktopApi.queryHistory).toHaveBeenCalledTimes(callCount)
    callCount = desktopApi.queryHistory.mock.calls.length

    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.click(screen.getByRole('button', { name: 'Advanced filters' }))
    fireEvent.input(screen.getByLabelText('Minimum size (MB)'), { target: { value: '5' } })
    fireEvent.input(screen.getByLabelText('Maximum size (MB)'), { target: { value: '2' } })
    expect(screen.getByText('Minimum size must not exceed maximum size.')).toBeTruthy()
    expect(desktopApi.queryHistory).toHaveBeenCalledTimes(callCount)
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(desktopApi.queryHistory).toHaveBeenCalledTimes(callCount)
  })

  it.each(['standard', 'legacy'] as const)(
    'tracks compact History layout with the %s media listener',
    async (listenerMode) => {
      const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      const originalResizeObserverDescriptor = Object.getOwnPropertyDescriptor(
        window,
        'ResizeObserver',
      )
      let onChange: (() => void) | undefined
      const standardMediaQuery = {
        matches: false,
        media: 'system-query',
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as MediaQueryList
      const compactMediaQuery = {
        matches: true,
        media: '(max-width: 760px)',
        onchange: null,
        addEventListener:
          listenerMode === 'standard'
            ? vi.fn((_event: string, callback: () => void) => {
                onChange = callback
              })
            : undefined,
        removeEventListener: listenerMode === 'standard' ? vi.fn() : undefined,
        addListener:
          listenerMode === 'legacy'
            ? vi.fn((callback: () => void) => {
                onChange = callback
              })
            : undefined,
        removeListener: listenerMode === 'legacy' ? vi.fn() : undefined,
      } as unknown as MediaQueryList
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn((query: string) =>
          query === '(max-width: 760px)' ? compactMediaQuery : standardMediaQuery,
        ),
      })
      Object.defineProperty(window, 'ResizeObserver', { configurable: true, value: undefined })

      try {
        configureHistoryDesktop([
          {
            eventId: 'responsive-row',
            time: '2026-11-16T08:00:00.000Z',
            syncId: null,
            syncName: 'Archive',
            level: 'success',
            messageKey: 'copiedFile',
            message: null,
            detail: null,
            filePath: 'C:/Source/file.txt',
            operation: 'copy',
            bytes: 12,
          },
        ])
        const rendered = render(<App />)
        fireEvent.click(await screen.findByRole('button', { name: 'History' }))
        await waitFor(() =>
          expect(rendered.container.querySelector('.history-table-scroll')).toBeTruthy(),
        )
        expect(rendered.container.querySelector('.history-mobile-details')).toBeTruthy()
        const historyRow = rendered.container.querySelector(
          '.history-row--touch',
        ) as HTMLTableRowElement
        fireEvent.click(historyRow)
        const historyDetails = await screen.findByRole('dialog', { name: 'History event details' })
        expect(within(historyDetails).getByText('C:/Source/file.txt')).toBeTruthy()
        fireEvent.click(within(historyDetails).getAllByRole('button', { name: 'Close' }).at(-1)!)
        await waitFor(() =>
          expect(screen.queryByRole('dialog', { name: 'History event details' })).toBeNull(),
        )

        const touchPoint = (clientX: number, clientY: number) => ({
          identifier: 8,
          target: historyRow,
          clientX,
          clientY,
          screenX: clientX,
          screenY: clientY,
          pageX: clientX,
          pageY: clientY,
          radiusX: 2,
          radiusY: 2,
          rotationAngle: 0,
          force: 1,
        })
        fireEvent.touchStart(historyRow, {
          touches: [touchPoint(220, 100)],
          changedTouches: [touchPoint(220, 100)],
        })
        fireEvent.touchMove(historyRow, {
          touches: [touchPoint(150, 102)],
          changedTouches: [touchPoint(150, 102)],
        })
        fireEvent.touchEnd(historyRow, { touches: [], changedTouches: [touchPoint(150, 102)] })
        expect(
          rendered.container.querySelector('.history-mobile-details__swipe-actions'),
        ).toBeTruthy()
        expect(onChange).toBeTypeOf('function')

        Object.defineProperty(compactMediaQuery, 'matches', { configurable: true, value: false })
        act(() => onChange?.())
        expect(rendered.container.querySelector('.history-profile-cell')).toBeTruthy()
        rendered.unmount()

        if (listenerMode === 'standard')
          expect(compactMediaQuery.removeEventListener).toHaveBeenCalled()
        else expect(compactMediaQuery.removeListener).toHaveBeenCalled()
      } finally {
        if (originalDescriptor) Object.defineProperty(window, 'matchMedia', originalDescriptor)
        else Reflect.deleteProperty(window, 'matchMedia')
        if (originalResizeObserverDescriptor) {
          Object.defineProperty(window, 'ResizeObserver', originalResizeObserverDescriptor)
        } else {
          Reflect.deleteProperty(window, 'ResizeObserver')
        }
      }
    },
  )

  it('covers History response error and retry without losing the last result', async () => {
    const row = {
      eventId: 'retry-history-row',
      time: '2026-11-16T08:00:00.000Z',
      syncId: null,
      syncName: null,
      level: 'info',
      messageKey: 'legacyActivity',
      message: 'Retry returned this event',
      detail: null,
      filePath: null,
      bytes: null,
    }
    configureHistoryDesktop([row])
    const page = {
      items: [row],
      summary: { events: 1, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc' as const,
      totalPages: 1,
      firstItem: 1,
      lastItem: 1,
    }
    desktopApi.queryHistory
      .mockResolvedValueOnce({
        ...page,
        items: [],
        summary: { events: 0, files: 0, bytes: 0, unknownByteFiles: 0, issues: 0 },
        totalPages: 0,
        firstItem: 0,
        lastItem: 0,
      } as never)
      .mockRejectedValueOnce(new Error('query unavailable'))
      .mockResolvedValueOnce(page as never)

    render(<App />)
    await waitFor(() => expect(desktopApi.queryHistory).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect((await screen.findByRole('alert')).textContent).toContain('History could not be loaded.')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('Retry returned this event')).toBeTruthy()
    expect(desktopApi.queryHistory).toHaveBeenCalledTimes(3)
  })
})
