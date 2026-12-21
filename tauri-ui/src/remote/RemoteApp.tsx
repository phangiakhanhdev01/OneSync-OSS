import {
  renderDataTableCells,
  useServerDataTable,
  type DataTableColumn,
} from '@/components/data-table/data-table'
import { MaskedDateInput } from '@/components/MaskedDateInput'
import { HistoryFilterLayout } from '@/components/HistoryFilterLayout'
import { MaskedNumberInput } from '@/components/MaskedNumberInput'
import { historyFilterDates, historySizeRange, remoteHistorySize } from '@/lib/input-validation'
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
import {
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Field as ShadcnField, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  parseJsonResponse,
  jsonBody,
  readStartup,
  requestSignOut,
  isSignedOut,
  requestJson,
  optionalPageData,
  useSessionRequests,
  type ApiError,
  type RemoteRole,
  type RemoteBootstrap,
  type RemoteIdentity,
  type RemoteSession,
  type SessionFailure,
  type SessionRequests,
} from './session'
import { PairingCodeInput } from './PairingCodeInput'
import type { RemoteApplication, RemoteLocale, RemoteTheme } from './application-types'
import { HelpPopover } from './components/RemoteHelpPopover'
import { EmptyState, RemoteDialog, SectionHeading } from './components/RemotePageParts'
import { AboutView } from './features/about/AboutView'
import { SettingsView } from './features/settings/SettingsView'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  Avatar,
  Badge,
  Button,
  Card,
  Dropdown,
  Field,
  ThemeScope,
  Input,
  Menu,
  MenuItem,
  MenuItemRadio,
  MenuRadioGroup,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Option,
  ProgressBar,
  Spinner,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Tooltip,
} from '@/components/primitives'
import {
  Sidebar,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from '@/components/ui/sidebar'
import {
  Plus as AddRegular,
  ArrowDownUp as ArrowSortRegular,
  Download as ArrowDownloadRegular,
  ChevronDown as ChevronDownRegular,
  ChevronLeft,
  ChevronRight,
  X as DismissRegular,
  FunnelX as FilterDismissRegular,
  Funnel as FilterFilled,
  Funnel as FilterRegular,
  Folder as FolderFilled,
  Folder as FolderRegular,
  History as HistoryFilled,
  History as HistoryRegular,
  House as HomeFilled,
  House as HomeRegular,
  Info as InfoFilled,
  Info as InfoRegular,
  PanelLeftClose as PanelLeftContractRegular,
  PanelLeftOpen as PanelLeftExpandRegular,
  Users as PeopleRegular,
  Users as PeopleFilled,
  Ellipsis as MoreHorizontalRegular,
  Settings as SettingsRegular,
  Settings as SettingsFilled,
  Search as SearchRegular,
  List as TextBulletListSquareRegular,
} from 'lucide-react'
import PaginationControls from '@/components/data-table/PaginationControls'
import TableActionPanel from '../components/TableActionPanel'
import { useVisualViewportSafety } from '../components/useVisualViewportSafety'
import { useScrollAwareChrome } from '../components/useScrollAwareChrome'
import overviewSyncBanner from '../assets/overview-sync-banner.jpg'
import { Notifications } from '@/components/primitives/notifications'
import { useNotifications } from '@/hooks/useNotifications'
import { getRemoteCopy, type RemoteCopy } from './copy'
import { PasswordInput, type PasswordInputProps } from '../components/PasswordInput'
import {
  accountCreationSchema,
  accountUpdateSchema,
  loginSchema,
  newPasswordSchema,
  pairingSchema,
  passwordChangeSchema,
  passwordResetSchema,
  registrationSchema,
} from '@/lib/account-validation'

type RemotePage =
  'overview' | 'profiles' | 'history' | 'settings' | 'about' | 'accounts' | 'account'

type AuthMode = 'account' | 'guest' | 'register'

type RemoteProfileList = { profiles: RemoteProfile[] }
type RemoteProfile = {
  id: string
  name: string
  mode: 'one-way' | 'two-way'
  compareMode: 'fast' | 'content'
  conflictPolicy: 'newest' | 'keep-both'
  status: 'idle' | 'running' | 'error'
  includeSubfolders: boolean
  includeHidden: boolean
  autoStart: boolean
  maxFileSizeMB: number
  maxConcurrentFiles: number
}
type RemoteProgress = {
  profileName: string
  scanId: number
  phase: string
  scanned: number
  processed: number
  total: number
  copied: number
  unchanged: number
  timestampUpdated: number
  skipped: number
  filtered: number
  oversized: number
  errors: number
  bytesCopied: number
  watchersDegraded: number
}
type RemoteOverview = {
  runningProfiles: number
  totalProfiles: number
  filesCopiedToday: number
  totalFileCopies: number
  profiles: RemoteProfile[]
  progress: RemoteProgress[]
}
type RemoteHistoryItem = {
  eventId: string
  time: string | null
  profileName: string | null
  level: 'success' | 'warning' | 'error' | 'info' | null
  operation: string | null
  messageKey: string | null
  fileName: string | null
  bytes: number | null
  copied: number | null
  skipped: number | null
  errors: number | null
  downloadable: boolean
}
type RemoteHistoryPage = {
  items: RemoteHistoryItem[]
  total: number
  files: number
  bytes: number
  issues: number
  page: number
  limit: number
  totalPages: number
  firstItem: number
  lastItem: number
}

type RemoteAccount = {
  id: string
  username: string
  role: Exclude<RemoteRole, 'guest'>
  enabled: boolean
  createdAt: string
  lastLoginAt: string | null
  mustChangePassword: boolean
  activeSessions: number
}
type RemoteAccountPage = {
  items: RemoteAccount[]
  total: number
  page: number
  limit: number
  totalPages: number
  firstItem: number
  lastItem: number
}
type HistoryFilters = {
  fileNameQuery: string
  activityQuery: string
  profileId: string
  includeUnassigned: boolean
  level: string
  from: string
  to: string
  minBytes: string
  maxBytes: string
  sortKey: string
  sortDirection: 'asc' | 'desc'
  page: number
  limit: number
}
type AccountFilters = { query: string; role: string; page: number; limit: number }
type LoadOptions = {
  history?: Partial<HistoryFilters>
  accounts?: Partial<AccountFilters>
  silent?: boolean
  background?: boolean
}
type RemoteHistoryColumnKey = keyof typeof historyColumnMinimumWidths
type RemoteHistoryColumnWidths = Record<RemoteHistoryColumnKey, number>

const historyWidthStorageKey = 'onesync.remote.history-column-widths'
const historyColumnMinimumWidths: Record<string, number> = {
  time: 130,
  file: 160,
  profile: 100,
  status: 88,
  action: 128,
  size: 80,
  download: 80,
}
const historyColumnDefaults: Record<string, number> = {
  time: 190,
  file: 250,
  profile: 150,
  status: 130,
  action: 230,
  size: 110,
  download: 104,
}
const remoteHistoryColumnKeys = Object.keys(historyColumnMinimumWidths) as Array<
  keyof typeof historyColumnMinimumWidths
>
const pageSizeOptions = [25, 50, 100] as const
const remoteRecentActivityLimit = 5
const emptyHistoryFilters: HistoryFilters = {
  fileNameQuery: '',
  activityQuery: '',
  profileId: '',
  includeUnassigned: false,
  level: '',
  from: '',
  to: '',
  minBytes: '',
  maxBytes: '',
  sortKey: 'time',
  sortDirection: 'desc',
  page: 1,
  limit: 50,
}
const initialAccountFilters: AccountFilters = { query: '', role: '', page: 1, limit: 25 }

function storedTheme(): RemoteTheme {
  try {
    const value = window.localStorage.getItem('onesync.remote.theme')
    return value === 'dark' || value === 'light' ? value : 'system'
  } catch {
    return 'system'
  }
}

function storedLocale(): RemoteLocale {
  try {
    const value = window.localStorage.getItem('onesync.remote.language')
    if (value === 'en' || value === 'vi') return value
  } catch {
    /* Use the browser language when storage is unavailable. */
  }
  return navigator.language.toLowerCase().startsWith('vi') ? 'vi' : 'en'
}

function storedNavigationCollapsed(): boolean {
  try {
    return window.localStorage.getItem('onesync.remote.nav-collapsed') === 'true'
  } catch {
    return false
  }
}

function storedColumnWidths(): Record<string, number> {
  try {
    const stored = JSON.parse(
      window.localStorage.getItem(historyWidthStorageKey) ?? '{}',
    ) as Record<string, unknown>
    return Object.fromEntries(
      Object.entries(historyColumnMinimumWidths).flatMap(([key, minimum]) => {
        const width = stored[key]
        return typeof width === 'number' &&
          Number.isFinite(width) &&
          width >= minimum &&
          width <= 1200
          ? [[key, Math.round(width)]]
          : []
      }),
    )
  } catch {
    return {}
  }
}

function measureRemoteHistoryColumnWidths(table: HTMLTableElement): RemoteHistoryColumnWidths {
  return Object.fromEntries(
    remoteHistoryColumnKeys.map((key) => {
      const header = table.querySelector<HTMLElement>(`th[data-history-column="${key}"]`)
      const measured = Math.round(
        header?.getBoundingClientRect().width ?? historyColumnDefaults[key],
      )
      return [key, Math.min(1200, Math.max(historyColumnMinimumWidths[key], measured))]
    }),
  ) as RemoteHistoryColumnWidths
}

function applyRemoteHistoryColumnWidths(
  table: HTMLTableElement,
  widths: RemoteHistoryColumnWidths,
) {
  let tableWidth = 0
  for (const key of remoteHistoryColumnKeys) {
    const width = Math.min(1200, Math.max(historyColumnMinimumWidths[key], Math.round(widths[key])))
    widths[key] = width
    table.style.setProperty(`--history-width-${key}`, `${width}px`)
    tableWidth += width
  }
  table.style.setProperty('--history-table-width', `${tableWidth}px`)
  table.style.width = `max(${tableWidth}px, 100%)`
  table.style.minWidth = `${tableWidth}px`
  table.style.tableLayout = 'fixed'
}

function clearRemoteHistoryColumnWidths(table: HTMLTableElement) {
  for (const key of remoteHistoryColumnKeys) table.style.removeProperty(`--history-width-${key}`)
  table.style.removeProperty('--history-table-width')
  table.style.removeProperty('width')
  table.style.removeProperty('min-width')
  table.style.removeProperty('table-layout')
}

function formatNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(Number(value) || 0)
}

function formatBytes(value: number | null, locale: string): string {
  if (value === null || !Number.isFinite(value)) return '—'
  if (value < 1024) return `${formatNumber(value, locale)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(size)} ${units[unit]}`
}

function formatTime(value: string | null, locale: string, fallback: string): string {
  if (!value) return fallback
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? fallback
    : new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' }).format(date)
}

function copyWith(
  copy: RemoteCopy,
  key: keyof RemoteCopy,
  values: Record<string, string | number> = {},
) {
  return Object.entries(values).reduce(
    (result, [name, value]) => result.replaceAll(`{${name}}`, String(value)),
    copy[key],
  )
}

function roleLabel(role: RemoteRole, copy: RemoteCopy): string {
  return role === 'administrator'
    ? copy.administrator
    : role === 'standard_user'
      ? copy.standardUser
      : copy.guest
}

function statusColor(level: string | null): 'success' | 'warning' | 'danger' | 'informative' {
  if (level === 'success') return 'success'
  if (level === 'warning') return 'warning'
  if (level === 'error') return 'danger'
  return 'informative'
}

function activityText(item: RemoteHistoryItem, copy: RemoteCopy): string {
  const template = item.messageKey && copy[item.messageKey as keyof RemoteCopy]
  if (typeof template !== 'string') return item.operation === 'sync' ? copy.progress : copy.unknown
  return template.replace(
    /\{(copied|skipped|errors)\}/g,
    (_, field: 'copied' | 'skipped' | 'errors') => String(item[field] ?? 0),
  )
}

function errorMessage(code: string, copy: RemoteCopy): string {
  const errors: Record<string, string> = {
    account_credentials_invalid: copy.invalidLogin,
    account_login_rate_limited: copy.loginLimited,
    account_password_change_busy: copy.passwordChangeBusy,
    mutation_outcome_unknown: copy.mutationUnknown,
    session_capacity_reached: copy.sessionCapacity,
    account_password_work_busy: copy.passwordWorkBusy,
    account_registration_failed: copy.registrationFailed,
    account_registration_closed: copy.registerClosed,
    account_registration_rate_limited: copy.registrationRateLimited,
    account_registration_limit_reached: copy.registrationLimitReached,
    pairing_code_invalid: copy.invalidPairing,
    pairing_rate_limited: copy.pairingLimited,
    account_username_unavailable: copy.accountDuplicate,
    account_username_invalid: copy.accountInvalid,
    account_password_invalid: copy.accountInvalid,
    last_administrator_required: copy.lastAdmin,
    administrator_required: copy.adminRequired,
    password_change_required: copy.passwordChangeRequired,
    authentication_required: copy.authError,
  }
  return errors[code] ?? copy.genericError
}

type RemotePasswordInputProps = Omit<
  PasswordInputProps,
  'hidePasswordLabel' | 'showPasswordLabel'
> & {
  copy: RemoteCopy
}

function RemotePasswordInput({ copy, ...props }: RemotePasswordInputProps) {
  return (
    <PasswordInput
      {...props}
      showPasswordLabel={copy.showPassword}
      hidePasswordLabel={copy.hidePassword}
    />
  )
}

function RemoteAuthPasswordField({
  autoComplete,
  copy,
  label,
  maxLength,
  name,
  placeholder,
  validationMessage,
}: {
  autoComplete: string
  copy: RemoteCopy
  label: string
  maxLength?: number
  name: string
  placeholder: string
  validationMessage?: string
}) {
  return (
    <Field
      label={label}
      required
      validationMessage={validationMessage}
      validationState={validationMessage ? 'error' : undefined}
    >
      <RemotePasswordInput
        copy={copy}
        className="remote-auth-password-input"
        name={name}
        placeholder={placeholder}
        autoComplete={autoComplete}
        maxLength={maxLength}
        required
      />
    </Field>
  )
}

function revealNavigationItem(navigation: HTMLElement, item: HTMLElement) {
  const navigationBounds = navigation.getBoundingClientRect()
  const visibleStart = navigationBounds.left + navigation.clientLeft
  const visibleEnd = visibleStart + navigation.clientWidth
  const itemBounds = item.getBoundingClientRect()
  if (itemBounds.left < visibleStart) navigation.scrollLeft -= visibleStart - itemBounds.left
  else if (itemBounds.right > visibleEnd) navigation.scrollLeft += itemBounds.right - visibleEnd
}

type LogoutStatus = 'none' | 'pending' | 'unconfirmed' | 'confirmed' | 'no-session'
const localSignOutLockKey = 'onesync.remote.sign-out-lock'

function storedSignOutLock(): boolean {
  try {
    return window.sessionStorage.getItem(localSignOutLockKey) === 'true'
  } catch {
    return false
  }
}

function storeSignOutLock(locked: boolean) {
  try {
    if (locked) window.sessionStorage.setItem(localSignOutLockKey, 'true')
    else window.sessionStorage.removeItem(localSignOutLockKey)
  } catch {
    // The in-memory lock remains in effect when browser storage is unavailable.
  }
}

