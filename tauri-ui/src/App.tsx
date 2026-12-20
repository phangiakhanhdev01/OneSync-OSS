import { createRefreshQueue } from '@/lib/refresh-queue'
import { MaskedNumberInput } from '@/components/MaskedNumberInput'
import { registrationSchema } from '@/lib/account-validation'
import {
  fileConcurrency,
  MAX_PROFILE_NAME_LENGTH,
  MAX_PROFILE_PATH_LENGTH,
  MAX_PROFILE_PATTERN_LENGTH,
  profileSchema,
  profileSize,
} from '@/lib/input-validation'
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
} from 'react'
import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Dropdown,
  Field,
  ThemeScope,
  Input,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarGroup,
  MessageBarTitle,
  Option,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  ProgressBar,
  Skeleton,
  SkeletonItem,
  Spinner,
  Switch,
  Text,
  Tooltip,
} from '@/components/primitives'
import {
  Plus as AddRegular,
  RotateCw as ArrowClockwiseRegular,
  RefreshCw as ArrowSyncRegular,
  Trash2 as DeleteRegular,
  X as DismissRegular,
  Pencil as EditRegular,
  Folder as FolderFilled,
  Folder as FolderRegular,
  FolderOpen as FolderOpenRegular,
  History as HistoryFilled,
  History as HistoryRegular,
  House as HomeFilled,
  House as HomeRegular,
  Info as InfoFilled,
  Info as InfoRegular,
  Pause as PauseRegular,
  Search as SearchRegular,
  Save as SaveRegular,
  Eye as EyeRegular,
  Settings as SettingsRegular,
  Settings as SettingsFilled,
  Copy as ArrowMinimizeRegular,
  PanelLeftClose as PanelLeftContractRegular,
  PanelLeftOpen as PanelLeftExpandRegular,
  Square as SquareRegular,
  Minus as SubtractRegular,
} from 'lucide-react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import oneSyncLogo from './assets/onesync.png'
import PaginationControls from '@/components/data-table/PaginationControls'
import { AboutPage } from '@/features/about/AboutPage'
import { useSoftwareUpdateCheck } from '@/features/about/useSoftwareUpdateCheck'
import { OverviewPage, type MetricLoadState } from '@/features/overview/OverviewPage'
import HelpPopover from './components/HelpPopover'
import { PasswordInput } from './components/PasswordInput'
import { useVisualViewportSafety } from './components/useVisualViewportSafety'
import { useScrollAwareChrome } from './components/useScrollAwareChrome'
import {
  profilePathIssue,
  useProfileRuns,
  type ProfileRun,
} from './features/profiles/useProfileRuns'
import { useOverviewStats } from './features/overview/useOverviewStats'
import { open } from '@tauri-apps/plugin-dialog'
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification'
import {
  getAppInfo,
  getLegacySettingsPath,
  getRuntimeStatus,
  getSyncStatus,
  getSettings,
  getRemoteAccessStatus,
  createProfile,
  deleteProfile,
  importLegacySettings,
  logDiagnostic,
  openDataFolder,
  onSyncProgress,
  onCopyActivity,
  onHistoryError,
  isDesktopRuntime,
  listProfiles,
  queryHistory,
  startAllSyncProfiles,
  stopAllSyncProfiles,
  updateLanguage,
  updateProfile,
  updateApplicationPreferences,
  setRemoteAccessEnabled,
  refreshRemoteAccessPairing,
  revokeRemoteAccessSessions,
  getRemoteAccountStatus,
  createInitialRemoteAdministrator,
  resetRemoteAdministratorPassword,
  updateUserPreferences,
  updateTheme,
  type AppInfo,
  type HistoryItem,
  type LegacyImportSummary,
  type ProfileDraft,
  type ProfileSummary,
  type RuntimeStatus,
  type SettingsSnapshot,
  type RemoteAccessSnapshot,
  type RemoteAccountStatus,
  type ThemePreference,
  type SyncProgressEvent,
  type SyncCopyEvent,
} from './services/desktop'
import { normalizeLocale, t, type SupportedLocale } from './i18n'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { FieldError, FieldGroup } from '@/components/ui/field'
import { InputGroupButton } from '@/components/ui/input-group'
import {
  Sidebar,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from '@/components/ui/sidebar'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import './layout-tokens.css'
import './App.css'
const PROFILE_PAGE_SIZE = 50

function normalizeProfileSearch(value: string, locale: SupportedLocale): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLocaleLowerCase(locale)
}

const pages = [
  { id: 'overview', label: 'Overview', icon: <HomeRegular />, selectedIcon: <HomeFilled /> },
  { id: 'profiles', label: 'Profiles', icon: <FolderRegular />, selectedIcon: <FolderFilled /> },
  { id: 'history', label: 'History', icon: <HistoryRegular />, selectedIcon: <HistoryFilled /> },
  {
    id: 'settings',
    label: 'Settings',
    icon: <SettingsRegular />,
    selectedIcon: <SettingsFilled />,
  },
  { id: 'about', label: 'About', icon: <InfoRegular />, selectedIcon: <InfoFilled /> },
] as const

type PageId = (typeof pages)[number]['id']
type AppIssueGroup = {
  id: 'profiles' | 'history' | 'settings' | 'app'
  count: number
  page: PageId
}

type GlobalNotice = {
  id: string
  intent: 'info' | 'warning' | 'error'
  title: string
  message: string
}

const emptyProfile: ProfileDraft = {
  name: '',
  source: '',
  destination: '',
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
}

const profileValidationMessages = {
  name: 'dialog.profile_validation_name',
  source: 'dialog.profile_validation_path',
  destination: 'dialog.profile_validation_path',
  exclusions: 'dialog.profile_validation_patterns',
  includePatterns: 'dialog.profile_validation_patterns',
  maxFileSizeMB: 'dialog.profile_validation_file_size',
  maxConcurrentFiles: 'dialog.profile_validation_concurrency',
} as const
type ProfileValidationField = keyof typeof profileValidationMessages
type ProfileValidationIssue = { field: ProfileValidationField; messageKey: string }

function validateProfileDraft(draft: ProfileDraft): ProfileValidationIssue | null {
  const parsed = profileSchema.safeParse(draft)
  if (parsed.success) return null
  const issue = parsed.error.issues[0]
  const field = issue.path[0] as ProfileValidationField
  return {
    field,
    messageKey:
      issue.message === 'overlap'
        ? 'dialog.profile_validation_paths_overlap'
        : profileValidationMessages[field],
  }
}

const HistoryView = lazy(() => import('./features/history/HistoryView'))

function readSystemPrefersDark(): boolean {
  try {
    return (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    )
  } catch {
    return false
  }
}

function revealNavigationItem(navigation: HTMLElement, item: HTMLElement) {
  if (navigation.scrollWidth <= navigation.clientWidth) return
  const viewport = navigation.getBoundingClientRect()
  const start = viewport.left + navigation.clientLeft
  const end = start + navigation.clientWidth
  const bounds = item.getBoundingClientRect()
  if (bounds.left < start) navigation.scrollLeft -= Math.ceil(start - bounds.left)
  else if (bounds.right > end) navigation.scrollLeft += Math.ceil(bounds.right - end)
}

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem('onesync.ui.sidebarCollapsed') === 'true'
  } catch {
    return false
  }
}

function showCopyNotification(event: SyncCopyEvent, locale: 'en' | 'vi') {
  const bodyKey =
    event.messageKey === 'savedConflict' ? 'notification.conflict_body' : 'notification.copy_body'
  try {
    sendNotification({
      title: t(locale, 'notification.title'),
      body: t(locale, bodyKey, { file: event.detail }),
    })
  } catch (error) {
    recordDiagnostic('copy_notification', error)
  }
}

function mergeProgressEvents(
  snapshot: SyncProgressEvent[],
  liveEvents: Map<string, { event: SyncProgressEvent; sequence: number }>,
  requestSequence: number,
  actionSequence = requestSequence,
): SyncProgressEvent[] {
  const merged = new Map(snapshot.map((event) => [event.profileId, event]))
  for (const [profileId, live] of liveEvents) {
    // Finished runs can leave the active registry before a bulk command returns.
    if (
      live.sequence > requestSequence ||
      (live.sequence > actionSequence &&
        !merged.has(profileId) &&
        ['completed', 'cancelled', 'failed'].includes(live.event.phase))
    )
      merged.set(profileId, live.event)
  }
  return [...merged.values()]
}

type LoadResult<T> = { ok: true; value: T } | { ok: false }

async function settle<T>(request: Promise<T>): Promise<LoadResult<T>> {
  try {
    return { ok: true, value: await request }
  } catch {
    return { ok: false }
  }
}

function recordDiagnostic(context: string, error: unknown) {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
  void logDiagnostic(context, detail).catch(() => {})
}

function getDesktopWindow() {
  if (!isDesktopRuntime()) return null
  try {
    return getCurrentWindow()
  } catch {
    return null
  }
}

type RemoteActionFailure = 'enable' | 'disable' | 'pairing' | 'revoke'
const remoteFailureKeys = {
  enable: 'setting.remote_access_failed',
  disable: 'setting.remote_access_disable_failed',
  pairing: 'setting.remote_pairing_failed',
  revoke: 'setting.remote_revoke_failed',
} as const

