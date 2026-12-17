import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  HistoryDeleteScope,
  HistoryFilters,
  HistoryQueryOptions,
  ProfileDraft,
  SyncCopyEvent,
  SyncHistoryErrorEvent,
  SyncProgressEvent,
  SyncStatsSnapshot,
} from './desktop'

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: api.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: api.listen }))

import * as desktop from './desktop'

const profile: ProfileDraft = {
  name: 'Archive',
  source: 'C:/Source',
  destination: 'D:/Destination',
  mode: 'two-way',
  includeSubfolders: true,
  exclusions: '*.tmp',
  includePatterns: '*.txt',
  maxFileSizeMB: 128,
  includeHidden: false,
  conflictPolicy: 'keep-both',
  compareMode: 'content',
  autoStart: false,
  maxConcurrentFiles: 4,
}

const filters: HistoryFilters = {
  level: 'warning',
  syncId: 'profile-1',
  query: 'report',
  fileQuery: 'report.txt',
  activityQuery: 'copied',
  from: '2026-01-01',
  to: '2026-01-31',
  minBytes: 1,
  maxBytes: 100,
  localizedMessageKeys: ['savedConflict'],
  localizedActivityMessageKeys: ['copiedFile'],
}

const options: HistoryQueryOptions = {
  page: 2,
  limit: 25,
  sortKey: 'time',
  sortDirection: 'asc',
  includeUnassigned: true,
}

const deleteScope: HistoryDeleteScope = {
  startMs: 1,
  endExclusiveMs: 2,
  types: ['error', 'warning'],
}
const deletePreview = { scope: deleteScope, count: 3, throughId: '9007199254740993' }

const commandCases: Array<{
  name: string
  run: () => Promise<unknown>
  command: string
  args: Record<string, unknown> | undefined
}> = [
  { name: 'app info', run: desktop.getAppInfo, command: 'get_app_info', args: undefined },
  { name: 'profile list', run: desktop.listProfiles, command: 'list_profiles', args: undefined },
  {
    name: 'profile creation',
    run: () => desktop.createProfile(profile),
    command: 'create_profile',
    args: { profile },
  },
  {
    name: 'profile update',
    run: () => desktop.updateProfile('profile-1', profile),
    command: 'update_profile',
    args: { profileId: 'profile-1', profile },
  },
  {
    name: 'profile deletion',
    run: () => desktop.deleteProfile('profile-1'),
    command: 'delete_profile',
    args: { profileId: 'profile-1' },
  },
  {
    name: 'history query',
    run: () => desktop.queryHistory(filters, options),
    command: 'query_history',
    args: { filters, options },
  },
  {
    name: 'history deletion preview',
    run: () => desktop.previewHistoryDeletion(deleteScope),
    command: 'preview_history_deletion',
    args: { scope: deleteScope },
  },
  {
    name: 'history deletion',
    run: () => desktop.deleteHistory(deletePreview),
    command: 'delete_history',
    args: { preview: deletePreview },
  },
  {
    name: 'recorded file open',
    run: () => desktop.openSyncedFile('C:/Source/report.txt'),
    command: 'open_synced_file',
    args: { filePath: 'C:/Source/report.txt' },
  },
  {
    name: 'data folder open',
    run: desktop.openDataFolder,
    command: 'open_data_folder',
    args: undefined,
  },
  {
    name: 'runtime status',
    run: desktop.getRuntimeStatus,
    command: 'get_runtime_status',
    args: undefined,
  },
  {
    name: 'dashboard stats',
    run: desktop.getDashboardStats,
    command: 'get_dashboard_stats',
    args: undefined,
  },
  { name: 'sync status', run: desktop.getSyncStatus, command: 'get_sync_status', args: undefined },
  {
    name: 'start all profiles',
    run: desktop.startAllSyncProfiles,
    command: 'start_all_sync_profiles',
    args: undefined,
  },
  {
    name: 'stop all profiles',
    run: desktop.stopAllSyncProfiles,
    command: 'stop_all_sync_profiles',
    args: undefined,
  },
  { name: 'settings', run: desktop.getSettings, command: 'get_settings', args: undefined },
  {
    name: 'remote access status',
    run: desktop.getRemoteAccessStatus,
    command: 'get_remote_access_status',
    args: undefined,
  },
  {
    name: 'remote access enablement',
    run: () => desktop.setRemoteAccessEnabled(true),
    command: 'set_remote_access_enabled',
    args: { enabled: true },
  },
  {
    name: 'remote access pairing refresh',
    run: desktop.refreshRemoteAccessPairing,
    command: 'refresh_remote_access_pairing',
    args: undefined,
  },
  {
    name: 'remote access session revocation',
    run: desktop.revokeRemoteAccessSessions,
    command: 'revoke_remote_access_sessions',
    args: undefined,
  },
  {
    name: 'remote account status',
    run: desktop.getRemoteAccountStatus,
    command: 'get_remote_account_status',
    args: undefined,
  },
  {
    name: 'remote administrator bootstrap',
    run: () => desktop.createInitialRemoteAdministrator('owner', 'a long test password'),
    command: 'create_initial_remote_administrator',
    args: { username: 'owner', password: 'a long test password' },
  },
  {
    name: 'remote administrator password reset',
    run: () => desktop.resetRemoteAdministratorPassword('owner', 'a new long test password'),
    command: 'reset_remote_administrator_password',
    args: { username: 'owner', password: 'a new long test password' },
  },
  {
    name: 'legacy settings path',
    run: desktop.getLegacySettingsPath,
    command: 'get_legacy_settings_path',
    args: undefined,
  },
  {
    name: 'theme update',
    run: () => desktop.updateTheme('dark'),
    command: 'update_theme',
    args: { theme: 'dark' },
  },
  {
    name: 'language update',
    run: () => desktop.updateLanguage('vi'),
    command: 'update_language',
    args: { language: 'vi' },
  },
  {
    name: 'application preference update',
    run: () => desktop.updateApplicationPreferences(true, false),
    command: 'update_application_preferences',
    args: { launchAtLogin: true, startInTray: false },
  },
  {
    name: 'user preference update',
    run: () => desktop.updateUserPreferences(false, 'vi-VN'),
    command: 'update_user_preferences',
    args: { notificationsEnabled: false, formatLocale: 'vi-VN' },
  },
  {
    name: 'profile run',
    run: () => desktop.runSyncProfile('profile-1'),
    command: 'run_sync_profile',
    args: { profileId: 'profile-1' },
  },
  {
    name: 'profile stop',
    run: () => desktop.stopSyncProfile('profile-1'),
    command: 'stop_sync_profile',
    args: { profileId: 'profile-1' },
  },
  {
    name: 'legacy settings import',
    run: () => desktop.importLegacySettings('C:/legacy/settings.json'),
    command: 'import_legacy_settings',
    args: { sourcePath: 'C:/legacy/settings.json' },
  },
  {
    name: 'diagnostic logging',
    run: () => desktop.logDiagnostic('settings', 'recovered'),
    command: 'log_diagnostic',
    args: { context: 'settings', detail: 'recovered' },
  },
]