export default function RemoteApp({ cspNonce }: { cspNonce: string }) {
  useVisualViewportSafety()
  const [locale, setLocale] = useState<RemoteLocale>(storedLocale)
  const copy = useMemo(() => getRemoteCopy(locale === 'vi'), [locale])
  const themeMedia = useRef<MediaQueryList | null>(null)
  const [theme, setTheme] = useState<RemoteTheme>(storedTheme)
  const [isSystemDark, setIsSystemDark] = useState(false)
  const [identity, setIdentity] = useState<RemoteIdentity | null>(null)
  const [bootstrap, setBootstrap] = useState<RemoteBootstrap>({
    administratorExists: false,
    selfRegistrationEnabled: false,
  })
  const [isBootstrapping, setIsBootstrapping] = useState(true)
  const [bootstrapError, setBootstrapError] = useState('')
  const [authMode, setAuthMode] = useState<AuthMode>('account')
  const [authOpen, setAuthOpen] = useState(false)
  const [authError, setAuthError] = useState('')
  const [authUsername, setAuthUsername] = useState('')
  const [isSubmittingAuth, setIsSubmittingAuth] = useState(false)
  const [logoutStatus, setLogoutStatus] = useState<LogoutStatus>(() =>
    storedSignOutLock() ? 'unconfirmed' : 'none',
  )
  const logoutLock = useRef(logoutStatus === 'unconfirmed')
  const logoutRunning = useRef(false)

  const clearLocalLock = (status: 'confirmed' | 'no-session') => {
    setLogoutStatus(status)
    logoutLock.current = false
    storeSignOutLock(false)
  }
  const isDark = theme === 'dark' || (theme === 'system' && isSystemDark)

  useEffect(() => {
    document.documentElement.lang = locale
    themeMedia.current = window.matchMedia('(prefers-color-scheme: dark)')
    setIsSystemDark(themeMedia.current.matches)
    const updateSystemTheme = (event: MediaQueryListEvent) => setIsSystemDark(event.matches)
    themeMedia.current.addEventListener?.('change', updateSystemTheme)
    return () => themeMedia.current?.removeEventListener?.('change', updateSystemTheme)
  }, [locale])

  useEffect(() => {
    try {
      window.localStorage.setItem('onesync.remote.theme', theme)
    } catch {
      /* Keep this browser's active theme. */
    }
  }, [theme])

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
      window.localStorage.setItem('onesync.remote.language', locale)
    } catch {
      /* Keep this browser's active language. */
    }
  }, [locale])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void readStartup(signal)
      .then(([nextBootstrap, session]) => {
        if (signal.aborted) return
        setBootstrap(nextBootstrap)
        if (!logoutLock.current) setIdentity(session.identity)
        setAuthOpen(false)
      })
      .catch((error: unknown) => {
        if (!signal.aborted)
          setBootstrapError((error as Partial<ApiError>).code ?? 'request_failed')
      })
      .finally(() => {
        if (!signal.aborted) setIsBootstrapping(false)
        controller.abort()
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!bootstrapError || identity) return
    let pending: AbortController | null = null
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || pending) return
      const controller = new AbortController()
      pending = controller
      const { signal } = controller
      void readStartup(signal)
        .then(([nextBootstrap, session]) => {
          if (signal.aborted) return
          setBootstrap(nextBootstrap)
          if (!logoutLock.current) setIdentity(session.identity)
          setAuthOpen(false)
          window.clearInterval(timer)
          setBootstrapError('')
        })
        .catch(() => {
          // Keep the localized error visible and retry while this tab is active.
        })
        .finally(() => {
          controller.abort()
          pending = null
        })
    }, 5000)
    return () => {
      pending?.abort()
      window.clearInterval(timer)
    }
  }, [bootstrapError, identity])

  const changeTheme = (value: string) => {
    if (value === 'system' || value === 'light' || value === 'dark') setTheme(value)
  }

  const returnToSession = () => {
    setAuthOpen(false)
    setAuthError('')
  }

  const endSession = useCallback((reason: SessionFailure | 'logout') => {
    if (reason === 'restricted') {
      setIdentity((current) => current && { ...current, mustChangePassword: true })
      return
    }
    setIdentity(null)
    setAuthOpen(false)
    setAuthMode('account')
    setAuthUsername('')
    setAuthError(
      reason === 'expired'
        ? 'authentication_required'
        : reason === 'administrator-required'
          ? 'administrator_required'
          : '',
    )
  }, [])

  useEffect(() => {
    if (!identity || authOpen) return
    let pending: AbortController | undefined
    const recheck = () => {
      if (document.visibilityState !== 'visible' || pending || logoutLock.current) return
      const controller = new AbortController()
      pending = controller
      void requestJson<RemoteSession>('/api/v1/session', { signal: controller.signal })
        .then(({ identity: latest }) => {
          if (controller.signal.aborted || logoutLock.current) return
          if (
            latest &&
            (latest.username !== identity.username ||
              latest.role !== identity.role ||
              latest.mustChangePassword !== identity.mustChangePassword)
          ) {
            // Let the host confirm authorization; replacing the keyed workspace
            // also discards rows, dialogs and in-flight work under the old role.
            setIdentity(latest)
          }
        })
        .catch((error: unknown) => {
          if (
            !controller.signal.aborted &&
            !logoutLock.current &&
            (error as Partial<ApiError>).status === 401
          ) {
            endSession('expired')
          }
        })
        .finally(() => {
          pending = undefined
        })
    }
    window.addEventListener('focus', recheck)
    window.addEventListener('pageshow', recheck)
    document.addEventListener('visibilitychange', recheck)
    return () => {
      pending?.abort()
      window.removeEventListener('focus', recheck)
      window.removeEventListener('pageshow', recheck)
      document.removeEventListener('visibilitychange', recheck)
    }
  }, [authOpen, endSession, identity])

  const signOut = async () => {
    if (logoutRunning.current) return
    logoutRunning.current = true
    logoutLock.current = true
    storeSignOutLock(true)
    endSession('logout')
    setLogoutStatus('pending')
    try {
      if (await requestSignOut()) clearLocalLock('confirmed')
      else setLogoutStatus('unconfirmed')
    } catch {
      setLogoutStatus('unconfirmed')
    } finally {
      logoutRunning.current = false
    }
  }

  const checkSignOut = async () => {
    if (logoutRunning.current || isSubmittingAuth) return
    logoutRunning.current = true
    setLogoutStatus('pending')
    try {
      // The cookie may have changed in another tab. Only check for absence
      // rather than submitting another logout against an unknown session.
      if (await isSignedOut()) clearLocalLock('no-session')
      else setLogoutStatus('unconfirmed')
    } finally {
      logoutRunning.current = false
    }
  }

  const handleAuthSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (isSubmittingAuth || logoutRunning.current) return
    const values = Object.fromEntries(new FormData(event.currentTarget))
    setAuthUsername(typeof values.username === 'string' ? values.username : '')
    setAuthError('')
    setIsSubmittingAuth(true)
    try {
      if (authMode === 'guest') {
        const parsed = pairingSchema.safeParse(values)
        if (!parsed.success) return setAuthError('pairing_code_invalid')
        await requestJson('/api/pair', jsonBody(parsed.data))
      } else if (authMode === 'register') {
        const parsed = registrationSchema.safeParse(values)
        if (!parsed.success) {
          const fields = parsed.error.issues.map((issue) => issue.path[0])
          if (fields.includes('username')) return setAuthError('account_username_invalid')
          if (fields.includes('password')) return setAuthError('account_password_invalid')
          if (fields.includes('confirmPassword')) {
            setAuthError('password_confirmation_mismatch')
            const input = event.currentTarget.elements.namedItem('confirmPassword')
            if (input instanceof HTMLInputElement) input.focus()
          }
          return
        }
        const { username, password } = parsed.data
        await requestJson('/api/register', jsonBody({ username, password }))
      } else {
        const parsed = loginSchema.safeParse(values)
        if (!parsed.success) return setAuthError('account_credentials_invalid')
        await requestJson('/api/login', jsonBody(parsed.data))
      }
      // The server has already changed the cookie. Don't offer to return to
      // the former account if the session read fails.
      setIdentity(null)
      const session = await requestJson<RemoteSession>('/api/v1/session')
      logoutLock.current = false
      storeSignOutLock(false)
      setLogoutStatus('none')
      setIdentity(session.identity)
      setAuthOpen(false)
      setAuthError('')
      setAuthUsername('')
    } catch (error) {
      const code = (error as Partial<ApiError>).code ?? 'request_failed'
      // The host may have changed the cookie despite a lost response. Do not offer to return to the previous identity.
      if (code === 'mutation_outcome_unknown') setIdentity(null)
      setAuthError(code)
    } finally {
      setIsSubmittingAuth(false)
    }
  }

  const switchSession = () => {
    setAuthOpen(true)
    setAuthMode(identity?.role === 'guest' ? 'guest' : 'account')
    setAuthError('')
  }

  return (
    <ThemeScope className="remote-provider" dark={isDark}>
      <Notifications dark={isDark} label={copy.notifications} />
      {isBootstrapping ? (
        <main className="remote-auth-shell">
          <BrandMark />
          <Spinner label={copy.secure} />
        </main>
      ) : bootstrapError ? (
        <main className="remote-auth-shell">
          <BrandMark />
          <MessageBar intent="error">
            <MessageBarBody>
              {errorMessage(bootstrapError, copy)}
              <br />
              {copy.automaticRetry}
            </MessageBarBody>
          </MessageBar>
        </main>
      ) : !identity || authOpen ? (
        <AuthenticationView
          bootstrap={bootstrap}
          copy={copy}
          cspNonce={cspNonce}
          error={authError}
          identity={identity}
          isSubmitting={isSubmittingAuth || logoutStatus === 'pending'}
          logoutStatus={logoutStatus}
          onCheckSignOut={() => void checkSignOut()}
          mode={authMode}
          onModeChange={(mode) => {
            setAuthMode(mode)
            setAuthError('')
          }}
          onConfirmationEdit={() =>
            setAuthError((current) => (current === 'password_confirmation_mismatch' ? '' : current))
          }
          onReturn={returnToSession}
          onSubmit={handleAuthSubmit}
          onUsernameChange={setAuthUsername}
          username={authUsername}
        />
      ) : (
        <RemoteWorkspace
          key={JSON.stringify([identity.username, identity.role, identity.mustChangePassword])}
          identity={identity}
          bootstrap={bootstrap}
          setBootstrap={setBootstrap}
          onSessionFailure={endSession}
          setIdentity={setIdentity}
          switchSession={switchSession}
          signOut={signOut}
          cspNonce={cspNonce}
          copy={copy}
          locale={locale}
          setLocale={setLocale}
          theme={theme}
          isDark={isDark}
          changeTheme={changeTheme}
        />
      )}
    </ThemeScope>
  )
}

