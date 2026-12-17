import { Channel, invoke as invokeRaw } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

function diagnosticDetail(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    return String(error)
  }
}

function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invokeRaw<T>(command, args).catch((error: unknown) => {
    if (command !== 'log_diagnostic') {
      void invokeRaw<void>('log_diagnostic', {
        context: command,
        detail: diagnosticDetail(error),
      }).catch(() => {})
    }
    throw error
  })
}

export interface AppInfo {
  name: string
  version: string
  portable: boolean
  developer: string
  releaseNotes: ReleaseNoteInfo[]
  updateMode?: 'setup' | 'portable' | null
}

export interface ReleaseNoteInfo {
  version: string
  date: string
  draft: boolean
  title: Record<'en' | 'vi', string>
  items: Record<'en' | 'vi', string[]>
}

export type ProfileMode = 'one-way' | 'two-way'
export type ProfileStatus = 'idle' | 'running' | 'error'
export type ProfileConflictPolicy = 'newest' | 'keep-both'
export type ProfileCompareMode = 'fast' | 'content'

export interface ProfileDraft {
  name: string
  source: string
  destination: string
  mode: ProfileMode
  includeSubfolders: boolean
  exclusions: string
  includePatterns: string
  maxFileSizeMB: number
  includeHidden: boolean
  conflictPolicy: ProfileConflictPolicy
  compareMode: ProfileCompareMode
  autoStart: boolean
  maxConcurrentFiles: number
}

export interface ProfileSummary extends ProfileDraft {
  id: string
  status: ProfileStatus
}

export interface RuntimeStatus {
  profiles: number
  running: number
  lastUpdated: string | null
}

export interface DashboardStats {
  filesToday: number
  totalFiles: number
  daysStored: number
}

export interface SyncStatsSnapshot {
  totalFilesSynced: number
  filesSyncedToday: number
  date: string
}

export type SyncProgressPhase =
  'started' | 'scanning' | 'copying' | 'watching' | 'completed' | 'cancelled' | 'failed'

export interface SyncProgressEvent {
  profileId: string
  runId: string
  scanId: number
  phase: SyncProgressPhase
  errorCode?: 'profile_volume_changed'
  scanned: number
  processed?: number
  total?: number
  copied: number
  unchanged?: number
  timestampUpdated?: number
  skipped?: number
  filtered?: number
  oversized?: number
  errors?: number
  bytesCopied?: number
  watchersDegraded?: number
}

export interface SyncCopyEvent {
  profileId: string
  messageKey: 'copiedFile' | 'savedConflict'
  detail: string
}

export interface SyncHistoryErrorEvent {
  code: 'historyWriteFailed'
}

export interface BulkSyncResult {
  profileId: string
  started?: boolean
  stopped?: boolean
  error?: string
}

export interface SettingsSnapshot {
  theme: 'system' | 'light' | 'dark'
  language: string | null
  lastSyncRunId: string | null
  imported: string | null
  launchAtLogin: boolean
  startInTray: boolean
  remoteAccessEnabled?: boolean
  notificationsEnabled: boolean
  formatLocale: string | null
  recoveryBackup?: string
}

export interface RemoteAccessSnapshot {
  enabled: boolean
  url: string | null
  pairingCode: string | null
  pairingCodeExpiresAt: string | null
  certificateAuthorityFingerprint: string | null
  certificateAuthorityUrl: string | null
  activeSessions: number
}

export interface RemoteAccountStatus {
  administratorExists: boolean
  selfRegistrationEnabled: boolean
  accountCount: number
}

export type ThemePreference = SettingsSnapshot['theme']

export interface SyncRunSummary {
  total?: number
  scanned: number
  entriesScanned?: number
  copied: number
  unchanged: number
  timestampUpdated: number
  skipped: number
  filtered?: number
  oversized?: number
  errors?: number
  bytesCopied?: number
  watchersDegraded?: number
  cancelled: boolean
}

export interface LegacyImportSummary {
  settings: SettingsSnapshot
  profilesImported: number
  historyEventsImported: number
  historyImportIncomplete?: boolean
  lifecycleApplyFailed?: boolean
  historyRowsRejected?: number
  historyJsonRowsAlreadyProcessed?: number
  syncStatsImported: boolean
  syncStatsStatus?: 'imported' | 'missing' | 'preserved' | 'failed'
}