describe('typed Tauri desktop service', () => {
  beforeEach(() => {
    api.invoke.mockReset().mockResolvedValue({ accepted: true })
    api.listen.mockReset()
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
  })

  it.each(commandCases)(
    'forwards the $name command with its typed payload',
    async ({ run, command, args }) => {
      const response = { accepted: true }

      await expect(run()).resolves.toStrictEqual(response)

      expect(api.invoke).toHaveBeenCalledExactlyOnceWith(command, args)
    },
  )

  it('detects the Tauri runtime and safely handles the absence of window', () => {
    expect(desktop.isDesktopRuntime()).toBe(false)
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} })
    expect(desktop.isDesktopRuntime()).toBe(true)

    vi.stubGlobal('window', undefined)
    expect(desktop.isDesktopRuntime()).toBe(false)
  })

  it.each([
    {
      name: 'Error stack',
      error: Object.assign(new Error('failure'), { stack: 'Error: failure\n at test' }),
      detail: 'Error: failure\n at test',
    },
    {
      name: 'Error message fallback',
      error: Object.assign(new Error('message only'), { stack: undefined }),
      detail: 'message only',
    },
    { name: 'string', error: 'plain failure', detail: 'plain failure' },
    { name: 'JSON value', error: { reason: 'denied' }, detail: '{"reason":"denied"}' },
    { name: 'undefined JSON result', error: undefined, detail: 'undefined' },
    { name: 'symbol JSON result', error: Symbol('failure'), detail: 'Symbol(failure)' },
    {
      name: 'circular value fallback',
      error: (() => {
        const value: Record<string, unknown> = {}
        value.self = value
        return value
      })(),
      detail: '[object Object]',
    },
  ])(
    'logs safe diagnostic detail for $name and rethrows the original error',
    async ({ error, detail }) => {
      api.invoke.mockImplementation((command: string) =>
        command === 'get_settings' ? Promise.reject(error) : Promise.resolve(undefined),
      )

      await expect(desktop.getSettings()).rejects.toBe(error)

      expect(api.invoke).toHaveBeenNthCalledWith(2, 'log_diagnostic', {
        context: 'get_settings',
        detail,
      })
    },
  )

  it('does not recursively log a diagnostic command failure', async () => {
    const error = new Error('diagnostics unavailable')
    api.invoke.mockRejectedValue(error)

    await expect(desktop.logDiagnostic('settings', 'failure')).rejects.toBe(error)

    expect(api.invoke).toHaveBeenCalledExactlyOnceWith('log_diagnostic', {
      context: 'settings',
      detail: 'failure',
    })
  })

  it.each([
    {
      eventName: 'sync-progress',
      subscribe: desktop.onSyncProgress,
      payload: {
        profileId: 'p1',
        runId: 'r1',
        phase: 'copying',
        scanned: 1,
        copied: 1,
      } as SyncProgressEvent,
    },
    {
      eventName: 'sync-copy',
      subscribe: desktop.onCopyActivity,
      payload: { profileId: 'p1', messageKey: 'copiedFile', detail: 'file.txt' } as SyncCopyEvent,
    },
    {
      eventName: 'sync-stats',
      subscribe: desktop.onSyncStats,
      payload: {
        totalFilesSynced: 2,
        filesSyncedToday: 1,
        date: '2026-11-16',
      } as SyncStatsSnapshot,
    },
    {
      eventName: 'sync-history-error',
      subscribe: desktop.onHistoryError,
      payload: { code: 'historyWriteFailed' } as SyncHistoryErrorEvent,
    },
  ])(
    'forwards $eventName payloads and returns the unlisten callback',
    async ({ eventName, subscribe, payload }) => {
      const unlisten = vi.fn()
      let registeredListener: ((event: { payload: unknown }) => void) | undefined
      api.listen.mockImplementation(
        async (_name: string, listener: (event: { payload: unknown }) => void) => {
          registeredListener = listener
          return unlisten
        },
      )
      const callback = vi.fn()

      const stopListening = await subscribe(callback)
      registeredListener?.({ payload })

      expect(api.listen).toHaveBeenCalledWith(eventName, expect.any(Function))
      expect(callback).toHaveBeenCalledExactlyOnceWith(payload)
      expect(stopListening).toBe(unlisten)
      stopListening()
      expect(unlisten).toHaveBeenCalledOnce()
    },
  )
})
