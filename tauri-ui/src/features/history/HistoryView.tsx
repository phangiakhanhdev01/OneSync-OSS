import { createRefreshQueue } from '@/lib/refresh-queue'
import {
  renderDataTableCells,
  useServerDataTable,
  type DataTableColumn,
} from '@/components/data-table/data-table'
import { MaskedDateInput } from '@/components/MaskedDateInput'
import { HistoryFilterLayout } from '@/components/HistoryFilterLayout'
import { MaskedNumberInput } from '@/components/MaskedNumberInput'
import {
  calendarDate,
  dateRange,
  desktopHistorySize,
  historySizeRange,
} from '@/lib/input-validation'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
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
  Dropdown,
  Field,
  Menu,
  MenuButton,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuRadioGroup,
  MenuTrigger,
  Option,
  SearchBox,
  Spinner,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Tooltip,
} from '@/components/primitives'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { FieldError, FieldGroup } from '@/components/ui/field'
import { DropdownMenuLabel, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import {
  RotateCw as ArrowClockwiseRegular,
  ArrowDownUp as ArrowSortRegular,
  X as DismissRegular,
  Trash2 as DeleteRegular,
  Funnel as FilterFilled,
  FunnelX as FilterDismissRegular,
  Funnel as FilterRegular,
  History as HistoryRegular,
  Info as InfoRegular,
  Ellipsis as MoreHorizontalRegular,
  ExternalLink as OpenRegular,
} from 'lucide-react'
import PaginationControls from '@/components/data-table/PaginationControls'
import HelpPopover from '../../components/HelpPopover'
import TableActionPanel from '../../components/TableActionPanel'
import {
  isDesktopRuntime,
  logDiagnostic,
  onCopyActivity,
  onSyncProgress,
  openSyncedFile,
  queryHistory,
  type HistoryDeleteResult,
  type HistoryFilters,
  type HistoryItem,
  type HistoryPage,
  type HistoryQueryOptions,
  type ProfileSummary,
} from '../../services/desktop'
import { historyMessageKeys, t, type SupportedLocale } from '../../i18n'
import HistoryDeletionDialog from './HistoryDeletionDialog'

type HistoryTableDensity = 'comfortable' | 'spacious'
type HistoryColumnKey = 'time' | 'file' | 'profile' | 'status' | 'activity' | 'size' | 'details'
type ResizableHistoryColumnKey = Exclude<HistoryColumnKey, 'details'>
type ResizableHistoryColumnWidths = Record<ResizableHistoryColumnKey, number>
type HistoryFilterForm = {
  level: string | null
  syncId: string | null
  query: string
  fileQuery: string
  activityQuery: string
  from: string | null
  to: string | null
  includeUnassigned: boolean
  minSizeMb: string
  maxSizeMb: string
}

const emptyHistoryFilters: HistoryFilterForm = {
  level: null,
  syncId: null,
  query: '',
  fileQuery: '',
  activityQuery: '',
  from: null,
  to: null,
  includeUnassigned: false,
  minSizeMb: '',
  maxSizeMb: '',
}
const historyColumnMinimumWidths: Record<HistoryColumnKey, number> = {
  time: 128,
  file: 160,
  profile: 100,
  status: 96,
  activity: 132,
  size: 88,
  details: 160,
}
const resizableHistoryColumnKeys: ResizableHistoryColumnKey[] = [
  'time',
  'file',
  'profile',
  'status',
  'activity',
  'size',
]

function clampHistoryColumnWidth(key: ResizableHistoryColumnKey, width: number): number {
  return Math.min(1200, Math.max(historyColumnMinimumWidths[key], Math.round(width)))
}

function readRenderedHistoryColumnWidths(
  tableRoot: HTMLElement,
): ResizableHistoryColumnWidths | null {
  const widths = {} as ResizableHistoryColumnWidths
  for (const key of resizableHistoryColumnKeys) {
    const header = tableRoot.querySelector<HTMLElement>(`th[data-history-column="${key}"]`)
    if (!header) return null
    widths[key] = clampHistoryColumnWidth(key, header.getBoundingClientRect().width)
  }
  return widths
}

function applyRenderedHistoryColumnWidths(
  tableRoot: HTMLElement,
  widths: ResizableHistoryColumnWidths,
) {
  const table = tableRoot.querySelector<HTMLTableElement>('[data-slot=table]')
  if (!table) return
  const totalWidth = resizableHistoryColumnKeys.reduce((sum, key) => {
    const width = clampHistoryColumnWidth(key, widths[key])
    widths[key] = width
    tableRoot.style.setProperty(`--history-width-${key}`, `${width}px`)
    return sum + width
  }, 0)
  tableRoot.style.setProperty('--history-table-width', `${totalWidth}px`)
  tableRoot.dataset.historyResized = 'true'
  table.style.width = `max(${totalWidth}px, 100%)`
  table.style.minWidth = `${totalWidth}px`
  table.style.tableLayout = 'fixed'
}

function clearRenderedHistoryColumnWidths(tableRoot: HTMLElement) {
  for (const key of resizableHistoryColumnKeys) {
    tableRoot.style.removeProperty(`--history-width-${key}`)
  }
  tableRoot.style.removeProperty('--history-table-width')
  tableRoot.removeAttribute('data-history-resized')
  const table = tableRoot.querySelector<HTMLTableElement>('[data-slot=table]')
  table?.style.removeProperty('width')
  table?.style.removeProperty('min-width')
  table?.style.removeProperty('table-layout')
}

function readStoredHistoryColumnWidths(): Partial<Record<HistoryColumnKey, number>> {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem('onesync.ui.historyColumnWidths') ?? '{}',
    ) as Record<string, unknown>
    return Object.fromEntries(
      Object.entries(historyColumnMinimumWidths).flatMap(([key, minimum]) => {
        const width = parsed[key]
        return typeof width === 'number' &&
          Number.isFinite(width) &&
          width >= minimum &&
          width <= 1200
          ? [[key, Math.round(width)]]
          : []
      }),
    ) as Partial<Record<HistoryColumnKey, number>>
  } catch {
    return {}
  }
}

function readStoredHistoryDensity(): HistoryTableDensity {
  try {
    return window.localStorage.getItem('onesync.ui.historyDensity') === 'spacious'
      ? 'spacious'
      : 'comfortable'
  } catch {
    return 'comfortable'
  }
}

function parseHistorySizeFilter(value: string): { valid: boolean; bytes: number | null } {
  const parsed = desktopHistorySize.safeParse(value)
  return { valid: parsed.success, bytes: parsed.success ? parsed.data : null }
}

function validSizeRange(
  min: ReturnType<typeof parseHistorySizeFilter>,
  max: ReturnType<typeof parseHistorySizeFilter>,
) {
  return (
    min.valid && max.valid && historySizeRange.safeParse({ min: min.bytes, max: max.bytes }).success
  )
}

const desktopHistoryColumns = [
  ['time', 'history.time', 'time', 'time'],
  ['file', 'history.file', 'filePath', 'filePath'],
  ['details', 'history.details', null, null],
  ['profile', 'history.profile', 'syncName', 'syncName'],
  ['status', 'history.status', 'level', 'level'],
  ['activity', 'history.activity', 'message', 'message'],
  ['size', 'history.size', 'bytes', 'bytes'],
] as const satisfies ReadonlyArray<
  readonly [HistoryColumnKey, Parameters<typeof t>[1], string | null, keyof HistoryItem | null]
>

const desktopHistoryColumnForSort = (key: string) =>
  desktopHistoryColumns.find(([, , sort]) => sort === key)?.[0] ?? 'time'