export interface HistoryItem {
  eventId: string
  time: string
  isImported?: boolean
  syncId?: string | null
  syncName?: string | null
  level?: string | null
  operation?: string | null
  messageKey?: string | null
  message?: string | null
  total?: number | null
  scanned?: number | null
  entriesScanned?: number | null
  copied?: number | null
  unchanged?: number | null
  timestampUpdated?: number | null
  skipped?: number | null
  filtered?: number | null
  oversized?: number | null
  errors?: number | null
  bytesCopied?: number | null
  detail?: string | null
  filePath?: string | null
  bytes?: number | null
}

export interface HistoryFilters {
  level: string | null
  syncId: string | null
  query: string
  fileQuery?: string
  activityQuery?: string
  from: string | null
  to: string | null
  minBytes?: number
  maxBytes?: number
  localizedMessageKeys?: string[]
  localizedActivityMessageKeys?: string[]
}

export interface HistoryQueryOptions {
  page: number
  limit: number
  sortKey: string
  sortDirection: 'asc' | 'desc'
  includeUnassigned: boolean
}

export type HistoryEventType = 'success' | 'warning' | 'error' | 'info'

export interface HistoryDeleteScope {
  startMs: number | null
  endExclusiveMs: number | null
  types: HistoryEventType[]
}

export interface HistoryDeletePreview {
  scope: HistoryDeleteScope
  count: number
  throughId: string
}

export interface HistorySummary {
  events: number
  files: number
  bytes: number
  unknownByteFiles: number
  issues: number
}

export interface HistoryPage {
  items: HistoryItem[]
  summary: HistorySummary
  page: number
  limit: number
  sortKey: string
  sortDirection: 'asc' | 'desc'
  totalPages: number
  firstItem: number
  lastItem: number
}

export function isDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function checkSoftwareUpdate(
  report?: (progress: SoftwareUpdateProgress) => void,
): Promise<{ version: string } | 'unavailable' | null> {
  const progress = new Channel<SoftwareUpdateProgress>(report)
  return invoke<{ version: string } | 'unavailable' | null>('check_software_update', {
    progress,
  }).finally(() => {
    progress.onmessage = () => {}
  })
}

export type SoftwareUpdateProgress =
  { phase: 'downloading'; percent: number } | { phase: 'verifying' } | { phase: 'installing' }

export function installSoftwareUpdate(
  version: string,
  report: (progress: SoftwareUpdateProgress) => void,
): Promise<void> {
  const progress = new Channel<SoftwareUpdateProgress>(report)
  return invoke<void>('install_software_update', { version, progress }).finally(() => {
    progress.onmessage = () => {}
  })
}

export function openSoftwareReleases(): Promise<void> {
  return invoke('open_software_releases')
}

export function getAppInfo(): Promise<AppInfo> {
  return invoke<AppInfo>('get_app_info')
}

export function listProfiles(): Promise<ProfileSummary[]> {
  return invoke<ProfileSummary[]>('list_profiles')
}

export function createProfile(profile: ProfileDraft): Promise<ProfileSummary> {
  return invoke<ProfileSummary>('create_profile', { profile })
}

export function updateProfile(profileId: string, profile: ProfileDraft): Promise<ProfileSummary> {
  return invoke<ProfileSummary>('update_profile', { profileId, profile })
}

export function deleteProfile(profileId: string): Promise<void> {
  return invoke<void>('delete_profile', { profileId })
}

export function queryHistory(
  filters: HistoryFilters,
  options: HistoryQueryOptions,
): Promise<HistoryPage> {
  return invoke<HistoryPage>('query_history', { filters, options })
}

export function previewHistoryDeletion(scope: HistoryDeleteScope): Promise<HistoryDeletePreview> {
  return invoke<HistoryDeletePreview>('preview_history_deletion', { scope })
}

export interface HistoryDeleteResult {
  deleted: number
  legacyCleanup:
    'notNeeded' | 'removed' | 'retainedUnverified' | 'retainedOutsideSelection' | 'failed'
}

export function deleteHistory(preview: HistoryDeletePreview): Promise<HistoryDeleteResult> {
  return invoke<HistoryDeleteResult>('delete_history', { preview })
}

export function openSyncedFile(filePath: string): Promise<void> {
  return invoke<void>('open_synced_file', { filePath })
}

export function openDataFolder(): Promise<void> {
  return invoke<void>('open_data_folder')
}

export function getRuntimeStatus(): Promise<RuntimeStatus> {
  return invoke<RuntimeStatus>('get_runtime_status')
}

