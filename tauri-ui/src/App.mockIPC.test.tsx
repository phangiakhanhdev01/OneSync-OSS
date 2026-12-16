import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { emit } from '@tauri-apps/api/event'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import defaultCapabilityJson from '../src-tauri/capabilities/default.json?raw'
import type {
  HistoryItem,
  ProfileDraft,
  ProfileSummary,
  RemoteAccessSnapshot,
  SettingsSnapshot,
  SyncProgressEvent,
} from './services/desktop'

type CommandCall = { name: string; args?: Record<string, unknown> }

const calls: CommandCall[] = []
const originalNotificationDescriptor = Object.getOwnPropertyDescriptor(window, 'Notification')
let profiles: ProfileSummary[] = []
let historyItems: HistoryItem[] = []
let folderSelectionCount = 0
let runningProfileCount = 0
let setupUpdatesEnabled = false
let settingsSnapshot: SettingsSnapshot
let remoteAccessSnapshot: RemoteAccessSnapshot
let remoteAccountStatus = {
  administratorExists: true,
  selfRegistrationEnabled: false,
  accountCount: 1,
}

function installMockBackend() {
  mockIPC(
    (name, rawArgs) => {
      const args = rawArgs as Record<string, unknown> | undefined
      calls.push({ name, args })

      switch (name) {
        case 'get_app_info':
          return {
            name: 'OneSync',
            version: '1.0.5',
            portable: false,
            developer: 'OneSync',
            releaseNotes: [],
            updateMode: setupUpdatesEnabled ? 'setup' : null,
          }
        case 'check_software_update':
          return { version: '1.0.8' }
        case 'install_software_update':
          return null
        case 'list_profiles':
          return [...profiles]
        case 'get_runtime_status':
          return { profiles: profiles.length, running: runningProfileCount, lastUpdated: null }
        case 'get_dashboard_stats':
          return { filesToday: 7, totalFiles: 42, daysStored: 3 }
        case 'get_sync_status':
          return []
        case 'get_settings':
          return { ...settingsSnapshot }
        case 'get_remote_access_status':
          return { ...remoteAccessSnapshot }
        case 'get_remote_account_status':
          return { ...remoteAccountStatus }
        case 'create_initial_remote_administrator':
          remoteAccountStatus = {
            administratorExists: true,
            selfRegistrationEnabled: false,
            accountCount: 1,
          }
          return { ...remoteAccountStatus }
        case 'reset_remote_administrator_password':
          return { ...remoteAccountStatus }
        case 'set_remote_access_enabled':
          remoteAccessSnapshot = {
            ...remoteAccessSnapshot,
            enabled: args?.enabled === true,
            url: args?.enabled === true ? 'https://192.168.1.12:53124/' : null,
            pairingCode: args?.enabled === true ? 'AB12-CD34-EF56' : null,
            pairingCodeExpiresAt: args?.enabled === true ? '2026-11-17T09:00:00Z' : null,
            certificateAuthorityFingerprint: args?.enabled === true ? 'AA:BB:CC:DD' : null,
            certificateAuthorityUrl:
              args?.enabled === true ? 'https://onesync.local/onesync-root-ca.crt' : null,
          }
          return { ...remoteAccessSnapshot }
        case 'refresh_remote_access_pairing':
          remoteAccessSnapshot = {
            ...remoteAccessSnapshot,
            pairingCode: '1234-ABCD-5678',
            activeSessions: 0,
          }
          return { ...remoteAccessSnapshot }
        case 'revoke_remote_access_sessions':
          remoteAccessSnapshot = { ...remoteAccessSnapshot, activeSessions: 0 }
          return { ...remoteAccessSnapshot }
        case 'get_legacy_settings_path':
          return null
        case 'query_history': {
          const filters = args?.filters as Record<string, unknown> | undefined
          const matchingItems = historyItems.filter(
            (item) =>
              (!filters?.level || item.level === filters.level) &&
              (!filters?.syncId || item.syncId === filters.syncId) &&
              (!filters?.query ||
                `${item.syncName} ${item.message} ${item.filePath ?? ''}`
                  .toLocaleLowerCase()
                  .includes(String(filters.query).toLocaleLowerCase())) &&
              (!filters?.fileQuery ||
                (item.filePath ?? '')
                  .toLocaleLowerCase()
                  .includes(String(filters.fileQuery).toLocaleLowerCase())) &&
              (!filters?.activityQuery ||
                `${item.message ?? ''} ${item.detail ?? ''}`
                  .toLocaleLowerCase()
                  .includes(String(filters.activityQuery).toLocaleLowerCase()) ||
                ((filters?.localizedActivityMessageKeys as string[] | undefined)?.includes(
                  item.messageKey ?? '',
                ) ??
                  false)) &&
              (filters?.minBytes == null ||
                (item.bytes != null && item.bytes >= Number(filters.minBytes))) &&
              (filters?.maxBytes == null ||
                (item.bytes != null && item.bytes <= Number(filters.maxBytes))),
          )
          return {
            items: matchingItems,
            summary: {
              events: matchingItems.length,
              files: matchingItems.length,
              bytes: matchingItems.length ? 5 : 0,
              unknownByteFiles: 0,
              issues: 0,
            },
            page: Number((args?.options as Record<string, unknown> | undefined)?.page ?? 1),
            limit: Number((args?.options as Record<string, unknown> | undefined)?.limit ?? 5),
            sortKey: 'time',
            sortDirection: 'desc',
            totalPages: matchingItems.length ? 1 : 0,
            firstItem: matchingItems.length ? 1 : 0,
            lastItem: matchingItems.length,
          }
        }
        case 'plugin:dialog|open':
          folderSelectionCount += 1
          return folderSelectionCount === 1 ? 'C:/Source' : 'D:/Destination'
        case 'plugin:notification|is_permission_granted':
          return false
        case 'create_profile': {
          const draft = args?.profile as ProfileDraft
          const saved: ProfileSummary = { ...draft, id: 'mock-profile-1', status: 'idle' }
          profiles = [...profiles, saved]
          return saved
        }
        case 'run_sync_profile':
          return {
            total: 3,
            scanned: 3,
            entriesScanned: 3,
            copied: 1,
            unchanged: 2,
            timestampUpdated: 0,
            skipped: 0,
            filtered: 0,
            oversized: 0,
            errors: 0,
            bytesCopied: 5,
            watchersDegraded: 0,
            cancelled: false,
          }
        case 'update_theme':
          settingsSnapshot = {
            ...settingsSnapshot,
            theme: args?.theme as SettingsSnapshot['theme'],
          }
          return { ...settingsSnapshot }
        case 'update_user_preferences':
          settingsSnapshot = {
            ...settingsSnapshot,
            notificationsEnabled: args?.notificationsEnabled === true,
            formatLocale: args?.formatLocale as string | null,
          }
          return { ...settingsSnapshot }
        case 'log_diagnostic':
          return null
        default:
          throw new Error(`Unexpected Tauri command in frontend test: ${name}`)
      }
    },
    { shouldMockEvents: true },
  )
}