function HistoryView({
  profiles,
  locale,
  formatLocale,
  onHistoryChanged,
}: {
  profiles: ProfileSummary[]
  locale: SupportedLocale
  formatLocale: string | null
  onHistoryChanged: () => void
}) {
  const [filters, setFilters] = useState<HistoryFilterForm>(emptyHistoryFilters)
  const [filterDraft, setFilterDraft] = useState<HistoryFilterForm>(emptyHistoryFilters)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [tableDensity, setTableDensity] = useState<HistoryTableDensity>(readStoredHistoryDensity)
  const [historyColumnWidths, setHistoryColumnWidths] = useState(readStoredHistoryColumnWidths)
  const [sortKey, setSortKey] = useState('time')
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc')
  const [sortDraft, setSortDraft] = useState({ key: 'time', direction: 'desc' as 'asc' | 'desc' })
  const [openTablePanel, setOpenTablePanel] = useState<'filter' | 'sort' | null>(null)
  const liveRefresh = useRef<ReturnType<typeof createRefreshQueue> | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [result, setResult] = useState<HistoryPage | null>(null)
  const [isLoading, setIsLoading] = useState(isDesktopRuntime())
  const [hasError, setHasError] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteResult, setDeleteResult] = useState<HistoryDeleteResult | null>(null)
  const [openFileFailed, setOpenFileFailed] = useState(false)
  const [selectedHistoryItem, setSelectedHistoryItem] = useState<HistoryItem | null>(null)
  const [swipedHistoryEventId, setSwipedHistoryEventId] = useState<string | null>(null)
  const [swipeTrackingEventId, setSwipeTrackingEventId] = useState<string | null>(null)
  const swipeGesture = useRef<{
    eventId: string
    pointerId: number
    startX: number
    startY: number
    axis: 'unknown' | 'horizontal' | 'vertical'
  } | null>(null)
  const suppressRowClick = useRef(false)
  const historyPageRef = useRef<HTMLElement>(null)
  const historyActionsTrigger = useRef<HTMLButtonElement>(null)
  const [isCompactTable, setIsCompactTable] = useState(
    () => window.matchMedia?.('(max-width: 760px)').matches ?? false,
  )
  const [hasCoarsePointer, setHasCoarsePointer] = useState(
    () => window.matchMedia?.('(any-pointer: coarse)').matches ?? false,
  )

  const columns = useMemo<DataTableColumn<HistoryItem>[]>(
    () =>
      desktopHistoryColumns.map(([id, label, , accessor]) => ({
        id,
        label: t(locale, label),
        accessor: accessor ?? undefined,
        minSize: historyColumnMinimumWidths[id],
      })),
    [locale],
  )
  const table = useServerDataTable({
    rows: result?.items,
    columns,
    getRowId: (item) => item.eventId,
    pagination: { pageIndex: page - 1, pageSize },
    pageCount: result?.totalPages ?? 0,
    sorting: { id: desktopHistoryColumnForSort(sortKey), desc: sortDirection === 'desc' },
    filter: filters,
    widths: historyColumnWidths,
    hiddenColumns: isCompactTable
      ? { profile: false, status: false, activity: false, size: false }
      : { details: false },
    onFilterChange: setFilters,
    onSortingChange: ({ id, desc }) => {
      const key = desktopHistoryColumns.find(([column]) => column === id)?.[2]
      if (!key) return
      setSortKey(key)
      setSortDirection(desc ? 'desc' : 'asc')
      setPage(1)
      setIsLoading(true)
    },
    onPageChange: changePage,
    onPageSizeChange: (size) => {
      setPageSize(size)
      setPage(1)
      setIsLoading(true)
    },
    onWidthChange: setHistoryColumnWidths,
  })
  const minSizeFilter = parseHistorySizeFilter(filters.minSizeMb)
  const maxSizeFilter = parseHistorySizeFilter(filters.maxSizeMb)
  const draftMinSizeFilter = parseHistorySizeFilter(filterDraft.minSizeMb)
  const draftMaxSizeFilter = parseHistorySizeFilter(filterDraft.maxSizeMb)
  const invalidDateRange = !dateRange.safeParse(filters).success
  const invalidSizeRange = !validSizeRange(minSizeFilter, maxSizeFilter)
  const invalidDraftFrom = Boolean(
    filterDraft.from && !calendarDate.safeParse(filterDraft.from).success,
  )
  const invalidDraftTo = Boolean(filterDraft.to && !calendarDate.safeParse(filterDraft.to).success)
  const invalidDraftDateRange = !dateRange.safeParse(filterDraft).success
  const invalidDraftSizeRange = !validSizeRange(draftMinSizeFilter, draftMaxSizeFilter)
  const entryLocale = formatLocale ?? Intl.DateTimeFormat().resolvedOptions().locale
  const hasActiveFilters = Boolean(
    filters.level ||
    filters.syncId ||
    filters.query.length > 0 ||
    filters.fileQuery.length > 0 ||
    filters.activityQuery.length > 0 ||
    filters.from ||
    filters.to ||
    filters.includeUnassigned ||
    filters.minSizeMb ||
    filters.maxSizeMb,
  )
  const hasDraftFilters = Boolean(
    filterDraft.level ||
    filterDraft.syncId ||
    filterDraft.query.length > 0 ||
    filterDraft.fileQuery.length > 0 ||
    filterDraft.activityQuery.length > 0 ||
    filterDraft.from ||
    filterDraft.to ||
    filterDraft.includeUnassigned ||
    filterDraft.minSizeMb ||
    filterDraft.maxSizeMb,
  )
  const hasCompleteHistoryColumnWidths = resizableHistoryColumnKeys.every((key) =>
    Number.isFinite(historyColumnWidths[key]),
  )
  const historyTableWidth = hasCompleteHistoryColumnWidths
    ? resizableHistoryColumnKeys.reduce(
        (sum, key) => sum + Math.round(historyColumnWidths[key] ?? historyColumnMinimumWidths[key]),
        0,
      )
    : null
  const historyColumnStyle = (
    isCompactTable
      ? {}
      : {
          ...Object.fromEntries(
            Object.entries(historyColumnWidths).map(([key, width]) => [
              `--history-width-${key}`,
              `${width}px`,
            ]),
          ),
          ...(historyTableWidth === null
            ? {}
            : { '--history-table-width': `${historyTableWidth}px` }),
        }
  ) as CSSProperties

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

  function persistColumnWidths(widths: ResizableHistoryColumnWidths, tableRoot: HTMLElement) {
    const next = Object.fromEntries(
      resizableHistoryColumnKeys.map((key) => [key, clampHistoryColumnWidth(key, widths[key])]),
    ) as ResizableHistoryColumnWidths
    applyRenderedHistoryColumnWidths(tableRoot, next)
    table.setColumnSizing(next)
    try {
      window.localStorage.setItem('onesync.ui.historyColumnWidths', JSON.stringify(next))
    } catch {}
  }

  function resizeColumnByPointer(key: HistoryColumnKey, event: ReactPointerEvent<HTMLSpanElement>) {
    if (isCompactTable) return
    const tableRoot = event.currentTarget.closest<HTMLElement>('.history-table-scroll')
    if (!tableRoot || key === 'details') return
    const startingWidths = readRenderedHistoryColumnWidths(tableRoot)
    if (!startingWidths) return

    if (event.pointerType !== 'touch') event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* Pointer capture is optional for synthesized touch input. */
    }
    const startX = event.clientX
    const startWidth = startingWidths[key]
    applyRenderedHistoryColumnWidths(tableRoot, startingWidths)
    const pointerId = event.pointerId
    let finalWidths = { ...startingWidths }
    let finished = false
    const updateWidth = (clientX: number) => {
      finalWidths = {
        ...finalWidths,
        [key]: clampHistoryColumnWidth(key, startWidth + clientX - startX),
      }
      applyRenderedHistoryColumnWidths(tableRoot, finalWidths)
    }
    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      updateWidth(moveEvent.clientX)
    }
    const finish = (upEvent?: PointerEvent) => {
      if (finished || (upEvent && upEvent.pointerId !== pointerId)) return
      if (upEvent?.type === 'pointerup') updateWidth(upEvent.clientX)
      finished = true
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', onWindowBlur)
      persistColumnWidths(finalWidths, tableRoot)
    }
    const onWindowBlur = () => finish()
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', onWindowBlur)
  }

  function resizeColumnByKeyboard(
    key: HistoryColumnKey,
    event: ReactKeyboardEvent<HTMLSpanElement>,
  ) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const tableRoot = event.currentTarget.closest<HTMLElement>('.history-table-scroll')
    if (!tableRoot || key === 'details') return
    const currentWidths = readRenderedHistoryColumnWidths(tableRoot)
    if (!currentWidths) return
    event.preventDefault()
    const current = currentWidths[key]
    currentWidths[key] = clampHistoryColumnWidth(
      key,
      current + (event.key === 'ArrowRight' ? 16 : -16),
    )
    persistColumnWidths(currentWidths, tableRoot)
  }

  function resizeColumnByStep(key: ResizableHistoryColumnKey, delta: number) {
    const tableRoot = historyPageRef.current?.querySelector<HTMLElement>('.history-table-scroll')
    const widths = tableRoot ? readRenderedHistoryColumnWidths(tableRoot) : null
    if (!tableRoot || !widths) return
    widths[key] = clampHistoryColumnWidth(key, widths[key] + delta)
    persistColumnWidths(widths, tableRoot)
  }

  function startHistoryRowSwipe(eventId: string, event: ReactPointerEvent<HTMLTableRowElement>) {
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

  function startHistoryTouchGesture(eventId: string, event: React.TouchEvent<HTMLTableRowElement>) {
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

  function moveHistoryTouchGesture(event: React.TouchEvent<HTMLTableRowElement>) {
    const gesture = swipeGesture.current
    const touch = event.touches[0]
    if (!gesture || gesture.pointerId !== -1 || !touch) return
    const deltaX = Math.abs(touch.clientX - gesture.startX)
    const deltaY = Math.abs(touch.clientY - gesture.startY)
    if (Math.max(deltaX, deltaY) < 8) return
    gesture.axis = deltaX > deltaY * 1.25 ? 'horizontal' : 'vertical'
  }

  function finishHistoryTouchGesture(event: React.TouchEvent<HTMLTableRowElement>) {
    const gesture = swipeGesture.current
    const touch = event.changedTouches[0]
    if (!gesture || gesture.pointerId !== -1 || !touch) return
    const deltaX = touch.clientX - gesture.startX
    if (gesture.axis === 'horizontal' && Math.abs(deltaX) >= 44) {
      setSwipedHistoryEventId(deltaX < 0 ? gesture.eventId : null)
      suppressRowClick.current = true
      window.setTimeout(() => {
        suppressRowClick.current = false
      }, 500)
    }
    swipeGesture.current = null
    setSwipeTrackingEventId(null)
  }

  function moveHistoryRowSwipe(event: ReactPointerEvent<HTMLTableRowElement>) {
    const gesture = swipeGesture.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const deltaX = Math.abs(event.clientX - gesture.startX)
    const deltaY = Math.abs(event.clientY - gesture.startY)
    if (Math.max(deltaX, deltaY) < 8) return
    gesture.axis = deltaX > deltaY * 1.25 ? 'horizontal' : 'vertical'
  }

  function finishHistoryRowSwipe(event: ReactPointerEvent<HTMLTableRowElement>) {
    const gesture = swipeGesture.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const deltaX = event.clientX - gesture.startX
    if (gesture.axis === 'horizontal' && Math.abs(deltaX) >= 44) {
      setSwipedHistoryEventId(deltaX < 0 ? gesture.eventId : null)
      suppressRowClick.current = true
      window.setTimeout(() => {
        suppressRowClick.current = false
      }, 500)
    }
    swipeGesture.current = null
    setSwipeTrackingEventId(null)
  }

  function openHistoryDetails(item: HistoryItem) {
    window.getSelection()?.removeAllRanges()
    setSwipedHistoryEventId(null)
    setSelectedHistoryItem(item)
  }

  useEffect(() => {
    const historyPage = historyPageRef.current
    if (!historyPage) return

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width
        if (width !== undefined && width > 0) setIsCompactTable(width < 760)
      })
      observer.observe(historyPage)
      const initialWidth = historyPage.getBoundingClientRect().width
      if (initialWidth > 0) setIsCompactTable(initialWidth < 760)
      return () => observer.disconnect()
    }

    const mediaQuery =
      typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 760px)') : null
    if (!mediaQuery) return

    const updateLayout = () => setIsCompactTable(mediaQuery.matches)
    const usesEventListener = typeof mediaQuery.addEventListener === 'function'
    updateLayout()
    if (usesEventListener) mediaQuery.addEventListener('change', updateLayout)
    else mediaQuery.addListener(updateLayout)
    return () => {
      if (usesEventListener) mediaQuery.removeEventListener('change', updateLayout)
      else mediaQuery.removeListener(updateLayout)
    }
  }, [])

  useLayoutEffect(() => {
    if (!isCompactTable) return
    const tableRoot = historyPageRef.current?.querySelector<HTMLElement>('.history-table-scroll')
    if (tableRoot) clearRenderedHistoryColumnWidths(tableRoot)
  }, [isCompactTable])

  useEffect(() => {
    try {
      window.localStorage.setItem('onesync.ui.historyDensity', tableDensity)
    } catch {}
  }, [tableDensity])

  useEffect(() => {
    if (!isDesktopRuntime()) return
    if (invalidDateRange || invalidSizeRange) {
      return
    }

    let active = true
    const queue = createRefreshQueue(async () => {
      const localizedMessageKeys = historyMessageKeys(locale, filters.query)
      const localizedActivityMessageKeys = historyMessageKeys(locale, filters.activityQuery)
      const historyFilters: HistoryFilters = {
        level: filters.level,
        syncId: filters.syncId,
        query: filters.query,
        from: filters.from,
        to: filters.to,
        ...(filters.fileQuery.trim() ? { fileQuery: filters.fileQuery.trim() } : {}),
        ...(filters.activityQuery.trim() ? { activityQuery: filters.activityQuery.trim() } : {}),
        ...(minSizeFilter.bytes !== null ? { minBytes: minSizeFilter.bytes } : {}),
        ...(maxSizeFilter.bytes !== null ? { maxBytes: maxSizeFilter.bytes } : {}),
        ...(localizedMessageKeys.length ? { localizedMessageKeys } : {}),
        ...(localizedActivityMessageKeys.length ? { localizedActivityMessageKeys } : {}),
      }
      const options: HistoryQueryOptions = {
        page,
        limit: pageSize,
        sortKey,
        sortDirection,
        includeUnassigned: filters.includeUnassigned,
      }
      await queryHistory(historyFilters, options)
        .then((nextResult) => {
          if (active) {
            setResult(nextResult)
            setHasError(false)
          }
        })
        .catch(() => {
          if (active) setHasError(true)
        })
        .finally(() => {
          if (active) setIsLoading(false)
        })
    })
    liveRefresh.current = queue
    queue.schedule(filters.query || filters.fileQuery || filters.activityQuery ? 180 : 0)
    return () => {
      active = false
      queue.dispose()
      liveRefresh.current = null
    }
  }, [
    filters,
    invalidDateRange,
    invalidSizeRange,
    locale,
    maxSizeFilter.bytes,
    minSizeFilter.bytes,
    page,
    pageSize,
    sortKey,
    sortDirection,
    reloadToken,
  ])

  useEffect(() => {
    if (!isDesktopRuntime()) return

    let active = true
    const disposers: (() => void)[] = []
    const register = (listener: Promise<() => void>) => {
      void Promise.resolve(listener)
        .then((dispose) => {
          if (!dispose) return
          if (active) disposers.push(dispose)
          else dispose()
        })
        .catch((error: unknown) => {
          void logDiagnostic(
            'history_live_updates',
            error instanceof Error ? (error.stack ?? error.message) : String(error),
          )
        })
    }
    const scheduleHistoryRefresh = () => {
      if (active) liveRefresh.current?.schedule()
    }
    register(onCopyActivity(scheduleHistoryRefresh))
    register(
      onSyncProgress((event) => {
        if (
          ['completed', 'cancelled', 'failed'].includes(event.phase) ||
          (event.watchersDegraded ?? 0) > 0
        ) {
          scheduleHistoryRefresh()
        }
      }),
    )

    return () => {
      active = false
      disposers.forEach((dispose) => dispose())
    }
  }, [])

  function updateFilterDraft(updates: Partial<HistoryFilterForm>) {
    setFilterDraft((current) => ({ ...current, ...updates }))
  }

  function applyFilters(close: () => void) {
    if (invalidDraftDateRange || invalidDraftSizeRange) return
    table.setGlobalFilter({ ...filterDraft, query: filters.query })
    setPage(1)
    setIsLoading(true)
    setHasError(false)
    close()
  }

  function clearFilters(close: () => void) {
    table.setGlobalFilter(emptyHistoryFilters)
    setFilterDraft(emptyHistoryFilters)
    setPage(1)
    setIsLoading(true)
    setHasError(false)
    close()
  }

  function applySort(close: () => void) {
    table.setSorting([
      { id: desktopHistoryColumnForSort(sortDraft.key), desc: sortDraft.direction === 'desc' },
    ])
    close()
  }

  function resetSort(close: () => void) {
    const defaults = { key: 'time', direction: 'desc' as const }
    setSortDraft(defaults)
    table.setSorting([{ id: desktopHistoryColumnForSort(defaults.key), desc: true }])
    close()
  }

  function historyHeader(
    label: string,
    columnKey: HistoryColumnKey,
    sorted: false | 'asc' | 'desc',
  ) {
    return (
      <TableHeaderCell
        key={columnKey}
        data-history-column={columnKey}
        aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined}
      >
        <div className="history-column-header">
          <span className="history-column-header__label">{label}</span>
          {!isCompactTable && (
            <span
              className="history-column-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label={t(locale, 'history.resize_column', { column: label })}
              aria-valuemin={historyColumnMinimumWidths[columnKey]}
              aria-valuemax={1200}
              aria-valuenow={historyColumnWidths[columnKey]}
              tabIndex={0}
              onPointerDown={(event) => resizeColumnByPointer(columnKey, event)}
              onKeyDown={(event) => resizeColumnByKeyboard(columnKey, event)}
            />
          )}
          {!isCompactTable && hasCoarsePointer && columnKey !== 'details' && (
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <MenuButton
                  className="history-column-adjust-menu onesync-touch-target"
                  appearance="subtle"
                  icon={<MoreHorizontalRegular />}
                  aria-label={t(locale, 'history.resize_menu_aria', { column: label })}
                />
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  <MenuItem onClick={() => resizeColumnByStep(columnKey, -16)}>
                    {t(locale, 'history.resize_narrower')}
                  </MenuItem>
                  <MenuItem onClick={() => resizeColumnByStep(columnKey, 16)}>
                    {t(locale, 'history.resize_wider')}
                  </MenuItem>
                </MenuList>
              </MenuPopover>
            </Menu>
          )}
        </div>
      </TableHeaderCell>
    )
  }

  function changePage(nextPage: number) {
    if (invalidDateRange || invalidSizeRange) return
    const lastPage = Math.max(result?.totalPages ?? 1, 1)
    const boundedPage = Math.min(Math.max(Math.floor(nextPage), 1), lastPage)
    setPage(boundedPage)
    setIsLoading(true)
    const tableScroll = document.querySelector('.history-table-scroll')
    if (tableScroll) tableScroll.scrollTop = 0
  }

  async function handleOpenFile(filePath: string) {
    setOpenFileFailed(false)
    try {
      await openSyncedFile(filePath)
    } catch {
      setOpenFileFailed(true)
    }
  }

  if (!isDesktopRuntime()) {
    return (
      <Empty className="empty-page grid p-0">
        <EmptyHeader>
          <EmptyMedia className="empty-page-mark mb-0 grid" aria-hidden="true">
            <HistoryRegular />
          </EmptyMedia>
          <EmptyTitle>
            <h2>{t(locale, 'history.available')}</h2>
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }

  const sortOptions: Array<[string, string]> = [
    ['time', t(locale, 'history.time')],
    ['filePath', t(locale, 'history.file')],
    ['syncName', t(locale, 'history.profile')],
    ['level', t(locale, 'history.status')],
    ['message', t(locale, 'history.activity')],
    ['bytes', t(locale, 'history.size')],
  ]
  function changeHistorySearch(query: string) {
    table.setGlobalFilter((current: HistoryFilterForm) => ({ ...current, query }))
    setFilterDraft((current) => ({ ...current, query }))
    setPage(1)
    setIsLoading(true)
    setHasError(false)
  }
  const filterFields = (
    <HistoryFilterLayout
      className="history-filter-fields"
      dateLabel={t(locale, 'history.filter_date_range')}
      dates={
        <>
          <Field
            label={t(locale, 'history.from')}
            validationMessage={
              invalidDraftFrom ? t(locale, 'history.filter_invalid_date') : undefined
            }
          >
            <MaskedDateInput
              locale={entryLocale}
              calendarLabel={t(locale, 'history.open_calendar') + ': ' + t(locale, 'history.from')}
              value={filterDraft.from ?? ''}
              onValueChange={(value) => updateFilterDraft({ from: value || null })}
            />
          </Field>
          <Field
            label={t(locale, 'history.to')}
            validationMessage={
              invalidDraftTo ? t(locale, 'history.filter_invalid_date') : undefined
            }
          >
            <MaskedDateInput
              locale={entryLocale}
              calendarLabel={t(locale, 'history.open_calendar') + ': ' + t(locale, 'history.to')}
              value={filterDraft.to ?? ''}
              onValueChange={(value) => updateFilterDraft({ to: value || null })}
            />
          </Field>
          {invalidDraftDateRange && !invalidDraftFrom && !invalidDraftTo && (
            <FieldError className="history-filter-validation col-span-full">
              {t(locale, 'history.filter_invalid_date_range')}
            </FieldError>
          )}
        </>
      }
      scope={
        <>
          <Field label={t(locale, 'history.profile')}>
            <Dropdown
              aria-label={t(locale, 'history.profile_filter_aria')}
              value={
                profiles.find((profile) => profile.id === filterDraft.syncId)?.name ??
                t(locale, 'history.filters_all_profiles')
              }
              selectedOptions={filterDraft.syncId ? [filterDraft.syncId] : ['all']}
              onOptionSelect={(_, data) =>
                updateFilterDraft({
                  syncId: data.optionValue && data.optionValue !== 'all' ? data.optionValue : null,
                  includeUnassigned:
                    data.optionValue === 'all' ? false : filterDraft.includeUnassigned,
                })
              }
            >
              <Option value="all">{t(locale, 'history.filters_all_profiles')}</Option>
              {profiles.map((profile) => (
                <Option key={profile.id} value={profile.id}>
                  {profile.name}
                </Option>
              ))}
            </Dropdown>
          </Field>
          <Field label={t(locale, 'history.status')}>
            <Dropdown
              aria-label={t(locale, 'history.status_filter_aria')}
              value={
                filterDraft.level
                  ? t(locale, `history.filters_${filterDraft.level}`)
                  : t(locale, 'history.filters_all_statuses')
              }
              selectedOptions={[filterDraft.level ?? 'all']}
              onOptionSelect={(_, data) =>
                updateFilterDraft({
                  level: data.optionValue && data.optionValue !== 'all' ? data.optionValue : null,
                })
              }
            >
              <Option value="all">{t(locale, 'history.filters_all_statuses')}</Option>
              <Option value="success">{t(locale, 'history.filters_success')}</Option>
              <Option value="warning">{t(locale, 'history.filters_warning')}</Option>
              <Option value="error">{t(locale, 'history.filters_error')}</Option>
              <Option value="info">{t(locale, 'history.filters_info')}</Option>
            </Dropdown>
          </Field>
          {filterDraft.syncId && (
            <div className="history-profile-filter__unassigned col-span-full">
              <div className="history-profile-filter__unassigned-label">
                <span>{t(locale, 'history.include_unassigned')}</span>
                <HelpPopover
                  label={t(locale, 'dialog.help_for', {
                    label: t(locale, 'history.include_unassigned'),
                  })}
                  description={t(locale, 'history.include_unassigned_help')}
                />
              </div>
              <Switch
                aria-label={t(locale, 'history.include_unassigned')}
                checked={filterDraft.includeUnassigned}
                onChange={(_, data) => updateFilterDraft({ includeUnassigned: data.checked })}
              />
            </div>
          )}
        </>
      }
      advancedLabel={t(locale, 'history.advanced_filters')}
      advancedCount={
        [
          filterDraft.fileQuery,
          filterDraft.activityQuery,
          filterDraft.minSizeMb,
          filterDraft.maxSizeMb,
        ].filter(Boolean).length
      }
      advancedError={
        invalidDraftSizeRange
          ? t(
              locale,
              !draftMinSizeFilter.valid || !draftMaxSizeFilter.valid
                ? 'history.filter_invalid_size'
                : 'history.filter_invalid_size_range',
            )
          : undefined
      }
      advanced={
        <>
          <Field label={t(locale, 'history.file')}>
            <SearchBox
              aria-label={t(locale, 'history.file_filter_aria')}
              clearLabel={t(locale, 'history.clear_search')}
              onClear={() => updateFilterDraft({ fileQuery: '' })}
              placeholder={t(locale, 'history.file_filter_placeholder')}
              maxLength={1024}
              value={filterDraft.fileQuery}
              onChange={(_, data) => updateFilterDraft({ fileQuery: data.value })}
            />
          </Field>
          <Field label={t(locale, 'history.activity')}>
            <SearchBox
              aria-label={t(locale, 'history.activity_filter_aria')}
              clearLabel={t(locale, 'history.clear_search')}
              onClear={() => updateFilterDraft({ activityQuery: '' })}
              placeholder={t(locale, 'history.activity_filter_placeholder')}
              maxLength={1024}
              value={filterDraft.activityQuery}
              onChange={(_, data) => updateFilterDraft({ activityQuery: data.value })}
            />
          </Field>
          <Field
            label={t(locale, 'history.filter_min_size')}
            validationMessage={
              !draftMinSizeFilter.valid ? t(locale, 'history.filter_invalid_size') : undefined
            }
            validationState={!draftMinSizeFilter.valid ? 'error' : undefined}
          >
            <MaskedNumberInput
              min={0}
              locale={entryLocale}
              placeholder={t(locale, 'history.filter_size_placeholder')}
              value={filterDraft.minSizeMb}
              onValueChange={(value) => updateFilterDraft({ minSizeMb: value })}
            />
          </Field>
          <Field
            label={t(locale, 'history.filter_max_size')}
            validationMessage={
              !draftMaxSizeFilter.valid || invalidDraftSizeRange
                ? t(
                    locale,
                    !draftMaxSizeFilter.valid
                      ? 'history.filter_invalid_size'
                      : 'history.filter_invalid_size_range',
                  )
                : undefined
            }
            validationState={
              !draftMaxSizeFilter.valid || invalidDraftSizeRange ? 'error' : undefined
            }
          >
            <MaskedNumberInput
              min={0}
              locale={entryLocale}
              placeholder={t(locale, 'history.filter_size_placeholder')}
              value={filterDraft.maxSizeMb}
              onValueChange={(value) => updateFilterDraft({ maxSizeMb: value })}
            />
          </Field>
        </>
      }
    />
  )

  return (
    <section
      ref={historyPageRef}
      className={`history-page history-page--${tableDensity}`}
      data-history-density={tableDensity}
      data-history-compact={isCompactTable ? 'true' : 'false'}
      aria-label={t(locale, 'history.title')}
    >
      <header className="topbar history-toolbar">
        <div className="topbar-title">
          <h1>{t(locale, 'nav.history')}</h1>
        </div>
        <SearchBox
          className="history-toolbar__search"
          aria-label={t(locale, 'history.search_aria')}
          clearLabel={t(locale, 'history.clear_search')}
          onClear={() => changeHistorySearch('')}
          placeholder={t(
            locale,
            isCompactTable ? 'history.search_short' : 'history.search_placeholder',
          )}
          maxLength={1024}
          value={filters.query}
          onChange={(_, data) => changeHistorySearch(data.value)}
        />
        <div
          className="history-toolbar__table-actions"
          role="group"
          aria-label={t(locale, 'history.toolbar_aria')}
        >
          <TableActionPanel
            active={hasActiveFilters}
            closeLabel={t(locale, 'button.close')}
            compact={isCompactTable}
            icon={hasActiveFilters ? <FilterFilled /> : <FilterRegular />}
            iconOnly={isCompactTable}
            kind="filter"
            label={t(locale, 'history.filter')}
            open={openTablePanel === 'filter'}
            onOpenChange={(open) => {
              if (open) {
                setFilterDraft(filters)
                setOpenTablePanel('filter')
              } else if (openTablePanel === 'filter') {
                setOpenTablePanel(null)
              }
            }}
            actions={(close) => (
              <>
                <Button
                  appearance="secondary"
                  icon={<FilterDismissRegular />}
                  disabled={!hasActiveFilters && !hasDraftFilters}
                  onClick={() => clearFilters(close)}
                >
                  {t(locale, 'history.clear_filters')}
                </Button>
                <Button appearance="primary" onClick={() => applyFilters(close)}>
                  {t(locale, 'history.apply_filters')}
                </Button>
              </>
            )}
          >
            {() => filterFields}
          </TableActionPanel>
          <TableActionPanel
            compact={isCompactTable}
            icon={<ArrowSortRegular />}
            iconOnly={isCompactTable}
            kind="sort"
            label={t(locale, 'history.sort')}
            open={openTablePanel === 'sort'}
            onOpenChange={(open) => {
              if (open) {
                setSortDraft({ key: sortKey, direction: sortDirection })
                setOpenTablePanel('sort')
              } else if (openTablePanel === 'sort') {
                setOpenTablePanel(null)
              }
            }}
            closeLabel={t(locale, 'button.close')}
            active={sortKey !== 'time' || sortDirection !== 'desc'}
            actions={(close) => (
              <>
                <Button appearance="secondary" onClick={() => resetSort(close)}>
                  {t(locale, 'history.reset_sort')}
                </Button>
                <Button appearance="primary" onClick={() => applySort(close)}>
                  {t(locale, 'history.apply_sort')}
                </Button>
              </>
            )}
          >
            {() => (
              <FieldGroup className="history-sort-fields grid">
                <Field label={t(locale, 'history.sort_by')}>
                  <Dropdown
                    aria-label={t(locale, 'history.sort_by')}
                    value={
                      sortOptions.find(([key]) => key === sortDraft.key)?.[1] ?? sortOptions[0]?.[1]
                    }
                    selectedOptions={[sortDraft.key]}
                    onOptionSelect={(_, data) => {
                      if (data.optionValue)
                        setSortDraft((current) => ({ ...current, key: data.optionValue! }))
                    }}
                  >
                    {sortOptions.map(([key, label]) => (
                      <Option key={key} value={key}>
                        {label}
                      </Option>
                    ))}
                  </Dropdown>
                </Field>
                <Field label={t(locale, 'history.sort_direction')}>
                  <Dropdown
                    aria-label={t(locale, 'history.sort_direction')}
                    value={t(
                      locale,
                      sortDraft.direction === 'asc' ? 'history.ascending' : 'history.descending',
                    )}
                    selectedOptions={[sortDraft.direction]}
                    onOptionSelect={(_, data) => {
                      if (data.optionValue === 'asc' || data.optionValue === 'desc') {
                        setSortDraft((current) => ({
                          ...current,
                          direction: data.optionValue as 'asc' | 'desc',
                        }))
                      }
                    }}
                  >
                    <Option value="asc">{t(locale, 'history.ascending')}</Option>
                    <Option value="desc">{t(locale, 'history.descending')}</Option>
                  </Dropdown>
                </Field>
              </FieldGroup>
            )}
          </TableActionPanel>
          <Menu
            checkedValues={{ historyView: [tableDensity] }}
            onCheckedValueChange={(_, data) => {
              if (data.name !== 'historyView') return
              const selected = data.checkedItems[0]
              if (selected === 'comfortable' || selected === 'spacious') setTableDensity(selected)
            }}
          >
            <MenuTrigger>
              <Button
                ref={historyActionsTrigger}
                className="history-toolbar__more onesync-touch-target"
                appearance="secondary"
                icon={<MoreHorizontalRegular />}
                aria-label={t(locale, 'history.more_actions')}
                title={t(locale, 'history.more_actions')}
              />
            </MenuTrigger>
            <MenuPopover
              onCloseAutoFocus={(event) => {
                if (deleteDialogOpen) event.preventDefault()
              }}
            >
              <DropdownMenuLabel>{t(locale, 'history.table_view_aria')}</DropdownMenuLabel>
              <MenuRadioGroup name="historyView">
                <MenuItemRadio value="comfortable">
                  {t(locale, 'history.view_comfortable')}
                </MenuItemRadio>
                <MenuItemRadio value="spacious">{t(locale, 'history.view_spacious')}</MenuItemRadio>
              </MenuRadioGroup>
              <DropdownMenuSeparator />
              <MenuItem
                icon={<DeleteRegular aria-hidden="true" />}
                disabled={
                  isLoading ||
                  invalidDateRange ||
                  invalidSizeRange ||
                  !result ||
                  (!hasActiveFilters && result.summary.events === 0)
                }
                onSelect={() => {
                  setDeleteResult(null)
                  setDeleteDialogOpen(true)
                }}
              >
                {t(locale, 'history.clear')}
              </MenuItem>
            </MenuPopover>
          </Menu>
        </div>
      </header>

      {deleteResult && (
        <div className="history-message" role="status">
          <div>{t(locale, 'history.delete_success', { count: deleteResult.deleted })}</div>
          {deleteResult.legacyCleanup === 'retainedUnverified' && (
            <div>{t(locale, 'history.delete_legacy_retained')}</div>
          )}
          {deleteResult.legacyCleanup === 'retainedOutsideSelection' && (
            <div>{t(locale, 'history.delete_legacy_outside_selection')}</div>
          )}
          {deleteResult.legacyCleanup === 'failed' && (
            <div>{t(locale, 'history.delete_legacy_cleanup_failed')}</div>
          )}
        </div>
      )}
      {openFileFailed && (
        <Alert variant="destructive" className="history-message border-0 bg-transparent p-0">
          <AlertDescription>{t(locale, 'history.open_file_failed')}</AlertDescription>
        </Alert>
      )}

      {result && !hasError && !isLoading && (
        <div className="history-summary" aria-live="polite">
          {result.items.length > 0 && (
            <span className="history-summary__range">
              <span className="sr-only">
                {t(locale, 'history.item_range', {
                  first: formatHistoryNumber(result.firstItem, formatLocale),
                  last: formatHistoryNumber(result.lastItem, formatLocale),
                  total: formatHistoryNumber(result.summary.events, formatLocale),
                })}
              </span>
              <span aria-hidden="true">
                {formatHistoryNumber(result.firstItem, formatLocale)}–
                {formatHistoryNumber(result.lastItem, formatLocale)} /{' '}
                {formatHistoryNumber(result.summary.events, formatLocale)}
              </span>
            </span>
          )}
          <span>
            {t(locale, 'history.summary_files', {
              count: formatHistoryNumber(result.summary.files, formatLocale),
            })}
          </span>
          <span>
            {t(
              locale,
              result.summary.files > 0 && result.summary.unknownByteFiles === result.summary.files
                ? 'history.summary_copied_unknown'
                : result.summary.unknownByteFiles > 0
                  ? 'history.summary_copied_partial'
                  : 'history.summary_copied',
              {
                value: formatBytes(result.summary.bytes, formatLocale),
                count: formatHistoryNumber(result.summary.unknownByteFiles ?? 0, formatLocale),
              },
            )}
          </span>
          <span>
            {t(locale, 'history.summary_issues', {
              count: formatHistoryNumber(result.summary.issues, formatLocale),
            })}
          </span>
        </div>
      )}

      {hasError ? (
        <Alert
          className="history-message flex flex-none has-data-[slot=alert-action]:pr-4"
          variant="destructive"
        >
          <AlertDescription>{t(locale, 'history.load_failed')}</AlertDescription>
          <AlertAction className="static">
            <Button
              appearance="secondary"
              icon={<ArrowClockwiseRegular />}
              onClick={() => {
                setIsLoading(true)
                setHasError(false)
                setReloadToken((current) => current + 1)
              }}
            >
              {t(locale, 'button.retry')}
            </Button>
          </AlertAction>
        </Alert>
      ) : isLoading && !result ? (
        <div className="history-loading">
          <Spinner label={t(locale, 'status.loading_history')} />
        </div>
      ) : result?.items.length === 0 ? (
        <Empty className="history-message flex-none p-0" role="status">
          <EmptyHeader>
            <EmptyDescription>
              {t(locale, hasActiveFilters ? 'history.no_filter_results' : 'history.no_events')}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div
          className="history-table-scroll"
          data-history-resized={
            !isCompactTable && hasCompleteHistoryColumnWidths ? 'true' : undefined
          }
          style={historyColumnStyle}
        >
          <Table aria-label={t(locale, 'history.table_aria')} data-table-engine="tanstack">
            <TableHeader>
              <TableRow>
                {table
                  .getHeaderGroups()[0]
                  ?.headers.map(({ column }) =>
                    historyHeader(
                      String(column.columnDef.header),
                      column.id as HistoryColumnKey,
                      column.getIsSorted(),
                    ),
                  )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => {
                const item = row.original
                const filePath = item.filePath ?? null
                const profileName = item.syncName ?? item.syncId ?? t(locale, 'history.unassigned')
                const canOpenFile = filePath !== null && isOpenableHistoryFile(item)
                const shownFilePath = filePath ? historyFileName(filePath) : ''
                const profileNameContent =
                  isCompactTable || tableDensity === 'spacious' ? (
                    <span className="history-profile-name-wrap">{profileName}</span>
                  ) : profileName.length > 16 ? (
                    <Tooltip withArrow content={profileName} relationship="label">
                      <span className="truncate" tabIndex={0}>
                        {profileName}
                      </span>
                    </Tooltip>
                  ) : (
                    <span className="truncate">{profileName}</span>
                  )
                const filePathPreview = !filePath ? null : canOpenFile ? (
                  <Tooltip withArrow content={filePath} relationship="description">
                    <Button
                      appearance="subtle"
                      className={`onesync-touch-target history-file-open${tableDensity === 'spacious' ? ' history-file-open--wrap' : ''}`}
                      icon={<OpenRegular />}
                      aria-label={t(locale, 'history.open_file_aria', { path: filePath })}
                      onClick={() => void handleOpenFile(filePath)}
                    >
                      <span
                        className={`history-file-path-label${tableDensity === 'spacious' ? ' history-file-path-label--wrap' : ' truncate'}`}
                      >
                        {shownFilePath}
                      </span>
                    </Button>
                  </Tooltip>
                ) : isCompactTable ? (
                  <Tooltip withArrow content={filePath} relationship="label">
                    <span className="history-file-path-label truncate">{shownFilePath}</span>
                  </Tooltip>
                ) : (
                  <Tooltip withArrow content={filePath} relationship="description">
                    <Button
                      appearance="subtle"
                      className={`history-file-open${tableDensity === 'spacious' ? ' history-file-open--wrap' : ''}`}
                      aria-label={`${t(locale, 'history.open_details')}: ${shownFilePath}`}
                      onClick={() => openHistoryDetails(item)}
                    >
                      <span
                        className={`history-file-path-label${tableDensity === 'spacious' ? ' history-file-path-label--wrap' : ' truncate'}`}
                      >
                        {shownFilePath}
                      </span>
                    </Button>
                  </Tooltip>
                )
                const statusColor =
                  item.level === 'error'
                    ? 'danger'
                    : item.level === 'warning'
                      ? 'warning'
                      : item.level === 'success'
                        ? 'success'
                        : 'informative'
                const statusLabel = t(locale, `history.filters_${item.level ?? 'info'}`)
                const activityLabel = formatHistoryActivity(item, locale, formatLocale ?? undefined)
                const sizeLabel =
                  item.bytes == null
                    ? t(locale, 'history.unknown_size')
                    : formatBytes(item.bytes, formatLocale ?? undefined)
                const activityContent = (
                  <span className="history-mobile-details__item">
                    <span className="visually-hidden">{t(locale, 'history.activity')}: </span>
                    {activityLabel}
                  </span>
                )
                const sizeContent = (
                  <span className="history-mobile-details__size">
                    <span className="visually-hidden">{t(locale, 'history.size')}: </span>
                    {sizeLabel}
                  </span>
                )
                const openRow = (event: ReactMouseEvent<HTMLTableRowElement>) => {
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
                }
                return (
                  <TableRow
                    key={row.id}
                    className={isCompactTable ? 'history-row--touch' : undefined}
                    data-swipe-open={swipedHistoryEventId === item.eventId ? 'true' : undefined}
                    data-swipe-tracking={swipeTrackingEventId === item.eventId ? 'true' : undefined}
                    onClick={openRow}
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
                          <time dateTime={item.time} className="history-time-cell">
                            <HistoryTimestamp
                              compact={isCompactTable}
                              value={item.time}
                              formatLocale={formatLocale ?? undefined}
                            />
                          </time>
                        </TableCell>
                      ),
                      file: () => (
                        <TableCell data-history-column="file" className="history-file-cell">
                          {filePath && (
                            <div className="history-file-content">{filePathPreview}</div>
                          )}
                        </TableCell>
                      ),
                      details: () => (
                        <TableCell data-history-column="details" className="history-mobile-details">
                          {swipedHistoryEventId === item.eventId ? (
                            <div className="history-mobile-details__swipe-actions">
                              <Button
                                appearance="secondary"
                                className="onesync-touch-target"
                                icon={<InfoRegular />}
                                aria-label={t(locale, 'history.open_details')}
                                data-history-row-action="true"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  openHistoryDetails(item)
                                }}
                              />
                              {canOpenFile && filePath && (
                                <Button
                                  appearance="secondary"
                                  className="onesync-touch-target"
                                  icon={<OpenRegular />}
                                  aria-label={t(locale, 'history.open_file_aria', {
                                    path: filePath,
                                  })}
                                  data-history-row-action="true"
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    void handleOpenFile(filePath)
                                  }}
                                />
                              )}
                              <Button
                                appearance="subtle"
                                className="onesync-touch-target"
                                icon={<DismissRegular />}
                                aria-label={t(locale, 'button.close')}
                                data-history-row-action="true"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  setSwipedHistoryEventId(null)
                                }}
                              />
                            </div>
                          ) : (
                            <div className="history-mobile-details__items">
                              <span className="history-mobile-details__item">
                                <span className="visually-hidden">
                                  {t(locale, 'history.profile')}:{' '}
                                </span>
                                {profileNameContent}
                              </span>
                              <span className="history-mobile-details__status">
                                <span className="visually-hidden">
                                  {t(locale, 'history.status')}:{' '}
                                </span>
                                <Badge appearance="tint" color={statusColor} size="small">
                                  <span className="history-mobile-details__status-label">
                                    {statusLabel}
                                  </span>
                                </Badge>
                                {tableDensity === 'comfortable' ? (
                                  <Tooltip withArrow content={sizeLabel} relationship="description">
                                    {sizeContent}
                                  </Tooltip>
                                ) : (
                                  sizeContent
                                )}
                              </span>
                              {activityContent}
                              <Button
                                appearance="subtle"
                                className="history-mobile-details__open onesync-touch-target"
                                icon={<InfoRegular />}
                                aria-label={t(locale, 'history.open_details')}
                                data-history-row-action="true"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  openHistoryDetails(item)
                                }}
                              />
                            </div>
                          )}
                        </TableCell>
                      ),
                      profile: () => (
                        <TableCell data-history-column="profile" className="history-profile-cell">
                          {profileNameContent}
                        </TableCell>
                      ),
                      status: () => (
                        <TableCell data-history-column="status">
                          <Badge appearance="tint" color={statusColor} size="small">
                            {statusLabel}
                          </Badge>
                        </TableCell>
                      ),
                      activity: () => (
                        <TableCell data-history-column="activity">{activityLabel}</TableCell>
                      ),
                      size: () => (
                        <TableCell data-history-column="size" className="history-size-cell">
                          {sizeLabel}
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

      {result && (
        <div className="history-pagination">
          <span className="history-item-range" aria-live="polite" aria-atomic="true">
            <span className="history-item-range__full">
              {t(locale, 'history.item_range', {
                first: formatHistoryNumber(result.firstItem, formatLocale),
                last: formatHistoryNumber(result.lastItem, formatLocale),
                total: formatHistoryNumber(result.summary.events, formatLocale),
              })}
            </span>
            <span className="history-item-range__compact" aria-hidden="true">
              {formatHistoryNumber(result.firstItem, formatLocale)}–
              {formatHistoryNumber(result.lastItem, formatLocale)} /{' '}
              {formatHistoryNumber(result.summary.events, formatLocale)}
            </span>
          </span>
          <div className="history-pagination__controls">
            <Dropdown
              aria-label={t(locale, 'history.page_size_aria')}
              className="history-pagination__page-size"
              disabled={invalidDateRange || invalidSizeRange}
              value={String(pageSize)}
              selectedOptions={[String(pageSize)]}
              onOptionSelect={(_, data) => {
                const nextSize = Number(data.optionValue)
                if (![25, 50, 100].includes(nextSize) || nextSize === pageSize) return
                table.setPageSize(nextSize)
              }}
            >
              {[25, 50, 100].map((size) => (
                <Option key={size} value={String(size)} text={String(size)}>
                  {t(locale, 'history.files_rows', { value: size })}
                </Option>
              ))}
            </Dropdown>
            {result.totalPages > 1 && (
              <PaginationControls
                ariaLabel={t(locale, 'pagination.controls_aria')}
                currentPage={table.state.pagination.pageIndex + 1}
                pageCount={table.getPageCount()}
                locale={locale}
                formatLocale={formatLocale}
                disabled={isLoading || invalidDateRange || invalidSizeRange}
                onPageChange={(nextPage) => table.setPageIndex(nextPage - 1)}
              />
            )}
          </div>
        </div>
      )}
      <HistoryDeletionDialog
        open={deleteDialogOpen}
        locale={locale}
        formatLocale={entryLocale}
        onClose={() => setDeleteDialogOpen(false)}
        returnFocusRef={historyActionsTrigger}
        onDeleted={(result) => {
          setDeleteResult(result)
          setPage(1)
          setIsLoading(true)
          setReloadToken((current) => current + 1)
          onHistoryChanged()
        }}
      />
      <Dialog
        open={selectedHistoryItem !== null}
        onOpenChange={(_, data) => {
          if (!data.open) setSelectedHistoryItem(null)
        }}
      >
        <DialogSurface className="history-details-surface">
          <DialogBody>
            <div className="onesync-dialog-title-row history-details-title-row">
              <DialogTitle
                action={
                  <Button
                    appearance="subtle"
                    className="onesync-dialog-close-button onesync-touch-target"
                    icon={<DismissRegular />}
                    aria-label={t(locale, 'button.close')}
                    onClick={() => setSelectedHistoryItem(null)}
                  />
                }
              >
                {t(locale, 'history.details_title')}
              </DialogTitle>
            </div>
            {selectedHistoryItem && (
              <DialogContent className="history-details-content">
                <dl className="history-details-list">
                  <div>
                    <dt>{t(locale, 'history.time')}</dt>
                    <dd>
                      {formatHistoryTime(selectedHistoryItem.time, formatLocale ?? undefined)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t(locale, 'history.profile')}</dt>
                    <dd>
                      {selectedHistoryItem.syncName ??
                        selectedHistoryItem.syncId ??
                        t(locale, 'history.unassigned')}
                    </dd>
                  </div>
                  <div>
                    <dt>{t(locale, 'history.status')}</dt>
                    <dd>{t(locale, `history.filters_${selectedHistoryItem.level ?? 'info'}`)}</dd>
                  </div>
                  <div>
                    <dt>{t(locale, 'history.activity')}</dt>
                    <dd>
                      {formatHistoryActivity(
                        selectedHistoryItem,
                        locale,
                        formatLocale ?? undefined,
                      ) || t(locale, 'history.unknown_activity')}
                    </dd>
                  </div>
                  {selectedHistoryItem.filePath && (
                    <div>
                      <dt>{t(locale, 'history.file')}</dt>
                      <dd>{selectedHistoryItem.filePath}</dd>
                    </div>
                  )}
                  <div>
                    <dt>{t(locale, 'history.size')}</dt>
                    <dd>
                      {selectedHistoryItem.bytes == null
                        ? t(locale, 'history.unknown_size')
                        : formatBytes(selectedHistoryItem.bytes, formatLocale ?? undefined)}
                    </dd>
                  </div>
                </dl>
              </DialogContent>
            )}
            <DialogActions>
              {selectedHistoryItem?.filePath && isOpenableHistoryFile(selectedHistoryItem) && (
                <Button
                  appearance="secondary"
                  icon={<OpenRegular />}
                  className="onesync-touch-target"
                  onClick={() => void handleOpenFile(selectedHistoryItem.filePath!)}
                >
                  {t(locale, 'history.open_file')}
                </Button>
              )}
              <Button
                appearance="primary"
                className="onesync-touch-target"
                onClick={() => setSelectedHistoryItem(null)}
              >
                {t(locale, 'button.close')}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </section>
  )
}