function RemoteWorkspace({
  identity,
  bootstrap,
  setBootstrap,
  onSessionFailure,
  setIdentity,
  switchSession,
  signOut,
  cspNonce,
  copy,
  locale,
  setLocale,
  theme,
  isDark,
  changeTheme,
}: {
  identity: RemoteIdentity
  bootstrap: RemoteBootstrap
  setBootstrap: (bootstrap: RemoteBootstrap) => void
  onSessionFailure: (failure: SessionFailure) => void
  setIdentity: (identity: RemoteIdentity) => void
  switchSession: () => void
  signOut: () => Promise<void>
  cspNonce: string
  copy: RemoteCopy
  locale: RemoteLocale
  setLocale: (locale: RemoteLocale) => void
  theme: RemoteTheme
  isDark: boolean
  changeTheme: (value: string) => void
}) {
  const api = useSessionRequests(onSessionFailure)
  const handleProtectedError = api.handleError
  const pageRequest = useRef<AbortController | null>(null)
  const currentPage = useRef<RemotePage>('overview')
  const registrationRevision = useRef(0)
  const registrationWriting = useRef(false)
  const [registrationKnown, setRegistrationKnown] = useState(false)
  const [savingRegistration, setSavingRegistration] = useState(false)
  const loadPageRef = useRef<(target: RemotePage, options?: LoadOptions) => Promise<void>>(
    async () => {},
  )
  const navRef = useRef<HTMLElement | null>(null)

  const [page, setPage] = useState<RemotePage>(identity.mustChangePassword ? 'account' : 'overview')
  const isPaginatedPage = page === 'history' || page === 'profiles' || page === 'accounts'
  const isScrollChromeHidden = useScrollAwareChrome('.remote-shell', page, { overlay: true })
  const [chromeHeader, setChromeHeader] = useState<HTMLElement | null>(null)
  const [chromeHeight, setChromeHeight] = useState(0)
  const [chromeLayout, setChromeLayout] = useState({ page, expanded: false })
  const isScrollLayoutExpanded = chromeLayout.page === page && chromeLayout.expanded
  const lastChromeScroller = useRef<HTMLElement | null>(null)
  const chromeTouchActive = useRef(false)
  const scrollAnchor = useRef<{
    scroller: HTMLElement
    atEnd: boolean
    element: Element | null
    y: number | null
  } | null>(null)

  useLayoutEffect(() => {
    const anchor = scrollAnchor.current
    scrollAnchor.current = null
    if (!anchor?.scroller.isConnected) return
    if (anchor.atEnd) {
      anchor.scroller.scrollTop = anchor.scroller.scrollHeight
    } else if (anchor.element?.isConnected && anchor.y !== null) {
      anchor.scroller.scrollTop += anchor.element.getBoundingClientRect().top - anchor.y
    }
  }, [isScrollLayoutExpanded])

  useLayoutEffect(() => {
    if (!chromeHeader) return
    const measure = () => setChromeHeight(Math.ceil(chromeHeader.getBoundingClientRect().height))
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(chromeHeader)
    return () => observer.disconnect()
  }, [chromeHeader])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const compact = window.matchMedia('(max-width: 1024px)')
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (chromeTouchActive.current || isScrollLayoutExpanded === isScrollChromeHidden) return
        const scroller = lastChromeScroller.current
        if (
          scroller?.isConnected &&
          scroller.scrollTop > 0 &&
          (isPaginatedPage || window.matchMedia('(min-width: 761px)').matches)
        ) {
          const bounds = scroller.getBoundingClientRect()
          const target = document.elementFromPoint(
            bounds.left + bounds.width / 2,
            bounds.top + Math.min(160, bounds.height / 2),
          )
          const element = target && target !== scroller && scroller.contains(target) ? target : null
          scrollAnchor.current = {
            scroller,
            atEnd: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1,
            element,
            y: element?.getBoundingClientRect().top ?? null,
          }
        }
        setChromeLayout({ page, expanded: isScrollChromeHidden })
      }, 180)
    }
    const onScroll = (event: Event) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.matches(
          '.remote-content, .remote-page__body, .remote-table-scroll, .remote-account-table-scroll',
        ) &&
        event.target.closest('.remote-shell') &&
        compact.matches
      ) {
        lastChromeScroller.current = event.target
        schedule()
      }
    }
    const onTouchStart = (event: TouchEvent) => {
      if (
        compact.matches &&
        event.target instanceof Element &&
        event.target.closest('.remote-shell')
      ) {
        chromeTouchActive.current = true
        clearTimeout(timer)
      }
    }
    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length || !chromeTouchActive.current) return
      chromeTouchActive.current = false
      schedule()
    }
    // Move the overlay immediately, but reclaim layout tracks once the gesture
    // and momentum settle. Never animate a scrollport's height or width.
    schedule()
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true })
    document.addEventListener('touchend', onTouchEnd, { capture: true, passive: true })
    document.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true })
    return () => {
      clearTimeout(timer)
      document.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('touchstart', onTouchStart, true)
      document.removeEventListener('touchend', onTouchEnd, true)
      document.removeEventListener('touchcancel', onTouchEnd, true)
    }
  }, [isPaginatedPage, isScrollChromeHidden, isScrollLayoutExpanded, page])
  const [isLoading, setIsLoading] = useState(!identity.mustChangePassword)
  const [pageError, setPageError] = useState('')
  const [pageReadTimedOut, setPageReadTimedOut] = useState(false)
  const pageReadTimedOutRef = useRef(false)
  const setPageReadTimeout = useCallback((timedOut: boolean) => {
    // The polling timer can run before React commits the deadline UI.
    pageReadTimedOutRef.current = timedOut
    setPageReadTimedOut(timedOut)
  }, [])
  const [refreshFailedByPage, setRefreshFailedByPage] = useState<
    Partial<Record<RemotePage, boolean>>
  >({})
  const [navCollapsed, setNavCollapsed] = useState(storedNavigationCollapsed)
  const [isHorizontalNavigation, setIsHorizontalNavigation] = useState(
    () => window.matchMedia?.('(max-width: 760px)').matches ?? false,
  )
  const [navCanScrollStart, setNavCanScrollStart] = useState(false)
  const [navCanScrollEnd, setNavCanScrollEnd] = useState(false)
  const [overview, setOverview] = useState<RemoteOverview | null>(null)
  const [recentHistory, setRecentHistory] = useState<RemoteHistoryItem[] | null>(null)
  const [profiles, setProfiles] = useState<RemoteProfile[]>([])
  const [profileQuery, setProfileQuery] = useState('')
  const [profileSort, setProfileSort] = useState<'asc' | 'desc'>('asc')
  const [profilePage, setProfilePage] = useState(1)
  const [profileDetails, setProfileDetails] = useState<RemoteProfile | null>(null)
  const [historyDetails, setHistoryDetails] = useState<RemoteHistoryItem | null>(null)
  const [application, setApplication] = useState<RemoteApplication | null>(null)
  const [history, setHistory] = useState<RemoteHistoryPage | null>(null)
  const [historyFilters, setHistoryFilters] = useState<HistoryFilters>(emptyHistoryFilters)
  const [historyColumnWidths, setHistoryColumnWidths] = useState(storedColumnWidths)
  const [accounts, setAccounts] = useState<RemoteAccountPage | null>(null)
  const [accountFilters, setAccountFilters] = useState<AccountFilters>(initialAccountFilters)
  const [createAccountOpen, setCreateAccountOpen] = useState(false)
  const [manageAccount, setManageAccount] = useState<RemoteAccount | null>(null)
  const [deleteAccountConfirm, setDeleteAccountConfirm] = useState(false)
  const [accountMessage, setAccountMessage] = useState('')
  const [accountMessageIsError, setAccountMessageIsError] = useState(false)
  const [passwordMessage, setPasswordMessage] = useState('')
  const [recentRefreshFailed, setRecentRefreshFailed] = useState(false)

  const navIsCollapsed = navCollapsed && !isHorizontalNavigation
  // LAN formatting follows this browser's selected language, not fetched host settings.
  const numberLocale = locale === 'vi' ? 'vi-VN' : 'en-US'
  const currentPageTitle =
    page === 'overview'
      ? copy.overview
      : page === 'profiles'
        ? copy.profiles
        : page === 'history'
          ? copy.history
          : page === 'settings'
            ? copy.settings
            : page === 'about'
              ? copy.about
              : page === 'accounts'
                ? copy.accounts
                : identity?.mustChangePassword
                  ? copy.forcePasswordChange
                  : copy.myAccount

  const { notify } = useNotifications()
  const downloadController = useRef<AbortController | null>(null)
  const [pendingDownload, setPendingDownload] = useState<RemoteHistoryItem | null>(null)

  function cancelDownload() {
    downloadController.current?.abort()
    downloadController.current = null
    setPendingDownload(null)
  }

  async function startDownload(item: RemoteHistoryItem) {
    if (downloadController.current) return
    const controller = new AbortController()
    let session: AbortSignal | undefined
    const cancelOnExit = () => controller.abort()
    try {
      session = api.signal()
      session.addEventListener('abort', cancelOnExit, { once: true })
      downloadController.current = controller
      setPendingDownload(item)
      await downloadHistoryItem(item, controller.signal)
      if (!controller.signal.aborted) notify(copy.downloadStarted)
    } catch (error) {
      if (!controller.signal.aborted && !api.handleError(error))
        notify(copy.downloadFailed, 'error')
    } finally {
      session?.removeEventListener('abort', cancelOnExit)
      if (downloadController.current === controller) {
        downloadController.current = null
        if (!session?.aborted) setPendingDownload(null)
      }
    }
  }

  const downloadStatus = pendingDownload && (
    <div className="flex min-w-0 items-center gap-2">
      <span role="status" className="min-w-0 break-all">
        {copy.downloading}: {pendingDownload.fileName || copy.unknown}
      </span>
      <Button appearance="secondary" onClick={cancelDownload}>
        {copy.cancelDownload}
      </Button>
    </div>
  )

  useEffect(() => {
    const query = window.matchMedia('(max-width: 760px)')
    const updateNavigationMode = () => setIsHorizontalNavigation(query.matches)
    updateNavigationMode()
    query.addEventListener?.('change', updateNavigationMode)
    return () => query.removeEventListener?.('change', updateNavigationMode)
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem('onesync.remote.nav-collapsed', String(navCollapsed))
    } catch {
      /* Keep this browser's current layout. */
    }
  }, [navCollapsed])

  useEffect(() => {
    const updateNavigationScrollHints = () => {
      const navigation = navRef.current
      if (!navigation) return
      const maxScroll = Math.max(0, navigation.scrollWidth - navigation.clientWidth)
      const canScrollStart = navigation.scrollLeft > 1
      const canScrollEnd = navigation.scrollLeft < maxScroll - 1
      setNavCanScrollStart((current) => (current === canScrollStart ? current : canScrollStart))
      setNavCanScrollEnd((current) => (current === canScrollEnd ? current : canScrollEnd))
    }
    const revealSelectedNavigationItem = () => {
      const navigation = navRef.current
      const selectedItem = navigation?.querySelector<HTMLElement>(
        '.remote-nav-item[aria-current="page"]',
      )
      if (!navigation || !selectedItem) {
        updateNavigationScrollHints()
        return
      }
      revealNavigationItem(navigation, selectedItem)
      updateNavigationScrollHints()
    }

    const navigation = navRef.current
    navigation?.addEventListener('scroll', updateNavigationScrollHints, { passive: true })
    const resizeObserver =
      navigation && typeof ResizeObserver === 'function'
        ? new ResizeObserver(updateNavigationScrollHints)
        : null
    if (navigation) resizeObserver?.observe(navigation)
    const scheduleReveal = () => window.requestAnimationFrame(revealSelectedNavigationItem)
    scheduleReveal()
    window.addEventListener('resize', scheduleReveal)
    return () => {
      resizeObserver?.disconnect()
      navigation?.removeEventListener('scroll', updateNavigationScrollHints)
      window.removeEventListener('resize', scheduleReveal)
    }
  }, [identity?.role, locale, navIsCollapsed, page])

  const cancelPageRead = useCallback(() => {
    const previous = pageRequest.current
    pageRequest.current = null
    previous?.abort()
  }, [])

  useLayoutEffect(() => cancelPageRead, [cancelPageRead])

  useEffect(() => {
    currentPage.current = page
  }, [page])

  const historyQuery = useCallback(
    (filters: HistoryFilters) => {
      const params = new URLSearchParams({
        page: String(filters.page),
        limit: String(filters.limit),
      })
      if (filters.fileNameQuery) params.set('fileNameQuery', filters.fileNameQuery)
      if (filters.activityQuery) {
        const activityQuery = filters.activityQuery.normalize('NFC')
        params.set('activityQuery', activityQuery)
        const messageLabels: Record<string, string> = {
          copiedFile: copy.copiedFile,
          syncCleanupWarning: copy.syncCleanupWarning,
          syncAccessPolicyWarning: copy.syncAccessPolicyWarning,
          syncStreamMetadataWarning: copy.syncStreamMetadataWarning,
          savedConflict: copy.savedConflict,
          syncPaused: copy.syncPaused,
          syncCompleted: copy.syncCompleted,
          syncCompletedWithErrors: copy.syncCompletedWithErrors,
          syncCancelled: copy.syncCancelled,
          autoStartFailed: copy.autoStartFailed,
          watchLost: copy.watchLost,
          syncFileFailed: copy.syncFileFailed,
          syncFolderFailed: copy.syncFolderFailed,
          settingsRecovered: copy.settingsRecovered,
        }
        const normalizedQuery = activityQuery
          .trim()
          .toLocaleLowerCase(locale === 'vi' ? 'vi-VN' : 'en-US')
        const matchingKeys = Object.entries(messageLabels)
          .filter(([, label]) =>
            label
              .normalize('NFC')
              .toLocaleLowerCase(locale === 'vi' ? 'vi-VN' : 'en-US')
              .includes(normalizedQuery),
          )
          .map(([key]) => key)
        if (matchingKeys.length > 0) params.set('activityMessageKeys', matchingKeys.join(','))
      }
      if (filters.profileId) params.set('profileId', filters.profileId)
      if (filters.includeUnassigned && filters.profileId) params.set('includeUnassigned', 'true')
      if (filters.level) params.set('level', filters.level)
      if (filters.from) params.set('from', filters.from)
      if (filters.to) params.set('to', filters.to)
      if (filters.minBytes !== '') params.set('minBytes', filters.minBytes)
      if (filters.maxBytes !== '') params.set('maxBytes', filters.maxBytes)
      params.set('sortKey', filters.sortKey)
      params.set('sortDirection', filters.sortDirection)
      return params.toString()
    },
    [copy, locale],
  )

  const loadPage = useCallback(
    async (target: RemotePage, options: LoadOptions = {}) => {
      const silent = options.silent === true
      if (options.background && pageRequest.current) return
      pageRequest.current?.abort()
      const controller = new AbortController()
      pageRequest.current = controller
      const { signal } = controller
      if (!silent) {
        setPageReadTimeout(false)
        setIsLoading(true)
        setPageError('')
      }
      try {
        if (target === 'overview') {
          const [overviewResult, recentResult] = await Promise.all([
            requestJson<RemoteOverview>('/api/v1/overview', { signal }),
            requestJson<RemoteHistoryPage>(
              `/api/v1/history?page=1&limit=${remoteRecentActivityLimit}`,
              { signal },
            ).catch(optionalPageData),
          ])
          if (pageRequest.current !== controller) return
          setOverview(overviewResult)
          if (recentResult) setRecentHistory(recentResult.items.slice(0, remoteRecentActivityLimit))
          setRecentRefreshFailed(!recentResult)
        } else if (target === 'profiles') {
          const result = await requestJson<RemoteProfileList>('/api/v1/profiles', {
            signal,
          })
          if (pageRequest.current === controller) setProfiles(result.profiles)
        } else if (target === 'history') {
          const filters = { ...historyFilters, ...options.history }
          const [historyResult, profileResult] = await Promise.all([
            requestJson<RemoteHistoryPage>(`/api/v1/history?${historyQuery(filters)}`, { signal }),
            requestJson<RemoteProfileList>('/api/v1/profiles', { signal }).catch(optionalPageData),
          ])
          if (pageRequest.current !== controller) return
          setHistory(historyResult)
          if (profileResult) setProfiles(profileResult.profiles)
        } else if (target === 'settings' || target === 'about') {
          const result = await requestJson<RemoteApplication>('/api/v1/application', { signal })
          if (pageRequest.current === controller) {
            setApplication(result)
          }
        } else if (target === 'accounts') {
          const filters = { ...accountFilters, ...options.accounts }
          const params = new URLSearchParams({
            page: String(filters.page),
            limit: String(filters.limit),
          })
          if (filters.query) params.set('query', filters.query)
          if (filters.role) params.set('role', filters.role)
          const revision = registrationRevision.current
          const [result, policy] = await Promise.all([
            requestJson<RemoteAccountPage>(`/api/v1/accounts?${params}`, { signal }),
            requestJson<RemoteBootstrap>('/api/bootstrap', { signal }).catch(optionalPageData),
          ])
          if (pageRequest.current === controller) {
            setAccounts(result)
            if (!registrationWriting.current && revision === registrationRevision.current) {
              setRegistrationKnown(policy !== null && policy !== undefined)
              if (policy) setBootstrap(policy)
            }
          }
        }
        if (pageRequest.current === controller) {
          setRefreshFailedByPage((current) =>
            current[target] ? { ...current, [target]: false } : current,
          )
          setPageReadTimeout(false)
          setPageError('')
        }
      } catch (error) {
        controller.abort()
        if (pageRequest.current === controller && !handleProtectedError(error)) {
          const code = (error as Partial<ApiError>).code ?? 'request_failed'
          if (options.background) {
            setRefreshFailedByPage((current) =>
              current[target] ? current : { ...current, [target]: true },
            )
          } else {
            setPageReadTimeout(error instanceof DOMException && error.name === 'TimeoutError')
            setPageError(errorMessage(code, copy))
          }
        }
      } finally {
        if (pageRequest.current === controller) {
          pageRequest.current = null
          setIsLoading(false)
        }
      }
    },
    [
      accountFilters,
      copy,
      handleProtectedError,
      historyFilters,
      historyQuery,
      setPageReadTimeout,
      setBootstrap,
    ],
  )

  useEffect(() => {
    loadPageRef.current = (target, options) => loadPage(target, options)
  }, [loadPage])

  useEffect(() => {
    if (!identity.mustChangePassword) void loadPageRef.current('overview')
  }, [identity.mustChangePassword])

  useEffect(() => {
    if (page === 'account' || identity.mustChangePassword) return
    const timer = window.setInterval(() => {
      if (
        document.visibilityState !== 'visible' ||
        pageReadTimedOutRef.current ||
        pageRequest.current
      )
        return
      void loadPageRef.current(page, { silent: true, background: true })
    }, 5000)
    return () => window.clearInterval(timer)
  }, [identity, page])

  const changePage = (nextPage: RemotePage) => {
    if (identity.mustChangePassword && nextPage !== 'account') return
    if (nextPage === 'accounts' && identity?.role !== 'administrator') return
    if (nextPage === 'accounts') setRegistrationKnown(false)
    currentPage.current = nextPage
    setPage(nextPage)
    setPageError('')
    void loadPage(nextPage)
  }

  const onPageChange = (nextPage: number) => {
    if (page === 'history') {
      const nextFilters = { ...historyFilters, page: nextPage }
      setHistoryFilters(nextFilters)
      void loadPage('history', { history: nextFilters, silent: true })
    } else if (page === 'accounts') {
      const nextFilters = { ...accountFilters, page: nextPage }
      setAccountFilters(nextFilters)
      void loadPage('accounts', { accounts: nextFilters })
    } else {
      setProfilePage(nextPage)
    }
  }

  const visibleProfiles = useMemo(() => {
    const query = profileQuery.trim().toLocaleLowerCase(locale === 'vi' ? 'vi-VN' : 'en-US')
    const matching = profiles.filter(
      (profile) => !query || profile.name.toLocaleLowerCase(locale).includes(query),
    )
    matching.sort((left, right) => {
      const order = left.name.localeCompare(right.name, locale, {
        sensitivity: 'base',
        numeric: true,
      })
      return profileSort === 'asc' ? order : -order
    })
    const count = Math.max(1, Math.ceil(matching.length / 25))
    const activePage = Math.min(profilePage, count)
    return {
      matching,
      count,
      activePage,
      items: matching.slice((activePage - 1) * 25, activePage * 25),
    }
  }, [locale, profilePage, profileQuery, profileSort, profiles])

  const historyColumnStyles = useMemo(() => {
    const widths = Object.entries(historyColumnWidths)
      .map(([key, width]) => `--history-width-${key}: ${Math.round(width)}px;`)
      .join(' ')
    const hasCompleteWidths = remoteHistoryColumnKeys.every((key) =>
      Number.isFinite(historyColumnWidths[key]),
    )
    const tableWidth = hasCompleteWidths
      ? remoteHistoryColumnKeys.reduce(
          (total, key) => total + Math.round(historyColumnWidths[key]),
          0,
        )
      : null
    const tableStyles =
      tableWidth === null
        ? ''
        : `--history-table-width: ${tableWidth}px; --history-table-layout: fixed;`
    return `.remote-provider { ${widths} ${tableStyles} }`
  }, [historyColumnWidths])

  const pageNavigation = [
    {
      id: 'overview' as const,
      label: copy.overview,
      icon: <HomeRegular />,
      selectedIcon: <HomeFilled />,
    },
    {
      id: 'profiles' as const,
      label: copy.profiles,
      icon: <FolderRegular />,
      selectedIcon: <FolderFilled />,
    },
    {
      id: 'history' as const,
      label: copy.history,
      icon: <HistoryRegular />,
      selectedIcon: <HistoryFilled />,
    },
    {
      id: 'settings' as const,
      label: copy.settings,
      icon: <SettingsRegular />,
      selectedIcon: <SettingsFilled />,
    },
    {
      id: 'about' as const,
      label: copy.about,
      icon: <InfoRegular />,
      selectedIcon: <InfoFilled />,
    },
    ...(identity?.role === 'administrator'
      ? [
          {
            id: 'accounts' as const,
            label: copy.accounts,
            icon: <PeopleRegular />,
            selectedIcon: <PeopleFilled />,
          },
        ]
      : []),
    {
      id: 'account' as const,
      label: copy.myAccount,
      icon: <Avatar name={identity?.username ?? copy.guest} size={20} />,
      selectedIcon: <Avatar name={identity?.username ?? copy.guest} size={20} />,
    },
  ]

  const navigation = identity.mustChangePassword
    ? pageNavigation.filter(({ id }) => id === 'account')
    : pageNavigation

  const pageCount =
    page === 'history'
      ? Math.max(1, history?.totalPages ?? 1)
      : page === 'accounts'
        ? Math.max(1, accounts?.totalPages ?? 1)
        : page === 'profiles'
          ? visibleProfiles.count
          : 1

  return (
    <>
      <style nonce={cspNonce}>
        {historyColumnStyles +
          (chromeHeight > 0
            ? `.remote-shell--overlay-chrome { --remote-measured-header-height: ${chromeHeight}px; }`
            : '')}
      </style>
      <SidebarProvider
        open={!navIsCollapsed}
        keyboardShortcut={false}
        className={`remote-shell remote-shell--overlay-chrome${navIsCollapsed ? ' remote-shell--nav-collapsed' : ''}`}
        data-theme={isDark ? 'dark' : 'light'}
        data-scroll-hidden={isScrollChromeHidden}
        data-scroll-expanded={isScrollLayoutExpanded}
      >
        <a className="remote-skip-link" href="#remote-content">
          {copy.skipToContent}
        </a>
        <Sidebar
          collapsible="none"
          className="onesync-nav-surface remote-sidebar w-full"
          inert={isScrollChromeHidden}
          role="complementary"
          aria-label={copy.workspace}
          data-state={navIsCollapsed ? 'collapsed' : 'expanded'}
        >
          <SidebarHeader className="remote-sidebar__brand">
            <BrandMark compact={navIsCollapsed} />
            <Button
              appearance="subtle"
              icon={navIsCollapsed ? <PanelLeftExpandRegular /> : <PanelLeftContractRegular />}
              aria-label={navIsCollapsed ? copy.expandNavigation : copy.collapseNavigation}
              aria-expanded={!navIsCollapsed}
              onClick={() => setNavCollapsed((current) => !current)}
            />
          </SidebarHeader>
          <div
            className="remote-primary-nav-viewport"
            data-scroll-before={navCanScrollStart}
            data-scroll-after={navCanScrollEnd}
          >
            <nav ref={navRef} className="remote-primary-nav" aria-label={copy.workspace}>
              <SidebarMenu className="remote-nav-menu" role="list">
                {navigation.map((item) => {
                  const active = item.id === page
                  return (
                    <SidebarMenuItem key={item.id} className="remote-nav-menu__item">
                      <SidebarMenuButton
                        type="button"
                        className="onesync-nav-item remote-nav-item"
                        data-route={item.id}
                        isActive={active}
                        aria-current={active ? 'page' : undefined}
                        aria-label={navIsCollapsed ? item.label : undefined}
                        onFocus={({ currentTarget: button }) => {
                          window.requestAnimationFrame(() => {
                            const navigation = navRef.current
                            if (
                              navigation &&
                              document.activeElement === button &&
                              button.matches(':focus-visible')
                            ) {
                              revealNavigationItem(navigation, button)
                            }
                          })
                        }}
                        onClick={() => changePage(item.id)}
                      >
                        <span className="onesync-nav-icon" aria-hidden="true">
                          {active ? item.selectedIcon : item.icon}
                        </span>
                        <span className="remote-nav-item__label">
                          {navIsCollapsed ? '' : item.label}
                        </span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </nav>
            <span className="remote-nav-cue remote-nav-cue--start" aria-hidden="true">
              <ChevronLeft />
            </span>
            <span className="remote-nav-cue remote-nav-cue--end" aria-hidden="true">
              <ChevronRight />
            </span>
          </div>
          <SidebarFooter className="remote-sidebar__footer">
            <span className="remote-status-dot" aria-hidden="true" />
            {!navCollapsed && <span>{copy.online}</span>}
          </SidebarFooter>
        </Sidebar>
        <main className="remote-main">
          <header ref={setChromeHeader} className="remote-header" inert={isScrollChromeHidden}>
            <div className="remote-header__title">
              <h1 tabIndex={-1}>{currentPageTitle}</h1>
            </div>
            <div className="remote-header__actions">
              <div className="remote-user">
                <Avatar name={identity.username ?? copy.guest} size={32} />
                {identity.role !== 'guest' && <span>{identity.username}</span>}
              </div>
              <Badge
                appearance="tint"
                color={identity.role === 'administrator' ? 'brand' : 'informative'}
              >
                {roleLabel(identity.role, copy)}
              </Badge>
              <div className="remote-account-actions">
                <Button appearance="subtle" onClick={switchSession}>
                  {identity.role === 'guest' ? copy.pairAnother : copy.switchAccount}
                </Button>
                <Button appearance="subtle" onClick={() => void signOut()}>
                  {copy.signOut}
                </Button>
              </div>
              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  <Button
                    appearance="subtle"
                    className="remote-account-menu-trigger"
                    aria-label={copy.accountActions}
                  >
                    <Avatar name={identity.username ?? copy.guest} size={32} />
                    <ChevronDownRegular aria-hidden="true" />
                  </Button>
                </MenuTrigger>
                <MenuPopover className="remote-account-menu-popover">
                  <div className="remote-account-menu-identity flex min-w-0 items-center gap-2.5 p-3 [border-bottom:1px_solid_var(--border)]">
                    <Avatar name={identity.username ?? copy.guest} size={32} />
                    <div>
                      <Text weight="semibold">{identity.username ?? copy.guest}</Text>
                      <Badge
                        appearance="tint"
                        color={identity.role === 'administrator' ? 'brand' : 'informative'}
                      >
                        {roleLabel(identity.role, copy)}
                      </Badge>
                    </div>
                  </div>
                  <MenuList>
                    <MenuItem onClick={switchSession}>
                      {identity.role === 'guest' ? copy.pairAnother : copy.switchAccount}
                    </MenuItem>
                    <MenuItem onClick={() => void signOut()}>{copy.signOut}</MenuItem>
                  </MenuList>
                </MenuPopover>
              </Menu>
            </div>
          </header>
          <section
            id="remote-content"
            className={`remote-content${isPaginatedPage ? ' remote-content--paginated' : ''}`}
          >
            {!historyDetails && downloadStatus}
            {pageError && (
              <MessageBar intent="error" className="remote-page-error">
                <MessageBarBody>
                  {pageError}{' '}
                  {pageReadTimedOut && (
                    <Button appearance="secondary" onClick={() => void loadPage(page)}>
                      {copy.retry}
                    </Button>
                  )}
                </MessageBarBody>
              </MessageBar>
            )}
            {refreshFailedByPage[page] && !pageError && !isLoading && (
              <MessageBar intent="warning" className="remote-page-error">
                <MessageBarBody>{copy.pageRefreshFailed}</MessageBarBody>
              </MessageBar>
            )}
            {isLoading && page !== 'accounts' ? (
              <div className="remote-loading">
                <Spinner label={copy.loading} />
              </div>
            ) : null}
            {!isLoading && !pageError && page === 'overview' && (
              <OverviewView
                copy={copy}
                data={overview}
                locale={numberLocale}
                onViewHistory={() => changePage('history')}
                recent={recentHistory}
                refreshFailed={recentRefreshFailed}
              />
            )}
            {!isLoading && !pageError && page === 'profiles' && (
              <ProfilesView
                copy={copy}
                data={visibleProfiles.items}
                emptyFiltered={Boolean(profileQuery.trim())}
                locale={numberLocale}
                page={visibleProfiles.activePage}
                pageCount={visibleProfiles.count}
                query={profileQuery}
                sort={profileSort}
                total={visibleProfiles.matching.length}
                onDetails={setProfileDetails}
                onPageChange={setProfilePage}
                onQueryChange={(value) => {
                  setProfileQuery(value)
                  setProfilePage(1)
                }}
                onSortChange={(value) => {
                  setProfileSort(value)
                  setProfilePage(1)
                }}
              />
            )}
            {!isLoading && !pageError && page === 'history' && (
              <HistoryView
                copy={copy}
                data={history}
                filters={historyFilters}
                locale={numberLocale}
                profiles={profiles}
                onColumnResize={(nextWidths) => {
                  setHistoryColumnWidths(nextWidths)
                  try {
                    window.localStorage.setItem(historyWidthStorageKey, JSON.stringify(nextWidths))
                  } catch {
                    /* Keep sizing active in this view. */
                  }
                }}
                downloadPending={pendingDownload !== null}
                onDownload={(item) => void startDownload(item)}
                onDetails={setHistoryDetails}
                onFilterChange={async (nextFilters) => {
                  setHistoryFilters(nextFilters)
                  await loadPage('history', { history: nextFilters, silent: true })
                }}
                onPageChange={(nextPage) => onPageChange(nextPage)}
                onPageSizeChange={async (limit) => {
                  const nextFilters = { ...historyFilters, limit, page: 1 }
                  setHistoryFilters(nextFilters)
                  await loadPage('history', { history: nextFilters, silent: true })
                }}
                onSortChange={async (sortKey, sortDirection) => {
                  const nextFilters: HistoryFilters = {
                    ...historyFilters,
                    sortKey,
                    sortDirection,
                    page: 1,
                  }
                  setHistoryFilters(nextFilters)
                  await loadPage('history', { history: nextFilters, silent: true })
                }}
                page={historyFilters.page}
                pageCount={pageCount}
                widths={historyColumnWidths}
              />
            )}
            {!isLoading && !pageError && page === 'settings' && (
              <SettingsView
                application={application}
                copy={copy}
                locale={locale}
                onLanguageChange={setLocale}
                onThemeChange={changeTheme}
                theme={theme}
              />
            )}
            {!isLoading && !pageError && page === 'about' && (
              <AboutView application={application} copy={copy} locale={numberLocale} />
            )}
            {page === 'accounts' && identity.role === 'administrator' && (
              <AccountsView
                api={api}
                isLoading={isLoading}
                loadFailed={Boolean(pageError)}
                accounts={accounts}
                registrationEnabled={registrationKnown ? bootstrap.selfRegistrationEnabled : null}
                savingRegistration={savingRegistration}
                copy={copy}
                filters={accountFilters}
                identity={identity}
                locale={numberLocale}
                manageAccount={manageAccount}
                createAccountOpen={createAccountOpen}
                deleteAccountConfirm={deleteAccountConfirm}
                message={accountMessage}
                messageIsError={accountMessageIsError}
                onCloseCreate={() => setCreateAccountOpen(false)}
                onCloseManage={() => setManageAccount(null)}
                onCreateOpen={() => {
                  setAccountMessage('')
                  setAccountMessageIsError(false)
                  setCreateAccountOpen(true)
                }}
                onDeleteConfirm={setDeleteAccountConfirm}
                onFilterChange={async (nextFilters) => {
                  setAccountFilters(nextFilters)
                  await loadPage('accounts', { accounts: nextFilters })
                }}
                onManage={(account) => {
                  setAccountMessage('')
                  setAccountMessageIsError(false)
                  setManageAccount(account)
                }}
                onMessage={(message, isError = false) => {
                  setAccountMessage(message)
                  setAccountMessageIsError(isError)
                }}
                onPageChange={onPageChange}
                onReload={async () => {
                  if (currentPage.current === 'accounts') await loadPageRef.current('accounts')
                }}
                onRegistrationChange={async (enabled) => {
                  if (registrationWriting.current) return
                  registrationWriting.current = true
                  registrationRevision.current++
                  setSavingRegistration(true)
                  let reconcile = false
                  try {
                    const result = await api.request<RemoteBootstrap>(
                      '/api/v1/accounts/settings/registration',
                      {
                        method: 'PUT',
                        body: JSON.stringify({ enabled }),
                      },
                    )
                    setBootstrap(result)
                    setRegistrationKnown(true)
                    setAccountMessage('')
                    setAccountMessageIsError(false)
                    notify(
                      result.selfRegistrationEnabled
                        ? copy.registrationOpened
                        : copy.registrationClosed,
                    )
                  } catch (error) {
                    if (!handleProtectedError(error)) {
                      const message = errorMessage(
                        (error as Partial<ApiError>).code ?? 'request_failed',
                        copy,
                      )
                      setAccountMessage(message)
                      setAccountMessageIsError(true)
                      notify(message, 'error')
                      setRegistrationKnown(false)
                      reconcile = true
                    }
                  } finally {
                    registrationRevision.current++
                    registrationWriting.current = false
                    setSavingRegistration(false)
                  }
                  if (reconcile && currentPage.current === 'accounts') {
                    await loadPageRef.current('accounts', { silent: true })
                  }
                }}
                onToast={notify}
                pageCount={pageCount}
                page={accountFilters.page}
              />
            )}
            {!isLoading && !pageError && page === 'account' && (
              <AccountView
                copy={copy}
                identity={identity}
                message={passwordMessage}
                onMessage={setPasswordMessage}
                api={api}
                onPasswordChanged={async () => {
                  const session = await api.request<RemoteSession>('/api/v1/session')
                  setIdentity(session.identity)
                  if (identity.mustChangePassword && !session.identity.mustChangePassword)
                    notify(copy.accountPasswordChanged)
                }}
              />
            )}
          </section>
        </main>
      </SidebarProvider>
      <RemoteDialog
        open={profileDetails !== null}
        onOpenChange={(open) => {
          if (!open) setProfileDetails(null)
        }}
        title={profileDetails?.name ?? copy.profileDetails}
        className="profile-details-dialog"
        closeLabel={copy.close}
      >
        {profileDetails && (
          <ProfileDetails profile={profileDetails} copy={copy} locale={numberLocale} />
        )}
      </RemoteDialog>
      <RemoteDialog
        open={historyDetails !== null}
        onOpenChange={(open) => {
          if (!open) setHistoryDetails(null)
        }}
        title={copy.historyDetails}
        className="remote-history-details-dialog"
        closeLabel={copy.close}
        actions={
          historyDetails && (
            <>
              {historyDetails.downloadable && (
                <Button
                  appearance="primary"
                  className="onesync-touch-target"
                  icon={<ArrowDownloadRegular />}
                  disabled={pendingDownload !== null}
                  onClick={() => void startDownload(historyDetails)}
                >
                  {copy.download}
                </Button>
              )}
              <Button
                appearance={historyDetails.downloadable ? 'secondary' : 'primary'}
                className="onesync-touch-target"
                onClick={() => setHistoryDetails(null)}
              >
                {copy.close}
              </Button>
            </>
          )
        }
      >
        {historyDetails && (
          <>
            {downloadStatus}
            <RemoteHistoryDetails item={historyDetails} copy={copy} locale={numberLocale} />
          </>
        )}
      </RemoteDialog>
    </>
  )
}

function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <a
      className={`remote-brand${compact ? ' remote-brand--compact' : ''}`}
      href="#overview"
      aria-label="OneSync"
      onClick={(event) => event.preventDefault()}
    >
      <img src="/onesync.svg" alt="" />
      {!compact && <span>OneSync</span>}
    </a>
  )
}

function AuthenticationView({
  bootstrap,
  copy,
  cspNonce,
  error,
  identity,
  isSubmitting,
  logoutStatus,
  onCheckSignOut,
  mode,
  onModeChange,
  onConfirmationEdit,
  onReturn,
  onSubmit,
  onUsernameChange,
  username,
}: {
  bootstrap: RemoteBootstrap
  copy: RemoteCopy
  cspNonce: string
  error: string
  identity: RemoteIdentity | null
  isSubmitting: boolean
  logoutStatus: LogoutStatus
  onCheckSignOut: () => void
  mode: AuthMode
  onModeChange: (mode: AuthMode) => void
  onConfirmationEdit: () => void
  onReturn: () => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onUsernameChange: (value: string) => void
  username: string
}) {
  const pairingId = useId()
  const logoutMessage = {
    none: '',
    pending: copy.logoutPending,
    confirmed: copy.logoutConfirmed,
    unconfirmed: copy.logoutUnconfirmed,
    'no-session': copy.logoutNoSession,
  }[logoutStatus]
  const confirmationError =
    mode === 'register' && error === 'password_confirmation_mismatch'
      ? copy.passwordConfirmationMismatch
      : undefined
  const title =
    mode === 'register' ? copy.register : mode === 'guest' ? copy.guestAccess : copy.accountSignIn
  const hint =
    mode === 'register'
      ? copy.registerHelp
      : mode === 'guest'
        ? copy.guestLoginHelp
        : copy.accountLoginHelp

  return (
    <main className="remote-auth-shell">
      <BrandMark />
      <Tabs asChild value={mode} onValueChange={(value) => onModeChange(value as AuthMode)}>
        <section className="remote-auth-surface" aria-labelledby="remote-auth-title">
          <TabsList aria-label={copy.account}>
            <TabsTrigger value="account">{copy.accountSignInShort}</TabsTrigger>
            <TabsTrigger value="guest">{copy.guestAccessShort}</TabsTrigger>
            {mode === 'register' && <TabsTrigger value="register">{copy.registerTab}</TabsTrigger>}
          </TabsList>
          <div className="remote-auth-heading flex min-w-0 items-center gap-2">
            <h1 id="remote-auth-title">{title}</h1>
            <HelpPopover label={copy.help} description={hint} />
          </div>
          <div className="remote-auth-security">
            <p>{copy.certificateFingerprintWarning}</p>
            <a href="/onesync-root-ca.crt">{copy.downloadRootCertificate}</a>
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button
                  appearance="subtle"
                  size="small"
                  className="remote-certificate-trigger"
                  icon={<ChevronRight />}
                >
                  {copy.certificateHelp}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <p>{copy.certificateTrustHint}</p>
              </CollapsibleContent>
            </Collapsible>
          </div>
          {logoutMessage && (
            <MessageBar
              intent={logoutStatus === 'unconfirmed' ? 'warning' : 'info'}
              layout="multiline"
            >
              <MessageBarBody>
                {logoutMessage}
                {(logoutStatus === 'unconfirmed' || logoutStatus === 'no-session') && (
                  <p className="mt-2">{copy.logoutRevokeHelp}</p>
                )}
                {logoutStatus === 'unconfirmed' && (
                  <div className="mt-2">
                    <Button appearance="secondary" disabled={isSubmitting} onClick={onCheckSignOut}>
                      {copy.checkSignOut}
                    </Button>
                  </div>
                )}
              </MessageBarBody>
            </MessageBar>
          )}
          {error && !confirmationError && (
            <MessageBar intent="error" layout="multiline">
              <MessageBarBody>{errorMessage(error, copy)}</MessageBarBody>
            </MessageBar>
          )}
          {(mode === 'register' ? ['account', 'guest', 'register'] : ['account', 'guest']).map(
            (pane) => (
              <TabsContent key={pane} value={pane}>
                {mode === pane && (
                  <form
                    className="remote-auth-form"
                    onSubmit={onSubmit}
                    onInput={(event) => {
                      if (
                        confirmationError &&
                        event.target instanceof HTMLInputElement &&
                        ['password', 'confirmPassword'].includes(event.target.name)
                      )
                        onConfirmationEdit()
                    }}
                  >
                    <FieldGroup className="contents">
                      {mode === 'guest' ? (
                        <ShadcnField>
                          <FieldLabel htmlFor={pairingId}>
                            {copy.pairingCode}
                            <span aria-hidden="true">*</span>
                          </FieldLabel>
                          <PairingCodeInput
                            id={pairingId}
                            cspNonce={cspNonce}
                            label={copy.pairingCode}
                            autoFocus
                          />
                        </ShadcnField>
                      ) : (
                        <Field label={copy.username} required>
                          <Input
                            key="account-username"
                            name="username"
                            autoComplete="username"
                            placeholder={copy.usernamePlaceholder}
                            maxLength={mode === 'register' ? undefined : 32}
                            value={username}
                            onChange={(_, data) => onUsernameChange(data.value)}
                            required
                            autoFocus
                          />
                        </Field>
                      )}
                      {mode !== 'guest' && (
                        <RemoteAuthPasswordField
                          name="password"
                          label={mode === 'register' ? copy.createPassword : copy.password}
                          placeholder={
                            mode === 'register'
                              ? copy.newPasswordPlaceholder
                              : copy.passwordPlaceholder
                          }
                          autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                          maxLength={mode === 'register' ? undefined : 1024}
                          copy={copy}
                        />
                      )}
                      {mode === 'register' && (
                        <RemoteAuthPasswordField
                          name="confirmPassword"
                          label={copy.confirmPassword}
                          placeholder={copy.confirmPasswordPlaceholder}
                          autoComplete="new-password"
                          validationMessage={confirmationError}
                          copy={copy}
                        />
                      )}
                    </FieldGroup>
                    <Button type="submit" appearance="primary" disabled={isSubmitting}>
                      {isSubmitting ? <Spinner size="tiny" /> : null}
                      {mode === 'register'
                        ? copy.createAccount
                        : mode === 'guest'
                          ? copy.pair
                          : copy.signIn}
                    </Button>
                  </form>
                )}
              </TabsContent>
            ),
          )}
          <div className="remote-auth-footer">
            {mode === 'register' ? (
              <Button appearance="subtle" onClick={() => onModeChange('account')}>
                {copy.signIn}
              </Button>
            ) : mode === 'account' && bootstrap.selfRegistrationEnabled ? (
              <Button appearance="subtle" onClick={() => onModeChange('register')}>
                {copy.register}
              </Button>
            ) : mode === 'account' ? (
              <Text size={200}>
                {bootstrap.administratorExists ? copy.registerClosed : copy.adminSetupRequired}
              </Text>
            ) : (
              <Text size={200}>{copy.guestAccess}</Text>
            )}
            {identity && (
              <Button appearance="subtle" onClick={onReturn} disabled={isSubmitting}>
                {copy.returnSession}
              </Button>
            )}
          </div>
        </section>
      </Tabs>
    </main>
  )
}

function StatusBadge({ status, copy }: { status: string | null; copy: RemoteCopy }) {
  const label = status === 'running' ? copy.active : status === 'error' ? copy.issue : copy.idle
  const color = status === 'running' ? 'success' : status === 'error' ? 'danger' : 'informative'
  return (
    <Badge appearance="tint" color={color}>
      {label}
    </Badge>
  )
}

function MetricItem({ label, value, locale }: { label: string; value: number; locale: string }) {
  return (
    <div className="remote-metric-item">
      <dt className="remote-metric-card__label">{label}</dt>
      <dd className="remote-metric-card__value">{formatNumber(value, locale)}</dd>
    </div>
  )
}

function OverviewView({
  copy,
  data,
  locale,
  onViewHistory,
  recent,
  refreshFailed,
}: {
  copy: RemoteCopy
  data: RemoteOverview | null
  locale: string
  onViewHistory: () => void
  recent: RemoteHistoryItem[] | null
  refreshFailed: boolean
}) {
  if (!data) return <EmptyState title={copy.genericError} description={copy.retry} />
  const phaseLabel = (phase: string) =>
    ({
      started: copy.phaseStarted,
      scanning: copy.phaseScanning,
      copying: copy.phaseCopying,
      watching: copy.phaseWatching,
      stopping: copy.phaseStopping,
      completed: copy.phaseCompleted,
      cancelled: copy.phaseCancelled,
      failed: copy.phaseFailed,
    })[phase] ?? copy.unknown

  return (
    <div className="remote-page remote-overview-page">
      <section className="remote-overview-sync-banner" role="group" aria-label={copy.syncStatus}>
        <img src={overviewSyncBanner} alt="" className="remote-overview-sync-banner__image" />
        <div className="remote-overview-sync-banner__content">
          <div className="remote-overview-sync-banner__copy grid min-w-0 gap-1.5">
            <Text weight="semibold">{copy.syncStatus}</Text>
            <Text className="remote-secondary-copy">
              {data.runningProfiles === 1
                ? copy.profileWatchingOne
                : data.runningProfiles > 1
                  ? copyWith(copy, 'profileWatchingMany', {
                      count: formatNumber(data.runningProfiles, locale),
                    })
                  : copy.noProfilesRunningSummary}
            </Text>
          </div>
          <div className="remote-overview-sync-banner__status flex min-w-0 items-center justify-end flex-wrap gap-1.5">
            <Badge appearance="tint" color={data.runningProfiles > 0 ? 'success' : 'informative'}>
              {data.runningProfiles > 0 ? copy.active : copy.idle}
            </Badge>
            <Badge appearance="outline" color="informative">
              {copy.readOnly}
            </Badge>
          </div>
        </div>
      </section>
      <dl className="remote-metric-grid" aria-label={copy.overview}>
        <MetricItem label={copy.running} value={data.runningProfiles} locale={locale} />
        <MetricItem label={copy.totalProfiles} value={data.totalProfiles} locale={locale} />
        <MetricItem label={copy.today} value={data.filesCopiedToday} locale={locale} />
        <MetricItem label={copy.copies} value={data.totalFileCopies} locale={locale} />
      </dl>

      <section className="remote-content-section">
        <SectionHeading>{copy.profiles}</SectionHeading>
        {data.profiles.length === 0 ? (
          <EmptyState title={copy.noProfiles} icon={<FolderRegular />} />
        ) : (
          <div className="remote-profile-list">
            {data.profiles.map((profile) => (
              <Card key={profile.id} size="sm" className="remote-profile-card">
                <CardHeader className="min-w-0">
                  <CardTitle className="remote-profile-card__name">{profile.name}</CardTitle>
                  <CardDescription>
                    {profile.mode === 'two-way' ? copy.twoWay : copy.oneWay}
                  </CardDescription>
                  <CardAction className="self-center">
                    <StatusBadge status={profile.status} copy={copy} />
                  </CardAction>
                </CardHeader>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section className="remote-content-section">
        <SectionHeading>{copy.progress}</SectionHeading>
        {data.progress.length === 0 ? (
          <EmptyState title={copy.noProgress} icon={<HistoryRegular />} />
        ) : (
          <div className="remote-progress-list">
            {data.progress.map((item) => {
              const percent =
                item.total > 0 ? Math.min(100, Math.round((item.processed * 100) / item.total)) : 0
              const metrics: Array<[string, string]> = [
                [copy.scanned, item.scanned.toLocaleString(locale)],
                [copy.copiedCount, item.copied.toLocaleString(locale)],
                [copy.unchanged, item.unchanged.toLocaleString(locale)],
                [copy.skipped, item.skipped.toLocaleString(locale)],
                [copy.errors, item.errors.toLocaleString(locale)],
                [copy.bytesCopied, formatBytes(item.bytesCopied, locale)],
              ]
              return (
                <Card key={`${item.profileName}:${item.scanId}`} className="remote-progress-card">
                  <CardHeader className="remote-progress-card__heading flex min-w-0 items-center justify-between gap-3 p-0">
                    <div>
                      <CardTitle className="text-sm font-semibold">{item.profileName}</CardTitle>
                      <CardDescription className="remote-secondary-copy remote-progress-scan-label">
                        {copyWith(copy, 'currentScan', { number: item.scanId })}
                      </CardDescription>
                    </div>
                    <Badge
                      appearance="tint"
                      color={item.errors > 0 || item.phase === 'failed' ? 'danger' : 'informative'}
                    >
                      {phaseLabel(item.phase)}
                    </Badge>
                  </CardHeader>
                  <CardContent className="contents">
                    <ProgressBar value={percent / 100} aria-label={item.profileName} />
                    <dl className="remote-progress-metrics progress-metrics">
                      {metrics.map(([label, value]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                    {item.watchersDegraded > 0 && (
                      <MessageBar intent="warning">
                        <MessageBarBody>
                          {item.watchersDegraded} {copy.watcherIssues}
                        </MessageBarBody>
                      </MessageBar>
                    )}
                  </CardContent>
                </Card>
              )
            })}
          </div>
        )}
      </section>

      <section className="remote-content-section">
        <SectionHeading
          actions={
            <Button appearance="subtle" icon={<HistoryRegular />} onClick={onViewHistory}>
              {copy.viewHistory}
            </Button>
          }
        >
          {copy.recentActivity}
        </SectionHeading>
        {refreshFailed && (
          <MessageBar intent="warning">
            <MessageBarBody>{copy.recentActivityError}</MessageBarBody>
          </MessageBar>
        )}
        {!recent ? null : recent.length === 0 ? (
          <EmptyState
            title={copy.noRecentActivity}
            description={copy.newEvents}
            icon={<HistoryRegular />}
          />
        ) : (
          <ul className="remote-recent-list">
            {recent.map((item) => (
              <li key={item.eventId}>
                <div className="remote-recent-item__main grid min-w-0 gap-1">
                  <Text weight="semibold">{item.profileName || '—'}</Text>
                  <Text>{activityText(item, copy)}</Text>
                  {item.fileName && (
                    <Tooltip
                      withArrow
                      content={item.fileName}
                      relationship="description"
                      positioning="above"
                    >
                      <Text className="remote-recent-item__file" tabIndex={0}>
                        {item.fileName}
                      </Text>
                    </Tooltip>
                  )}
                </div>
                <time>{formatTime(item.time, locale, copy.unknown)}</time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function ProfilesView({
  copy,
  data,
  emptyFiltered,
  locale,
  page,
  pageCount,
  query,
  sort,
  total,
  onDetails,
  onPageChange,
  onQueryChange,
  onSortChange,
}: {
  copy: RemoteCopy
  data: RemoteProfile[]
  emptyFiltered: boolean
  locale: string
  page: number
  pageCount: number
  query: string
  sort: 'asc' | 'desc'
  total: number
  onDetails: (profile: RemoteProfile) => void
  onPageChange: (page: number) => void
  onQueryChange: (query: string) => void
  onSortChange: (sort: 'asc' | 'desc') => void
}) {
  const first = total ? (page - 1) * 25 + 1 : 0
  const last = total ? Math.min(total, page * 25) : 0
  return (
    <div className="remote-page remote-profiles-page remote-page--paginated">
      <div className="remote-page__body">
        <div className="remote-page-toolbar">
          <Field label={copy.searchProfiles} className="remote-search-field">
            <Input
              type="search"
              value={query}
              placeholder={copy.searchProfiles}
              contentBefore={<SearchRegular />}
              onChange={(_, data) => onQueryChange(data.value)}
            />
          </Field>
          <Field label={copy.profileSort} className="remote-profile-sort-field">
            <Dropdown
              value={sort === 'asc' ? copy.profileNameAscending : copy.profileNameDescending}
              selectedOptions={[sort]}
              onOptionSelect={(_, data) => onSortChange(data.optionValue as 'asc' | 'desc')}
            >
              <Option value="asc">{copy.profileNameAscending}</Option>
              <Option value="desc">{copy.profileNameDescending}</Option>
            </Dropdown>
          </Field>
        </div>
        {data.length === 0 ? (
          <EmptyState
            title={emptyFiltered ? copy.noProfileMatches : copy.noProfiles}
            icon={<FolderRegular />}
          />
        ) : (
          <div className="remote-profile-list remote-profile-list--detailed">
            {data.map((profile) => (
              <Card key={profile.id} size="sm" className="remote-profile-card">
                <CardHeader className="min-w-0">
                  <CardTitle className="remote-profile-card__name">{profile.name}</CardTitle>
                  <CardDescription>
                    {profile.mode === 'two-way' ? copy.twoWay : copy.oneWay}
                  </CardDescription>
                  <CardAction className="self-center">
                    <StatusBadge status={profile.status} copy={copy} />
                  </CardAction>
                </CardHeader>
                <CardFooter>
                  <Button
                    variant="outline"
                    className="onesync-touch-target"
                    onClick={() => onDetails(profile)}
                  >
                    <InfoRegular data-icon="inline-start" aria-hidden="true" />
                    {copy.profileDetails}
                  </Button>
                </CardFooter>
              </Card>
            ))}
          </div>
        )}
      </div>
      <div className="remote-pagination-wrap">
        <span className="remote-pagination-summary" aria-live="polite" aria-atomic="true">
          <span className="remote-pagination-summary__full">
            {copyWith(copy, 'showing', {
              first: formatNumber(first, locale),
              last: formatNumber(last, locale),
              total: formatNumber(total, locale),
            })}
          </span>
          <span className="remote-pagination-summary__compact" aria-hidden="true">
            {formatNumber(first, locale)}–{formatNumber(last, locale)} /{' '}
            {formatNumber(total, locale)}
          </span>
        </span>
        {pageCount > 1 && (
          <PaginationControls
            className="remote-pagination-controls"
            ariaLabel={copy.paginationAria}
            currentPage={page}
            formatLocale={locale}
            locale={locale.startsWith('vi') ? 'vi' : 'en'}
            onPageChange={onPageChange}
            pageCount={pageCount}
          />
        )}
      </div>
    </div>
  )
}

function ProfileDetails({
  profile,
  copy,
  locale,
}: {
  profile: RemoteProfile
  copy: RemoteCopy
  locale: string
}) {
  const details: Array<[string, string]> = [
    [copy.mode, profile.mode === 'two-way' ? copy.twoWay : copy.oneWay],
    [copy.compareMode, profile.compareMode === 'content' ? copy.content : copy.fast],
    ...(profile.mode === 'two-way'
      ? [
          [
            copy.conflictPolicy,
            profile.conflictPolicy === 'keep-both' ? copy.keepBoth : copy.newest,
          ] as [string, string],
        ]
      : []),
    [copy.includeSubfolders, profile.includeSubfolders ? copy.enabled : copy.disabled],
    [copy.includeHidden, profile.includeHidden ? copy.enabled : copy.disabled],
    [copy.autoStart, profile.autoStart ? copy.enabled : copy.disabled],
    [
      copy.maxFileSize,
      profile.maxFileSizeMB > 0
        ? `${formatNumber(profile.maxFileSizeMB, locale)} MB`
        : copy.noLimit,
    ],
    [copy.maxConcurrentFiles, formatNumber(profile.maxConcurrentFiles, locale)],
  ]
  return (
    <dl className="remote-details-list">
      {details.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function RemoteHistoryDetails({
  item,
  copy,
  locale,
}: {
  item: RemoteHistoryItem
  copy: RemoteCopy
  locale: string
}) {
  const details: Array<[string, string]> = [
    [copy.time, formatTime(item.time, locale, copy.unknown)],
    [copy.file, item.fileName ?? copy.unknown],
    [copy.profile, item.profileName || copy.unassigned],
    [copy.status, copy[item.level ?? 'info'] ?? copy.unknown],
    [copy.action, activityText(item, copy)],
    [copy.size, formatBytes(item.bytes, locale)],
  ]
  return (
    <dl className="remote-history-details-list">
      {details.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const remoteHistorySortKeys: Record<string, string> = {
  time: 'time',
  file: 'fileName',
  profile: 'syncName',
  status: 'level',
  action: 'message',
  size: 'bytes',
  download: 'download',
}
const historyColumnForSort = (key: string) =>
  Object.keys(remoteHistorySortKeys).find((id) => remoteHistorySortKeys[id] === key) ?? 'time'

function HistoryView({
  copy,
  data,
  filters,
  locale,
  profiles,
  onColumnResize,
  downloadPending,
  onDownload,
  onDetails,
  onFilterChange,
  onPageChange,
  onPageSizeChange,
  onSortChange,
  page,
  pageCount,
  widths,
}: {
  copy: RemoteCopy
  data: RemoteHistoryPage | null
  filters: HistoryFilters
  locale: string
  profiles: RemoteProfile[]
  onColumnResize: (widths: Record<string, number>) => void
  downloadPending: boolean
  onDownload: (item: RemoteHistoryItem) => void
  onDetails: (item: RemoteHistoryItem) => void
  onFilterChange: (filters: HistoryFilters) => void | Promise<void>
  onPageChange: (page: number) => void
  onPageSizeChange: (limit: number) => void | Promise<void>
  onSortChange: (key: string, direction: 'asc' | 'desc') => void | Promise<void>
  page: number
  pageCount: number
  widths: Record<string, number>
}) {
  const filterKey = JSON.stringify({ ...filters, fileNameQuery: '' })
  const [filterDraftState, setFilterDraftState] = useState({ key: filterKey, value: filters })
  const draft = filterDraftState.key === filterKey ? filterDraftState.value : filters
  const [sortDraft, setSortDraft] = useState({
    key: filters.sortKey,
    direction: filters.sortDirection,
  })
  const [validation, setValidation] = useState('')
  const [openTablePanel, setOpenTablePanel] = useState<'filter' | 'sort' | null>(null)
  const activeResize = useRef<{
    key: RemoteHistoryColumnKey
    startX: number
    startWidth: number
    pointerId: number
    widths: RemoteHistoryColumnWidths
  } | null>(null)
  const [swipedEventId, setSwipedEventId] = useState<string | null>(null)
  const [swipeTrackingEventId, setSwipeTrackingEventId] = useState<string | null>(null)
  const swipeGesture = useRef<{
    eventId: string
    pointerId: number
    startX: number
    startY: number
    axis: 'unknown' | 'horizontal' | 'vertical'
  } | null>(null)
  const suppressRowClick = useRef(false)
  const [density, setDensity] = useState<'comfortable' | 'spacious'>(() => {
    try {
      return localStorage.getItem('onesync.remote.history-density') === 'spacious'
        ? 'spacious'
        : 'comfortable'
    } catch {
      return 'comfortable'
    }
  })
  const tableRef = useRef<HTMLTableElement>(null)
  const historyPageRef = useRef<HTMLDivElement>(null)
  const [{ compact: isCompactTable, bodyScroll: isHistoryBodyScroller }, setHistoryTableLayout] =
    useState(() => ({
      compact: window.matchMedia?.('(max-width: 760px)').matches ?? false,
      bodyScroll: window.matchMedia?.('(max-width: 600px)').matches ?? false,
    }))
  const [hasCoarsePointer, setHasCoarsePointer] = useState(
    () => window.matchMedia?.('(any-pointer: coarse)').matches ?? false,
  )

  const replaceDraft = (value: HistoryFilters) => setFilterDraftState({ key: filterKey, value })

  useEffect(() => {
    const historyPage = historyPageRef.current
    if (!historyPage) return

    const updateLayout = (width: number) => {
      if (width <= 0) return
      // Keep the selected scroll owner and row presentation when the tablet rail
      // is temporarily hidden. Reclaiming width must not swap scrolling elements.
      const expandedShell = historyPage.closest('.remote-shell[data-scroll-expanded="true"]')
      const tablet = window.innerWidth > 760 && window.innerWidth <= 1024
      const railWidth = tablet
        ? (expandedShell?.querySelector('.remote-sidebar')?.getBoundingClientRect().width ?? 0)
        : 0
      const available = width - railWidth
      const compact = available < 760
      const bodyScroll = available <= 600
      setHistoryTableLayout((current) =>
        current.compact === compact && current.bodyScroll === bodyScroll
          ? current
          : { compact, bodyScroll },
      )
    }
    const measure = () => updateLayout(historyPage.getBoundingClientRect().width)
    measure()
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver((entries) =>
        updateLayout(entries[0]?.contentRect.width ?? 0),
      )
      observer.observe(historyPage)
      return () => observer.disconnect()
    }

    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  useEffect(() => {
    const mediaQuery =
      typeof window.matchMedia === 'function' ? window.matchMedia('(any-pointer: coarse)') : null
    if (!mediaQuery) return
    const updatePointer = () => setHasCoarsePointer(mediaQuery.matches)
    updatePointer()
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', updatePointer)
      return () => mediaQuery.removeEventListener('change', updatePointer)
    }
    mediaQuery.addListener?.(updatePointer)
    return () => mediaQuery.removeListener?.(updatePointer)
  }, [])

  useEffect(() => {
    if (isCompactTable && tableRef.current) clearRemoteHistoryColumnWidths(tableRef.current)
  }, [isCompactTable, data?.items.length])
  const clearAll = (close: () => void) => {
    const reset = {
      ...emptyHistoryFilters,
      limit: filters.limit,
      sortKey: filters.sortKey,
      sortDirection: filters.sortDirection,
    }
    replaceDraft(reset)
    setValidation('')
    historyTable.setGlobalFilter(reset)
    close()
  }

  const applyDraftFilters = (close: () => void) => {
    const next = { ...draft, fileNameQuery: filters.fileNameQuery, page: 1 }
    const from = historyFilterDates.shape.from.safeParse(next.from).success
    const to = historyFilterDates.shape.to.safeParse(next.to).success
    const dates = historyFilterDates.safeParse(next)
    const min = remoteHistorySize.safeParse(next.minBytes)
    const max = remoteHistorySize.safeParse(next.maxBytes)
    if (!from || !to) {
      setValidation(copy.invalidDate)
      return
    }
    if (!dates.success) {
      setValidation(copy.invalidRange)
      return
    }
    if (
      !min.success ||
      !max.success ||
      !historySizeRange.safeParse({ min: min.data, max: max.data }).success
    ) {
      setValidation(!min.success || !max.success ? copy.invalidSize : copy.invalidSizeRange)
      return
    }
    setValidation('')
    replaceDraft(next)
    historyTable.setGlobalFilter(next)
    close()
  }

  const applySort = (close: () => void) => {
    historyTable.setSorting([
      { id: historyColumnForSort(sortDraft.key), desc: sortDraft.direction === 'desc' },
    ])
    close()
  }

  const resetSort = (close: () => void) => {
    const reset = { key: 'time', direction: 'desc' as const }
    setSortDraft(reset)
    historyTable.setSorting([{ id: historyColumnForSort(reset.key), desc: true }])
    close()
  }

  const updateDraft = (update: (current: HistoryFilters) => HistoryFilters) => {
    replaceDraft(update(draft))
    if (validation) setValidation('')
  }

  const resizeStart = (key: RemoteHistoryColumnKey, event: ReactPointerEvent<HTMLSpanElement>) => {
    const header = event.currentTarget.closest('th')
    const table = tableRef.current
    if (!header || !table) return
    if (event.pointerType !== 'touch') event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* Pointer capture is optional for synthesized touch input. */
    }
    const widths = measureRemoteHistoryColumnWidths(table)
    applyRemoteHistoryColumnWidths(table, widths)
    activeResize.current = {
      key,
      startX: event.clientX,
      startWidth: widths[key],
      pointerId: event.pointerId,
      widths,
    }
  }

  const resizeMove = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const active = activeResize.current
    const table = tableRef.current
    if (!active || !table || active.pointerId !== event.pointerId) return
    const width = Math.min(
      1200,
      Math.max(
        historyColumnMinimumWidths[active.key],
        Math.round(active.startWidth + event.clientX - active.startX),
      ),
    )
    active.widths[active.key] = width
    applyRemoteHistoryColumnWidths(table, active.widths)
  }

  const resizeEnd = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const active = activeResize.current
    const table = tableRef.current
    if (!active || !table || active.pointerId !== event.pointerId) return
    if (event.type === 'pointerup') {
      active.widths[active.key] = Math.min(
        1200,
        Math.max(
          historyColumnMinimumWidths[active.key],
          Math.round(active.startWidth + event.clientX - active.startX),
        ),
      )
    }
    applyRemoteHistoryColumnWidths(table, active.widths)
    activeResize.current = null
    historyTable.setColumnSizing({ ...active.widths })
  }

  const resizeByKeyboard = (key: string, event: React.KeyboardEvent<HTMLSpanElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const table = tableRef.current
    if (!table || !(key in historyColumnMinimumWidths)) return
    const columnKey = key as RemoteHistoryColumnKey
    const nextWidths = measureRemoteHistoryColumnWidths(table)
    const current = Math.max(nextWidths[columnKey], widths[columnKey] ?? 0)
    const width = Math.min(
      1200,
      Math.max(
        historyColumnMinimumWidths[key],
        Math.round(current + (event.key === 'ArrowRight' ? 16 : -16)),
      ),
    )
    nextWidths[columnKey] = width
    applyRemoteHistoryColumnWidths(table, nextWidths)
    historyTable.setColumnSizing(nextWidths)
  }

  const resizeByStep = (key: string, delta: number) => {
    const table = tableRef.current
    if (!table || !(key in historyColumnMinimumWidths)) return
    const columnKey = key as RemoteHistoryColumnKey
    const nextWidths = measureRemoteHistoryColumnWidths(table)
    nextWidths[columnKey] = Math.min(
      1200,
      Math.max(historyColumnMinimumWidths[columnKey], nextWidths[columnKey] + delta),
    )
    applyRemoteHistoryColumnWidths(table, nextWidths)
    historyTable.setColumnSizing({ ...nextWidths })
  }

  const startHistoryRowSwipe = (eventId: string, event: ReactPointerEvent<HTMLTableRowElement>) => {
    if (!isCompactTable || event.pointerType !== 'touch') return
    if (
      event.target instanceof Element &&
      event.target.closest('button, a, input, select, [role="button"]')
    )
      return
    swipeGesture.current = {
      eventId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      axis: 'unknown',
    }
    setSwipeTrackingEventId(eventId)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* Pointer capture is optional for synthesized touch input. */
    }
  }

  const startHistoryTouchGesture = (
    eventId: string,
    event: React.TouchEvent<HTMLTableRowElement>,
  ) => {
    if (
      !isCompactTable ||
      (event.target instanceof Element &&
        event.target.closest('button, a, input, select, [role="button"]'))
    )
      return
    const touch = event.touches[0]
    if (!touch) return
    swipeGesture.current = {
      eventId,
      pointerId: -1,
      startX: touch.clientX,
      startY: touch.clientY,
      axis: 'unknown',
    }
    setSwipeTrackingEventId(eventId)
  }

  const moveHistoryTouchGesture = (event: React.TouchEvent<HTMLTableRowElement>) => {
    const gesture = swipeGesture.current
    const touch = event.touches[0]
    if (!gesture || gesture.pointerId !== -1 || !touch) return
    const deltaX = Math.abs(touch.clientX - gesture.startX)
    const deltaY = Math.abs(touch.clientY - gesture.startY)
    if (Math.max(deltaX, deltaY) < 8) return
    gesture.axis = deltaX > deltaY * 1.25 ? 'horizontal' : 'vertical'
  }

  const finishHistoryTouchGesture = (event: React.TouchEvent<HTMLTableRowElement>) => {
    const gesture = swipeGesture.current
    const touch = event.changedTouches[0]
    if (!gesture || gesture.pointerId !== -1 || !touch) return
    const deltaX = touch.clientX - gesture.startX
    if (gesture.axis === 'horizontal' && Math.abs(deltaX) >= 44) {
      setSwipedEventId(deltaX < 0 ? gesture.eventId : null)
      suppressRowClick.current = true
      window.setTimeout(() => {
        suppressRowClick.current = false
      }, 500)
    }
    swipeGesture.current = null
    setSwipeTrackingEventId(null)
  }

  const moveHistoryRowSwipe = (event: ReactPointerEvent<HTMLTableRowElement>) => {
    const gesture = swipeGesture.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const deltaX = Math.abs(event.clientX - gesture.startX)
    const deltaY = Math.abs(event.clientY - gesture.startY)
    if (Math.max(deltaX, deltaY) < 8) return
    gesture.axis = deltaX > deltaY * 1.25 ? 'horizontal' : 'vertical'
  }

  const finishHistoryRowSwipe = (event: ReactPointerEvent<HTMLTableRowElement>) => {
    const gesture = swipeGesture.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const deltaX = event.clientX - gesture.startX
    if (gesture.axis === 'horizontal' && Math.abs(deltaX) >= 44) {
      setSwipedEventId(deltaX < 0 ? gesture.eventId : null)
      suppressRowClick.current = true
      window.setTimeout(() => {
        suppressRowClick.current = false
      }, 500)
    }
    swipeGesture.current = null
    setSwipeTrackingEventId(null)
  }

  const openHistoryDetails = (item: RemoteHistoryItem) => {
    window.getSelection()?.removeAllRanges()
    setSwipedEventId(null)
    onDetails(item)
  }

  const columns = useMemo<DataTableColumn<RemoteHistoryItem>[]>(
    () => [
      { id: 'time', label: copy.time, accessor: 'time' },
      { id: 'file', label: copy.file, accessor: 'fileName' },
      { id: 'details', label: copy.details },
      { id: 'profile', label: copy.profile, accessor: 'profileName' },
      { id: 'status', label: copy.status, accessor: 'level' },
      { id: 'action', label: copy.action, accessor: 'operation' },
      { id: 'size', label: copy.size, accessor: 'bytes' },
      { id: 'download', label: copy.download, accessor: 'downloadable' },
    ],
    [copy],
  )
  const historyTable = useServerDataTable({
    rows: data?.items,
    columns,
    getRowId: (item) => item.eventId,
    pagination: { pageIndex: page - 1, pageSize: filters.limit },
    pageCount,
    sorting: { id: historyColumnForSort(filters.sortKey), desc: filters.sortDirection === 'desc' },
    filter: filters,
    widths,
    hiddenColumns: isCompactTable
      ? { profile: false, status: false, action: false, size: false, download: false }
      : { details: false },
    onFilterChange: onFilterChange,
    onSortingChange: ({ id, desc }) => {
      const key = remoteHistorySortKeys[id]
      if (key) void onSortChange(key, desc ? 'desc' : 'asc')
    },
    onPageChange,
    onPageSizeChange,
    onWidthChange: onColumnResize,
  })
  const hasFilters = Boolean(
    filters.fileNameQuery ||
    filters.activityQuery ||
    filters.profileId ||
    filters.level ||
    filters.from ||
    filters.to ||
    filters.minBytes ||
    filters.maxBytes ||
    filters.includeUnassigned,
  )
  const hasDraftFilters = Boolean(
    draft.fileNameQuery ||
    draft.activityQuery ||
    draft.profileId ||
    draft.level ||
    draft.from ||
    draft.to ||
    draft.minBytes ||
    draft.maxBytes ||
    draft.includeUnassigned,
  )
  const first = data?.firstItem ?? 0
  const last = data?.lastItem ?? 0
  const sortOptions: Array<[string, string]> = [
    ['time', copy.sortTime],
    ['fileName', copy.sortFile],
    ['syncName', copy.sortProfile],
    ['level', copy.sortStatus],
    ['message', copy.sortActivity],
    ['bytes', copy.sortSize],
  ]
  const filterFields = (
    <HistoryFilterLayout
      className="remote-history-filter-fields"
      dateLabel={copy.dateRangeFilter}
      dates={
        <>
          <Field label={copy.from}>
            <MaskedDateInput
              locale={locale}
              calendarLabel={copy.openCalendar + ': ' + copy.from}
              value={draft.from}
              onValueChange={(value) => updateDraft((current) => ({ ...current, from: value }))}
            />
          </Field>
          <Field label={copy.to}>
            <MaskedDateInput
              locale={locale}
              calendarLabel={copy.openCalendar + ': ' + copy.to}
              value={draft.to}
              onValueChange={(value) => updateDraft((current) => ({ ...current, to: value }))}
            />
          </Field>
        </>
      }
      scope={
        <>
          <Field label={copy.profileFilter}>
            <Dropdown
              value={
                draft.profileId
                  ? (profiles.find((profile) => profile.id === draft.profileId)?.name ??
                    copy.allProfiles)
                  : copy.allProfiles
              }
              selectedOptions={draft.profileId ? [draft.profileId] : ['']}
              onOptionSelect={(_, option) => {
                const profileId = String(option.optionValue ?? '')
                updateDraft((current) => ({
                  ...current,
                  profileId,
                  includeUnassigned: Boolean(profileId) && current.includeUnassigned,
                }))
              }}
            >
              <Option value="">{copy.allProfiles}</Option>
              {profiles.map((profile) => (
                <Option key={profile.id} value={profile.id}>
                  {profile.name}
                </Option>
              ))}
            </Dropdown>
          </Field>
          <Field label={copy.status}>
            <Dropdown
              value={
                draft.level
                  ? (
                      {
                        success: copy.success,
                        warning: copy.warning,
                        error: copy.failure,
                        info: copy.info,
                      } as Record<string, string>
                    )[draft.level]
                  : copy.allStatuses
              }
              selectedOptions={[draft.level]}
              onOptionSelect={(_, option) =>
                updateDraft((current) => ({ ...current, level: String(option.optionValue ?? '') }))
              }
            >
              <Option value="">{copy.allStatuses}</Option>
              <Option value="success">{copy.success}</Option>
              <Option value="warning">{copy.warning}</Option>
              <Option value="error">{copy.failure}</Option>
              <Option value="info">{copy.info}</Option>
            </Dropdown>
          </Field>
          {draft.profileId && (
            <div className="col-span-full">
              <Switch
                label={copy.includeUnassigned}
                checked={draft.includeUnassigned}
                onChange={(_, value) =>
                  updateDraft((current) => ({ ...current, includeUnassigned: value.checked }))
                }
              />
            </div>
          )}
        </>
      }
      advancedLabel={copy.advancedFilters}
      advancedCount={[draft.activityQuery, draft.minBytes, draft.maxBytes].filter(Boolean).length}
      advanced={
        <>
          <div className="col-span-full min-w-0">
            <Field label={copy.activityFilter}>
              <Input
                type="search"
                placeholder={copy.activitySearchPlaceholder}
                value={draft.activityQuery}
                onChange={(_, value) =>
                  updateDraft((current) => ({ ...current, activityQuery: value.value }))
                }
              />
            </Field>
          </div>
          <Field label={copy.minSize}>
            <MaskedNumberInput
              locale={locale}
              min={0}
              precision={0}
              placeholder={copy.anySizePlaceholder}
              value={draft.minBytes}
              onValueChange={(value) => updateDraft((current) => ({ ...current, minBytes: value }))}
            />
          </Field>
          <Field label={copy.maxSize}>
            <MaskedNumberInput
              locale={locale}
              min={0}
              precision={0}
              placeholder={copy.anySizePlaceholder}
              value={draft.maxBytes}
              onValueChange={(value) => updateDraft((current) => ({ ...current, maxBytes: value }))}
            />
          </Field>
        </>
      }
      feedback={
        <>
          {validation && (
            <FieldError className="remote-history-filter-validation">{validation}</FieldError>
          )}
        </>
      }
    />
  )
  const sortFields = (
    <div className="remote-history-sort-fields">
      <Field label={copy.sortBy}>
        <Dropdown
          aria-label={copy.sortBy}
          value={sortOptions.find(([key]) => key === sortDraft.key)?.[1] ?? sortOptions[0]?.[1]}
          selectedOptions={[sortDraft.key]}
          onOptionSelect={(_, option) => {
            if (option.optionValue)
              setSortDraft((current) => ({ ...current, key: option.optionValue! }))
          }}
        >
          {sortOptions.map(([key, label]) => (
            <Option key={key} value={key}>
              {label}
            </Option>
          ))}
        </Dropdown>
      </Field>
      <Field label={copy.sortDirection}>
        <Dropdown
          aria-label={copy.sortDirection}
          value={sortDraft.direction === 'asc' ? copy.ascending : copy.descending}
          selectedOptions={[sortDraft.direction]}
          onOptionSelect={(_, option) => {
            if (option.optionValue === 'asc' || option.optionValue === 'desc') {
              setSortDraft((current) => ({
                ...current,
                direction: option.optionValue as 'asc' | 'desc',
              }))
            }
          }}
        >
          <Option value="asc">{copy.ascending}</Option>
          <Option value="desc">{copy.descending}</Option>
        </Dropdown>
      </Field>
    </div>
  )

  return (
    <div
      ref={historyPageRef}
      className={`remote-page remote-history-page remote-history-page--${density} remote-page--paginated`}
      data-history-compact={isCompactTable ? 'true' : 'false'}
      data-history-body-scroll={isHistoryBodyScroller}
    >
      <div className="remote-page__body">
        <div className="remote-history-toolbar" role="group" aria-label={copy.history}>
          <Input
            className="remote-history-toolbar__search"
            type="search"
            aria-label={copy.searchFileNames}
            value={filters.fileNameQuery}
            placeholder={copy.searchFileNames}
            contentBefore={<SearchRegular />}
            onChange={(_, value) =>
              historyTable.setGlobalFilter({ ...filters, fileNameQuery: value.value, page: 1 })
            }
          />
          <div className="remote-history-toolbar__controls">
            <div className="remote-history-toolbar__table-actions">
              <TableActionPanel
                active={hasFilters}
                actions={(close) => (
                  <>
                    <Button
                      appearance="secondary"
                      icon={<FilterDismissRegular />}
                      disabled={!hasFilters && !hasDraftFilters}
                      onClick={() => clearAll(close)}
                    >
                      {copy.clearFilters}
                    </Button>
                    <Button appearance="primary" onClick={() => applyDraftFilters(close)}>
                      {copy.applyFilters}
                    </Button>
                  </>
                )}
                closeLabel={copy.close}
                compact={isCompactTable}
                icon={hasFilters ? <FilterFilled /> : <FilterRegular />}
                kind="filter"
                label={copy.filterButton}
                open={openTablePanel === 'filter'}
                onOpenChange={(open) => {
                  if (open) {
                    replaceDraft(filters)
                    setValidation('')
                    setOpenTablePanel('filter')
                  } else if (openTablePanel === 'filter') {
                    setOpenTablePanel(null)
                  }
                }}
              >
                {() => filterFields}
              </TableActionPanel>
              <TableActionPanel
                active={filters.sortKey !== 'time' || filters.sortDirection !== 'desc'}
                actions={(close) => (
                  <>
                    <Button appearance="secondary" onClick={() => resetSort(close)}>
                      {copy.resetSort}
                    </Button>
                    <Button appearance="primary" onClick={() => applySort(close)}>
                      {copy.applySort}
                    </Button>
                  </>
                )}
                closeLabel={copy.close}
                compact={isCompactTable}
                icon={<ArrowSortRegular />}
                kind="sort"
                label={copy.sortButton}
                open={openTablePanel === 'sort'}
                onOpenChange={(open) => {
                  if (open) {
                    setSortDraft({ key: filters.sortKey, direction: filters.sortDirection })
                    setOpenTablePanel('sort')
                  } else if (openTablePanel === 'sort') {
                    setOpenTablePanel(null)
                  }
                }}
              >
                {() => sortFields}
              </TableActionPanel>
            </div>
            <div className="remote-history-toolbar__actions">
              <Menu
                checkedValues={{ historyView: [density] }}
                onCheckedValueChange={(_, value) => {
                  if (value.name !== 'historyView') return
                  const selected = value.checkedItems[0]
                  if (selected !== 'comfortable' && selected !== 'spacious') return
                  setDensity(selected)
                  try {
                    localStorage.setItem('onesync.remote.history-density', selected)
                  } catch {
                    /* Density remains active in this view. */
                  }
                }}
              >
                <MenuTrigger>
                  <Button
                    appearance="secondary"
                    icon={<TextBulletListSquareRegular />}
                    aria-label={copy.view}
                  >
                    {copy.view}
                  </Button>
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    <MenuRadioGroup name="historyView">
                      <MenuItemRadio value="comfortable">{copy.comfortable}</MenuItemRadio>
                      <MenuItemRadio value="spacious">{copy.spacious}</MenuItemRadio>
                    </MenuRadioGroup>
                  </MenuList>
                </MenuPopover>
              </Menu>
            </div>
          </div>
        </div>

        <div className="remote-history-summary">
          <span>
            {formatNumber(data?.total ?? 0, locale)} {copy.eventsLabel}
          </span>
          <span>
            {copy.copied} {formatBytes(data?.bytes ?? 0, locale)}
          </span>
          <span>
            {formatNumber(data?.issues ?? 0, locale)} {copy.issues}
          </span>
          {hasFilters && (
            <Badge appearance="tint" color="brand">
              {copy.filtersApplied}
            </Badge>
          )}
        </div>
        {!data || data.items.length === 0 ? (
          <EmptyState
            title={hasFilters ? copy.noMatches : copy.noHistory}
            description={hasFilters ? undefined : copy.newEvents}
            icon={<HistoryRegular />}
          />
        ) : (
          <div className="remote-table-scroll">
            <Table
              ref={tableRef}
              className="remote-history-table"
              aria-label={copy.history}
              data-table-engine="tanstack"
            >
              <TableHeader>
                <TableRow>
                  {historyTable.getHeaderGroups()[0]?.headers.map(({ column }) => {
                    const key = column.id
                    const label = String(column.columnDef.header)
                    const sorted = column.getIsSorted()
                    return (
                      <TableHeaderCell
                        key={key}
                        data-history-column={key}
                        aria-sort={
                          sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined
                        }
                      >
                        <div className="remote-history-header">
                          <span className="remote-history-header__label min-w-0 px-0 font-medium overflow-hidden text-ellipsis whitespace-nowrap">
                            {label}
                          </span>
                          {!isCompactTable && key !== 'download' && (
                            <>
                              <span
                                className="remote-history-resizer"
                                role="separator"
                                aria-orientation="vertical"
                                aria-label={copy.resizeColumn.replace('{column}', label)}
                                aria-valuemin={historyColumnMinimumWidths[key]}
                                aria-valuemax={1200}
                                aria-valuenow={widths[key] ?? historyColumnDefaults[key]}
                                tabIndex={0}
                                onPointerDown={(event) =>
                                  resizeStart(key as RemoteHistoryColumnKey, event)
                                }
                                onPointerMove={resizeMove}
                                onPointerUp={resizeEnd}
                                onPointerCancel={resizeEnd}
                                onLostPointerCapture={resizeEnd}
                                onKeyDown={(event) => resizeByKeyboard(key, event)}
                              />
                              {hasCoarsePointer && (
                                <Menu>
                                  <MenuTrigger disableButtonEnhancement>
                                    <Button
                                      appearance="subtle"
                                      className="remote-history-column-menu onesync-touch-target"
                                      icon={<MoreHorizontalRegular />}
                                      aria-label={copy.resizeColumnActions.replace(
                                        '{column}',
                                        label,
                                      )}
                                    />
                                  </MenuTrigger>
                                  <MenuPopover>
                                    <MenuList>
                                      <MenuItem onClick={() => resizeByStep(key, -16)}>
                                        {copy.narrower}
                                      </MenuItem>
                                      <MenuItem onClick={() => resizeByStep(key, 16)}>
                                        {copy.wider}
                                      </MenuItem>
                                    </MenuList>
                                  </MenuPopover>
                                </Menu>
                              )}
                            </>
                          )}
                        </div>
                      </TableHeaderCell>
                    )
                  })}
                </TableRow>
              </TableHeader>
              <TableBody>
                {historyTable.getRowModel().rows.map((row) => {
                  const item = row.original
                  return (
                    <TableRow
                      key={row.id}
                      className={isCompactTable ? 'remote-history-row--touch' : undefined}
                      data-swipe-open={swipedEventId === item.eventId ? 'true' : undefined}
                      data-swipe-tracking={
                        swipeTrackingEventId === item.eventId ? 'true' : undefined
                      }
                      onClick={(event) => {
                        if (suppressRowClick.current) {
                          suppressRowClick.current = false
                          return
                        }
                        if (!isCompactTable) return
                        if (
                          event.target instanceof Element &&
                          event.target.closest('button, a, input, select, [role="button"]')
                        )
                          return
                        openHistoryDetails(item)
                      }}
                      onPointerDown={(event) => startHistoryRowSwipe(item.eventId, event)}
                      onPointerMove={moveHistoryRowSwipe}
                      onPointerUp={finishHistoryRowSwipe}
                      onPointerCancel={() => {
                        swipeGesture.current = null
                        setSwipeTrackingEventId(null)
                      }}
                      onTouchStart={(event) => startHistoryTouchGesture(item.eventId, event)}
                      onTouchMove={moveHistoryTouchGesture}
                      onTouchEnd={finishHistoryTouchGesture}
                      onTouchCancel={() => {
                        swipeGesture.current = null
                        setSwipeTrackingEventId(null)
                      }}
                    >
                      {renderDataTableCells(row.getVisibleCells(), {
                        time: () => (
                          <TableCell data-history-column="time">
                            <time dateTime={item.time ?? undefined}>
                              {formatTime(item.time, locale, copy.unknown)}
                            </time>
                          </TableCell>
                        ),
                        file: () => (
                          <TableCell data-history-column="file" className="remote-file-cell">
                            {item.fileName ? (
                              <Tooltip
                                withArrow
                                content={item.fileName}
                                relationship="description"
                                positioning="above"
                              >
                                <span className="remote-file-name" tabIndex={0}>
                                  {item.fileName}
                                </span>
                              </Tooltip>
                            ) : (
                              '—'
                            )}
                          </TableCell>
                        ),
                        details: () => (
                          <TableCell
                            data-history-column="details"
                            className="remote-history-mobile-details"
                          >
                            {swipedEventId === item.eventId ? (
                              <div className="remote-history-mobile-details__swipe-actions">
                                <Button
                                  appearance="secondary"
                                  className="onesync-touch-target"
                                  icon={<InfoRegular />}
                                  aria-label={copy.viewDetails}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    openHistoryDetails(item)
                                  }}
                                />
                                {item.downloadable && (
                                  <Button
                                    appearance="secondary"
                                    className="onesync-touch-target"
                                    icon={<ArrowDownloadRegular />}
                                    disabled={downloadPending}
                                    aria-label={`${copy.download}: ${item.fileName ?? ''}`}
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      onDownload(item)
                                    }}
                                  />
                                )}
                                <Button
                                  appearance="subtle"
                                  className="onesync-touch-target"
                                  icon={<DismissRegular />}
                                  aria-label={copy.close}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    setSwipedEventId(null)
                                  }}
                                />
                              </div>
                            ) : (
                              <div className="remote-history-mobile-details__content grid min-w-0 gap-1.5 wrap-anywhere">
                                <div className="remote-history-mobile-details__meta">
                                  <span>
                                    <span className="visually-hidden">{copy.profile}: </span>
                                    {item.profileName || copy.unassigned}
                                  </span>
                                  <Badge
                                    appearance="tint"
                                    color={statusColor(item.level)}
                                    size="small"
                                  >
                                    <span className="visually-hidden">{copy.status}: </span>
                                    {copy[item.level ?? 'info'] ?? copy.unknown}
                                  </Badge>
                                </div>
                                <span className="remote-history-mobile-details__activity min-w-0 text-foreground wrap-anywhere">
                                  <span className="visually-hidden">{copy.action}: </span>
                                  {activityText(item, copy)}
                                </span>
                                <div className="remote-history-mobile-details__footer">
                                  <span className="remote-secondary-copy">
                                    <span className="visually-hidden">{copy.size}: </span>
                                    {formatBytes(item.bytes, locale)}
                                  </span>
                                  <div className="remote-history-mobile-details__actions flex items-center gap-1">
                                    <Button
                                      appearance="subtle"
                                      className="onesync-touch-target"
                                      icon={<InfoRegular />}
                                      aria-label={copy.viewDetails}
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        openHistoryDetails(item)
                                      }}
                                    />
                                    {item.downloadable && (
                                      <Button
                                        appearance="subtle"
                                        className="onesync-touch-target"
                                        icon={<ArrowDownloadRegular />}
                                        disabled={downloadPending}
                                        aria-label={`${copy.download}: ${item.fileName ?? ''}`}
                                        onClick={(event) => {
                                          event.stopPropagation()
                                          onDownload(item)
                                        }}
                                      />
                                    )}
                                  </div>
                                </div>
                              </div>
                            )}
                          </TableCell>
                        ),
                        profile: () => (
                          <TableCell data-history-column="profile">
                            {item.profileName || copy.unassigned}
                          </TableCell>
                        ),
                        status: () => (
                          <TableCell data-history-column="status">
                            <Badge appearance="tint" color={statusColor(item.level)}>
                              {copy[item.level ?? 'info'] ?? copy.unknown}
                            </Badge>
                          </TableCell>
                        ),
                        action: () => (
                          <TableCell data-history-column="action" className="remote-history-action">
                            {activityText(item, copy)}
                          </TableCell>
                        ),
                        size: () => (
                          <TableCell data-history-column="size">
                            {formatBytes(item.bytes, locale)}
                          </TableCell>
                        ),
                        download: () => (
                          <TableCell data-history-column="download">
                            {item.downloadable && (
                              <Tooltip
                                withArrow
                                content={copy.download}
                                relationship="label"
                                positioning="above"
                              >
                                <Button
                                  appearance="subtle"
                                  className="onesync-touch-target"
                                  icon={<ArrowDownloadRegular />}
                                  disabled={downloadPending}
                                  aria-label={`${copy.download}: ${item.fileName ?? ''}`}
                                  onClick={() => onDownload(item)}
                                />
                              </Tooltip>
                            )}
                          </TableCell>
                        ),
                      })}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      <div className="remote-pagination-row">
        <span className="remote-pagination-summary" aria-live="polite" aria-atomic="true">
          <span className="remote-pagination-summary__full">
            {copyWith(copy, 'showing', {
              first: formatNumber(first, locale),
              last: formatNumber(last, locale),
              total: formatNumber(data?.total ?? 0, locale),
            })}
          </span>
          <span className="remote-pagination-summary__compact" aria-hidden="true">
            {formatNumber(first, locale)}–{formatNumber(last, locale)} /{' '}
            {formatNumber(data?.total ?? 0, locale)}
          </span>
        </span>
        <div className="remote-pagination-controls-group">
          <div className="remote-page-size">
            <Dropdown
              aria-label={copy.rowsPerPage}
              value={String(filters.limit)}
              selectedOptions={[String(filters.limit)]}
              onOptionSelect={(_, option) =>
                historyTable.setPageSize(Number(option.optionValue ?? 50))
              }
            >
              {pageSizeOptions.map((size) => (
                <Option key={size} value={String(size)} text={`${size} ${copy.rowsSuffix}`}>
                  {size} {copy.rowsSuffix}
                </Option>
              ))}
            </Dropdown>
          </div>
          {Boolean(data?.total) && (
            <PaginationControls
              className="remote-pagination-controls"
              ariaLabel={copy.paginationAria}
              currentPage={historyTable.state.pagination.pageIndex + 1}
              formatLocale={locale}
              locale={locale.startsWith('vi') ? 'vi' : 'en'}
              onPageChange={(nextPage) => historyTable.setPageIndex(nextPage - 1)}
              pageCount={historyTable.getPageCount()}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function AccountsView({
  api,
  isLoading,
  loadFailed,
  accounts,
  registrationEnabled,
  savingRegistration,
  copy,
  filters,
  identity,
  locale,
  manageAccount,
  createAccountOpen,
  deleteAccountConfirm,
  message,
  messageIsError,
  onCloseCreate,
  onCloseManage,
  onCreateOpen,
  onDeleteConfirm,
  onFilterChange,
  onManage,
  onMessage,
  onPageChange,
  onReload,
  onRegistrationChange,
  onToast,
  page,
  pageCount,
}: {
  api: SessionRequests
  isLoading: boolean
  loadFailed: boolean
  accounts: RemoteAccountPage | null
  registrationEnabled: boolean | null
  savingRegistration: boolean
  copy: RemoteCopy
  filters: AccountFilters
  identity: RemoteIdentity
  locale: string
  manageAccount: RemoteAccount | null
  createAccountOpen: boolean
  deleteAccountConfirm: boolean
  message: string
  messageIsError: boolean
  onCloseCreate: () => void
  onCloseManage: () => void
  onCreateOpen: () => void
  onDeleteConfirm: (open: boolean) => void
  onFilterChange: (filters: AccountFilters) => void | Promise<void>
  onManage: (account: RemoteAccount | null) => void
  onMessage: (message: string, isError?: boolean) => void
  onPageChange: (page: number) => void
  onReload: () => void | Promise<void>
  onRegistrationChange: (enabled: boolean) => void
  onToast: (message: string, intent?: 'success' | 'error') => void
  page: number
  pageCount: number
}) {
  const columns = useMemo<DataTableColumn<RemoteAccount>[]>(
    () => [
      { id: 'username', label: copy.username, accessor: 'username' },
      { id: 'role', label: copy.role, accessor: 'role' },
      { id: 'enabled', label: copy.accountStatus, accessor: 'enabled' },
      { id: 'sessions', label: copy.activeSessions, accessor: 'activeSessions' },
      { id: 'lastLogin', label: copy.lastLogin, accessor: 'lastLoginAt' },
      { id: 'manage', label: copy.manage },
    ],
    [copy],
  )
  const table = useServerDataTable({
    rows: accounts?.items,
    columns,
    getRowId: (account) => account.id,
    pagination: { pageIndex: page - 1, pageSize: filters.limit },
    pageCount,
    filter: filters,
    onFilterChange,
    onPageChange,
    onPageSizeChange: (limit) => void onFilterChange({ ...filters, limit, page: 1 }),
  })
  const filterKey = `${filters.role}\u001f${filters.page}\u001f${filters.limit}`
  const [filterDraftState, setFilterDraftState] = useState({ key: filterKey, value: filters })
  const draft = filterDraftState.key === filterKey ? filterDraftState.value : filters
  const updateDraft = (update: (current: AccountFilters) => AccountFilters) => {
    setFilterDraftState({ key: filterKey, value: update(draft) })
  }
  const [filterPanelOpen, setFilterPanelOpen] = useState(false)
  const [isFilterCompact, setIsFilterCompact] = useState(
    () => window.matchMedia?.('(max-width: 760px)').matches ?? false,
  )
  useEffect(() => {
    const mediaQuery = window.matchMedia?.('(max-width: 760px)')
    if (!mediaQuery) return
    const updateLayout = () => setIsFilterCompact(mediaQuery.matches)
    updateLayout()
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', updateLayout)
      return () => mediaQuery.removeEventListener('change', updateLayout)
    }
    mediaQuery.addListener(updateLayout)
    return () => mediaQuery.removeListener(updateLayout)
  }, [])
  const [roleDraft, setRoleDraft] = useState<RemoteAccount['role']>(
    manageAccount?.role ?? 'standard_user',
  )
  const [enabledDraft, setEnabledDraft] = useState(manageAccount?.enabled ?? true)
  const [createRole, setCreateRole] = useState<RemoteAccount['role']>('standard_user')
  const [busy, setBusy] = useState(false)
  const first = accounts?.firstItem ?? 0
  const last = accounts?.lastItem ?? 0
  const total = accounts?.total ?? 0

  const openCreate = () => {
    setCreateRole('standard_user')
    onCreateOpen()
  }
  const openManage = (account: RemoteAccount) => {
    setRoleDraft(account.role)
    setEnabledDraft(account.enabled)
    onManage(account)
  }

  const submitFilter = (event: FormEvent<HTMLFormElement>, close?: () => void) => {
    event.preventDefault()
    const next = { ...draft, query: filters.query, page: 1 }
    updateDraft(() => next)
    table.setGlobalFilter(next)
    close?.()
  }

  const clearAccountFilters = (close: () => void) => {
    const next = { ...filters, query: '', role: '', page: 1 }
    updateDraft(() => next)
    table.setGlobalFilter(next)
    close()
  }

  const submitAccountChange = async (submit: () => Promise<void>) => {
    setBusy(true)
    try {
      await submit()
    } catch (error) {
      if (api.handleError(error)) return
      const message = errorMessage((error as Partial<ApiError>).code ?? 'request_failed', copy)
      onMessage(message, true)
      onToast(message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const createAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsed = accountCreationSchema.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    )
    if (!parsed.success) {
      onMessage(copy.accountInvalid, true)
      return
    }
    const { username, password, role } = parsed.data
    await submitAccountChange(async () => {
      await api.request('/api/v1/accounts', jsonBody({ username, password, role }))
      onCloseCreate()
      onMessage('')
      onToast(copy.accountCreated)
      await onFilterChange({ ...filters, page: 1 })
    })
  }

  const updateAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!manageAccount) return
    const parsed = accountUpdateSchema.safeParse({ role: roleDraft, enabled: enabledDraft })
    if (!parsed.success) {
      onMessage(copy.accountInvalid, true)
      return
    }
    await submitAccountChange(async () => {
      await api.request(`/api/v1/accounts/${encodeURIComponent(manageAccount.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(parsed.data),
      })
      onCloseManage()
      onMessage('')
      onToast(copy.accountUpdated)
      await onReload()
    })
  }

  const resetPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!manageAccount) return
    const parsed = passwordResetSchema.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    )
    if (!parsed.success) {
      onMessage(copy.accountInvalid, true)
      return
    }
    const { password } = parsed.data
    await submitAccountChange(async () => {
      await api.request(
        `/api/v1/accounts/${encodeURIComponent(manageAccount.id)}/password`,
        jsonBody({ password }),
      )
      onMessage('')
      onToast(copy.accountPasswordChanged)
      onCloseManage()
      await onReload()
    })
  }

  const revokeSessions = async () => {
    if (!manageAccount) return
    await submitAccountChange(async () => {
      await api.request(
        `/api/v1/accounts/${encodeURIComponent(manageAccount.id)}/sessions/revoke`,
        { method: 'POST' },
      )
      onMessage('')
      onToast(copy.sessionsRevoked)
      onCloseManage()
      await onReload()
    })
  }

  const deleteAccount = async () => {
    if (!manageAccount) return
    await submitAccountChange(async () => {
      await api.request(`/api/v1/accounts/${encodeURIComponent(manageAccount.id)}`, {
        method: 'DELETE',
      })
      onDeleteConfirm(false)
      onCloseManage()
      onMessage('')
      onToast(copy.accountDeleted)
      await onReload()
    })
  }

  return (
    <div className="remote-page remote-accounts-page remote-page--paginated">
      <div className="remote-page__body">
        <section className="remote-account-controls">
          <div className="remote-registration-setting">
            <div>
              <strong>{copy.selfRegistration}</strong>
              <HelpPopover label={copy.help} description={copy.selfRegistrationHelp} />
            </div>
            {registrationEnabled === null ? (
              <span role="status">{copy.unknown}</span>
            ) : (
              <Switch
                aria-label={copy.selfRegistration}
                checked={registrationEnabled}
                disabled={savingRegistration}
                onChange={(_, data) => onRegistrationChange(data.checked)}
              />
            )}
          </div>
        </section>
        {message && (
          <MessageBar
            intent={messageIsError ? 'error' : 'success'}
            className="remote-account-message"
          >
            <MessageBarBody>{message}</MessageBarBody>
          </MessageBar>
        )}
        <div className="remote-account-toolbar">
          <Input
            className="remote-account-toolbar__search"
            type="search"
            aria-label={copy.accountSearch}
            placeholder={copy.accountSearch}
            contentBefore={<SearchRegular />}
            value={filters.query}
            onChange={(_, value) =>
              table.setGlobalFilter({ ...filters, query: value.value, page: 1 })
            }
          />
          <TableActionPanel
            active={Boolean(filters.query || filters.role)}
            actions={(close) => (
              <>
                <Button
                  appearance="secondary"
                  icon={<FilterDismissRegular />}
                  disabled={!draft.query && !draft.role}
                  onClick={() => clearAccountFilters(close)}
                >
                  {copy.clearFilters}
                </Button>
                <Button type="submit" form="remote-accounts-filter-form" appearance="primary">
                  {copy.applyFilters}
                </Button>
              </>
            )}
            closeLabel={copy.close}
            compact={isFilterCompact}
            icon={filters.query || filters.role ? <FilterFilled /> : <FilterRegular />}
            kind="filter"
            label={copy.filterButton}
            panelSize="field"
            open={filterPanelOpen}
            onOpenChange={(open) => {
              setFilterPanelOpen(open)
              if (open) setFilterDraftState({ key: filterKey, value: filters })
            }}
          >
            {(close) => (
              <form
                id="remote-accounts-filter-form"
                className="remote-account-filter-fields"
                onSubmit={(event) => submitFilter(event, close)}
              >
                <FieldGroup className="contents">
                  <Field label={copy.filterRole}>
                    <Dropdown
                      value={
                        draft.role === 'administrator'
                          ? copy.administrator
                          : draft.role === 'standard_user'
                            ? copy.standardUser
                            : copy.anyRole
                      }
                      selectedOptions={[draft.role]}
                      onOptionSelect={(_, data) =>
                        updateDraft((current) => ({
                          ...current,
                          role: String(data.optionValue ?? ''),
                        }))
                      }
                    >
                      <Option value="">{copy.anyRole}</Option>
                      <Option value="administrator">{copy.administrator}</Option>
                      <Option value="standard_user">{copy.standardUser}</Option>
                    </Dropdown>
                  </Field>
                </FieldGroup>
              </form>
            )}
          </TableActionPanel>
          <Button appearance="primary" icon={<AddRegular />} onClick={openCreate}>
            {copy.createUser}
          </Button>
        </div>
        {isLoading ? (
          <div className="remote-loading">
            <Spinner label={copy.loading} />
          </div>
        ) : loadFailed ? null : !accounts || accounts.items.length === 0 ? (
          <EmptyState
            title={filters.query || filters.role ? copy.noAccountMatches : copy.noAccounts}
            icon={<InfoRegular />}
          />
        ) : (
          <div className="remote-account-data">
            <div className="remote-table-scroll remote-account-table-scroll">
              <Table
                className="remote-account-table"
                aria-label={copy.accountsHeading}
                data-table-engine="tanstack"
              >
                <TableHeader>
                  <TableRow>
                    {table.getHeaderGroups()[0]?.headers.map((header) => (
                      <TableHeaderCell key={header.id}>
                        {String(header.column.columnDef.header)}
                      </TableHeaderCell>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {table.getRowModel().rows.map((row) => {
                    const account = row.original
                    return (
                      <TableRow key={row.id}>
                        {renderDataTableCells(row.getVisibleCells(), {
                          username: () => (
                            <TableCell>
                              <div className="remote-account-name grid min-w-0 gap-1">
                                <strong>{account.username}</strong>
                                <span>
                                  {copy.created}:{' '}
                                  {formatTime(account.createdAt, locale, copy.unknown)}
                                </span>
                                {account.mustChangePassword && (
                                  <Badge appearance="tint" color="warning">
                                    {copy.mustChangePassword}
                                  </Badge>
                                )}
                              </div>
                            </TableCell>
                          ),
                          role: () => (
                            <TableCell>
                              <Badge
                                appearance="tint"
                                color={account.role === 'administrator' ? 'brand' : 'informative'}
                              >
                                {roleLabel(account.role, copy)}
                              </Badge>
                            </TableCell>
                          ),
                          enabled: () => (
                            <TableCell>
                              <Badge
                                appearance="tint"
                                color={account.enabled ? 'success' : 'warning'}
                              >
                                {account.enabled ? copy.enabled : copy.disabled}
                              </Badge>
                            </TableCell>
                          ),
                          sessions: () => (
                            <TableCell>{formatNumber(account.activeSessions, locale)}</TableCell>
                          ),
                          lastLogin: () => (
                            <TableCell>
                              {formatTime(account.lastLoginAt, locale, copy.unknown)}
                            </TableCell>
                          ),
                          manage: () => (
                            <TableCell>
                              {account.username === identity.username ? (
                                <Text className="remote-secondary-copy">{copy.currentAccount}</Text>
                              ) : (
                                <Button appearance="secondary" onClick={() => openManage(account)}>
                                  {copy.manage}
                                </Button>
                              )}
                            </TableCell>
                          ),
                        })}
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
            <div className="remote-account-card-list" aria-label={copy.accountsHeading}>
              {table.getRowModel().rows.map(({ original: account, id }) => (
                <Card key={id} className="remote-account-card">
                  <CardHeader className="remote-account-card__header flex min-w-0 items-start justify-between flex-wrap gap-y-2 gap-x-3 p-0">
                    <div className="remote-account-name grid min-w-0 gap-1">
                      <CardTitle className="text-sm font-semibold">{account.username}</CardTitle>
                      <CardDescription>
                        {copy.created}: {formatTime(account.createdAt, locale, copy.unknown)}
                      </CardDescription>
                      {account.mustChangePassword && (
                        <Badge appearance="tint" color="warning">
                          {copy.mustChangePassword}
                        </Badge>
                      )}
                    </div>
                    <Badge
                      appearance="tint"
                      color={account.role === 'administrator' ? 'brand' : 'informative'}
                    >
                      {roleLabel(account.role, copy)}
                    </Badge>
                  </CardHeader>
                  <CardContent className="contents">
                    <dl className="remote-account-card__details">
                      <div>
                        <dt>{copy.accountStatus}</dt>
                        <dd>
                          <Badge appearance="tint" color={account.enabled ? 'success' : 'warning'}>
                            {account.enabled ? copy.enabled : copy.disabled}
                          </Badge>
                        </dd>
                      </div>
                      <div>
                        <dt>{copy.activeSessions}</dt>
                        <dd>{formatNumber(account.activeSessions, locale)}</dd>
                      </div>
                      <div>
                        <dt>{copy.lastLogin}</dt>
                        <dd>{formatTime(account.lastLoginAt, locale, copy.unknown)}</dd>
                      </div>
                    </dl>
                  </CardContent>
                  <CardFooter className="remote-account-card__actions min-w-0 justify-end px-0 pt-2 [border-top:1px_solid_var(--border)]">
                    {account.username === identity.username ? (
                      <Text className="remote-secondary-copy">{copy.currentAccount}</Text>
                    ) : (
                      <Button appearance="secondary" onClick={() => openManage(account)}>
                        {copy.manage}
                      </Button>
                    )}
                  </CardFooter>
                </Card>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="remote-pagination-row">
        <span className="remote-pagination-summary" aria-live="polite" aria-atomic="true">
          <span className="remote-pagination-summary__full">
            {copyWith(copy, 'showing', {
              first: formatNumber(first, locale),
              last: formatNumber(last, locale),
              total: formatNumber(total, locale),
            })}
          </span>
          <span className="remote-pagination-summary__compact" aria-hidden="true">
            {formatNumber(first, locale)}–{formatNumber(last, locale)} /{' '}
            {formatNumber(total, locale)}
          </span>
        </span>
        <div className="remote-pagination-controls-group">
          <div className="remote-page-size">
            <Dropdown
              aria-label={copy.rowsPerPage}
              value={String(filters.limit)}
              selectedOptions={[String(filters.limit)]}
              onOptionSelect={(_, option) => table.setPageSize(Number(option.optionValue ?? 25))}
            >
              {pageSizeOptions.slice(0, 2).map((size) => (
                <Option key={size} value={String(size)} text={String(size)}>
                  {size}
                </Option>
              ))}
              <Option value="100">100</Option>
            </Dropdown>
          </div>
          {total > 0 && (
            <PaginationControls
              className="remote-pagination-controls"
              ariaLabel={copy.paginationAria}
              currentPage={table.state.pagination.pageIndex + 1}
              formatLocale={locale}
              locale={locale.startsWith('vi') ? 'vi' : 'en'}
              onPageChange={(nextPage) => table.setPageIndex(nextPage - 1)}
              pageCount={table.getPageCount()}
            />
          )}
        </div>
      </div>

      <RemoteDialog
        open={createAccountOpen}
        onOpenChange={(open) => {
          if (!open) onCloseCreate()
        }}
        title={copy.createUser}
        className="remote-account-dialog"
        closeLabel={copy.close}
      >
        <div className="remote-dialog-intro">
          <HelpPopover label={copy.help} description={copy.createUserHelp} />
        </div>
        <form
          id="remote-create-account-form"
          className="remote-dialog-form"
          onSubmit={(event) => void createAccount(event)}
        >
          <FieldGroup className="contents">
            <Field label={copy.username} required>
              <Input
                name="username"
                placeholder={copy.usernamePlaceholder}
                autoComplete="off"
                required
              />
            </Field>
            <Field label={copy.temporaryPassword} required>
              <RemotePasswordInput
                copy={copy}
                name="password"
                placeholder={copy.temporaryPasswordPlaceholder}
                autoComplete="new-password"
                required
              />
            </Field>
            <Field label={copy.confirmPassword} required>
              <RemotePasswordInput
                copy={copy}
                name="confirmPassword"
                placeholder={copy.confirmPasswordPlaceholder}
                autoComplete="new-password"
                required
              />
            </Field>
            <Field label={copy.role}>
              <Dropdown
                value={roleLabel(createRole, copy)}
                selectedOptions={[createRole]}
                onOptionSelect={(_, option) =>
                  setCreateRole(option.optionValue as RemoteAccount['role'])
                }
              >
                <Option value="standard_user">{copy.standardUser}</Option>
                <Option value="administrator">{copy.administrator}</Option>
              </Dropdown>
              <input type="hidden" name="role" value={createRole} />
            </Field>
            {message && messageIsError && (
              <MessageBar intent="error">
                <MessageBarBody>{message}</MessageBarBody>
              </MessageBar>
            )}
            <Button type="submit" appearance="primary" disabled={busy}>
              {copy.createAccount}
            </Button>
          </FieldGroup>
        </form>
      </RemoteDialog>

      <AlertDialog
        open={deleteAccountConfirm}
        onOpenChange={(next) => {
          if (!busy) onDeleteConfirm(next)
        }}
      >
        <RemoteDialog
          open={manageAccount !== null}
          onOpenChange={(open) => {
            if (!open) onCloseManage()
          }}
          title={manageAccount?.username ?? copy.manage}
          className="remote-account-dialog"
          closeLabel={copy.close}
        >
          {manageAccount && (
            <div className="remote-account-manage-content grid gap-4.5">
              <form className="remote-dialog-form" onSubmit={(event) => void updateAccount(event)}>
                <FieldGroup className="contents">
                  <Field label={copy.role}>
                    <Dropdown
                      value={roleLabel(roleDraft, copy)}
                      selectedOptions={[roleDraft]}
                      onOptionSelect={(_, option) =>
                        setRoleDraft(option.optionValue as RemoteAccount['role'])
                      }
                    >
                      <Option value="administrator">{copy.administrator}</Option>
                      <Option value="standard_user">{copy.standardUser}</Option>
                    </Dropdown>
                  </Field>
                  <Switch
                    label={copy.accountStatus}
                    checked={enabledDraft}
                    onChange={(_, data) => setEnabledDraft(data.checked)}
                  />
                  <Button type="submit" appearance="primary" disabled={busy}>
                    {copy.saveChanges}
                  </Button>
                </FieldGroup>
              </form>
              <form
                className="remote-dialog-form remote-reset-password-form"
                onSubmit={(event) => void resetPassword(event)}
              >
                <FieldGroup className="contents">
                  <Field label={copy.temporaryPassword} required>
                    <RemotePasswordInput
                      copy={copy}
                      name="password"
                      placeholder={copy.temporaryPasswordPlaceholder}
                      autoComplete="new-password"
                      required
                    />
                  </Field>
                  <Field label={copy.confirmPassword} required>
                    <RemotePasswordInput
                      copy={copy}
                      name="confirmPassword"
                      placeholder={copy.confirmPasswordPlaceholder}
                      autoComplete="new-password"
                      required
                    />
                  </Field>
                  <Button type="submit" appearance="secondary" disabled={busy}>
                    {copy.resetPassword}
                  </Button>
                </FieldGroup>
              </form>
              <div className="remote-account-danger-actions">
                <Button
                  appearance="secondary"
                  disabled={busy}
                  onClick={() => void revokeSessions()}
                >
                  {copy.revokeSessions}
                </Button>
                <AlertDialogTrigger asChild>
                  <Button variant="destructive" disabled={busy}>
                    {copy.deleteAccount}
                  </Button>
                </AlertDialogTrigger>
              </div>
            </div>
          )}
        </RemoteDialog>
        <AlertDialogContent className="onesync-dialog-surface">
          <AlertDialogHeader>
            <AlertDialogTitle>{copy.deleteAccount}</AlertDialogTitle>
            <AlertDialogDescription>{copy.confirmDelete}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(event) => {
                event.preventDefault()
                void deleteAccount()
              }}
            >
              {copy.confirmed}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function AccountView({
  api,
  copy,
  identity,
  message,
  onMessage,
  onPasswordChanged,
}: {
  copy: RemoteCopy
  identity: RemoteIdentity
  message: string
  onMessage: (message: string) => void
  api: SessionRequests
  onPasswordChanged: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [refreshPending, setRefreshPending] = useState(false)
  const [newPasswordDraft, setNewPasswordDraft] = useState('')
  const [newPasswordTouched, setNewPasswordTouched] = useState(false)
  const newPasswordInvalid =
    newPasswordTouched &&
    newPasswordDraft.length > 0 &&
    !newPasswordSchema.safeParse(newPasswordDraft).success
  const refreshConfirmedSession = async () => {
    try {
      await onPasswordChanged()
      setRefreshPending(false)
    } catch (error) {
      if (!api.handleError(error)) setRefreshPending(true)
    }
  }
  const submitPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsed = passwordChangeSchema.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    )
    if (!parsed.success) {
      onMessage(copy.accountInvalid)
      return
    }
    const form = event.currentTarget
    const { currentPassword, newPassword } = parsed.data
    setBusy(true)
    onMessage('')
    try {
      const ack = await api.request<{ passwordChanged: boolean }>('/api/v1/account/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      if (ack?.passwordChanged !== true) {
        onMessage(copy.mutationUnknown)
        return
      }
      form.reset()
      setNewPasswordDraft('')
      setNewPasswordTouched(false)
      onMessage(copy.accountPasswordChanged)
      await refreshConfirmedSession()
    } catch (error) {
      const code = (error as Partial<ApiError>).code
      if (code === 'account_credentials_invalid') onMessage(copy.currentPasswordInvalid)
      else if (code === 'password_change_required' && identity.mustChangePassword)
        onMessage(copy.passwordChangeRequired)
      else if (!api.handleError(error)) onMessage(errorMessage(code ?? 'request_failed', copy))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="remote-page remote-account-page">
      <section className="remote-content-section">
        <SectionHeading>{copy.accountDetails}</SectionHeading>
        <dl className="remote-settings-list">
          <div>
            <dt>{copy.username}</dt>
            <dd>{identity.username || copy.guest}</dd>
          </div>
          <div>
            <dt>{copy.accountRole}</dt>
            <dd>
              <Badge
                appearance="tint"
                color={identity.role === 'administrator' ? 'brand' : 'informative'}
              >
                {roleLabel(identity.role, copy)}
              </Badge>
            </dd>
          </div>
        </dl>
      </section>
      {identity.role === 'guest' ? (
        <EmptyState title={copy.guestPasswordNote} />
      ) : (
        <section className="remote-content-section remote-password-section">
          <SectionHeading>{copy.changePassword}</SectionHeading>
          {identity.mustChangePassword && (
            <MessageBar intent="warning">
              <MessageBarBody>{copy.passwordChangeRequired}</MessageBarBody>
            </MessageBar>
          )}
          {message && (
            <MessageBar intent={message === copy.accountPasswordChanged ? 'success' : 'error'}>
              <MessageBarBody>{message}</MessageBarBody>
            </MessageBar>
          )}
          {refreshPending ? (
            <div role="status">
              <p>{copy.passwordSessionPending}</p>
              <Button
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  try {
                    await refreshConfirmedSession()
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                {copy.refreshSession}
              </Button>
            </div>
          ) : (
            <form
              className="remote-account-password-form"
              onSubmit={(event) => void submitPassword(event)}
            >
              <FieldGroup className="contents">
                <Field label={copy.currentPassword} required>
                  <RemotePasswordInput
                    copy={copy}
                    name="currentPassword"
                    placeholder={copy.currentPasswordPlaceholder}
                    autoComplete="current-password"
                    maxLength={1024}
                    required
                  />
                </Field>
                <Field
                  label={copy.newPassword}
                  required
                  validationMessage={newPasswordInvalid ? copy.passwordHelp : undefined}
                  validationState={newPasswordInvalid ? 'error' : undefined}
                >
                  <RemotePasswordInput
                    copy={copy}
                    name="newPassword"
                    placeholder={copy.newPasswordPlaceholder}
                    autoComplete="new-password"
                    required
                    onChange={(_, data) => setNewPasswordDraft(data.value)}
                    onBlur={() => setNewPasswordTouched(true)}
                  />
                </Field>
                <Field label={copy.confirmPassword} required>
                  <RemotePasswordInput
                    copy={copy}
                    name="confirmPassword"
                    placeholder={copy.confirmPasswordPlaceholder}
                    autoComplete="new-password"
                    required
                  />
                </Field>
                <Button type="submit" appearance="primary" disabled={busy}>
                  {copy.savePassword}
                </Button>
              </FieldGroup>
            </form>
          )}
        </section>
      )}
    </div>
  )
}

async function downloadHistoryItem(item: RemoteHistoryItem, signal: AbortSignal) {
  const response = await fetch(`/api/v1/history/${encodeURIComponent(item.eventId)}/download`, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  signal.throwIfAborted()
  if (!response.ok) await parseJsonResponse(response)
  const blob = await response.blob()
  signal.throwIfAborted()
  const disposition = response.headers.get('content-disposition') ?? ''
  const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  const plainName = disposition.match(/filename="([^"]*)"/i)?.[1]
  const fileName = encodedName
    ? decodeURIComponent(encodedName)
    : plainName || item.fileName || 'download'
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