describe('OneSync UI with Tauri mockIPC', () => {
  beforeEach(() => {
    setupUpdatesEnabled = false
    calls.length = 0
    profiles = []
    historyItems = []
    folderSelectionCount = 0
    runningProfileCount = 0
    settingsSnapshot = {
      theme: 'light',
      language: 'en',
      lastSyncRunId: null,
      imported: null,
      launchAtLogin: false,
      startInTray: false,
      notificationsEnabled: false,
      formatLocale: null,
    }
    remoteAccessSnapshot = {
      enabled: false,
      url: null,
      pairingCode: null,
      pairingCodeExpiresAt: null,
      certificateAuthorityFingerprint: null,
      certificateAuthorityUrl: null,
      activeSessions: 0,
    }
    remoteAccountStatus = {
      administratorExists: true,
      selfRegistrationEnabled: false,
      accountCount: 1,
    }
    installMockBackend()
  })

  afterEach(() => {
    cleanup()
    clearMocks()
    window.localStorage.removeItem('onesync.ui.density')
    window.localStorage.removeItem('onesync.ui.historyDensity')
    document.documentElement.removeAttribute('data-density')
    if (originalNotificationDescriptor) {
      Object.defineProperty(window, 'Notification', originalNotificationDescriptor)
    } else {
      Reflect.deleteProperty(window, 'Notification')
    }
  })

  it('announces a prepared Setup update on Overview and installs only after consent', async () => {
    vi.useFakeTimers()
    try {
      setupUpdatesEnabled = true
      await act(async () => void render(<App />))
      await act(async () => vi.advanceTimersByTimeAsync(5_000))
      expect(screen.getByText('Version 1.0.8 is downloaded and ready to install.')).toBeTruthy()
      expect(calls.filter((call) => call.name === 'check_software_update')).toHaveLength(1)
      expect(calls.some((call) => call.name === 'install_software_update')).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: 'View update' }))
      fireEvent.click(screen.getByRole('button', { name: 'Install update' }))
      expect(calls.some((call) => call.name === 'install_software_update')).toBe(false)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Install and restart' }))
      })
      expect(calls.find((call) => call.name === 'install_software_update')?.args?.version).toBe(
        '1.0.8',
      )
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('loads Overview metrics and applies live stats events through the Tauri API', async () => {
    render(<App />)

    expect(await screen.findByText('TOTAL FILE COPIES')).toBeTruthy()
    expect(await screen.findByText('7')).toBeTruthy()
    expect(await screen.findByText('42')).toBeTruthy()
    expect(calls.some((call) => call.name === 'get_dashboard_stats')).toBe(true)

    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__?: { callbacks?: Map<number, unknown> }
      }
    ).__TAURI_INTERNALS__
    await waitFor(() => expect(internals?.callbacks?.size).toBeGreaterThan(0))

    await act(async () => {
      await emit('sync-stats', {
        totalFilesSynced: 43,
        filesSyncedToday: 8,
        date: '2026-11-14',
      })
    })

    expect(screen.getByText('8')).toBeTruthy()
    expect(screen.getByText('43')).toBeTruthy()
  })

  it('starts the LAN read-only service through a Tauri command from Settings', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const toggle = await screen.findByRole<HTMLButtonElement>('switch', { name: 'Remote access' })
    await waitFor(() => expect(toggle.disabled).toBe(false))
    fireEvent.click(toggle)

    expect(await screen.findByText('AB12-CD34-EF56')).toBeTruthy()
    expect(
      calls.some(
        (call) => call.name === 'set_remote_access_enabled' && call.args?.enabled === true,
      ),
    ).toBe(true)
    expect(screen.getByRole('link', { name: 'https://192.168.1.12:53124/' })).toBeTruthy()
  })
  it('creates the initial Administrator from a dialog instead of an inline Settings form', async () => {
    remoteAccountStatus = {
      administratorExists: false,
      selfRegistrationEnabled: false,
      accountCount: 0,
    }
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Create Administrator' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('textbox', { name: 'Administrator username' })).toBeTruthy()
    expect(document.querySelector('.remote-account-setup form')).toBeNull()

    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Administrator username' }), {
      target: { value: 'native.admin' },
    })
    fireEvent.change(within(dialog).getByLabelText('Password'), {
      target: { value: 'NativeAdminPassword123!' },
    })
    fireEvent.change(within(dialog).getByLabelText('Confirm password'), {
      target: { value: 'NativeAdminPassword123!' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create Administrator' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      calls.some(
        (call) =>
          call.name === 'create_initial_remote_administrator' &&
          call.args?.username === 'native.admin',
      ),
    ).toBe(true)
    expect(screen.getByText(/An Administrator account is configured/)).toBeTruthy()
  })
  it('resets the Administrator password from the shared dialog form', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Reset password' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Administrator username' }), {
      target: { value: 'native.admin' },
    })
    fireEvent.change(within(dialog).getByLabelText('New password'), {
      target: { value: 'ChangedAdminPassword456!' },
    })
    fireEvent.change(within(dialog).getByLabelText('Confirm password'), {
      target: { value: 'ChangedAdminPassword456!' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      calls.some(
        (call) =>
          call.name === 'reset_remote_administrator_password' &&
          call.args?.username === 'native.admin',
      ),
    ).toBe(true)
  })

  it('shows the watching state after a reconciliation and announces only phase changes', async () => {
    profiles = [
      {
        id: 'mock-profile-1',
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
    ]
    runningProfileCount = 1

    render(<App />)
    expect(await screen.findByText('TOTAL FILE COPIES')).toBeTruthy()

    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__?: { callbacks?: Map<number, unknown> }
      }
    ).__TAURI_INTERNALS__
    await waitFor(() => expect(internals?.callbacks?.size).toBeGreaterThan(0))

    const progress: SyncProgressEvent = {
      profileId: 'mock-profile-1',
      runId: 'mock-run-1',
      scanId: 0,
      phase: 'started',
      scanned: 0,
      processed: 0,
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
    }
    await act(async () => {
      await emit('sync-progress', progress)
    })
    await act(async () => {
      await emit('sync-progress', {
        ...progress,
        phase: 'copying',
        processed: 1,
        copied: 1,
        bytesCopied: 5,
      })
    })

    const overviewAnnouncement = document.querySelector('.overview-sync-announcement')
    expect(overviewAnnouncement?.textContent).toBe('Archive: Copying.')
    await act(async () => {
      await emit('sync-progress', {
        ...progress,
        phase: 'copying',
        processed: 1,
        copied: 1,
        bytesCopied: 50,
      })
    })
    expect(overviewAnnouncement?.textContent).toBe('Archive: Copying.')

    await act(async () => {
      await emit('sync-progress', {
        ...progress,
        phase: 'watching',
        processed: 1,
        copied: 1,
        bytesCopied: 50,
      })
    })
    expect(overviewAnnouncement?.textContent).toBe('Archive: Watching for file changes.')
    expect(screen.getByText('Monitoring')).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    expect(await screen.findByText('Monitoring')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Pause sync for Archive' })).toBeTruthy()
    expect(screen.queryByText(/Copying: 1\/1 checked/)).toBeNull()
  })

  it('selects folders, creates a profile, and runs it through typed Tauri IPC', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    await screen.findByRole('button', { name: 'Add profile' })
    await waitFor(() => expect(calls.map((call) => call.name)).toContain('list_profiles'))
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Add profile' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Archive' } })
    fireEvent.click(screen.getByRole('button', { name: 'Browse for source folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Browse for destination folder' }))
    await waitFor(() => {
      expect((screen.getByLabelText('Source folder') as HTMLInputElement).value).toBe('C:/Source')
      expect((screen.getByLabelText('Destination folder') as HTMLInputElement).value).toBe(
        'D:/Destination',
      )
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    expect(await screen.findByRole('heading', { name: 'Archive' })).toBeTruthy()
    const folderCalls = calls.filter((call) => call.name === 'plugin:dialog|open')
    expect(folderCalls).toHaveLength(2)
    expect(folderCalls[0].args?.options).toMatchObject({ directory: true, multiple: false })
    const createCall = calls.find((call) => call.name === 'create_profile')
    expect(createCall?.args?.profile).toMatchObject({
      name: 'Archive',
      source: 'C:/Source',
      destination: 'D:/Destination',
      mode: 'one-way',
    })

    fireEvent.click(screen.getByRole('button', { name: 'Run sync for Archive' }))
    expect(await screen.findByText('Sync complete: 1 copied, 2 unchanged, 0 skipped')).toBeTruthy()
    expect(calls.find((call) => call.name === 'run_sync_profile')?.args).toEqual({
      profileId: 'mock-profile-1',
    })
  })

  it('blocks overlapping sync roots in the UI before sending the profile command', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    await screen.findByRole('button', { name: 'Add profile' })
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Add profile' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Nested folders' } })
    fireEvent.change(screen.getByLabelText('Source folder'), { target: { value: 'C:/Sync' } })
    fireEvent.change(screen.getByLabelText('Destination folder'), {
      target: { value: 'c:\\sync\\Nested' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    expect(
      await screen.findByText(
        'Source and destination folders cannot be the same folder or nested inside one another.',
      ),
    ).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('Source folder'))
    expect(calls.some((call) => call.name === 'create_profile')).toBe(false)
  })

  it('rejects a relative folder path in the UI before IPC', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    await screen.findByRole('button', { name: 'Add profile' })
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Add profile' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Relative path' } })
    fireEvent.change(screen.getByLabelText('Source folder'), {
      target: { value: 'relative/source' },
    })
    fireEvent.change(screen.getByLabelText('Destination folder'), {
      target: { value: 'D:/Destination' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    expect(await screen.findByText('Enter a valid absolute folder path.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('Source folder'))
    expect(calls.some((call) => call.name === 'create_profile')).toBe(false)
  })

  it('reports profile name validation beside the field and focuses it', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Profiles' }))
    await screen.findByRole('button', { name: 'Add profile' })
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Add profile' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    fireEvent.change(screen.getByLabelText('Source folder'), { target: { value: 'C:/Source' } })
    fireEvent.change(screen.getByLabelText('Destination folder'), {
      target: { value: 'D:/Destination' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    expect(await screen.findByText('Enter a profile name.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('Profile name'))
    expect(calls.some((call) => call.name === 'create_profile')).toBe(false)
  })

  it('queries History with the typed page and filter payload', async () => {
    historyItems = [
      {
        eventId: 'mock-event-1',
        time: '2026-11-14T04:00:00.000Z',
        syncId: 'mock-profile-1',
        syncName: 'Archive',
        level: 'success',
        operation: 'copy',
        messageKey: 'copiedFile',
        message: 'Fixture copied',
        copied: 1,
        bytes: 5,
        filePath: 'C:/Source/fixture.txt',
      },
    ]
    profiles = [
      {
        id: 'mock-profile-1',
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
    ]

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByRole('heading', { name: 'History' })).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Filter' }))
    const historySearch = await screen.findByRole('searchbox', { name: 'Search history' })
    expect((historySearch as HTMLInputElement).maxLength).toBe(1_024)
    await waitFor(() =>
      expect(document.querySelector('.history-table-scroll tbody tr')).toBeTruthy(),
    )

    const historyCall = calls.find(
      (call) =>
        call.name === 'query_history' &&
        (call.args?.options as Record<string, unknown> | undefined)?.limit === 50,
    )
    expect(historyCall?.args?.filters).toMatchObject({
      level: null,
      syncId: null,
      query: '',
      from: null,
      to: null,
    })
    expect(historyCall?.args?.options).toMatchObject({
      page: 1,
      limit: 50,
      sortKey: 'time',
      sortDirection: 'desc',
      includeUnassigned: false,
    })
  })

  it('shows the empty History state and disables history deletion when there are no events', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByText('No history events yet.')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('button', { name: 'History actions' }), { key: 'Enter' })
    const clearHistory = await screen.findByRole('menuitem', { name: 'Clear history' })
    expect(clearHistory.getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(clearHistory, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    expect(
      (screen.getByRole('button', { name: 'Clear filters' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('shows filtered no-results and resets filters in one action', async () => {
    historyItems = [
      {
        eventId: 'mock-event-1',
        time: '2026-11-14T04:00:00.000Z',
        syncId: 'mock-profile-1',
        syncName: 'Archive',
        level: 'success',
        operation: 'copy',
        messageKey: 'copiedFile',
        message: 'Fixture copied',
        copied: 1,
        bytes: 5,
        filePath: 'C:/Source/fixture.txt',
      },
    ]
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByText('Copied file')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'History status filter' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Error' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))

    expect(await screen.findByText('No history events match these filters.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByText('Copied file')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Filter' })).toBeNull()
  })

  it('filters History by file path from the consolidated filter panel', async () => {
    historyItems = [
      {
        eventId: 'mock-event-1',
        time: '2026-11-14T04:00:00.000Z',
        syncId: 'mock-profile-1',
        syncName: 'Archive',
        level: 'success',
        operation: 'copy',
        messageKey: 'copiedFile',
        message: 'Fixture copied',
        copied: 1,
        bytes: 5,
        filePath: 'C:/Source/fixture.txt',
      },
    ]

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByText('Copied file')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    const dates = screen.getByRole('group', { name: 'Date range' })
    expect(within(dates).getByLabelText('From')).toBeTruthy()
    expect(within(dates).getByLabelText('To')).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'History profile filter' })).toBeTruthy()
    expect(screen.queryByRole('searchbox', { name: 'Filter file path' })).toBeNull()
    const advanced = screen.getByRole('button', { name: 'Advanced filters' })
    expect(advanced.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(advanced)
    const fileFilter = await screen.findByRole('searchbox', { name: 'Filter file path' })
    fireEvent.change(fileFilter, { target: { value: 'fixture' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))

    await waitFor(() => {
      const historyCalls = calls.filter((call) => call.name === 'query_history')
      expect(historyCalls[historyCalls.length - 1]?.args?.filters).toMatchObject({
        fileQuery: 'fixture',
      })
    })
    expect(screen.queryByRole('dialog', { name: 'Filter' })).toBeNull()
  })

  it('offers History activity and size filters in the consolidated filter panel', async () => {
    historyItems = [
      {
        eventId: 'mock-event-1',
        time: '2026-11-14T04:00:00.000Z',
        syncId: 'mock-profile-1',
        syncName: 'Archive',
        level: 'success',
        operation: 'copy',
        messageKey: 'copiedFile',
        message: 'Fixture copied',
        detail: 'Copied test fixture',
        copied: 1,
        bytes: 5,
        filePath: 'C:/Source/fixture.txt',
      },
    ]

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByText('Copied file')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Filter' })).toBeTruthy()
    expect(document.querySelectorAll('.history-table-scroll thead button')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.click(screen.getByRole('button', { name: 'Advanced filters' }))
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Filter activity' }), {
      target: { value: 'fixture' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await waitFor(() => {
      const historyCalls = calls.filter((call) => call.name === 'query_history')
      expect(historyCalls[historyCalls.length - 1]?.args?.filters).toMatchObject({
        activityQuery: 'fixture',
      })
    })

    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.click(screen.getByRole('button', { name: 'Advanced filters' }))
    fireEvent.input(await screen.findByRole('textbox', { name: 'Minimum size (MB)' }), {
      target: { value: '0.000004' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await waitFor(() => {
      const historyCalls = calls.filter((call) => call.name === 'query_history')
      expect(historyCalls[historyCalls.length - 1]?.args?.filters).toMatchObject({ minBytes: 4 })
    })
  })

  it('persists the selected theme through the typed preference command', async () => {
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Theme' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Dark' }))

    await waitFor(() =>
      expect(document.querySelector('.app-frame')?.getAttribute('data-theme')).toBe('dark'),
    )
    expect(calls.find((call) => call.name === 'update_theme')?.args).toEqual({ theme: 'dark' })
  })

  it('persists the system theme selection through the Tauri command', async () => {
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Theme' }))
    fireEvent.click(await screen.findByRole('option', { name: 'System' }))

    await waitFor(() =>
      expect(calls.find((call) => call.name === 'update_theme')?.args).toEqual({ theme: 'system' }),
    )
    expect(screen.getByRole('combobox', { name: 'Theme' }).textContent).toBe('System')
  })

  it('keeps the dialog and notification plugin permissions used by the UI', () => {
    const capability = JSON.parse(defaultCapabilityJson) as { permissions: string[] }

    expect(capability.permissions).toEqual(
      expect.arrayContaining([
        'dialog:allow-open',
        'notification:allow-is-permission-granted',
        'notification:allow-request-permission',
        'notification:allow-notify',
      ]),
    )
  })

  it('requests notification permission before saving and delivering copy notifications', async () => {
    const notificationPayloads: Array<{ title: string; body: string }> = []
    const requestPermission = vi.fn(async () => 'granted' as NotificationPermission)
    class MockNotification extends EventTarget {
      static permission = 'default'
      static requestPermission = requestPermission

      constructor(title: string, options?: NotificationOptions) {
        super()
        notificationPayloads.push({ title, body: options?.body ?? '' })
      }
    }
    Object.defineProperty(window, 'Notification', { configurable: true, value: MockNotification })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('switch', { name: 'Copy notifications' }))

    await waitFor(() =>
      expect(
        screen.getByRole('switch', { name: 'Copy notifications' }).getAttribute('aria-checked'),
      ).toBe('true'),
    )
    expect(calls.some((call) => call.name === 'plugin:notification|is_permission_granted')).toBe(
      true,
    )
    expect(requestPermission).toHaveBeenCalledOnce()
    expect(calls.find((call) => call.name === 'update_user_preferences')?.args).toEqual({
      notificationsEnabled: true,
      formatLocale: null,
    })

    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__?: { callbacks?: Map<number, unknown> }
      }
    ).__TAURI_INTERNALS__
    await waitFor(() => expect(internals?.callbacks?.size).toBeGreaterThan(0))
    await act(async () => {
      await emit('sync-copy', {
        profileId: 'mock-profile-1',
        messageKey: 'copiedFile',
        detail: 'C:/Source/fixture.txt',
      })
    })
    expect(notificationPayloads).toEqual([
      {
        title: 'OneSync',
        body: 'Copied C:/Source/fixture.txt',
      },
    ])
  })
})