function isOpenableHistoryFile(item: HistoryItem) {
  return (
    item.filePath != null &&
    item.isImported !== true &&
    item.level === 'success' &&
    item.operation === 'copy' &&
    (item.messageKey === 'copiedFile' || item.messageKey === 'savedConflict')
  )
}

function HistoryTimestamp({
  compact,
  value,
  formatLocale,
}: {
  compact: boolean
  value: string
  formatLocale?: string
}) {
  if (!compact) return formatHistoryTime(value, formatLocale)
  const timestamp = new Date(value)
  if (Number.isNaN(timestamp.getTime())) return value
  return (
    <>
      <span className="block">{timestamp.toLocaleDateString(formatLocale)}</span>{' '}
      <span className="block">{timestamp.toLocaleTimeString(formatLocale)}</span>
    </>
  )
}

function formatHistoryTime(value: string, formatLocale?: string): string {
  const timestamp = new Date(value)
  return Number.isNaN(timestamp.getTime()) ? value : timestamp.toLocaleString(formatLocale)
}

function historyFileName(filePath: string): string {
  const normalizedPath = filePath.replace(/[\\/]+$/, '')
  return normalizedPath.split(/[\\/]/).pop() || filePath
}

function formatHistoryActivity(
  item: HistoryPage['items'][number],
  locale: SupportedLocale,
  formatLocale?: string,
): string {
  if (item.messageKey === 'syncCleanupWarning') return t(locale, 'history.activity_cleanup_warning')
  if (item.messageKey === 'syncStreamMetadataWarning')
    return t(locale, 'history.activity_stream_metadata_warning')
  if (item.messageKey === 'syncAccessPolicyWarning')
    return t(locale, 'history.activity_access_policy_warning')
  if (item.messageKey === 'autoStartFailed') return t(locale, 'history.activity_auto_start_failed')
  if (item.messageKey === 'copiedFile') return t(locale, 'history.activity_copied_file')
  if (item.messageKey === 'savedConflict') return t(locale, 'history.activity_saved_conflict')
  if (item.messageKey === 'settingsRecovered')
    return t(locale, 'history.activity_settings_recovered')
  if (item.messageKey === 'syncFileFailed') return t(locale, 'history.activity_sync_file_failed')
  if (item.messageKey === 'syncFolderFailed')
    return t(locale, 'history.activity_sync_folder_failed')
  if (item.messageKey === 'watchLost') return t(locale, 'history.activity_watch_lost')
  if (item.messageKey === 'syncCancelled') return t(locale, 'history.activity_sync_cancelled')
  if (item.messageKey === 'syncCompletedWithErrors') {
    return t(locale, 'history.activity_sync_completed_with_errors', {
      copied: formatHistoryNumber(item.copied ?? 0, formatLocale),
      errors: formatHistoryNumber(item.errors ?? 0, formatLocale),
    })
  }
  if (item.messageKey === 'syncCompleted') {
    return t(locale, 'history.activity_sync_completed', {
      copied: formatHistoryNumber(item.copied ?? 0, formatLocale),
      skipped: formatHistoryNumber(item.skipped ?? 0, formatLocale),
    })
  }
  return item.message ?? item.messageKey ?? item.detail ?? ''
}

function formatHistoryNumber(value: number, formatLocale?: string | null): string {
  return historyNumberFormatter(formatLocale).format(value)
}

function formatBytes(bytes: number, formatLocale?: string | null): string {
  const safeBytes = Number.isFinite(bytes) ? Math.max(0, bytes) : 0
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const unitIndex =
    safeBytes < 1024
      ? 0
      : Math.min(Math.floor(Math.log(safeBytes) / Math.log(1024)), units.length - 1)
  const value = safeBytes / 1024 ** unitIndex
  const formatted = historyNumberFormatter(formatLocale, unitIndex === 0 ? 0 : 1).format(value)
  return `${formatted} ${units[unitIndex]}`
}

function historyNumberFormatter(
  formatLocale?: string | null,
  maximumFractionDigits = 3,
): Intl.NumberFormat {
  const options: Intl.NumberFormatOptions = { maximumFractionDigits }
  try {
    return new Intl.NumberFormat(formatLocale ?? undefined, options)
  } catch {
    return new Intl.NumberFormat(undefined, options)
  }
}

export default HistoryView