export function getDashboardStats(): Promise<DashboardStats> {
  return invoke<DashboardStats>('get_dashboard_stats')
}

export function getSyncStatus(): Promise<SyncProgressEvent[]> {
  return invoke<SyncProgressEvent[]>('get_sync_status')
}

export function startAllSyncProfiles(): Promise<BulkSyncResult[]> {
  return invoke<BulkSyncResult[]>('start_all_sync_profiles')
}

export function stopAllSyncProfiles(): Promise<BulkSyncResult[]> {
  return invoke<BulkSyncResult[]>('stop_all_sync_profiles')
}

export function onSyncProgress(callback: (event: SyncProgressEvent) => void): Promise<() => void> {
  return listen<SyncProgressEvent>('sync-progress', (event) => callback(event.payload))
}

export function onCopyActivity(callback: (event: SyncCopyEvent) => void): Promise<() => void> {
  return listen<SyncCopyEvent>('sync-copy', (event) => callback(event.payload))
}

export function onSyncStats(callback: (stats: SyncStatsSnapshot) => void): Promise<() => void> {
  return listen<SyncStatsSnapshot>('sync-stats', (event) => callback(event.payload))
}

export function onHistoryError(
  callback: (event: SyncHistoryErrorEvent) => void,
): Promise<() => void> {
  return listen<SyncHistoryErrorEvent>('sync-history-error', (event) => callback(event.payload))
}

export function logDiagnostic(context: string, detail: string): Promise<void> {
  return invokeRaw<void>('log_diagnostic', { context, detail })
}

export function getSettings(): Promise<SettingsSnapshot> {
  return invoke<SettingsSnapshot>('get_settings')
}

export function getRemoteAccessStatus(): Promise<RemoteAccessSnapshot> {
  return invoke<RemoteAccessSnapshot>('get_remote_access_status')
}

export function setRemoteAccessEnabled(enabled: boolean): Promise<RemoteAccessSnapshot> {
  return invoke<RemoteAccessSnapshot>('set_remote_access_enabled', { enabled })
}

export function refreshRemoteAccessPairing(): Promise<RemoteAccessSnapshot> {
  return invoke<RemoteAccessSnapshot>('refresh_remote_access_pairing')
}

export function revokeRemoteAccessSessions(): Promise<RemoteAccessSnapshot> {
  return invoke<RemoteAccessSnapshot>('revoke_remote_access_sessions')
}

export function getRemoteAccountStatus(): Promise<RemoteAccountStatus> {
  return invoke<RemoteAccountStatus>('get_remote_account_status')
}

export function createInitialRemoteAdministrator(
  username: string,
  password: string,
): Promise<RemoteAccountStatus> {
  return invoke<RemoteAccountStatus>('create_initial_remote_administrator', { username, password })
}

export function resetRemoteAdministratorPassword(
  username: string,
  password: string,
): Promise<RemoteAccountStatus> {
  return invoke<RemoteAccountStatus>('reset_remote_administrator_password', { username, password })
}

export function getLegacySettingsPath(): Promise<string | null> {
  return invoke<string | null>('get_legacy_settings_path')
}

export function updateTheme(theme: ThemePreference): Promise<SettingsSnapshot> {
  return invoke<SettingsSnapshot>('update_theme', { theme })
}

export function updateLanguage(language: 'en' | 'vi'): Promise<SettingsSnapshot> {
  return invoke<SettingsSnapshot>('update_language', { language })
}

export function updateApplicationPreferences(
  launchAtLogin: boolean,
  startInTray: boolean,
): Promise<SettingsSnapshot> {
  return invoke<SettingsSnapshot>('update_application_preferences', { launchAtLogin, startInTray })
}

export function updateUserPreferences(
  notificationsEnabled: boolean,
  formatLocale: string | null,
): Promise<SettingsSnapshot> {
  return invoke<SettingsSnapshot>('update_user_preferences', { notificationsEnabled, formatLocale })
}

export function runSyncProfile(profileId: string): Promise<SyncRunSummary> {
  return invoke<SyncRunSummary>('run_sync_profile', { profileId })
}

export function stopSyncProfile(profileId: string): Promise<boolean> {
  return invoke<boolean>('stop_sync_profile', { profileId })
}

export function importLegacySettings(sourcePath: string): Promise<LegacyImportSummary> {
  return invoke<LegacyImportSummary>('import_legacy_settings', { sourcePath })
}