function App() {
  useVisualViewportSafety()
  const profileDeleteTrigger = useRef<HTMLButtonElement>(null)
  const profileAddButton = useRef<HTMLButtonElement>(null)
  const [page, setPage] = useState<PageId>('overview')
  const isScrollChromeHidden = useScrollAwareChrome('.app-frame', page)
  const primaryNavRef = useRef<HTMLElement | null>(null)
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(readSidebarCollapsed)
  const [hasSidebarRail, setHasSidebarRail] = useState(
    () => window.matchMedia?.('(761px <= width <= 1024px)').matches ?? false,
  )
  const sidebarIconOnly = isSidebarCollapsed || hasSidebarRail
  useEffect(() => {
    const query = window.matchMedia?.('(761px <= width <= 1024px)')
    if (!query) return
    const update = () => setHasSidebarRail(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const [isWindowMaximized, setIsWindowMaximized] = useState(false)
  const [themePreference, setThemePreference] = useState<ThemePreference>('system')
  const [systemPrefersDark, setSystemPrefersDark] = useState(readSystemPrefersDark)
  const [isSavingTheme, setIsSavingTheme] = useState(false)
  const [themeSaveFailed, setThemeSaveFailed] = useState(false)
  const [isSavingPreferences, setIsSavingPreferences] = useState(false)
  const [preferencesSaveFailed, setPreferencesSaveFailed] = useState(false)
  const [notificationPermissionFailed, setNotificationPermissionFailed] = useState(false)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [profiles, setProfiles] = useState<ProfileSummary[]>([])
  const [profilesLoadState, setProfilesLoadState] = useState<MetricLoadState>(() =>
    isDesktopRuntime() ? 'loading' : 'unavailable',
  )
  const [recentEvents, setRecentEvents] = useState<HistoryItem[] | null>(null)
  const [recentHistoryFailed, setRecentHistoryFailed] = useState(false)
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatus | null>(null)
  const { dashboardStats, dashboardStatsLoadState, readDashboardStats } = useOverviewStats(
    isDesktopRuntime(),
    recordDiagnostic,
  )
  const [syncProgress, setSyncProgress] = useState<SyncProgressEvent[]>([])
  const [bulkSyncAction, setBulkSyncAction] = useState<'start' | 'stop' | null>(null)
  const [bulkSyncFailed, setBulkSyncFailed] = useState(false)
  const [storedSettings, setSettings] = useState<SettingsSnapshot | null>(null)
  const settings = useMemo(() => {
    if (storedSettings?.formatLocale == null) return storedSettings
    try {
      const [formatLocale] = Intl.getCanonicalLocales(storedSettings.formatLocale)
      return { ...storedSettings, formatLocale }
    } catch {
      // Imported or older settings can contain a tag the WebView does not accept.
      return { ...storedSettings, formatLocale: null }
    }
  }, [storedSettings])
  const [remoteAccess, setRemoteAccess] = useState<RemoteAccessSnapshot | null>(null)
  const [remoteAccountStatus, setRemoteAccountStatus] = useState<RemoteAccountStatus | null>(null)
  const [isUpdatingRemoteAccess, setIsUpdatingRemoteAccess] = useState(false)
  const [remoteAccessFailure, setRemoteAccessFailure] = useState<RemoteActionFailure | null>(null)
  const [remoteAccessStatusFailed, setRemoteAccessStatusFailed] = useState(false)
  const remoteAccessUpdating = useRef(false)
  const remoteAccessReadRevision = useRef(0)
  const [isUpdatingRemoteAccount, setIsUpdatingRemoteAccount] = useState(false)
  const remoteAccountUpdating = useRef(false)
  const remoteAccountRevision = useRef(0)
  const [remoteAccountReadFailed, setRemoteAccountReadFailed] = useState(false)
  const [remoteAccountWriteFailed, setRemoteAccountWriteFailed] = useState(false)
  const settingsRef = useRef<SettingsSnapshot | null>(null)
  const pendingCopyEvents = useRef<SyncCopyEvent[] | null>([])
  const isDark = themePreference === 'dark' || (themePreference === 'system' && systemPrefersDark)
  const [legacySettingsPath, setLegacySettingsPath] = useState<string | null>(null)
  const [profileDialogOpen, setProfileDialogOpen] = useState(false)
  const [editingProfile, setEditingProfile] = useState<ProfileSummary | null>(null)
  const [isSavingProfile, setIsSavingProfile] = useState(false)
  const [profileSaveError, setProfileSaveError] = useState<string | null>(null)
  const [profileValidationIssue, setProfileValidationIssue] =
    useState<ProfileValidationIssue | null>(null)
  const [profileToDelete, setProfileToDelete] = useState<ProfileSummary | null>(null)
  const [isDeletingProfile, setIsDeletingProfile] = useState(false)
  const [profileDeleteFailed, setProfileDeleteFailed] = useState(false)
  const importedAtLeastOnce = useRef(false)
  const [isImportingSettings, setIsImportingSettings] = useState(false)
  const [legacyImportState, setLegacyImportState] = useState<{
    profilesImported?: number
    historyEventsImported?: number
    historyImportIncomplete?: boolean
    lifecycleApplyFailed?: boolean
    historyRowsRejected?: number
    historyJsonRowsAlreadyProcessed?: number
    syncStatsImported?: boolean
    syncStatsStatus?: LegacyImportSummary['syncStatsStatus']
    failed?: boolean
  } | null>(null)
  const [bridgeError, setBridgeError] = useState(false)
  const [profilesLoadFailed, setProfilesLoadFailed] = useState(false)
  const [settingsLoadFailed, setSettingsLoadFailed] = useState(false)
  const [settingsRecoveryBackup, setSettingsRecoveryBackup] = useState<string | null>(null)
  const [historyWriteFailed, setHistoryWriteFailed] = useState(false)
  const [issuesDialogOpen, setIssuesDialogOpen] = useState(false)
  const [conflictNotice, setConflictNotice] = useState<{ id: number; file: string } | null>(null)
  const [dismissedGlobalNoticeIds, setDismissedGlobalNoticeIds] = useState<Set<string>>(
    () => new Set(),
  )
  const [dismissedConflictNoticeId, setDismissedConflictNoticeId] = useState<number | null>(null)
  const [networkOnline, setNetworkOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )
  const latestRunIds = useRef(new Map<string, string>())
  const conflictNoticeSequence = useRef(0)
  const terminalRunIds = useRef(new Set<string>())
  const progressEventSequence = useRef(0)
  const liveProgressEvents = useRef(
    new Map<string, { event: SyncProgressEvent; sequence: number }>(),
  )
  const syncProgressListenerReady = useRef<Promise<void>>(Promise.resolve())
  const latestRuntimeRead = useRef<symbol | null>(null)
  const refreshRuntimeStatus = useCallback(async () => {
    const read = Symbol()
    latestRuntimeRead.current = read
    try {
      const status = await getRuntimeStatus()
      if (latestRuntimeRead.current === read) setRuntimeStatus(status ?? null)
    } catch (error) {
      if (latestRuntimeRead.current === read) throw error
    }
  }, [])
  const onProfileStopped = useCallback(
    async (profileId: string) => {
      setProfiles((current) =>
        current.map((profile) =>
          profile.id === profileId ? { ...profile, status: 'idle' } : profile,
        ),
      )
      try {
        const [nextProfiles] = await Promise.all([listProfiles(), refreshRuntimeStatus()])
        setProfiles(nextProfiles)
      } catch (error) {
        recordDiagnostic('refresh_profile_after_stop', error)
      }
    },
    [refreshRuntimeStatus],
  )
  const { runs, run, stop, updateRun, forgetRun, clearResults } = useProfileRuns(
    syncProgressListenerReady,
    onProfileStopped,
  )
  const overviewRefreshQueue = useRef<ReturnType<typeof createRefreshQueue> | null>(null)
  const locale = normalizeLocale(settings?.language ?? null)
  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])
  const softwareUpdate = useSoftwareUpdateCheck(appInfo?.updateMode === 'setup')
  const readySetupVersion = appInfo?.updateMode === 'setup' ? softwareUpdate.version : undefined
  const notifiedSetupVersion = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!readySetupVersion || !settings?.notificationsEnabled) return
    if (notifiedSetupVersion.current === readySetupVersion) return
    notifiedSetupVersion.current = readySetupVersion
    try {
      sendNotification({
        title: t(locale, 'updates.title'),
        body: t(locale, 'updates.ready', { version: readySetupVersion }),
      })
    } catch (error) {
      recordDiagnostic('update_notification', error)
    }
  }, [locale, readySetupVersion, settings?.notificationsEnabled])

  useEffect(() => {
    const revealSelectedNavigationItem = () => {
      const navigation = primaryNavRef.current
      const currentItem =
        navigation?.querySelector<HTMLElement>('.onesync-nav-item:focus-visible') ??
        navigation?.querySelector<HTMLElement>('.onesync-nav-item[aria-current="page"]')
      if (navigation && currentItem) revealNavigationItem(navigation, currentItem)
    }

    revealSelectedNavigationItem()
    window.addEventListener('resize', revealSelectedNavigationItem)
    return () => window.removeEventListener('resize', revealSelectedNavigationItem)
  }, [isSidebarCollapsed, locale, page])

  useEffect(() => {
    if (page !== 'settings' || !isDesktopRuntime()) return
    let active = true
    let accessPollRevision: number | undefined
    let accountPollRevision: number | undefined
    const refreshRemoteAccess = () => {
      if (
        !remoteAccessUpdating.current &&
        accessPollRevision !== remoteAccessReadRevision.current
      ) {
        const revision = remoteAccessReadRevision.current
        accessPollRevision = revision
        const isCurrent = () => active && revision === remoteAccessReadRevision.current
        void getRemoteAccessStatus()
          .then((snapshot) => {
            if (!isCurrent()) return
            setRemoteAccess(snapshot)
            setRemoteAccessStatusFailed(false)
          })
          .catch((error) => {
            if (!isCurrent()) return
            setRemoteAccessStatusFailed(true)
            recordDiagnostic('remote_access_status', error)
          })
          .finally(() => {
            if (accessPollRevision === revision) accessPollRevision = undefined
          })
      }
      if (remoteAccountUpdating.current || accountPollRevision === remoteAccountRevision.current)
        return
      const revision = remoteAccountRevision.current
      accountPollRevision = revision
      const accountCurrent = () => active && revision === remoteAccountRevision.current
      void getRemoteAccountStatus()
        .then((snapshot) => {
          if (!accountCurrent()) return
          setRemoteAccountStatus(snapshot)
          setRemoteAccountReadFailed(false)
        })
        .catch((error) => {
          if (!accountCurrent()) return
          setRemoteAccountReadFailed(true)
          recordDiagnostic('remote_account_status', error)
        })
        .finally(() => {
          if (accountPollRevision === revision) accountPollRevision = undefined
        })
    }
    refreshRemoteAccess()
    const timer = window.setInterval(refreshRemoteAccess, 5000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [page])

  useEffect(() => {
    settingsRef.current = settings
  }, [settings])

  useEffect(() => {
    const root = document.documentElement
    const previousTheme = root.getAttribute('data-theme')
    const currentTheme = isDark ? 'dark' : 'light'
    root.setAttribute('data-theme', currentTheme)

    return () => {
      if (root.getAttribute('data-theme') !== currentTheme) return
      if (previousTheme === null) root.removeAttribute('data-theme')
      else root.setAttribute('data-theme', previousTheme)
    }
  }, [isDark])

  useEffect(() => {
    try {
      window.localStorage.setItem('onesync.ui.sidebarCollapsed', String(isSidebarCollapsed))
    } catch {}
  }, [isSidebarCollapsed])

  useEffect(() => {
    const appWindow = getDesktopWindow()
    if (!appWindow) return
    let active = true
    let unlisten: (() => void) | undefined
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined
    const refreshWindowState = () => {
      if (refreshTimeout) clearTimeout(refreshTimeout)
      refreshTimeout = setTimeout(() => {
        void appWindow
          .isMaximized()
          .then((maximized) => {
            if (active) setIsWindowMaximized(maximized)
          })
          .catch((error) => recordDiagnostic('window-maximize-state', error))
      }, 80)
    }

    refreshWindowState()
    void appWindow
      .onResized(refreshWindowState)
      .then((stopListening) => {
        if (active) unlisten = stopListening
        else stopListening()
      })
      .catch((error) => recordDiagnostic('window-resize-listener', error))

    return () => {
      active = false
      if (refreshTimeout) clearTimeout(refreshTimeout)
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    const handleOnline = () => {
      setNetworkOnline(true)
      setDismissedGlobalNoticeIds((current) => {
        if (!current.has('network-offline')) return current
        const next = new Set(current)
        next.delete('network-offline')
        return next
      })
    }
    const handleOffline = () => setNetworkOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  const latestHistoryRead = useRef<symbol | null>(null)
  const readRecentHistory = useCallback(async () => {
    // Startup, navigation and sync events can request overlapping snapshots.
    const read = Symbol()
    latestHistoryRead.current = read
    try {
      const result = await queryHistory(
        { level: null, syncId: null, query: '', from: null, to: null },
        { page: 1, limit: 5, sortKey: 'time', sortDirection: 'desc', includeUnassigned: false },
      )
      if (latestHistoryRead.current !== read) return
      setRecentEvents(result.items)
      setRecentHistoryFailed(false)
    } catch {
      if (latestHistoryRead.current === read) setRecentHistoryFailed(true)
    }
  }, [])

  const refreshOverviewData = useCallback(async () => {
    await Promise.all([readDashboardStats(), readRecentHistory()])
  }, [readDashboardStats, readRecentHistory])

  const scheduleOverviewRefresh = useCallback(() => overviewRefreshQueue.current?.schedule(), [])
  useEffect(() => {
    const queue = createRefreshQueue(refreshOverviewData)
    overviewRefreshQueue.current = queue
    return () => {
      overviewRefreshQueue.current = null
      queue.dispose()
    }
  }, [refreshOverviewData])

  useEffect(() => {
    document.documentElement.removeAttribute('data-density')
    try {
      window.localStorage.removeItem('onesync.ui.density')
    } catch {}
  }, [])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
    const updateSystemTheme = () => setSystemPrefersDark(colorScheme.matches)
    updateSystemTheme()

    if (typeof colorScheme.addEventListener === 'function') {
      colorScheme.addEventListener('change', updateSystemTheme)
      return () => colorScheme.removeEventListener('change', updateSystemTheme)
    }

    colorScheme.addListener(updateSystemTheme)
    return () => colorScheme.removeListener(updateSystemTheme)
  }, [])

  useEffect(() => {
    if (!isDesktopRuntime()) return

    let active = true
    const progressRequestSequence = progressEventSequence.current
    const readWhile =
      (isCurrent: () => boolean) =>
      <T,>(request: Promise<T>, apply: (value: T) => void, fail = () => setBridgeError(true)) => {
        void settle(request).then((result) => {
          if (!isCurrent()) return
          if (result.ok) apply(result.value)
          else fail()
        })
      }
    const load = readWhile(() => active)
    // A user can complete an import before one of the initial snapshots arrives.
    const loadBeforeImport = readWhile(() => active && !importedAtLeastOnce.current)
    load(getAppInfo(), (info) => {
      if (info) setAppInfo(info)
    })
    loadBeforeImport(
      listProfiles(),
      (items) => {
        setProfiles(items ?? [])
        setProfilesLoadState('ready')
        setProfilesLoadFailed(false)
      },
      () => {
        setProfilesLoadState('unavailable')
        setProfilesLoadFailed(true)
      },
    )
    void refreshRuntimeStatus().catch(() => {
      if (active && !importedAtLeastOnce.current) setBridgeError(true)
    })
    loadBeforeImport(
      getSettings(),
      (snapshot) => {
        if (!snapshot) return
        setSettings(snapshot)
        setThemePreference(snapshot.theme)
        setSettingsRecoveryBackup(snapshot.recoveryBackup ?? null)
        setSettingsLoadFailed(false)
      },
      () => {
        // A later import must not replay an entire session of copy notifications.
        pendingCopyEvents.current = null
        setSettingsLoadFailed(true)
      },
    )
    loadBeforeImport(getLegacySettingsPath(), setLegacySettingsPath)
    void readDashboardStats().then(({ ok }) => {
      if (active && !ok) setBridgeError(true)
    })
    load(getSyncStatus(), (snapshot) => {
      const activeRuns = mergeProgressEvents(
        snapshot ?? [],
        liveProgressEvents.current,
        progressRequestSequence,
      )
      setSyncProgress(activeRuns)
      for (const run of activeRuns) latestRunIds.current.set(run.profileId, run.runId)
    })

    return () => {
      active = false
      latestRuntimeRead.current = null
    }
  }, [readDashboardStats, refreshRuntimeStatus])

  useEffect(() => {
    if (!isDesktopRuntime()) return

    let active = true
    let unlisten: (() => void) | undefined
    const subscription = Promise.resolve(
      onCopyActivity((event) => {
        if (!active) return
        scheduleOverviewRefresh()
        if (event.messageKey === 'savedConflict') {
          conflictNoticeSequence.current += 1
          setConflictNotice({ id: conflictNoticeSequence.current, file: event.detail })
        }
        const currentSettings = settingsRef.current
        if (!currentSettings) {
          pendingCopyEvents.current?.push(event)
          return
        }
        if (currentSettings.notificationsEnabled)
          showCopyNotification(event, normalizeLocale(currentSettings.language))
      }),
    )
    void subscription
      .then((dispose) => {
        if (active) unlisten = dispose
        else dispose?.()
      })
      .catch((error) => recordDiagnostic('listen_copy_activity', error))

    return () => {
      active = false
      unlisten?.()
    }
  }, [scheduleOverviewRefresh])

  useEffect(() => {
    if (!isDesktopRuntime()) return

    let active = true
    let unlisten: (() => void) | undefined
    void Promise.resolve(
      onHistoryError(() => {
        setHistoryWriteFailed(true)
      }),
    )
      .then((dispose) => {
        if (active) unlisten = dispose
        else dispose?.()
      })
      .catch((error) => recordDiagnostic('listen_history_errors', error))

    return () => {
      active = false
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    if (!settings) return
    const queuedEvents = pendingCopyEvents.current
    pendingCopyEvents.current = null
    if (settings.notificationsEnabled && queuedEvents) {
      for (const event of queuedEvents) showCopyNotification(event, locale)
    }
  }, [settings, locale])

  useEffect(() => {
    if (!isDesktopRuntime()) return

    let active = true
    let unlisten: (() => void) | undefined
    const subscription = Promise.resolve(
      onSyncProgress((event) => {
        if (!active || terminalRunIds.current.has(event.runId)) return
        const currentRunId = latestRunIds.current.get(event.profileId)
        if (event.phase === 'started') {
          if (
            currentRunId &&
            currentRunId !== event.runId &&
            !terminalRunIds.current.has(currentRunId)
          )
            return
          latestRunIds.current.set(event.profileId, event.runId)
        } else if (currentRunId && currentRunId !== event.runId) {
          return
        } else if (!currentRunId) {
          latestRunIds.current.set(event.profileId, event.runId)
        }
        progressEventSequence.current += 1
        liveProgressEvents.current.set(event.profileId, {
          event,
          sequence: progressEventSequence.current,
        })
        setSyncProgress((current) => [
          ...current.filter((item) => item.profileId !== event.profileId),
          event,
        ])
        scheduleOverviewRefresh()
        if (event.phase === 'started') {
          setProfiles((current) =>
            current.map((profile) =>
              profile.id === event.profileId ? { ...profile, status: 'running' } : profile,
            ),
          )
          void refreshRuntimeStatus().catch(() => {})
        } else if (
          event.phase === 'completed' ||
          event.phase === 'cancelled' ||
          event.phase === 'failed'
        ) {
          terminalRunIds.current.add(event.runId)
          updateRun(event.profileId, { paused: event.phase === 'cancelled' })
          setProfiles((current) =>
            current.map((profile) =>
              profile.id === event.profileId
                ? { ...profile, status: event.phase === 'failed' ? 'error' : 'idle' }
                : profile,
            ),
          )
          scheduleOverviewRefresh()
          void refreshRuntimeStatus().catch(() => {})
        }
      }),
    )
    syncProgressListenerReady.current = subscription
      .then((dispose) => {
        if (active) unlisten = dispose
        else dispose?.()
      })
      .then(() => undefined)
      .catch((error) => {
        recordDiagnostic('listen_sync_progress', error)
        return undefined
      })

    return () => {
      active = false
      unlisten?.()
    }
  }, [refreshRuntimeStatus, scheduleOverviewRefresh, updateRun])

  useEffect(() => {
    if (!isDesktopRuntime() || page !== 'overview') return

    void readRecentHistory()
    return () => {
      latestHistoryRead.current = null
    }
  }, [page, readRecentHistory])

  const selectedPage = pages.find((item) => item.id === page) ?? pages[0]
  const toggleWindowMaximize = () => {
    const appWindow = getDesktopWindow()
    if (!appWindow) return
    void appWindow
      .toggleMaximize()
      .then(() => appWindow.isMaximized())
      .then(setIsWindowMaximized)
      .catch((error) => recordDiagnostic('window-maximize', error))
  }
  const minimizeWindow = () => {
    const appWindow = getDesktopWindow()
    if (!appWindow) return
    void appWindow.minimize().catch((error) => recordDiagnostic('window-minimize', error))
  }
  const closeWindow = () => {
    const appWindow = getDesktopWindow()
    if (!appWindow) return
    void appWindow.close().catch((error) => recordDiagnostic('window-close', error))
  }
  const runningProfileCount =
    runtimeStatus?.running ?? profiles.filter((profile) => profile.status === 'running').length
  const allIssueGroups: AppIssueGroup[] = [
    {
      id: 'profiles',
      page: 'profiles',
      count:
        Number(profilesLoadFailed) +
        profiles.filter((profile) => profile.status === 'error').length +
        Number(bulkSyncFailed) +
        Number(profileSaveError !== null) +
        Number(profileDeleteFailed) +
        Array.from(runs.values()).filter(
          ({ result }) => result?.failed || (result?.summary?.errors ?? 0) > 0,
        ).length,
    },
    {
      id: 'history',
      page: 'history',
      count: Number(historyWriteFailed) + Number(recentHistoryFailed),
    },
    {
      id: 'settings',
      page: 'settings',
      count:
        Number(settingsLoadFailed) +
        Number(settingsRecoveryBackup !== null) +
        Number(themeSaveFailed) +
        Number(preferencesSaveFailed) +
        Number(notificationPermissionFailed) +
        Number(legacyImportState?.failed === true),
    },
    {
      id: 'app',
      page: 'settings',
      count: Number(bridgeError && !settingsLoadFailed && !profilesLoadFailed),
    },
  ]
  const issueGroups = allIssueGroups.filter((group) => group.count > 0)
  const appIssueCount = issueGroups.reduce((total, group) => total + group.count, 0)
  const globalNotices: GlobalNotice[] = []

  if (readySetupVersion && page !== 'about') {
    globalNotices.push({
      id: `setup-update-${readySetupVersion}`,
      intent: 'info',
      title: t(locale, 'updates.title'),
      message: t(locale, 'updates.ready', { version: readySetupVersion }),
    })
  }

  if (!networkOnline) {
    globalNotices.push({
      id: 'network-offline',
      intent: 'warning',
      title: t(locale, 'global.network_title'),
      message: t(locale, 'global.network_body'),
    })
  }
  if (conflictNotice && conflictNotice.id !== dismissedConflictNoticeId) {
    globalNotices.push({
      id: `conflict-${conflictNotice.id}`,
      intent: 'warning',
      title: t(locale, 'global.conflict_title'),
      message: t(locale, 'notification.conflict_body', { file: conflictNotice.file }),
    })
  }
  if (settingsRecoveryBackup) {
    globalNotices.push({
      id: 'settings-recovered',
      intent: 'warning',
      title: t(locale, 'global.settings_title'),
      message: t(locale, 'setting.recovered', { path: settingsRecoveryBackup }),
    })
  } else if (settingsLoadFailed) {
    globalNotices.push({
      id: 'settings-unavailable',
      intent: 'error',
      title: t(locale, 'global.settings_title'),
      message: t(locale, 'setting.load_failed'),
    })
  }
  if (profilesLoadFailed && page !== 'profiles') {
    globalNotices.push({
      id: 'profiles-unavailable',
      intent: 'error',
      title: t(locale, 'global.profiles_title'),
      message: t(locale, 'profile.load_failed'),
    })
  }
  if (historyWriteFailed) {
    globalNotices.push({
      id: 'history-write-failed',
      intent: 'error',
      title: t(locale, 'global.history_title'),
      message: t(locale, 'history.write_failed'),
    })
  }
  if (themeSaveFailed) {
    globalNotices.push({
      id: 'theme-save-failed',
      intent: 'error',
      title: t(locale, 'global.theme_title'),
      message: t(locale, 'theme.save_failed'),
    })
  }
  if (bridgeError && !settingsLoadFailed && !profilesLoadFailed) {
    globalNotices.push({
      id: 'desktop-bridge-unavailable',
      intent: 'error',
      title: t(locale, 'global.desktop_title'),
      message: t(locale, 'runtime.unavailable'),
    })
  }
  const visibleGlobalNotices = globalNotices.filter(
    (notice) => !dismissedGlobalNoticeIds.has(notice.id),
  )

  const handleAddProfile = () => {
    setEditingProfile(null)
    setProfileSaveError(null)
    setProfileValidationIssue(null)
    setProfileDialogOpen(true)
  }

  const handleEditProfile = useCallback((profile: ProfileSummary) => {
    setEditingProfile(profile)
    setProfileSaveError(null)
    setProfileValidationIssue(null)
    setProfileDialogOpen(true)
  }, [])

  const handleRequestDeleteProfile = useCallback(
    (profile: ProfileSummary, trigger: HTMLButtonElement) => {
      profileDeleteTrigger.current = trigger
      setProfileToDelete(profile)
      setProfileDeleteFailed(false)
    },
    [],
  )

  const handleCloseProfileDialog = () => {
    if (isSavingProfile) return
    setProfileDialogOpen(false)
    setEditingProfile(null)
    setProfileSaveError(null)
    setProfileValidationIssue(null)
  }

  const handleSaveProfile = async (draft: ProfileDraft) => {
    setProfileSaveError(null)
    const validationIssue = validateProfileDraft(draft)
    if (validationIssue) {
      setProfileValidationIssue(validationIssue)
      return
    }
    setIsSavingProfile(true)
    setProfileValidationIssue(null)
    try {
      const saved = editingProfile
        ? await updateProfile(editingProfile.id, draft)
        : await createProfile(draft)
      setProfiles((current) =>
        editingProfile
          ? current.map((profile) => (profile.id === saved.id ? saved : profile))
          : [...current, saved],
      )
      setRuntimeStatus((current) =>
        current
          ? { ...current, profiles: editingProfile ? current.profiles : current.profiles + 1 }
          : current,
      )
      setProfileDialogOpen(false)
      setEditingProfile(null)
    } catch (error) {
      setProfileSaveError(profilePathIssue(error) ?? 'dialog.save_failed')
    } finally {
      setIsSavingProfile(false)
    }
  }

  const handleConfirmDeleteProfile = async () => {
    if (!profileToDelete || isDeletingProfile) return
    setIsDeletingProfile(true)
    setProfileDeleteFailed(false)
    try {
      await deleteProfile(profileToDelete.id)
      setProfiles((current) => current.filter((profile) => profile.id !== profileToDelete.id))
      forgetRun(profileToDelete.id)
      setRuntimeStatus((current) =>
        current ? { ...current, profiles: Math.max(0, current.profiles - 1) } : current,
      )
      setProfileToDelete(null)
    } catch {
      setProfileDeleteFailed(true)
    } finally {
      setIsDeletingProfile(false)
    }
  }

  const refreshSyncStatus = async (actionSequence: number) => {
    const progressRequestSequence = progressEventSequence.current
    const [nextStatus] = await Promise.all([getSyncStatus(), refreshRuntimeStatus()])
    const currentStatus = mergeProgressEvents(
      nextStatus ?? [],
      liveProgressEvents.current,
      progressRequestSequence,
      actionSequence,
    )
    for (const run of currentStatus) {
      latestRunIds.current.set(run.profileId, run.runId)
    }
    setSyncProgress(currentStatus)
  }

  const handleStartAllProfiles = async () => {
    setBulkSyncAction('start')
    setBulkSyncFailed(false)
    clearResults()
    try {
      await syncProgressListenerReady.current
      const actionSequence = progressEventSequence.current
      const results = await startAllSyncProfiles()
      for (const result of results) {
        if (result.error)
          updateRun(result.profileId, {
            result: { failed: true, issue: profilePathIssue(result.error) },
          })
      }
      if (results.some((result) => result.error)) setBulkSyncFailed(true)
      await refreshSyncStatus(actionSequence)
    } catch {
      setBulkSyncFailed(true)
    } finally {
      setBulkSyncAction(null)
    }
  }

  const handleStopAllProfiles = async () => {
    setBulkSyncAction('stop')
    setBulkSyncFailed(false)
    try {
      await syncProgressListenerReady.current
      const actionSequence = progressEventSequence.current
      const results = await stopAllSyncProfiles()
      if (results.some((result) => result.error)) setBulkSyncFailed(true)
      await refreshSyncStatus(actionSequence)
    } catch {
      setBulkSyncFailed(true)
    } finally {
      setBulkSyncAction(null)
    }
  }

  const handleRetryProfiles = async () => {
    setProfilesLoadFailed(false)
    setProfilesLoadState('loading')
    try {
      setProfiles(await listProfiles())
      setProfilesLoadState('ready')
    } catch (error) {
      setProfilesLoadState('unavailable')
      setProfilesLoadFailed(true)
      recordDiagnostic('reload_profiles', error)
    }
  }

  const handleThemeChange = async (theme: ThemePreference) => {
    const desktopRuntime = isDesktopRuntime()
    if (desktopRuntime && !settings) return
    const previousTheme = themePreference
    setThemePreference(theme)
    setThemeSaveFailed(false)
    if (!desktopRuntime) return

    setIsSavingTheme(true)
    try {
      const updatedSettings = await updateTheme(theme)
      setThemePreference(updatedSettings.theme)
      setSettings((current) =>
        current ? { ...current, theme: updatedSettings.theme } : updatedSettings,
      )
    } catch {
      setThemePreference(previousTheme)
      setThemeSaveFailed(true)
    } finally {
      setIsSavingTheme(false)
    }
  }

  const handleLanguageChange = async (language: 'en' | 'vi') => {
    if (!settings || !isDesktopRuntime()) return
    setIsSavingPreferences(true)
    setPreferencesSaveFailed(false)
    setNotificationPermissionFailed(false)
    try {
      const updatedSettings = await updateLanguage(language)
      setSettings((current) =>
        current ? { ...current, language: updatedSettings.language } : updatedSettings,
      )
    } catch (error) {
      setPreferencesSaveFailed(true)
      recordDiagnostic('language_preference', error)
    } finally {
      setIsSavingPreferences(false)
    }
  }

  const handleApplicationPreferenceChange = async (
    preference: 'launchAtLogin' | 'startInTray',
    checked: boolean,
  ) => {
    if (!settings || !isDesktopRuntime()) return
    setIsSavingPreferences(true)
    setPreferencesSaveFailed(false)
    setNotificationPermissionFailed(false)
    try {
      const updatedSettings = await updateApplicationPreferences(
        preference === 'launchAtLogin' ? checked : settings.launchAtLogin,
        preference === 'startInTray' ? checked : settings.startInTray,
      )
      setSettings((current) =>
        current
          ? {
              ...current,
              launchAtLogin: updatedSettings.launchAtLogin,
              startInTray: updatedSettings.startInTray,
            }
          : updatedSettings,
      )
    } catch (error) {
      setPreferencesSaveFailed(true)
      recordDiagnostic('application_preferences', error)
    } finally {
      setIsSavingPreferences(false)
    }
  }

  const beginRemoteAccessUpdate = () => {
    if (!isDesktopRuntime() || remoteAccessUpdating.current) return false
    remoteAccessUpdating.current = true
    remoteAccessReadRevision.current += 1
    setIsUpdatingRemoteAccess(true)
    setRemoteAccessFailure(null)
    return true
  }

  const endRemoteAccessUpdate = () => {
    remoteAccessUpdating.current = false
    setIsUpdatingRemoteAccess(false)
  }

  const handleRemoteAccessChange = async (enabled: boolean) => {
    if (!beginRemoteAccessUpdate()) return
    try {
      const snapshot = await setRemoteAccessEnabled(enabled)
      setRemoteAccess(snapshot)
      setRemoteAccessStatusFailed(false)
      setSettings((current) =>
        current ? { ...current, remoteAccessEnabled: snapshot.enabled } : current,
      )
    } catch (error) {
      setRemoteAccessFailure(enabled ? 'enable' : 'disable')
      recordDiagnostic('remote_access_toggle', error)
      try {
        setRemoteAccess(await getRemoteAccessStatus())
        setRemoteAccessStatusFailed(false)
      } catch (statusError) {
        setRemoteAccessStatusFailed(true)
        recordDiagnostic('remote_access_status', statusError)
      }
    } finally {
      endRemoteAccessUpdate()
    }
  }

  const handleRefreshRemotePairing = async () => {
    if (!beginRemoteAccessUpdate()) return
    try {
      setRemoteAccess(await refreshRemoteAccessPairing())
      setRemoteAccessStatusFailed(false)
    } catch (error) {
      setRemoteAccessFailure('pairing')
      recordDiagnostic('remote_access_pairing_refresh', error)
    } finally {
      endRemoteAccessUpdate()
    }
  }

  const handleRevokeRemoteSessions = async () => {
    if (!beginRemoteAccessUpdate()) return
    try {
      setRemoteAccess(await revokeRemoteAccessSessions())
      setRemoteAccessStatusFailed(false)
    } catch (error) {
      setRemoteAccessFailure('revoke')
      recordDiagnostic('remote_access_sessions_revoke', error)
    } finally {
      endRemoteAccessUpdate()
    }
  }

  const handleCreateInitialRemoteAdministrator = async (
    username: string,
    password: string,
  ): Promise<boolean> => {
    if (remoteAccountUpdating.current) return false
    remoteAccountUpdating.current = true
    remoteAccountRevision.current += 1
    setIsUpdatingRemoteAccount(true)
    setRemoteAccountWriteFailed(false)
    try {
      setRemoteAccountStatus(await createInitialRemoteAdministrator(username, password))
      return true
    } catch (error) {
      setRemoteAccountWriteFailed(true)
      recordDiagnostic('remote_admin_bootstrap', error)
      return false
    } finally {
      remoteAccountUpdating.current = false
      setIsUpdatingRemoteAccount(false)
    }
  }

  const handleResetRemoteAdministratorPassword = async (
    username: string,
    password: string,
  ): Promise<boolean> => {
    if (remoteAccountUpdating.current) return false
    remoteAccountUpdating.current = true
    remoteAccountRevision.current += 1
    setIsUpdatingRemoteAccount(true)
    setRemoteAccountWriteFailed(false)
    try {
      setRemoteAccountStatus(await resetRemoteAdministratorPassword(username, password))
      return true
    } catch (error) {
      setRemoteAccountWriteFailed(true)
      recordDiagnostic('remote_admin_password_reset', error)
      return false
    } finally {
      remoteAccountUpdating.current = false
      setIsUpdatingRemoteAccount(false)
    }
  }

  const handleUserPreferencesChange = async (
    preference: 'notificationsEnabled' | 'formatLocale',
    value: boolean | string | null,
  ) => {
    if (!settings || !isDesktopRuntime()) return
    setIsSavingPreferences(true)
    setPreferencesSaveFailed(false)
    setNotificationPermissionFailed(false)
    try {
      const notificationsEnabled =
        preference === 'notificationsEnabled' ? value === true : settings.notificationsEnabled
      const formatLocale =
        preference === 'formatLocale'
          ? typeof value === 'string'
            ? value
            : null
          : settings.formatLocale
      if (preference === 'notificationsEnabled' && notificationsEnabled) {
        const permission = (await isPermissionGranted()) ? 'granted' : await requestPermission()
        if (permission !== 'granted') {
          setNotificationPermissionFailed(true)
          return
        }
      }
      const updatedSettings = await updateUserPreferences(notificationsEnabled, formatLocale)
      setSettings((current) =>
        current
          ? {
              ...current,
              notificationsEnabled: updatedSettings.notificationsEnabled,
              formatLocale: updatedSettings.formatLocale,
            }
          : updatedSettings,
      )
    } catch (error) {
      setPreferencesSaveFailed(true)
      recordDiagnostic('user_preferences', error)
    } finally {
      setIsSavingPreferences(false)
    }
  }

  const handleImportSettings = async (detectedSettingsPath?: string) => {
    setIsImportingSettings(true)
    setLegacyImportState(null)
    try {
      const sourcePath =
        detectedSettingsPath ??
        (await open({
          multiple: false,
          filters: [{ name: 'OneSync settings', extensions: ['json'] }],
        }))
      if (typeof sourcePath !== 'string') return

      const result = await importLegacySettings(sourcePath)
      importedAtLeastOnce.current = true
      setSettings(result.settings)
      setSettingsLoadFailed(false)
      setSettingsRecoveryBackup(null)
      setLegacySettingsPath(
        result.historyImportIncomplete || result.syncStatsStatus === 'failed' ? sourcePath : null,
      )
      setThemePreference(result.settings.theme)
      setLegacyImportState({
        profilesImported: result.profilesImported,
        historyEventsImported: result.historyEventsImported,
        historyImportIncomplete: result.historyImportIncomplete,
        lifecycleApplyFailed: result.lifecycleApplyFailed,
        historyRowsRejected: result.historyRowsRejected,
        historyJsonRowsAlreadyProcessed: result.historyJsonRowsAlreadyProcessed,
        syncStatsImported: result.syncStatsImported,
        syncStatsStatus: result.syncStatsStatus,
      })
      // A failed UI refresh cannot undo an import already committed on disk.
      const [nextProfiles, nextStatus] = await Promise.allSettled([
        listProfiles(),
        refreshRuntimeStatus(),
      ])
      if (nextProfiles.status === 'fulfilled') {
        setProfiles(nextProfiles.value)
        setProfilesLoadState('ready')
        setProfilesLoadFailed(false)
      } else {
        setProfilesLoadState('unavailable')
        setProfilesLoadFailed(true)
        recordDiagnostic('legacy_import_profiles_refresh', nextProfiles.reason)
      }
      if (nextStatus.status === 'rejected')
        recordDiagnostic('legacy_import_status_refresh', nextStatus.reason)
      scheduleOverviewRefresh()
    } catch (error) {
      setLegacyImportState({ failed: true })
      recordDiagnostic('legacy_settings_import', error)
    } finally {
      setIsImportingSettings(false)
    }
  }

  return (
    <ThemeScope className="app-theme" dark={isDark}>
      <SidebarProvider
        open={!sidebarIconOnly}
        onOpenChange={(open) => setIsSidebarCollapsed(!open)}
        keyboardShortcut={false}
        className={`app-frame${sidebarIconOnly ? ' app-frame--sidebar-collapsed' : ''}`}
        data-theme={isDark ? 'dark' : 'light'}
        data-scroll-hidden={page !== 'history' && isScrollChromeHidden}
        data-sidebar-rail={hasSidebarRail}
        data-page={page}
      >
        <div
          className="app-titlebar"
          data-tauri-drag-region
          onDoubleClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest('button, .app-titlebar__controls')
            )
              return
            toggleWindowMaximize()
          }}
        >
          <div className="app-titlebar__leading">
            <div className="app-titlebar__identity" data-tauri-drag-region>
              <img src={oneSyncLogo} alt="" draggable={false} data-tauri-drag-region />
              <span className="app-titlebar__name" data-tauri-drag-region>
                {t(locale, 'app.name')}
              </span>
            </div>
            <Tooltip
              withArrow
              content={t(
                locale,
                isSidebarCollapsed ? 'nav.expand_sidebar' : 'nav.collapse_sidebar',
              )}
              relationship="label"
            >
              <Button
                className="sidebar-collapse-toggle"
                appearance="subtle"
                size="small"
                icon={
                  isSidebarCollapsed ? <PanelLeftExpandRegular /> : <PanelLeftContractRegular />
                }
                aria-label={t(
                  locale,
                  isSidebarCollapsed ? 'nav.expand_sidebar' : 'nav.collapse_sidebar',
                )}
                aria-expanded={!isSidebarCollapsed}
                aria-controls="app-primary-menu"
                onClick={() => setIsSidebarCollapsed((collapsed) => !collapsed)}
              />
            </Tooltip>
          </div>
          {getDesktopWindow() && (
            <div
              className="app-titlebar__controls"
              role="group"
              aria-label={t(locale, 'window.controls')}
            >
              <Tooltip withArrow content={t(locale, 'window.minimize')} relationship="label">
                <Button
                  className="window-control"
                  appearance="subtle"
                  size="small"
                  icon={<SubtractRegular />}
                  aria-label={t(locale, 'window.minimize')}
                  onClick={minimizeWindow}
                />
              </Tooltip>
              <Tooltip
                withArrow
                content={t(locale, isWindowMaximized ? 'window.restore' : 'window.maximize')}
                relationship="label"
              >
                <Button
                  id="onesync-snap-maximize"
                  className="window-control window-control--maximize"
                  appearance="subtle"
                  size="small"
                  icon={isWindowMaximized ? <ArrowMinimizeRegular /> : <SquareRegular />}
                  aria-label={t(locale, isWindowMaximized ? 'window.restore' : 'window.maximize')}
                  onClick={toggleWindowMaximize}
                />
              </Tooltip>
              <Tooltip withArrow content={t(locale, 'window.close')} relationship="label">
                <Button
                  className="window-control window-control--close"
                  appearance="subtle"
                  size="small"
                  icon={<DismissRegular />}
                  aria-label={t(locale, 'window.close')}
                  onClick={closeWindow}
                />
              </Tooltip>
            </div>
          )}
        </div>
        <Sidebar
          collapsible="none"
          role="complementary"
          className={`onesync-nav-surface app-sidebar${sidebarIconOnly ? ' app-sidebar--collapsed' : ''}`}
        >
          <nav
            ref={primaryNavRef}
            className="primary-nav"
            aria-label={t(locale, 'nav.primary')}
            onFocus={(event) => {
              if (
                event.target instanceof HTMLElement &&
                event.target.matches('.onesync-nav-item:focus-visible')
              ) {
                revealNavigationItem(event.currentTarget, event.target)
              }
            }}
          >
            <SidebarMenu id="app-primary-menu" className="primary-nav__menu">
              {pages.map((item) => {
                const label = t(locale, `nav.${item.id}`)
                const isActive = page === item.id
                return (
                  <SidebarMenuItem key={item.id} className="primary-nav__entry">
                    <SidebarMenuButton
                      className="onesync-nav-item"
                      type="button"
                      value={item.id}
                      size="lg"
                      isActive={isActive}
                      aria-label={label}
                      aria-current={isActive ? 'page' : undefined}
                      tooltip={
                        sidebarIconOnly
                          ? { children: label, className: 'app-sidebar-tooltip' }
                          : undefined
                      }
                      onClick={() => setPage(item.id)}
                    >
                      <span className="onesync-nav-icon" aria-hidden="true">
                        {isActive ? item.selectedIcon : item.icon}
                      </span>
                      <span className="nav-label">{label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </nav>
        </Sidebar>

        <div className="main-pane">
          {page !== 'history' && page !== 'profiles' && (
            <header className="topbar">
              <div className="topbar-title">
                <h1>{t(locale, `nav.${selectedPage.id}`)}</h1>
              </div>
            </header>
          )}

          {visibleGlobalNotices.length > 0 && (
            <MessageBarGroup
              className="global-alert-group"
              role="region"
              aria-label={t(locale, 'global.alerts_aria')}
              animate="exit-only"
            >
              {visibleGlobalNotices.map((notice) => (
                <MessageBar
                  key={notice.id}
                  role="group"
                  aria-label={notice.title}
                  intent={notice.intent}
                  shape="square"
                  layout="multiline"
                  politeness={notice.intent === 'error' ? 'assertive' : 'polite'}
                >
                  <MessageBarBody>
                    <MessageBarTitle>{notice.title}</MessageBarTitle> {notice.message}
                  </MessageBarBody>
                  <MessageBarActions
                    containerAction={
                      <Tooltip
                        withArrow
                        content={t(locale, 'global.dismiss_alert')}
                        relationship="label"
                      >
                        <Button
                          appearance="subtle"
                          size="small"
                          icon={<DismissRegular />}
                          aria-label={t(locale, 'global.dismiss_alert')}
                          onClick={() => {
                            if (notice.id.startsWith('conflict-')) {
                              setDismissedConflictNoticeId(
                                Number(notice.id.slice('conflict-'.length)),
                              )
                            } else {
                              setDismissedGlobalNoticeIds((current) =>
                                new Set(current).add(notice.id),
                              )
                            }
                          }}
                        />
                      </Tooltip>
                    }
                  >
                    {notice.id === 'profiles-unavailable' && (
                      <Button
                        appearance="secondary"
                        size="small"
                        icon={<ArrowClockwiseRegular />}
                        onClick={() => void handleRetryProfiles()}
                      >
                        {t(locale, 'button.retry')}
                      </Button>
                    )}
                    {notice.id.startsWith('setup-update-') && (
                      <Button appearance="secondary" size="small" onClick={() => setPage('about')}>
                        {t(locale, 'updates.view')}
                      </Button>
                    )}
                  </MessageBarActions>
                </MessageBar>
              ))}
            </MessageBarGroup>
          )}

          <main
            className={`page-content${page === 'history' ? ' page-content--history' : ''}`}
            key={page}
          >
            {page === 'overview' && (
              <OverviewPage
                locale={locale}
                formatLocale={settings?.formatLocale ?? undefined}
                recentEvents={recentEvents}
                recentHistoryFailed={recentHistoryFailed}
                dashboardStats={dashboardStats}
                dashboardStatsLoadState={dashboardStatsLoadState}
                profiles={profiles}
                profilesLoadState={profilesLoadState}
                profileCount={profiles.length}
                runningCount={runningProfileCount}
                syncProgress={syncProgress}
                onAdd={handleAddProfile}
                onViewProfiles={() => setPage('profiles')}
                onViewHistory={() => setPage('history')}
              />
            )}
            {page === 'profiles' && (
              <ProfilesPage
                profiles={profiles}
                profilesLoadState={profilesLoadState}
                profilesLoadFailed={profilesLoadFailed}
                runs={runs}
                syncProgress={syncProgress}
                locale={locale}
                formatLocale={settings?.formatLocale ?? undefined}
                bulkSyncAction={bulkSyncAction}
                bulkSyncFailed={bulkSyncFailed}
                runningCount={runningProfileCount}
                onStartAll={() => void handleStartAllProfiles()}
                onStopAll={() => void handleStopAllProfiles()}
                onAdd={handleAddProfile}
                onRetryProfiles={() => void handleRetryProfiles()}
                onEdit={handleEditProfile}
                onDelete={handleRequestDeleteProfile}
                addButtonRef={profileAddButton}
                onRun={run}
                onStop={stop}
              />
            )}
            {page === 'history' && (
              <Suspense
                fallback={
                  <section className="history-page">
                    <header className="topbar history-toolbar">
                      <div className="topbar-title">
                        <h1>{t(locale, 'nav.history')}</h1>
                      </div>
                    </header>
                    <div className="history-loading" role="status">
                      {t(locale, 'status.loading_history')}
                    </div>
                  </section>
                }
              >
                <HistoryView
                  profiles={profiles}
                  locale={locale}
                  formatLocale={settings?.formatLocale ?? null}
                  onHistoryChanged={scheduleOverviewRefresh}
                />
              </Suspense>
            )}
            {page === 'settings' && (
              <SettingsPage
                appInfo={appInfo}
                settings={settings}
                settingsLoadFailed={settingsLoadFailed}
                isSavingPreferences={isSavingPreferences}
                preferencesSaveFailed={preferencesSaveFailed}
                isImporting={isImportingSettings}
                importState={legacyImportState}
                legacySettingsPath={legacySettingsPath}
                onImport={handleImportSettings}
                locale={locale}
                onLanguageChange={handleLanguageChange}
                onApplicationPreferenceChange={handleApplicationPreferenceChange}
                remoteAccess={remoteAccess}
                isUpdatingRemoteAccess={isUpdatingRemoteAccess}
                remoteAccessFailure={remoteAccessFailure}
                remoteAccessStatusFailed={remoteAccessStatusFailed}
                onRemoteAccessChange={(enabled) => void handleRemoteAccessChange(enabled)}
                onRefreshRemotePairing={() => void handleRefreshRemotePairing()}
                onRevokeRemoteSessions={() => void handleRevokeRemoteSessions()}
                remoteAccountStatus={remoteAccountStatus}
                isUpdatingRemoteAccount={isUpdatingRemoteAccount}
                remoteAccountReadFailed={remoteAccountReadFailed}
                remoteAccountWriteFailed={remoteAccountWriteFailed}
                onCreateInitialRemoteAdministrator={handleCreateInitialRemoteAdministrator}
                onResetRemoteAdministratorPassword={handleResetRemoteAdministratorPassword}
                onUserPreferencesChange={handleUserPreferencesChange}
                themePreference={themePreference}
                isSavingTheme={isSavingTheme}
                onThemeChange={(theme) => void handleThemeChange(theme)}
                notificationPermissionFailed={notificationPermissionFailed}
              />
            )}
            {page === 'about' && (
              <AboutPage
                appInfo={appInfo}
                locale={locale}
                updateCheck={softwareUpdate}
                formatLocale={settings?.formatLocale ?? undefined}
              />
            )}
          </main>
        </div>
        <footer className="app-status-bar" role="group" aria-label={t(locale, 'statusbar.aria')}>
          <Tooltip
            withArrow
            content={t(locale, 'statusbar.network_hint')}
            relationship="description"
          >
            <span
              className="app-status-item app-status-item--network"
              role="status"
              aria-label={t(
                locale,
                networkOnline ? 'statusbar.network_online' : 'statusbar.network_offline',
              )}
            >
              <span
                className={`app-status-dot ${networkOnline ? 'app-status-dot--online' : 'app-status-dot--offline'}`}
                aria-hidden="true"
              />
              <span className="app-status-label--full">
                {t(
                  locale,
                  networkOnline ? 'statusbar.network_online' : 'statusbar.network_offline',
                )}
              </span>
              <span className="app-status-label--compact">
                {t(
                  locale,
                  networkOnline
                    ? 'statusbar.network_compact_online'
                    : 'statusbar.network_compact_offline',
                )}
              </span>
            </span>
          </Tooltip>
          <span
            className="app-status-item"
            role="status"
            aria-label={t(
              locale,
              runningProfileCount > 0
                ? 'statusbar.background_running'
                : 'statusbar.background_idle',
              {
                count: runningProfileCount.toLocaleString(settings?.formatLocale ?? undefined),
              },
            )}
          >
            <span
              className={`app-status-dot ${runningProfileCount > 0 ? 'app-status-dot--running' : 'app-status-dot--idle'}`}
              aria-hidden="true"
            />
            <span className="app-status-label--full">
              {t(
                locale,
                runningProfileCount > 0
                  ? 'statusbar.background_running'
                  : 'statusbar.background_idle',
                {
                  count: runningProfileCount.toLocaleString(settings?.formatLocale ?? undefined),
                },
              )}
            </span>
            <span className="app-status-label--compact">
              {t(locale, 'statusbar.background_compact', {
                count: runningProfileCount.toLocaleString(settings?.formatLocale ?? undefined),
              })}
            </span>
          </span>
          {remoteAccess?.enabled && (
            <span
              className="app-status-item app-status-item--remote-access"
              role="status"
              aria-label={t(locale, 'statusbar.remote_access_active')}
            >
              <span className="app-status-dot app-status-dot--running" aria-hidden="true" />
              <span className="app-status-label--full">
                {t(locale, 'statusbar.remote_access_active')}
              </span>
              <span className="app-status-label--compact">
                {t(locale, 'statusbar.remote_access_compact')}
              </span>
            </span>
          )}
          {appIssueCount > 0 ? (
            <Button
              appearance="subtle"
              size="small"
              className="app-status-item app-status-item--issues app-status-item--issues-button"
              aria-haspopup="dialog"
              aria-expanded={issuesDialogOpen}
              aria-label={t(
                locale,
                appIssueCount === 1
                  ? 'statusbar.open_issues_aria_one'
                  : 'statusbar.open_issues_aria_many',
                {
                  count: appIssueCount.toLocaleString(settings?.formatLocale ?? undefined),
                },
              )}
              onClick={() => setIssuesDialogOpen(true)}
            >
              <span className="app-status-dot app-status-dot--error" aria-hidden="true" />
              <span className="app-status-label--full">
                {t(locale, appIssueCount === 1 ? 'statusbar.one_issue' : 'statusbar.issues', {
                  count: appIssueCount.toLocaleString(settings?.formatLocale ?? undefined),
                })}
              </span>
              <span className="app-status-label--compact">
                {t(
                  locale,
                  appIssueCount === 1 ? 'statusbar.one_issue_compact' : 'statusbar.issues_compact',
                  {
                    count: appIssueCount.toLocaleString(settings?.formatLocale ?? undefined),
                  },
                )}
              </span>
            </Button>
          ) : (
            <span
              className="app-status-item app-status-item--issues"
              aria-label={t(locale, 'statusbar.no_issues')}
            >
              <span className="app-status-dot app-status-dot--healthy" aria-hidden="true" />
              <span className="app-status-label--full">{t(locale, 'statusbar.no_issues')}</span>
              <span className="app-status-label--compact">
                {t(locale, 'statusbar.no_issues_compact')}
              </span>
            </span>
          )}
        </footer>
        <span className="visually-hidden" role="status" aria-atomic="true">
          {t(
            locale,
            appIssueCount === 1
              ? 'statusbar.open_issues_aria_one'
              : appIssueCount > 1
                ? 'statusbar.open_issues_aria_many'
                : 'statusbar.no_issues',
            {
              count: appIssueCount.toLocaleString(settings?.formatLocale ?? undefined),
            },
          )}
        </span>
      </SidebarProvider>
      <Dialog open={issuesDialogOpen} onOpenChange={(_, data) => setIssuesDialogOpen(data.open)}>
        <DialogSurface className="app-issue-surface">
          <DialogBody className="onesync-dialog-body">
            <DialogTitle>{t(locale, 'statusbar.issue_dialog_title')}</DialogTitle>
            <Text block size={300} className="app-issue-summary">
              {t(
                locale,
                appIssueCount === 1
                  ? 'statusbar.issue_dialog_summary_one'
                  : 'statusbar.issue_dialog_summary_many',
                {
                  count: appIssueCount.toLocaleString(settings?.formatLocale ?? undefined),
                },
              )}
            </Text>
            <div className="app-issue-list grid gap-0.5 mt-3">
              {issueGroups.map((group) => (
                <section className="app-issue-row" key={group.id}>
                  <div className="app-issue-copy grid gap-1 min-w-0">
                    <div className="app-issue-title flex items-center gap-2">
                      <Text block size={300} weight="semibold">
                        {t(locale, `statusbar.issue_group_${group.id}_title`)}
                      </Text>
                      <Badge
                        className="app-issue-count"
                        appearance="tint"
                        color="danger"
                        size="small"
                      >
                        {group.count.toLocaleString(settings?.formatLocale ?? undefined)}
                      </Badge>
                    </div>
                    <Text block size={300}>
                      {t(locale, `statusbar.issue_group_${group.id}_detail`)}
                    </Text>
                  </div>
                  <Button
                    appearance="secondary"
                    size="small"
                    onClick={() => {
                      setPage(group.page)
                      setIssuesDialogOpen(false)
                    }}
                  >
                    {t(locale, `statusbar.open_${group.id}`)}
                  </Button>
                </section>
              ))}
            </div>
            <DialogActions className="app-issue-actions">
              <Button appearance="secondary" onClick={() => setIssuesDialogOpen(false)}>
                {t(locale, 'button.close')}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <ProfileEditorDialog
        key={profileDialogOpen ? (editingProfile?.id ?? 'new') : 'closed'}
        open={profileDialogOpen}
        profile={editingProfile}
        isSaving={isSavingProfile}
        saveError={profileSaveError}
        validationIssue={profileValidationIssue}
        onValidationClear={() => setProfileValidationIssue(null)}
        locale={locale}
        formatLocale={settings?.formatLocale ?? undefined}
        onClose={handleCloseProfileDialog}
        onSave={handleSaveProfile}
      />
      <AlertDialog
        open={profileToDelete !== null}
        onOpenChange={(open) => {
          if (!open && !isDeletingProfile) setProfileToDelete(null)
        }}
      >
        <AlertDialogContent
          className="profile-delete-surface"
          aria-busy={isDeletingProfile || undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const trigger = profileDeleteTrigger.current
            if (trigger?.isConnected && !trigger.disabled) trigger.focus()
            else profileAddButton.current?.focus()
          }}
          onEscapeKeyDown={(event) => {
            if (isDeletingProfile) event.preventDefault()
          }}
        >
          <div className="onesync-dialog-body">
            <AlertDialogHeader className="place-items-start text-start">
              <AlertDialogTitle>{t(locale, 'dialog.delete_profile_title')}</AlertDialogTitle>
              <AlertDialogDescription className="w-full">
                {t(locale, 'dialog.delete_profile', { name: profileToDelete?.name ?? '' })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {profileDeleteFailed && (
              <Alert variant="destructive" className="border-0 bg-transparent p-0">
                <AlertDescription>{t(locale, 'dialog.delete_failed')}</AlertDescription>
              </Alert>
            )}
            <AlertDialogFooter className="profile-delete-actions">
              <AlertDialogCancel disabled={isDeletingProfile}>
                {t(locale, 'button.cancel')}
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                data-destructive-action="true"
                disabled={isDeletingProfile}
                onClick={(event) => {
                  event.preventDefault()
                  void handleConfirmDeleteProfile()
                }}
              >
                {isDeletingProfile
                  ? t(locale, 'button.deleting_profile')
                  : t(locale, 'button.delete_profile')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </ThemeScope>
  )
}

function formatSyncBytes(value: number, formatLocale?: string): string {
  if (!value) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  const amount = value / 1024 ** index
  return `${amount.toLocaleString(formatLocale, { maximumFractionDigits: index ? 2 : 0 })} ${units[index]}`
}

function ProfilesPage({
  profiles,
  profilesLoadState,
  profilesLoadFailed,
  runs,
  syncProgress,
  bulkSyncAction,
  bulkSyncFailed,
  runningCount,
  onAdd,
  onRetryProfiles,
  onStartAll,
  onStopAll,
  onEdit,
  onDelete,
  addButtonRef,
  onRun,
  onStop,
  locale,
  formatLocale,
}: {
  profiles: ProfileSummary[]
  profilesLoadState: MetricLoadState
  profilesLoadFailed: boolean
  runs: ReadonlyMap<string, ProfileRun>
  syncProgress: SyncProgressEvent[]
  bulkSyncAction: 'start' | 'stop' | null
  bulkSyncFailed: boolean
  runningCount: number
  onAdd: () => void
  onRetryProfiles: () => void
  onStartAll: () => void
  onStopAll: () => void
  onEdit: (profile: ProfileSummary) => void
  onDelete: (profile: ProfileSummary, trigger: HTMLButtonElement) => void
  addButtonRef: Ref<HTMLButtonElement>
  onRun: (profileId: string) => void
  onStop: (profileId: string) => void
  locale: 'en' | 'vi'
  formatLocale?: string
}) {
  const isEmpty = profiles.length === 0 && !profilesLoadFailed && profilesLoadState !== 'loading'
  const [profilePageIndex, setProfilePageIndex] = useState(0)
  const [profileQuery, setProfileQuery] = useState('')
  const [profileSortOrder, setProfileSortOrder] = useState<'asc' | 'desc'>('asc')
  const matchingProfiles = useMemo(() => {
    const query = normalizeProfileSearch(profileQuery.trim(), locale)
    const filteredProfiles = query
      ? profiles.filter((profile) =>
          [profile.name, profile.source, profile.destination].some((value) =>
            normalizeProfileSearch(value, locale).includes(query),
          ),
        )
      : profiles
    return [...filteredProfiles].sort((first, second) => {
      const order =
        first.name.localeCompare(second.name, locale, { numeric: true, sensitivity: 'base' }) ||
        first.id.localeCompare(second.id)
      return profileSortOrder === 'asc' ? order : -order
    })
  }, [locale, profileQuery, profileSortOrder, profiles])
  const pageCount = Math.ceil(matchingProfiles.length / PROFILE_PAGE_SIZE)
  const pageIndex = Math.min(profilePageIndex, Math.max(pageCount - 1, 0))
  const firstProfileIndex = pageIndex * PROFILE_PAGE_SIZE
  const visibleProfiles = useMemo(
    () => matchingProfiles.slice(firstProfileIndex, firstProfileIndex + PROFILE_PAGE_SIZE),
    [firstProfileIndex, matchingProfiles],
  )
  const progressByProfile = useMemo(
    () => new Map(syncProgress.map((event) => [event.profileId, event])),
    [syncProgress],
  )

  const changeProfilePage = (nextPage: number) => {
    const lastPageIndex = Math.max(pageCount - 1, 0)
    const boundedPageIndex = Math.min(Math.max(Math.floor(nextPage), 0), lastPageIndex)
    setProfilePageIndex(boundedPageIndex)
    const pageContent = document.querySelector('.page-content')
    if (pageContent) pageContent.scrollTop = 0
  }

  const profileListControls = (
    <div
      className="profile-list-controls"
      role="group"
      aria-label={t(locale, 'profile.search_sort_aria')}
    >
      <Input
        aria-label={t(locale, 'profile.search_aria')}
        className="profile-search-input"
        contentBefore={<SearchRegular />}
        placeholder={t(locale, 'profile.search_placeholder')}
        value={profileQuery}
        onChange={(_, data) => {
          setProfileQuery(data.value)
          setProfilePageIndex(0)
        }}
      />
      <Dropdown
        aria-label={t(locale, 'profile.sort_aria')}
        value={t(
          locale,
          profileSortOrder === 'asc' ? 'profile.sort_name_asc' : 'profile.sort_name_desc',
        )}
        selectedOptions={[profileSortOrder]}
        onOptionSelect={(_, data) => {
          if (data.optionValue === 'asc' || data.optionValue === 'desc') {
            setProfileSortOrder(data.optionValue)
            setProfilePageIndex(0)
          }
        }}
      >
        <Option value="asc">{t(locale, 'profile.sort_name_asc')}</Option>
        <Option value="desc">{t(locale, 'profile.sort_name_desc')}</Option>
      </Dropdown>
    </div>
  )

  return (
    <section className="profiles-page">
      <header className="topbar profile-page-heading">
        <div className="topbar-title">
          <h1>{t(locale, 'nav.profiles')}</h1>
        </div>
        {!isEmpty &&
          profiles.length > 0 &&
          profilesLoadState !== 'loading' &&
          !profilesLoadFailed &&
          profileListControls}
        {!isEmpty && (
          <div className="profile-page-actions">
            {bulkSyncFailed && <span role="alert">{t(locale, 'profile.bulk_sync_failed')}</span>}
            <Button
              appearance="secondary"
              icon={<ArrowSyncRegular />}
              disabled={
                !isDesktopRuntime() ||
                profilesLoadState !== 'ready' ||
                profiles.length === 0 ||
                bulkSyncAction !== null
              }
              onClick={onStartAll}
            >
              {t(locale, 'button.start_all')}
            </Button>
            <Button
              appearance="secondary"
              icon={<PauseRegular />}
              disabled={
                !isDesktopRuntime() ||
                profilesLoadState !== 'ready' ||
                runningCount === 0 ||
                bulkSyncAction !== null
              }
              onClick={onStopAll}
            >
              {t(locale, 'button.pause_all')}
            </Button>
            <Button
              ref={addButtonRef}
              appearance="primary"
              icon={<AddRegular />}
              disabled={!isDesktopRuntime() || profilesLoadState === 'loading'}
              onClick={onAdd}
            >
              {t(locale, 'button.add_profile')}
            </Button>
          </div>
        )}
      </header>
      {profilesLoadState === 'loading' ? (
        <div
          className="profile-loading-list"
          role="status"
          aria-label={t(locale, 'profile.loading')}
          aria-busy="true"
        >
          {[0, 1].map((index) => (
            <Skeleton
              key={index}
              className="profile-card-skeleton"
              animation="pulse"
              aria-hidden="true"
            >
              <div className="profile-card-skeleton__header">
                <SkeletonItem shape="rectangle" size={24} style={{ width: '42%' }} />
                <SkeletonItem shape="rectangle" size={16} style={{ width: 64 }} />
              </div>
              <div className="profile-card-skeleton__actions">
                <SkeletonItem shape="rectangle" size={32} style={{ width: 88 }} />
                <SkeletonItem shape="square" size={32} />
                <SkeletonItem shape="square" size={32} />
              </div>
              <SkeletonItem shape="rectangle" size={8} />
              <div className="profile-card-skeleton__meta">
                {[0, 1, 2].map((field) => (
                  <div className="profile-card-skeleton__meta-item" key={field}>
                    <SkeletonItem shape="rectangle" size={8} style={{ width: '48%' }} />
                    <SkeletonItem shape="rectangle" size={12} style={{ width: '84%' }} />
                  </div>
                ))}
              </div>
            </Skeleton>
          ))}
        </div>
      ) : profilesLoadFailed ? (
        <Alert
          variant="destructive"
          className="profiles-load-error has-data-[slot=alert-action]:pr-4"
        >
          <AlertDescription>{t(locale, 'profile.load_failed')}</AlertDescription>
          <AlertAction className="static">
            <Button
              appearance="secondary"
              icon={<ArrowClockwiseRegular />}
              onClick={onRetryProfiles}
            >
              {t(locale, 'button.retry')}
            </Button>
          </AlertAction>
        </Alert>
      ) : profiles.length === 0 ? (
        <Empty className="empty-activity profile-empty-state flex-row justify-start text-start">
          <EmptyMedia variant="icon" className="empty-activity-mark m-0" aria-hidden="true">
            <FolderRegular />
          </EmptyMedia>
          <EmptyHeader className="empty-activity__copy flex-auto min-w-0 max-w-none items-start gap-0">
            <EmptyTitle>
              <h2>{t(locale, 'profile.empty_title')}</h2>
            </EmptyTitle>
            <EmptyDescription>
              <p>{t(locale, 'profile.empty_body')}</p>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="w-auto flex-none">
            <Button
              ref={addButtonRef}
              appearance="primary"
              icon={<AddRegular />}
              disabled={!isDesktopRuntime()}
              onClick={onAdd}
            >
              {t(locale, 'button.add_profile')}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          {matchingProfiles.length > 0 && (
            <div
              className={`profiles-pagination${pageCount > 1 ? '' : ' profiles-pagination--single-page'}`}
            >
              <span className="profiles-pagination__summary" aria-live="polite" aria-atomic="true">
                <span className="profiles-pagination__summary-full">
                  {t(locale, 'profile.page_summary', {
                    first: (firstProfileIndex + 1).toLocaleString(formatLocale),
                    last: Math.min(
                      firstProfileIndex + PROFILE_PAGE_SIZE,
                      matchingProfiles.length,
                    ).toLocaleString(formatLocale),
                    total: matchingProfiles.length.toLocaleString(formatLocale),
                  })}
                </span>
                <span className="profiles-pagination__summary-compact" aria-hidden="true">
                  {(firstProfileIndex + 1).toLocaleString(formatLocale)}–
                  {Math.min(
                    firstProfileIndex + PROFILE_PAGE_SIZE,
                    matchingProfiles.length,
                  ).toLocaleString(formatLocale)}{' '}
                  / {matchingProfiles.length.toLocaleString(formatLocale)}
                </span>
              </span>
              {pageCount > 1 && (
                <PaginationControls
                  className="profiles-pagination__controls"
                  ariaLabel={t(locale, 'profile.pagination_aria')}
                  currentPage={pageIndex + 1}
                  pageCount={pageCount}
                  locale={locale}
                  formatLocale={formatLocale}
                  onPageChange={(nextPage) => changeProfilePage(nextPage - 1)}
                />
              )}
            </div>
          )}
          {matchingProfiles.length === 0 ? (
            <Empty className="profile-search-empty flex-row border-0 px-0" role="status">
              <EmptyDescription>{t(locale, 'profile.search_empty')}</EmptyDescription>
              <EmptyContent className="w-auto flex-none">
                <Button appearance="secondary" onClick={() => setProfileQuery('')}>
                  {t(locale, 'profile.clear_search')}
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <div className="profile-card-grid">
              {visibleProfiles.map((profile) => {
                const progress = progressByProfile.get(profile.id)
                const run = runs.get(profile.id)
                const isRunning =
                  run?.running ||
                  (progress
                    ? ['started', 'scanning', 'copying', 'watching'].includes(progress.phase)
                    : profile.status === 'running')
                const isPaused = run?.paused === true && !isRunning
                return (
                  <ProfileCard
                    key={profile.id}
                    profile={profile}
                    isRunning={isRunning}
                    isPaused={isPaused}
                    isStopping={run?.stopping === true}
                    syncRunState={run?.result}
                    progress={progress}
                    locale={locale}
                    formatLocale={formatLocale}
                    onRun={onRun}
                    onStop={onStop}
                    onEdit={onEdit}
                    onDelete={onDelete}
                  />
                )
              })}
            </div>
          )}
        </>
      )}
    </section>
  )
}

const ProfileCard = memo(function ProfileCard({
  profile,
  isRunning,
  isPaused,
  isStopping,
  syncRunState: commandResult,
  progress,
  locale,
  formatLocale,
  onRun,
  onStop,
  onEdit,
  onDelete,
}: {
  profile: ProfileSummary
  isRunning: boolean
  isPaused: boolean
  isStopping: boolean
  syncRunState: ProfileRun['result']
  progress?: SyncProgressEvent
  locale: 'en' | 'vi'
  formatLocale?: string
  onRun: (profileId: string) => void
  onStop: (profileId: string) => void
  onEdit: (profile: ProfileSummary) => void
  onDelete: (profile: ProfileSummary, trigger: HTMLButtonElement) => void
}) {
  const watcherIssue =
    progress?.phase === 'failed' ? profilePathIssue(progress.errorCode) : undefined
  const syncRunState: ProfileRun['result'] =
    !isRunning && watcherIssue && !commandResult?.issue
      ? { failed: true, issue: watcherIssue }
      : commandResult
  const isMonitoring = progress?.phase === 'watching'
  const isSyncing = progress
    ? ['started', 'scanning', 'copying'].includes(progress.phase)
    : isRunning
  const profileStatusKey = isPaused
    ? 'status.paused'
    : isMonitoring
      ? 'status.monitoring'
      : isRunning
        ? 'status.running'
        : `status.${profile.status}`
  const profileStatusColor = isRunning
    ? 'success'
    : isPaused
      ? 'warning'
      : profile.status === 'error'
        ? 'danger'
        : 'subtle'

  return (
    <Card className="profile-card">
      <CardHeader className="profile-card__header">
        <CardTitle>
          <h2>
            {profile.name.length > 20 ? (
              <Tooltip withArrow content={profile.name} relationship="label">
                <span className="profile-card__name truncate" tabIndex={0}>
                  {profile.name}
                </span>
              </Tooltip>
            ) : (
              <span className="profile-card__name truncate">{profile.name}</span>
            )}
          </h2>
        </CardTitle>
        <CardAction className="profile-card__status flex items-center gap-2 flex-none self-center">
          {isSyncing && <Spinner size="tiny" aria-hidden="true" />}
          <Badge
            className="profile-badge"
            appearance="tint"
            color={profileStatusColor}
            size="medium"
          >
            {t(locale, profileStatusKey)}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="profile-card__actions">
        {isRunning ? (
          <Button
            appearance="secondary"
            icon={<ArrowSyncRegular />}
            aria-label={t(locale, 'profile.pause_aria', { name: profile.name })}
            disabled={isStopping}
            onClick={() => onStop(profile.id)}
          >
            {isStopping ? t(locale, 'status.stopping') : t(locale, 'button.pause')}
          </Button>
        ) : (
          <Button
            appearance="primary"
            icon={<ArrowSyncRegular />}
            aria-label={t(locale, isPaused ? 'profile.resume_aria' : 'profile.run_aria', {
              name: profile.name,
            })}
            disabled={isStopping}
            onClick={() => onRun(profile.id)}
          >
            {t(locale, isPaused ? 'button.resume' : 'button.run_now')}
          </Button>
        )}
        <div className="profile-card__tools flex gap-0.5 ml-auto">
          <Tooltip
            withArrow
            content={t(locale, 'profile.edit_aria', { name: profile.name })}
            relationship="label"
          >
            <Button
              appearance="subtle"
              className="onesync-touch-target"
              icon={<EditRegular />}
              aria-label={t(locale, 'profile.edit_aria', { name: profile.name })}
              disabled={isRunning}
              onClick={() => onEdit(profile)}
            />
          </Tooltip>
          <Tooltip
            withArrow
            content={t(locale, 'profile.delete_aria', { name: profile.name })}
            relationship="label"
          >
            <Button
              appearance="subtle"
              className="onesync-touch-target"
              icon={<DeleteRegular />}
              aria-label={t(locale, 'profile.delete_aria', { name: profile.name })}
              disabled={isRunning}
              onClick={(event) => onDelete(profile, event.currentTarget)}
            />
          </Tooltip>
        </div>
        {syncRunState && (
          <span role={syncRunState.failed ? 'alert' : 'status'}>
            {syncRunState.failed
              ? t(locale, syncRunState.issue ?? 'profile.sync_failed')
              : syncRunState.summary?.cancelled
                ? t(locale, 'profile.sync_cancelled')
                : (syncRunState.summary?.errors ?? 0) > 0
                  ? t(locale, 'profile.sync_complete_with_errors', {
                      copied: syncRunState.summary?.copied ?? 0,
                      errors: syncRunState.summary?.errors ?? 0,
                    })
                  : t(locale, 'profile.sync_complete', {
                      copied: syncRunState.summary?.copied ?? 0,
                      unchanged: syncRunState.summary?.unchanged ?? 0,
                      skipped: syncRunState.summary?.skipped ?? 0,
                    })}
          </span>
        )}
        {!syncRunState &&
          progress &&
          ['completed', 'cancelled', 'failed'].includes(progress.phase) && (
            <span
              role={progress.phase === 'failed' || (progress.errors ?? 0) > 0 ? 'alert' : 'status'}
            >
              {progress.phase === 'failed'
                ? t(locale, 'profile.sync_failed')
                : progress.phase === 'cancelled'
                  ? t(locale, 'profile.sync_cancelled')
                  : (progress.errors ?? 0) > 0
                    ? t(locale, 'profile.sync_complete_with_errors', {
                        copied: progress.copied,
                        errors: progress.errors ?? 0,
                      })
                    : t(locale, 'profile.sync_complete', {
                        copied: progress.copied,
                        unchanged: progress.unchanged ?? 0,
                        skipped: progress.skipped ?? 0,
                      })}
            </span>
          )}
        {progress && ['started', 'scanning', 'copying'].includes(progress.phase) && (
          <div className="profile-card__progress grid [flex:1_1_100%] gap-1.5 min-w-0">
            <ProgressBar
              className="profile-card__progress-bar"
              aria-label={t(locale, 'profile.sync_progress_bar', {
                processed: (progress.processed ?? progress.scanned).toLocaleString(formatLocale),
                total: (progress.total ?? 0).toLocaleString(formatLocale),
              })}
              color={(progress.errors ?? 0) > 0 ? 'warning' : 'brand'}
              max={progress.total || undefined}
              value={
                progress.total
                  ? Math.min(progress.processed ?? progress.scanned, progress.total)
                  : undefined
              }
            />
            <span>
              {progress.total
                ? t(locale, 'profile.sync_progress', {
                    phase: t(locale, `profile.sync_phase_${progress.phase}`),
                    processed: (progress.processed ?? progress.scanned).toLocaleString(
                      formatLocale,
                    ),
                    total: progress.total.toLocaleString(formatLocale),
                    copied: progress.copied.toLocaleString(formatLocale),
                    unchanged: (progress.unchanged ?? 0).toLocaleString(formatLocale),
                    skipped: (progress.skipped ?? 0).toLocaleString(formatLocale),
                    filtered: (progress.filtered ?? 0).toLocaleString(formatLocale),
                    oversized: (progress.oversized ?? 0).toLocaleString(formatLocale),
                    errors: (progress.errors ?? 0).toLocaleString(formatLocale),
                    bytes: formatSyncBytes(progress.bytesCopied ?? 0, formatLocale),
                  })
                : t(locale, 'profile.sync_scanning', {
                    phase: t(locale, `profile.sync_phase_${progress.phase}`),
                    scanned: progress.scanned.toLocaleString(formatLocale),
                    copied: progress.copied.toLocaleString(formatLocale),
                    errors: (progress.errors ?? 0).toLocaleString(formatLocale),
                  })}
            </span>
            <span className="visually-hidden" role="status" aria-atomic="true">
              {t(locale, 'profile.sync_stage_announcement', {
                name: profile.name,
                phase: t(locale, `profile.sync_phase_${progress.phase}`),
              })}
            </span>
            {(progress.watchersDegraded ?? 0) > 0 && (
              <span className="profile-card__watch-warning" role="status">
                {t(locale, 'profile.watchers_restoring')}
              </span>
            )}
          </div>
        )}
        {isMonitoring && (
          <>
            {(progress?.watchersDegraded ?? 0) > 0 && (
              <span className="profile-card__watch-warning" role="status">
                {t(locale, 'profile.watchers_restoring')}
              </span>
            )}
          </>
        )}
      </CardContent>
      <CardContent>
        <dl className="profile-meta">
          <div>
            <dt>{t(locale, 'dialog.mode')}</dt>
            <dd>
              {t(
                locale,
                profile.mode === 'two-way' ? 'profile.mode_two_way' : 'profile.mode_one_way',
              )}
            </dd>
          </div>
          <div>
            <dt>{t(locale, 'dialog.source_folder')}</dt>
            <dd>
              <ProfilePath
                path={profile.source}
                folder={t(locale, 'dialog.source_folder')}
                locale={locale}
              />
            </dd>
          </div>
          <div>
            <dt>{t(locale, 'dialog.dest_folder')}</dt>
            <dd>
              <ProfilePath
                path={profile.destination}
                folder={t(locale, 'dialog.dest_folder')}
                locale={locale}
              />
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  )
})

function ProfilePath({
  path,
  folder,
  locale,
}: {
  path: string
  folder: string
  locale: SupportedLocale
}) {
  const [copyState, setCopyState] = useState<'copied' | 'failed' | null>(null)
  const characters = Array.from(path)
  const shorten = characters.length > 30
  const prefix = shorten ? characters.slice(0, 10).join('') : ''
  const tail = shorten ? characters.slice(-19).join('') : path

  async function copyPath() {
    try {
      await navigator.clipboard.writeText(path)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  return (
    <Popover onOpenChange={() => setCopyState(null)}>
      <PopoverTrigger disableButtonEnhancement>
        <Button
          appearance="subtle"
          size="small"
          className="profile-meta__path onesync-touch-target max-w-full justify-start gap-1 px-1 text-start"
          aria-label={t(locale, 'profile.view_full_path', { folder })}
        >
          <span aria-hidden="true" className="flex min-w-0 flex-1 items-center">
            {shorten && (
              <>
                <span className="min-w-0 overflow-hidden">{prefix}</span>
                <span>…</span>
              </>
            )}
            <span
              dir="rtl"
              className={
                shorten
                  ? 'max-w-[calc(100%-1em)] shrink-0 overflow-hidden'
                  : 'max-w-full overflow-hidden'
              }
            >
              <bdi dir="ltr" className="whitespace-nowrap">
                {tail}
              </bdi>
            </span>
          </span>
          <EyeRegular aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverSurface
        aria-label={t(locale, 'profile.full_path', { folder })}
        className="grid w-80 max-w-[calc(100vw-1rem)] gap-3"
      >
        <code className="whitespace-pre-wrap wrap-anywhere text-sm">{path}</code>
        <Button
          appearance="secondary"
          size="small"
          className="justify-self-start onesync-touch-target"
          onClick={() => void copyPath()}
        >
          {t(locale, 'profile.copy_path')}
        </Button>
        {copyState && (
          <p role="status" className="text-sm">
            {t(locale, copyState === 'copied' ? 'profile.path_copied' : 'profile.copy_path_failed')}
          </p>
        )}
      </PopoverSurface>
    </Popover>
  )
}

function ProfileEditorHelpField({
  label,
  description,
  locale,
  children,
}: {
  label: string
  description: string
  locale: SupportedLocale
  children: ReactNode
}) {
  return (
    <div className="profile-editor-help-field">
      <div className="profile-editor-help-field__label">
        <span>{label}</span>
        <HelpPopover
          label={t(locale, 'dialog.help_for', { label })}
          description={description}
          className="profile-editor-help-field__button"
        />
      </div>
      {children}
    </div>
  )
}

function ProfileEditorDialog({
  open: isOpen,
  profile,
  isSaving,
  saveError,
  validationIssue,
  onValidationClear,
  onClose,
  onSave,
  locale,
  formatLocale,
}: {
  open: boolean
  profile: ProfileSummary | null
  isSaving: boolean
  saveError: string | null
  validationIssue: ProfileValidationIssue | null
  onValidationClear: () => void
  onClose: () => void
  onSave: (profile: ProfileDraft) => void
  locale: 'en' | 'vi'
  formatLocale?: string
}) {
  const [draft, setDraft] = useState<ProfileDraft>(() => {
    if (!profile) return emptyProfile
    const { id: _id, status: _status, ...profileDraft } = profile
    return profileDraft
  })
  const [maxFileSizeText, setMaxFileSizeText] = useState(() =>
    draft.maxFileSizeMB === 0 ? '' : String(draft.maxFileSizeMB),
  )
  const [browseFailed, setBrowseFailed] = useState(false)
  const [editorSection, setEditorSection] = useState<'basic' | 'advanced'>(() =>
    profile ? 'advanced' : 'basic',
  )
  const formRef = useRef<HTMLFormElement>(null)

  useEffect(() => {
    if (!isOpen || !validationIssue) return
    const field = formRef.current?.querySelector<HTMLElement>(
      `[data-profile-validation-field="${validationIssue.field}"]`,
    )
    const target = field?.querySelector<HTMLElement>(
      'input, button, [tabindex]:not([tabindex="-1"])',
    )
    const focusTarget = target ?? formRef.current?.querySelector<HTMLElement>('input')
    if (focusTarget) focusTarget.focus()
  }, [isOpen, validationIssue])

  function setDraftField<Key extends keyof ProfileDraft>(key: Key, value: ProfileDraft[Key]) {
    onValidationClear()
    if (key === 'source' || key === 'destination') setBrowseFailed(false)
    setDraft((current) => ({ ...current, [key]: value }))
  }

  async function browseFolder(key: 'source' | 'destination') {
    setBrowseFailed(false)
    try {
      const selected = await open({ directory: true, multiple: false })
      if (typeof selected === 'string') setDraftField(key, selected)
    } catch (error) {
      setBrowseFailed(true)
      recordDiagnostic('folder_picker', error)
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBrowseFailed(false)
    const size = profileSize.safeParse(maxFileSizeText)
    const pending = { ...draft, maxFileSizeMB: size.success ? size.data : Number.NaN }
    const issue = validateProfileDraft(pending)
    if (
      issue &&
      ['maxFileSizeMB', 'maxConcurrentFiles', 'exclusions', 'includePatterns'].includes(issue.field)
    ) {
      setEditorSection('advanced')
    } else if (issue) {
      setEditorSection('basic')
    }
    onSave(pending)
  }

  const modeWarningId = useId()
  const modeDescription = t(
    locale,
    draft.mode === 'two-way' ? 'profile.mode_two_way_help' : 'profile.mode_one_way_help',
  )

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(_, data) => {
        if (!data.open && !isSaving) onClose()
      }}
    >
      <DialogSurface className="profile-editor-surface">
        <form ref={formRef} autoComplete="off" noValidate onSubmit={handleSubmit}>
          <DialogBody className="onesync-dialog-body">
            <DialogTitle>
              {profile ? t(locale, 'dialog.edit_profile') : t(locale, 'dialog.create_profile')}
            </DialogTitle>
            <Tabs
              className="profile-editor-sections gap-0"
              value={editorSection}
              onValueChange={(value) => {
                if (value === 'basic' || value === 'advanced') setEditorSection(value)
              }}
            >
              <TabsList
                className="profile-editor-tabs"
                aria-label={t(locale, 'dialog.profile_settings_sections')}
              >
                <TabsTrigger value="basic">
                  <span className="onesync-tab-content">{t(locale, 'dialog.basic_settings')}</span>
                </TabsTrigger>
                <TabsTrigger value="advanced">
                  <span className="onesync-tab-content">
                    {t(locale, 'dialog.advanced_settings')}
                  </span>
                </TabsTrigger>
              </TabsList>
              <TabsContent value="basic" className="profile-editor-form">
                <FieldGroup
                  id="profile-editor-panel-basic"
                  className="profile-editor-tabpanel grid"
                >
                  <Field
                    data-profile-validation-field="name"
                    label={t(locale, 'dialog.profile_name')}
                    required
                    validationMessage={
                      validationIssue?.field === 'name'
                        ? t(locale, validationIssue.messageKey)
                        : undefined
                    }
                    validationState={validationIssue?.field === 'name' ? 'error' : undefined}
                  >
                    <Input
                      aria-label={t(locale, 'dialog.profile_name')}
                      placeholder={t(locale, 'dialog.profile_name_placeholder')}
                      value={draft.name}
                      required
                      maxLength={MAX_PROFILE_NAME_LENGTH}
                      onChange={(_, data) => setDraftField('name', data.value)}
                    />
                  </Field>
                  <Field
                    data-profile-validation-field="source"
                    label={t(locale, 'dialog.source_folder')}
                    required
                    validationMessage={
                      validationIssue?.field === 'source'
                        ? t(locale, validationIssue.messageKey)
                        : undefined
                    }
                    validationState={validationIssue?.field === 'source' ? 'error' : undefined}
                  >
                    <Input
                      className="profile-folder-field"
                      aria-label={t(locale, 'dialog.source_folder')}
                      placeholder={t(locale, 'dialog.path_placeholder')}
                      value={draft.source}
                      required
                      maxLength={MAX_PROFILE_PATH_LENGTH}
                      onChange={(_, data) => setDraftField('source', data.value)}
                      contentAfter={
                        <Tooltip
                          withArrow
                          content={t(locale, 'dialog.browse_source')}
                          relationship="label"
                        >
                          <InputGroupButton
                            size="icon-sm"
                            className="profile-folder-browse onesync-touch-target"
                            aria-label={t(locale, 'dialog.browse_source')}
                            onClick={() => void browseFolder('source')}
                          >
                            <FolderOpenRegular aria-hidden="true" />
                          </InputGroupButton>
                        </Tooltip>
                      }
                    />
                  </Field>
                  <Field
                    data-profile-validation-field="destination"
                    label={t(locale, 'dialog.dest_folder')}
                    required
                    validationMessage={
                      validationIssue?.field === 'destination'
                        ? t(locale, validationIssue.messageKey)
                        : undefined
                    }
                    validationState={validationIssue?.field === 'destination' ? 'error' : undefined}
                  >
                    <Input
                      className="profile-folder-field"
                      aria-label={t(locale, 'dialog.dest_folder')}
                      placeholder={t(locale, 'dialog.path_placeholder')}
                      value={draft.destination}
                      required
                      maxLength={MAX_PROFILE_PATH_LENGTH}
                      onChange={(_, data) => setDraftField('destination', data.value)}
                      contentAfter={
                        <Tooltip
                          withArrow
                          content={t(locale, 'dialog.browse_dest')}
                          relationship="label"
                        >
                          <InputGroupButton
                            size="icon-sm"
                            className="profile-folder-browse onesync-touch-target"
                            aria-label={t(locale, 'dialog.browse_dest')}
                            onClick={() => void browseFolder('destination')}
                          >
                            <FolderOpenRegular aria-hidden="true" />
                          </InputGroupButton>
                        </Tooltip>
                      }
                    />
                  </Field>
                  <div className="profile-editor-choice">
                    <ProfileEditorHelpField
                      label={t(locale, 'dialog.mode')}
                      description={modeDescription}
                      locale={locale}
                    >
                      <Dropdown
                        aria-label={t(locale, 'dialog.mode')}
                        aria-describedby={draft.mode === 'one-way' ? modeWarningId : undefined}
                        value={t(
                          locale,
                          draft.mode === 'two-way'
                            ? 'profile.mode_two_way'
                            : 'profile.mode_one_way',
                        )}
                        selectedOptions={[draft.mode]}
                        onOptionSelect={(_, data) =>
                          setDraftField(
                            'mode',
                            data.optionValue === 'two-way' ? 'two-way' : 'one-way',
                          )
                        }
                      >
                        <Option value="one-way">{t(locale, 'profile.mode_one_way')}</Option>
                        <Option value="two-way">{t(locale, 'profile.mode_two_way')}</Option>
                      </Dropdown>
                      {draft.mode === 'one-way' && (
                        <p id={modeWarningId} className="text-sm text-muted-foreground">
                          {t(locale, 'profile.mode_one_way_overwrite')}
                        </p>
                      )}
                    </ProfileEditorHelpField>
                  </div>
                  {draft.mode === 'two-way' && (
                    <div className="profile-editor-choice">
                      <ProfileEditorHelpField
                        label={t(locale, 'dialog.conflict_policy')}
                        description={t(
                          locale,
                          draft.conflictPolicy === 'keep-both'
                            ? 'profile.conflict_keep_both_help'
                            : 'profile.conflict_newest_help',
                        )}
                        locale={locale}
                      >
                        <Dropdown
                          aria-label={t(locale, 'dialog.conflict_policy')}
                          value={t(
                            locale,
                            draft.conflictPolicy === 'keep-both'
                              ? 'profile.conflict_keep_both'
                              : 'profile.conflict_newest',
                          )}
                          selectedOptions={[draft.conflictPolicy]}
                          onOptionSelect={(_, data) =>
                            setDraftField(
                              'conflictPolicy',
                              data.optionValue === 'keep-both' ? 'keep-both' : 'newest',
                            )
                          }
                        >
                          <Option value="newest">{t(locale, 'profile.conflict_newest')}</Option>
                          <Option value="keep-both">
                            {t(locale, 'profile.conflict_keep_both')}
                          </Option>
                        </Dropdown>
                      </ProfileEditorHelpField>
                    </div>
                  )}
                </FieldGroup>
              </TabsContent>
              <TabsContent value="advanced" className="profile-editor-form">
                <FieldGroup
                  id="profile-editor-panel-advanced"
                  className="profile-editor-tabpanel profile-editor-advanced-fields grid"
                >
                  <div className="profile-editor-option">
                    <ProfileEditorHelpField
                      label={t(locale, 'dialog.compare_mode')}
                      description={t(
                        locale,
                        draft.compareMode === 'content'
                          ? 'profile.compare_content_help'
                          : 'profile.compare_fast_help',
                      )}
                      locale={locale}
                    >
                      <Dropdown
                        aria-label={t(locale, 'dialog.compare_mode')}
                        value={t(
                          locale,
                          draft.compareMode === 'content'
                            ? 'profile.compare_content'
                            : 'profile.compare_fast',
                        )}
                        selectedOptions={[draft.compareMode]}
                        onOptionSelect={(_, data) =>
                          setDraftField(
                            'compareMode',
                            data.optionValue === 'content' ? 'content' : 'fast',
                          )
                        }
                      >
                        <Option value="fast">{t(locale, 'profile.compare_fast')}</Option>
                        <Option value="content">{t(locale, 'profile.compare_content')}</Option>
                      </Dropdown>
                    </ProfileEditorHelpField>
                  </div>
                  <div className="profile-editor-option">
                    <ProfileEditorHelpField
                      label={t(locale, 'dialog.max_file_size')}
                      description={t(locale, 'profile.max_file_size_help')}
                      locale={locale}
                    >
                      <Field
                        data-profile-validation-field="maxFileSizeMB"
                        validationMessage={
                          validationIssue?.field === 'maxFileSizeMB'
                            ? t(locale, validationIssue.messageKey)
                            : undefined
                        }
                        validationState={
                          validationIssue?.field === 'maxFileSizeMB' ? 'error' : undefined
                        }
                      >
                        <MaskedNumberInput
                          aria-label={t(locale, 'dialog.max_file_size')}
                          min={0}
                          locale={formatLocale ?? Intl.NumberFormat().resolvedOptions().locale}
                          placeholder={t(locale, 'dialog.max_file_size_placeholder')}
                          value={maxFileSizeText}
                          onValueChange={(value) => {
                            onValidationClear()
                            setMaxFileSizeText(value)
                          }}
                        />
                      </Field>
                    </ProfileEditorHelpField>
                  </div>
                  <div className="profile-editor-option">
                    <ProfileEditorHelpField
                      label={t(locale, 'dialog.max_concurrent_files')}
                      description={t(locale, 'profile.max_concurrent_files_help')}
                      locale={locale}
                    >
                      <Field
                        data-profile-validation-field="maxConcurrentFiles"
                        validationMessage={
                          validationIssue?.field === 'maxConcurrentFiles'
                            ? t(locale, validationIssue.messageKey)
                            : undefined
                        }
                        validationState={
                          validationIssue?.field === 'maxConcurrentFiles' ? 'error' : undefined
                        }
                      >
                        <Dropdown
                          aria-label={t(locale, 'dialog.max_concurrent_files')}
                          value={String(draft.maxConcurrentFiles)}
                          selectedOptions={[String(draft.maxConcurrentFiles)]}
                          onOptionSelect={(_, data) => {
                            const parsed = fileConcurrency.safeParse(Number(data.optionValue))
                            if (parsed.success) setDraftField('maxConcurrentFiles', parsed.data)
                          }}
                        >
                          {[2, 4, 8, 16].map((value) => (
                            <Option key={value} value={String(value)} text={String(value)}>
                              {value}
                            </Option>
                          ))}
                        </Dropdown>
                      </Field>
                    </ProfileEditorHelpField>
                  </div>
                  <div className="profile-editor-option">
                    <ProfileEditorHelpField
                      label={t(locale, 'dialog.exclusions')}
                      description={t(locale, 'profile.exclusions_help')}
                      locale={locale}
                    >
                      <Field
                        data-profile-validation-field="exclusions"
                        validationMessage={
                          validationIssue?.field === 'exclusions'
                            ? t(locale, validationIssue.messageKey)
                            : undefined
                        }
                        validationState={
                          validationIssue?.field === 'exclusions' ? 'error' : undefined
                        }
                      >
                        <Input
                          aria-label={t(locale, 'dialog.exclusions')}
                          maxLength={MAX_PROFILE_PATTERN_LENGTH}
                          placeholder={t(locale, 'dialog.exclusions_placeholder')}
                          value={draft.exclusions}
                          onChange={(_, data) => setDraftField('exclusions', data.value)}
                        />
                      </Field>
                    </ProfileEditorHelpField>
                  </div>
                  <div className="profile-editor-option">
                    <ProfileEditorHelpField
                      label={t(locale, 'dialog.include_patterns')}
                      description={t(locale, 'profile.include_patterns_help')}
                      locale={locale}
                    >
                      <Field
                        data-profile-validation-field="includePatterns"
                        validationMessage={
                          validationIssue?.field === 'includePatterns'
                            ? t(locale, validationIssue.messageKey)
                            : undefined
                        }
                        validationState={
                          validationIssue?.field === 'includePatterns' ? 'error' : undefined
                        }
                      >
                        <Input
                          aria-label={t(locale, 'dialog.include_patterns')}
                          maxLength={MAX_PROFILE_PATTERN_LENGTH}
                          placeholder={t(locale, 'dialog.include_patterns_placeholder')}
                          value={draft.includePatterns}
                          onChange={(_, data) => setDraftField('includePatterns', data.value)}
                        />
                      </Field>
                    </ProfileEditorHelpField>
                  </div>
                  <FieldGroup className="profile-editor-switches grid">
                    <Switch
                      label={t(locale, 'dialog.include_subfolders')}
                      checked={draft.includeSubfolders}
                      onChange={(_, data) => setDraftField('includeSubfolders', data.checked)}
                    />
                    <Switch
                      label={t(locale, 'dialog.include_hidden')}
                      checked={draft.includeHidden}
                      onChange={(_, data) => setDraftField('includeHidden', data.checked)}
                    />
                    <Switch
                      label={t(locale, 'dialog.auto_start')}
                      checked={draft.autoStart}
                      onChange={(_, data) => setDraftField('autoStart', data.checked)}
                    />
                  </FieldGroup>
                </FieldGroup>
              </TabsContent>
            </Tabs>
            {(saveError || browseFailed) && (
              <Alert variant="destructive" className="border-0 bg-transparent p-0">
                <AlertDescription>
                  {t(locale, saveError ?? 'dialog.browse_failed')}
                </AlertDescription>
              </Alert>
            )}
            <DialogActions className="profile-editor-actions">
              <Button type="button" appearance="secondary" disabled={isSaving} onClick={onClose}>
                {t(locale, 'button.cancel')}
              </Button>
              <Button
                type="submit"
                appearance="primary"
                icon={<SaveRegular />}
                disabled={isSaving || !isDesktopRuntime()}
              >
                {isSaving ? t(locale, 'setting.saving') : t(locale, 'button.save_profile')}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  )
}

function SettingsPage({
  appInfo,
  settings,
  settingsLoadFailed,
  isSavingPreferences,
  preferencesSaveFailed,
  isImporting,
  importState,
  legacySettingsPath,
  onImport,
  locale,
  onLanguageChange,
  onApplicationPreferenceChange,
  remoteAccess,
  isUpdatingRemoteAccess,
  remoteAccessFailure,
  remoteAccessStatusFailed,
  onRemoteAccessChange,
  onRefreshRemotePairing,
  onRevokeRemoteSessions,
  remoteAccountStatus,
  isUpdatingRemoteAccount,
  remoteAccountReadFailed,
  remoteAccountWriteFailed,
  onCreateInitialRemoteAdministrator,
  onResetRemoteAdministratorPassword,
  onUserPreferencesChange,
  themePreference,
  isSavingTheme,
  onThemeChange,
  notificationPermissionFailed,
}: {
  appInfo: AppInfo | null
  settings: SettingsSnapshot | null
  settingsLoadFailed: boolean
  isSavingPreferences: boolean
  preferencesSaveFailed: boolean
  isImporting: boolean
  importState: {
    profilesImported?: number
    historyEventsImported?: number
    historyImportIncomplete?: boolean
    lifecycleApplyFailed?: boolean
    historyRowsRejected?: number
    historyJsonRowsAlreadyProcessed?: number
    syncStatsImported?: boolean
    syncStatsStatus?: LegacyImportSummary['syncStatsStatus']
    failed?: boolean
  } | null
  legacySettingsPath: string | null
  onImport: (settingsPath?: string) => void
  locale: 'en' | 'vi'
  onLanguageChange: (language: 'en' | 'vi') => void
  onApplicationPreferenceChange: (
    preference: 'launchAtLogin' | 'startInTray',
    checked: boolean,
  ) => void
  remoteAccess: RemoteAccessSnapshot | null
  isUpdatingRemoteAccess: boolean
  remoteAccessFailure: RemoteActionFailure | null
  remoteAccessStatusFailed: boolean
  onRemoteAccessChange: (enabled: boolean) => void
  onRefreshRemotePairing: () => void
  onRevokeRemoteSessions: () => void
  remoteAccountStatus: RemoteAccountStatus | null
  isUpdatingRemoteAccount: boolean
  remoteAccountReadFailed: boolean
  remoteAccountWriteFailed: boolean
  onCreateInitialRemoteAdministrator: (username: string, password: string) => Promise<boolean>
  onResetRemoteAdministratorPassword: (username: string, password: string) => Promise<boolean>
  onUserPreferencesChange: (
    preference: 'notificationsEnabled' | 'formatLocale',
    value: boolean | string | null,
  ) => void
  themePreference: ThemePreference
  isSavingTheme: boolean
  onThemeChange: (theme: ThemePreference) => void
  notificationPermissionFailed: boolean
}) {
  const [dataFolderOpenFailed, setDataFolderOpenFailed] = useState(false)
  const [administratorUsername, setAdministratorUsername] = useState('')
  const [administratorPassword, setAdministratorPassword] = useState('')
  const [administratorPasswordConfirmation, setAdministratorPasswordConfirmation] = useState('')
  const [showAdministratorDialog, setShowAdministratorDialog] = useState(false)
  const [administratorDialogMode, setAdministratorDialogMode] = useState<'create' | 'reset'>(
    'create',
  )
  const [administratorFormError, setAdministratorFormError] = useState(false)

  function prepareAdministratorDialog(mode: 'create' | 'reset') {
    setAdministratorDialogMode(mode)
    setAdministratorFormError(false)
    setAdministratorUsername('')
    setAdministratorPassword('')
    setAdministratorPasswordConfirmation('')
  }

  function closeAdministratorDialog() {
    if (isUpdatingRemoteAccount) return
    setShowAdministratorDialog(false)
    setAdministratorFormError(false)
    setAdministratorUsername('')
    setAdministratorPassword('')
    setAdministratorPasswordConfirmation('')
  }

  async function submitAdministratorForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setAdministratorFormError(false)
    const parsed = registrationSchema.safeParse({
      username: administratorUsername,
      password: administratorPassword,
      confirmPassword: administratorPasswordConfirmation,
    })
    if (!parsed.success) {
      setAdministratorFormError(true)
      return
    }
    const username = parsed.data.username.trim()
    if (administratorDialogMode === 'reset') {
      const saved = await onResetRemoteAdministratorPassword(username, administratorPassword)
      if (!saved) return
    } else {
      const saved = await onCreateInitialRemoteAdministrator(username, administratorPassword)
      if (!saved) return
    }
    setShowAdministratorDialog(false)
    setAdministratorUsername('')
    setAdministratorPassword('')
    setAdministratorPasswordConfirmation('')
  }

  async function handleOpenDataFolder() {
    setDataFolderOpenFailed(false)
    try {
      await openDataFolder()
    } catch (error) {
      setDataFolderOpenFailed(true)
      recordDiagnostic('open_data_folder', error)
    }
  }

  const formatLocaleOptions = [
    { value: 'en-US', label: 'English (United States)' },
    { value: 'en-GB', label: 'English (United Kingdom)' },
    { value: 'vi-VN', label: 'Tiếng Việt (Việt Nam)' },
    { value: 'de-DE', label: 'Deutsch (Deutschland)' },
    { value: 'fr-FR', label: 'Français (France)' },
    { value: 'ja-JP', label: '日本語 (日本)' },
  ]
  const formatLocaleValue = settings?.formatLocale ?? 'system'
  const formatLocaleLabel =
    formatLocaleValue === 'system'
      ? t(locale, 'setting.format_locale_system')
      : (formatLocaleOptions.find((option) => option.value === formatLocaleValue)?.label ??
        formatLocaleValue)

  return (
    <section className="settings-page">
      {settings === null && !settingsLoadFailed && (
        <div className="settings-preferences-loading" role="status">
          <Spinner size="tiny" />
          <Text size={200}>{t(locale, 'setting.loading_preferences')}</Text>
        </div>
      )}
      <section className="settings-section" aria-labelledby="settings-appearance-title">
        <h2 id="settings-appearance-title" className="text-base font-semibold">
          {t(locale, 'setting.appearance')}
        </h2>
        <div className="settings-row">
          <div>
            <h3>{t(locale, 'setting.theme')}</h3>
          </div>
          <Dropdown
            aria-label={t(locale, 'setting.theme')}
            value={t(locale, `theme.${themePreference}`)}
            selectedOptions={[themePreference]}
            disabled={isSavingTheme || settings === null || !isDesktopRuntime()}
            onOptionSelect={(_, data) => {
              if (
                data.optionValue === 'system' ||
                data.optionValue === 'light' ||
                data.optionValue === 'dark'
              ) {
                onThemeChange(data.optionValue)
              }
            }}
          >
            <Option value="system">{t(locale, 'theme.system')}</Option>
            <Option value="light">{t(locale, 'theme.light')}</Option>
            <Option value="dark">{t(locale, 'theme.dark')}</Option>
          </Dropdown>
        </div>
        <div className="settings-row">
          <div>
            <h3>{t(locale, 'setting.language')}</h3>
          </div>
          <Dropdown
            aria-label={t(locale, 'setting.language')}
            value={locale === 'vi' ? 'Tiếng Việt' : 'English'}
            selectedOptions={[locale]}
            disabled={isSavingPreferences || settings === null || !isDesktopRuntime()}
            onOptionSelect={(_, data) => {
              if (data.optionValue === 'en' || data.optionValue === 'vi')
                onLanguageChange(data.optionValue)
            }}
          >
            <Option value="en">English</Option>
            <Option value="vi">Tiếng Việt</Option>
          </Dropdown>
        </div>
        <div className="settings-row">
          <div>
            <h3>{t(locale, 'setting.format_locale')}</h3>
          </div>
          <Dropdown
            aria-label={t(locale, 'setting.format_locale')}
            value={formatLocaleLabel}
            selectedOptions={[formatLocaleValue]}
            disabled={isSavingPreferences || settings === null || !isDesktopRuntime()}
            onOptionSelect={(_, data) => {
              if (data.optionValue === 'system') onUserPreferencesChange('formatLocale', null)
              else if (typeof data.optionValue === 'string')
                onUserPreferencesChange('formatLocale', data.optionValue)
            }}
          >
            <Option value="system">{t(locale, 'setting.format_locale_system')}</Option>
            {settings?.formatLocale &&
              !formatLocaleOptions.some((option) => option.value === settings.formatLocale) && (
                <Option value={settings.formatLocale}>{settings.formatLocale}</Option>
              )}
            {formatLocaleOptions.map((option) => (
              <Option key={option.value} value={option.value}>
                {option.label}
              </Option>
            ))}
          </Dropdown>
        </div>
      </section>
      <section className="settings-section" aria-labelledby="settings-remote-access-title">
        <div className="settings-row settings-row--remote-access">
          <div className="settings-heading-row flex min-w-0 items-center gap-1">
            <h2 id="settings-remote-access-title">{t(locale, 'setting.remote_access')}</h2>
            <HelpPopover
              label={t(locale, 'dialog.help_for', { label: t(locale, 'setting.remote_access') })}
              description={t(locale, 'setting.remote_access_help')}
            />
          </div>
          <Switch
            aria-label={t(locale, 'setting.remote_access')}
            checked={remoteAccess?.enabled ?? false}
            disabled={
              isUpdatingRemoteAccess ||
              remoteAccess === null ||
              remoteAccessStatusFailed ||
              !isDesktopRuntime()
            }
            onChange={(_, data) => onRemoteAccessChange(data.checked)}
          />
        </div>
        {isDesktopRuntime() && remoteAccessStatusFailed ? (
          <Alert className="border-0 bg-transparent p-0">
            <AlertDescription>{t(locale, 'setting.remote_access_status_failed')}</AlertDescription>
          </Alert>
        ) : isDesktopRuntime() && !remoteAccess ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t(locale, 'setting.remote_access_status_loading')}
          </p>
        ) : remoteAccess && !remoteAccess.enabled && settings?.remoteAccessEnabled === true ? (
          <div className="grid justify-items-start gap-2" role="status">
            <p className="text-sm text-muted-foreground">
              {t(locale, 'setting.remote_access_saved_listener_off')}
            </p>
            <Button
              appearance="secondary"
              size="small"
              disabled={isUpdatingRemoteAccess}
              onClick={() => onRemoteAccessChange(false)}
            >
              {t(locale, 'setting.remote_access_disable_saved')}
            </Button>
          </div>
        ) : null}
        {remoteAccess?.enabled && (
          <div className="remote-access-panel">
            <div className="remote-access-detail">
              <div>
                <Text weight="semibold">{t(locale, 'setting.remote_access_link')}</Text>
                <a href={remoteAccess.url ?? undefined} target="_blank" rel="noreferrer">
                  {remoteAccess.url}
                </a>
              </div>
              <Button
                appearance="secondary"
                size="small"
                disabled={!remoteAccess.url}
                onClick={() => {
                  if (remoteAccess.url) {
                    void navigator.clipboard?.writeText(remoteAccess.url).catch((error) => {
                      recordDiagnostic('remote_access_copy_link', error)
                    })
                  }
                }}
              >
                {t(locale, 'setting.remote_access_copy_link')}
              </Button>
            </div>
            <div className="remote-access-detail">
              <div>
                <div className="settings-heading-row flex min-w-0 items-center gap-1">
                  <Text weight="semibold">{t(locale, 'setting.remote_access_pairing_code')}</Text>
                  <HelpPopover
                    label={t(locale, 'dialog.help_for', {
                      label: t(locale, 'setting.remote_access_pairing_code'),
                    })}
                    description={t(locale, 'setting.remote_access_pairing_help')}
                  />
                </div>
                <code className="remote-access-code">
                  {remoteAccess.pairingCode ?? t(locale, 'setting.remote_access_code_expired')}
                </code>
              </div>
              <div className="remote-access-actions">
                <Button
                  appearance="secondary"
                  size="small"
                  disabled={isUpdatingRemoteAccess}
                  onClick={onRefreshRemotePairing}
                >
                  {t(locale, 'setting.remote_access_create_code')}
                </Button>
                <Button
                  appearance="secondary"
                  size="small"
                  disabled={isUpdatingRemoteAccess || remoteAccess.activeSessions === 0}
                  onClick={onRevokeRemoteSessions}
                >
                  {t(locale, 'setting.remote_access_revoke_sessions')}
                </Button>
              </div>
            </div>
            <Text block size={200} className="remote-access-security-note">
              {t(locale, 'setting.remote_access_certificate', {
                fingerprint:
                  remoteAccess.certificateAuthorityFingerprint ?? t(locale, 'general.none'),
              })}
            </Text>
            {remoteAccess.certificateAuthorityUrl && (
              <div className="remote-access-certificate-link">
                <a href={remoteAccess.certificateAuthorityUrl} target="_blank" rel="noreferrer">
                  {t(locale, 'setting.remote_access_certificate_download')}
                </a>
              </div>
            )}
            <Text block size={200} className="remote-access-security-note">
              {t(locale, 'setting.remote_access_sessions', { count: remoteAccess.activeSessions })}
            </Text>
            {remoteAccess.pairingCodeExpiresAt && (
              <Text block size={200} className="remote-access-security-note">
                {t(locale, 'setting.remote_access_code_expiry', {
                  time: new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : 'en-US', {
                    hour: 'numeric',
                    minute: '2-digit',
                  }).format(new Date(remoteAccess.pairingCodeExpiresAt)),
                })}
              </Text>
            )}
          </div>
        )}
        {remoteAccessFailure && (
          <Alert variant="destructive" className="border-0 bg-transparent p-0">
            <AlertDescription>{t(locale, remoteFailureKeys[remoteAccessFailure])}</AlertDescription>
          </Alert>
        )}
        <Dialog
          open={showAdministratorDialog}
          onOpenChange={(_, data) => {
            if (data.open) setShowAdministratorDialog(true)
            else closeAdministratorDialog()
          }}
        >
          <section className="remote-account-setup" aria-labelledby="remote-account-setup-title">
            <div className="remote-account-setup__heading">
              <div className="settings-heading-row flex min-w-0 items-center gap-1">
                <h3 id="remote-account-setup-title" className="text-sm font-semibold">
                  {t(locale, 'setting.remote_accounts')}
                </h3>
                <HelpPopover
                  label={t(locale, 'dialog.help_for', {
                    label: t(locale, 'setting.remote_accounts'),
                  })}
                  description={t(locale, 'setting.remote_accounts_help')}
                />
              </div>
            </div>
            {remoteAccountStatus === null ? (
              remoteAccountReadFailed ? (
                <Alert
                  variant="destructive"
                  className="remote-account-setup__error border-0 bg-transparent p-0"
                >
                  <AlertDescription>
                    {t(locale, 'setting.remote_account_status_failed')}
                  </AlertDescription>
                </Alert>
              ) : (
                <div className="remote-account-setup__loading" role="status">
                  <Spinner size="tiny" />
                  <Text size={200}>{t(locale, 'setting.remote_account_loading')}</Text>
                </div>
              )
            ) : (
              <div className="remote-account-setup__status">
                <Text>
                  {remoteAccountStatus.administratorExists
                    ? t(locale, 'setting.remote_admin_exists')
                    : t(locale, 'setting.remote_admin_missing')}
                </Text>
                <DialogTrigger disableButtonEnhancement>
                  <Button
                    className="remote-account-setup__action"
                    appearance={remoteAccountStatus.administratorExists ? 'secondary' : 'primary'}
                    disabled={isUpdatingRemoteAccount || !isDesktopRuntime()}
                    onClickCapture={() =>
                      prepareAdministratorDialog(
                        remoteAccountStatus.administratorExists ? 'reset' : 'create',
                      )
                    }
                  >
                    {t(
                      locale,
                      remoteAccountStatus.administratorExists
                        ? 'setting.remote_admin_reset_button'
                        : 'setting.remote_admin_create',
                    )}
                  </Button>
                </DialogTrigger>
              </div>
            )}
          </section>
          <DialogSurface id="remote-admin-dialog" className="remote-admin-dialog-surface">
            <form
              className="remote-admin-dialog-form"
              onSubmit={(event) => void submitAdministratorForm(event)}
            >
              <DialogBody className="onesync-dialog-body">
                <DialogTitle>
                  {t(
                    locale,
                    administratorDialogMode === 'reset'
                      ? 'setting.remote_admin_reset_title'
                      : 'setting.remote_admin_create_title',
                  )}
                </DialogTitle>
                <DialogContent className="remote-admin-dialog-content">
                  <div className="remote-admin-dialog-fields grid [grid-template-columns:minmax(0,_1fr)] [align-items:start] gap-4 min-w-0">
                    <Field label={t(locale, 'setting.remote_admin_username')}>
                      <Input
                        autoComplete="username"
                        placeholder={t(locale, 'setting.remote_admin_username_placeholder')}
                        value={administratorUsername}
                        disabled={isUpdatingRemoteAccount}
                        onChange={(_, data) => setAdministratorUsername(data.value)}
                      />
                    </Field>
                    <div className="remote-admin-dialog-field-with-help grid gap-1 min-w-0">
                      <div className="field-label-with-help inline-flex items-center gap-1">
                        <span>
                          {t(
                            locale,
                            administratorDialogMode === 'reset'
                              ? 'setting.remote_admin_new_password'
                              : 'setting.remote_admin_password',
                          )}
                        </span>
                        <HelpPopover
                          label={t(locale, 'setting.password_help_label')}
                          description={t(locale, 'setting.remote_admin_password_help')}
                        />
                      </div>
                      <Field>
                        <PasswordInput
                          aria-label={t(
                            locale,
                            administratorDialogMode === 'reset'
                              ? 'setting.remote_admin_new_password'
                              : 'setting.remote_admin_password',
                          )}
                          placeholder={t(
                            locale,
                            administratorDialogMode === 'reset'
                              ? 'setting.remote_admin_new_password_placeholder'
                              : 'setting.remote_admin_password_placeholder',
                          )}
                          showPasswordLabel={t(locale, 'password.show')}
                          hidePasswordLabel={t(locale, 'password.hide')}
                          autoComplete="new-password"
                          minLength={12}
                          value={administratorPassword}
                          disabled={isUpdatingRemoteAccount}
                          onChange={(_, data) => setAdministratorPassword(data.value)}
                        />
                      </Field>
                    </div>
                    <Field label={t(locale, 'setting.remote_admin_confirm_password')}>
                      <PasswordInput
                        placeholder={t(locale, 'setting.remote_admin_confirm_password_placeholder')}
                        showPasswordLabel={t(locale, 'password.show')}
                        hidePasswordLabel={t(locale, 'password.hide')}
                        autoComplete="new-password"
                        value={administratorPasswordConfirmation}
                        disabled={isUpdatingRemoteAccount}
                        onChange={(_, data) => setAdministratorPasswordConfirmation(data.value)}
                      />
                    </Field>
                    {administratorFormError && (
                      <FieldError className="remote-admin-dialog-error">
                        {t(locale, 'setting.remote_admin_validation')}
                      </FieldError>
                    )}
                    {remoteAccountWriteFailed && (
                      <Alert
                        variant="destructive"
                        className="remote-admin-dialog-error border-0 bg-transparent p-0"
                      >
                        <AlertDescription>
                          {t(locale, 'setting.remote_admin_failed')}
                        </AlertDescription>
                      </Alert>
                    )}
                  </div>
                </DialogContent>
                <DialogActions className="remote-admin-dialog-actions">
                  <Button
                    type="button"
                    appearance="secondary"
                    disabled={isUpdatingRemoteAccount}
                    onClick={closeAdministratorDialog}
                  >
                    {t(locale, 'button.cancel')}
                  </Button>
                  <Button
                    type="submit"
                    appearance="primary"
                    disabled={isUpdatingRemoteAccount || !isDesktopRuntime()}
                  >
                    {isUpdatingRemoteAccount
                      ? t(locale, 'setting.saving')
                      : t(
                          locale,
                          administratorDialogMode === 'reset'
                            ? 'setting.remote_admin_reset_button'
                            : 'setting.remote_admin_create',
                        )}
                  </Button>
                </DialogActions>
              </DialogBody>
            </form>
          </DialogSurface>
        </Dialog>
      </section>
      <section className="settings-section" aria-labelledby="settings-application-title">
        <h2 id="settings-application-title">{t(locale, 'setting.application_behavior')}</h2>
        <div className="settings-row">
          <div>
            <h3>{t(locale, 'setting.copy_notifications')}</h3>
            {notificationPermissionFailed && (
              <p role="alert" className="settings-row-hint">
                {t(locale, 'setting.notification_permission_failed')}
              </p>
            )}
          </div>
          <Switch
            aria-label={t(locale, 'setting.copy_notifications')}
            checked={settings?.notificationsEnabled ?? false}
            disabled={isSavingPreferences || settings === null || !isDesktopRuntime()}
            onChange={(_, data) => onUserPreferencesChange('notificationsEnabled', data.checked)}
          />
        </div>
        <div className="settings-row">
          <div>
            <h3>{t(locale, 'setting.launch_at_sign_in')}</h3>
            {appInfo?.portable === true && (
              <Text block size={300} className="settings-row-hint">
                {t(locale, 'setting.launch_at_sign_in_portable_help')}
              </Text>
            )}
          </div>
          <Switch
            aria-label={t(locale, 'setting.launch_at_sign_in')}
            checked={settings?.launchAtLogin ?? false}
            disabled={
              isSavingPreferences ||
              settings === null ||
              !isDesktopRuntime() ||
              appInfo?.portable === true
            }
            onChange={(_, data) => onApplicationPreferenceChange('launchAtLogin', data.checked)}
          />
        </div>
        <div className="settings-row">
          <div>
            <h3>{t(locale, 'setting.minimize_tray')}</h3>
          </div>
          <Switch
            aria-label={t(locale, 'setting.minimize_tray')}
            checked={settings?.startInTray ?? false}
            disabled={isSavingPreferences || settings === null || !isDesktopRuntime()}
            onChange={(_, data) => onApplicationPreferenceChange('startInTray', data.checked)}
          />
        </div>
        {preferencesSaveFailed && (
          <Alert variant="destructive" className="border-0 bg-transparent p-0">
            <AlertDescription>{t(locale, 'setting.preferences_failed')}</AlertDescription>
          </Alert>
        )}
      </section>
      <section className="settings-section" aria-labelledby="settings-data-title">
        <h2 id="settings-data-title">{t(locale, 'setting.legacy_migration')}</h2>
        <div className="settings-actions">
          {legacySettingsPath && (
            <div className="legacy-import-detected">
              <span>{t(locale, 'setting.legacy_detected')}</span>
              <code>{legacySettingsPath}</code>
              <Button
                appearance="secondary"
                icon={<FolderRegular />}
                disabled={isImporting || !isDesktopRuntime()}
                onClick={() => onImport(legacySettingsPath)}
              >
                {isImporting ? t(locale, 'setting.importing') : t(locale, 'button.import_detected')}
              </Button>
            </div>
          )}
          <Button
            appearance="secondary"
            icon={<FolderRegular />}
            disabled={isImporting || !isDesktopRuntime()}
            onClick={() => onImport()}
          >
            {isImporting ? t(locale, 'setting.importing') : t(locale, 'button.import_settings')}
          </Button>
          <Button
            appearance="secondary"
            icon={<FolderOpenRegular />}
            disabled={!isDesktopRuntime()}
            onClick={() => void handleOpenDataFolder()}
          >
            {t(locale, 'setting.open_data_folder')}
          </Button>
          {importState && (
            <span
              role={
                importState.failed ||
                importState.lifecycleApplyFailed ||
                importState.historyImportIncomplete ||
                importState.syncStatsStatus === 'failed'
                  ? 'alert'
                  : 'status'
              }
            >
              {importState.failed
                ? t(locale, 'setting.import_failed')
                : t(
                    locale,
                    importState.historyImportIncomplete
                      ? 'setting.import_partial_history'
                      : 'setting.import_success',
                    {
                      count: importState.profilesImported ?? 0,
                      plural: importState.profilesImported === 1 ? '' : 's',
                      historyCount: importState.historyEventsImported ?? 0,
                      statsResult: t(
                        locale,
                        importState.syncStatsStatus === 'failed'
                          ? 'setting.import_stats_failed'
                          : importState.syncStatsStatus === 'preserved'
                            ? 'setting.import_stats_preserved'
                            : importState.syncStatsStatus === 'missing'
                              ? 'setting.import_stats_missing'
                              : importState.syncStatsImported
                                ? 'setting.import_stats_restored'
                                : 'setting.import_stats_rebuilt',
                      ),
                    },
                  )}
              {importState.lifecycleApplyFailed && (
                <> {t(locale, 'setting.import_lifecycle_failed')}</>
              )}
              {!!importState.historyJsonRowsAlreadyProcessed && (
                <>
                  {' '}
                  {t(locale, 'setting.import_history_already_processed', {
                    count: importState.historyJsonRowsAlreadyProcessed,
                  })}
                </>
              )}
              {!!importState.historyRowsRejected && (
                <>
                  {' '}
                  {t(locale, 'setting.import_history_rejected', {
                    count: importState.historyRowsRejected,
                  })}
                </>
              )}
            </span>
          )}
          {dataFolderOpenFailed && (
            <span role="alert">{t(locale, 'setting.open_data_folder_failed')}</span>
          )}
        </div>
      </section>
    </section>
  )
}

export default App
