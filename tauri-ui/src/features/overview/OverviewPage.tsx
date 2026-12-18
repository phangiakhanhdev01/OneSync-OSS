import { useLayoutEffect, useState, useRef } from 'react'
import {
  Plus as AddRegular,
  Eye as EyeRegular,
  EyeOff as EyeOffRegular,
  History as HistoryRegular,
} from 'lucide-react'
import {
  Badge,
  Button,
  CardPreview,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  ProgressBar,
  Spinner,
  Text,
  Tooltip,
} from '@/components/primitives'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import overviewSyncBanner from '@/assets/overview-sync-banner.jpg'
import { t, type SupportedLocale } from '@/i18n'
import {
  isDesktopRuntime,
  type DashboardStats,
  type HistoryItem,
  type ProfileSummary,
  type SyncProgressEvent,
} from '@/services/desktop'

export type MetricLoadState = 'loading' | 'ready' | 'unavailable'

export function OverviewPage({
  locale,
  formatLocale,
  recentEvents,
  recentHistoryFailed,
  dashboardStats,
  dashboardStatsLoadState,
  profiles,
  profilesLoadState,
  profileCount,
  runningCount,
  syncProgress,
  onAdd,
  onViewProfiles,
  onViewHistory,
}: {
  locale: 'en' | 'vi'
  formatLocale: string | undefined
  recentEvents: HistoryItem[] | null
  recentHistoryFailed: boolean
  dashboardStats: DashboardStats | null
  dashboardStatsLoadState: MetricLoadState
  profiles: ProfileSummary[]
  profilesLoadState: MetricLoadState
  profileCount: number
  runningCount: number
  syncProgress: SyncProgressEvent[]
  onAdd: () => void
  onViewProfiles: () => void
  onViewHistory: () => void
}) {
  const [expandedActivityPaths, setExpandedActivityPaths] = useState<Set<string>>(() => new Set())
  const [activityPathPlacements, setActivityPathPlacements] = useState<
    Map<string, 'above' | 'below'>
  >(() => new Map())
  const activityPathTriggers = useRef(new Map<string, HTMLElement>())

  useLayoutEffect(() => {
    if (expandedActivityPaths.size === 0) return
    const scroller = [...activityPathTriggers.current.values()][0]?.closest('.page-content')
    let timer: ReturnType<typeof setTimeout> | undefined

    const anchorOpenPaths = () => {
      const next = new Map<string, 'above' | 'below'>()
      for (const event of recentEvents ?? []) {
        if (!expandedActivityPaths.has(event.eventId)) continue
        const trigger = activityPathTriggers.current.get(event.eventId)
        const filePath = getActivityFilePath(event)
        if (!trigger || !filePath) continue
        keepActivityPathTriggerVisible(trigger)
        next.set(event.eventId, measureActivityPathPlacement(trigger, filePath))
      }
      setActivityPathPlacements((current) => {
        if ([...next].every(([id, placement]) => current.get(id) === placement)) return current
        return new Map([...current, ...next])
      })
    }

    anchorOpenPaths()
    // Tablet chrome animates the scroll region's size, which can clamp its scroll
    // position and move the trigger after the initial placement measurement.
    const observer =
      scroller && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            clearTimeout(timer)
            timer = setTimeout(anchorOpenPaths, 40)
          })
        : null
    if (scroller) observer?.observe(scroller)
    return () => {
      observer?.disconnect()
      clearTimeout(timer)
    }
  }, [expandedActivityPaths, recentEvents])

  const activeProgress = [...syncProgress]
    .reverse()
    .find((event) => ['started', 'scanning', 'copying'].includes(event.phase))
  const watchingProgress = [...syncProgress].reverse().find((event) => event.phase === 'watching')
  const statusProgress = activeProgress ?? watchingProgress
  const activeProfileName = statusProgress
    ? (profiles.find((profile) => profile.id === statusProgress.profileId)?.name ??
      t(locale, 'overview.sync_profile_unknown'))
    : null
  const latestEvent = recentEvents?.[0] ?? null
  const latestMessage = latestEvent ? formatRecentActivity(latestEvent, locale) : null
  const statusHeading =
    activeProfileName ??
    latestEvent?.syncName ??
    latestEvent?.syncId ??
    (latestEvent ? t(locale, 'overview.latest_result') : null)
  const otherRunningCount = statusProgress ? Math.max(runningCount - 1, 0) : 0
  const statusMessage = activeProgress
    ? activeProgress.total && activeProgress.total > 0
      ? t(locale, 'overview.sync_progress_total', {
          phase: t(locale, `profile.sync_phase_${activeProgress.phase}`),
          processed: (activeProgress.processed ?? activeProgress.scanned).toLocaleString(
            formatLocale,
          ),
          total: activeProgress.total.toLocaleString(formatLocale),
          copied: activeProgress.copied.toLocaleString(formatLocale),
        })
      : t(locale, 'overview.sync_progress_scanning', {
          phase: t(locale, `profile.sync_phase_${activeProgress.phase}`),
          scanned: activeProgress.scanned.toLocaleString(formatLocale),
          copied: activeProgress.copied.toLocaleString(formatLocale),
        })
    : watchingProgress
      ? t(locale, 'overview.profile_monitoring')
      : runningCount > 0
        ? t(
            locale,
            runningCount === 1
              ? 'overview.profiles_monitoring_one'
              : 'overview.profiles_monitoring_many',
            { count: runningCount.toLocaleString(formatLocale) },
          )
        : latestEvent
          ? (latestMessage ?? t(locale, `history.filters_${latestEvent.level ?? 'info'}`))
          : recentHistoryFailed
            ? t(locale, 'overview.sync_status_unavailable')
            : recentEvents === null
              ? t(
                  locale,
                  isDesktopRuntime() ? 'overview.sync_status_loading' : 'overview.sync_preview',
                )
              : t(locale, 'overview.sync_idle')
  const statusBadgeColor = activeProgress
    ? 'informative'
    : watchingProgress || runningCount > 0
      ? 'success'
      : latestEvent?.level === 'error'
        ? 'danger'
        : latestEvent?.level === 'warning'
          ? 'warning'
          : latestEvent?.level === 'success'
            ? 'success'
            : latestEvent
              ? 'informative'
              : 'subtle'
  const statusAnnouncement = activeProgress
    ? t(locale, 'overview.sync_stage_announcement', {
        profile: activeProfileName ?? t(locale, 'overview.sync_profile_unknown'),
        phase: t(locale, `profile.sync_phase_${activeProgress.phase}`),
      })
    : watchingProgress
      ? t(locale, 'overview.sync_stage_announcement', {
          profile: activeProfileName ?? t(locale, 'overview.sync_profile_unknown'),
          phase: t(locale, 'profile.sync_phase_watching'),
        })
      : runningCount > 0
        ? t(
            locale,
            runningCount === 1
              ? 'overview.profiles_monitoring_one'
              : 'overview.profiles_monitoring_many',
            { count: runningCount.toLocaleString(formatLocale) },
          )
        : ''
  const needsFirstProfile =
    profilesLoadState === 'ready' &&
    profileCount === 0 &&
    !statusProgress &&
    !latestEvent &&
    runningCount === 0
  return (
    <section className="overview-page">
      {needsFirstProfile ? (
        <Card
          className="overview-sync-card overview-sync-card--first-run min-h-0! p-4!"
          role="group"
          aria-label={t(locale, 'overview.sync_status_aria')}
        >
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="grid min-w-0 gap-1">
              <h2 className="text-sm font-semibold">{t(locale, 'profile.empty_title')}</h2>
              <p className="text-sm text-muted-foreground">{t(locale, 'overview.sync_idle')}</p>
            </div>
            <Button
              appearance="primary"
              icon={<AddRegular />}
              disabled={!isDesktopRuntime()}
              onClick={onAdd}
            >
              {t(locale, 'button.add_profile')}
            </Button>
          </div>
        </Card>
      ) : (
        <Card
          className={`overview-sync-card overview-sync-card--${statusBadgeColor}`}
          data-orientation="horizontal"
          role="group"
          aria-label={t(locale, 'overview.sync_status_aria')}
        >
          <CardPreview className="overview-sync-card__preview">
            <img className="overview-sync-card__banner" src={overviewSyncBanner} alt="" />
          </CardPreview>
          <CardContent className="overview-sync-card__content">
            <CardHeader className="overview-sync-card__header">
              {statusHeading && (
                <CardTitle className="overview-sync-card__label font-semibold" data-text-size={300}>
                  {statusHeading}
                </CardTitle>
              )}
              <CardDescription className="overview-sync-card__copy grid gap-1 min-w-0 text-card-foreground">
                <Text block size={300} className="overview-sync-card__message">
                  {statusMessage}
                </Text>
                {!activeProgress && !watchingProgress && runningCount > 0 && (
                  <Text block size={200} className="overview-sync-card__context">
                    {t(
                      locale,
                      runningCount === 1
                        ? 'overview.profiles_monitoring_one'
                        : 'overview.profiles_monitoring_many',
                      {
                        count: runningCount.toLocaleString(formatLocale),
                      },
                    )}
                  </Text>
                )}
              </CardDescription>
              <CardAction>
                <div className="overview-sync-card__status flex items-center gap-2">
                  {activeProgress && (
                    <Spinner size="tiny" aria-label={t(locale, 'status.syncing')} />
                  )}
                  <Badge appearance="tint" color={statusBadgeColor} size="medium">
                    {activeProgress
                      ? t(locale, 'status.syncing')
                      : watchingProgress || runningCount > 0
                        ? t(locale, 'status.monitoring')
                        : latestEvent
                          ? t(locale, 'overview.latest_result')
                          : t(locale, 'status.idle')}
                  </Badge>
                </div>
              </CardAction>
            </CardHeader>
            {activeProgress && (
              <ProgressBar
                className="overview-sync-card__progress"
                aria-label={t(locale, 'overview.sync_progress_aria', {
                  name: activeProfileName ?? t(locale, 'overview.sync_profile_unknown'),
                })}
                color={(activeProgress.errors ?? 0) > 0 ? 'warning' : 'brand'}
                max={activeProgress.total || undefined}
                value={
                  activeProgress.total
                    ? Math.min(
                        activeProgress.processed ?? activeProgress.scanned,
                        activeProgress.total,
                      )
                    : undefined
                }
              />
            )}
            {statusProgress && otherRunningCount > 0 && (
              <div className="overview-sync-card__other-profiles flex items-center flex-wrap [gap:--spacing(1)_--spacing(2)]">
                <Text size={200} className="overview-sync-card__context">
                  {t(
                    locale,
                    otherRunningCount === 1
                      ? 'overview.other_profiles_monitoring_one'
                      : 'overview.other_profiles_monitoring_many',
                    {
                      count: otherRunningCount.toLocaleString(formatLocale),
                    },
                  )}
                </Text>
                <Button appearance="subtle" size="small" onClick={onViewProfiles}>
                  {t(locale, 'overview.view_profiles')}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      <span
        className="visually-hidden overview-sync-announcement"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {statusAnnouncement}
      </span>

      <section className="overview-summary" aria-labelledby="overview-summary-title">
        <div className="overview-summary__header flex items-center justify-between gap-3">
          <h2 id="overview-summary-title">{t(locale, 'overview.summary')}</h2>
          {!needsFirstProfile && (
            <Button
              appearance="primary"
              icon={<AddRegular />}
              disabled={!isDesktopRuntime()}
              onClick={onAdd}
            >
              {t(locale, 'button.add_profile')}
            </Button>
          )}
        </div>
        <dl className="dashboard-metrics">
          <div className="dashboard-metric-card">
            <dt>
              <Text block size={200} weight="semibold" className="dashboard-metric__label">
                {t(locale, 'overview.profiles_running')}
              </Text>
            </dt>
            <dd>
              <DashboardMetricValue
                state={profilesLoadState}
                value={runningCount}
                locale={locale}
                formatLocale={formatLocale}
              />
            </dd>
          </div>
          <div className="dashboard-metric-card">
            <dt>
              <Text block size={200} weight="semibold" className="dashboard-metric__label">
                {t(locale, 'overview.profiles_total')}
              </Text>
            </dt>
            <dd>
              <DashboardMetricValue
                state={profilesLoadState}
                value={profileCount}
                locale={locale}
                formatLocale={formatLocale}
              />
            </dd>
          </div>
          <div className="dashboard-metric-card">
            <dt>
              <Text block size={200} weight="semibold" className="dashboard-metric__label">
                {t(locale, 'overview.files_today')}
              </Text>
            </dt>
            <dd>
              <DashboardMetricValue
                state={dashboardStatsLoadState}
                value={dashboardStats?.filesToday}
                locale={locale}
                formatLocale={formatLocale}
              />
            </dd>
          </div>
          <div className="dashboard-metric-card">
            <dt>
              <Text block size={200} weight="semibold" className="dashboard-metric__label">
                {t(locale, 'overview.files_total')}
              </Text>
            </dt>
            <dd>
              <DashboardMetricValue
                state={dashboardStatsLoadState}
                value={dashboardStats?.totalFiles}
                locale={locale}
                formatLocale={formatLocale}
              />
            </dd>
          </div>
        </dl>
      </section>

      <section className="activity-section" aria-labelledby="activity-title">
        <div className="section-heading">
          <h2 id="activity-title">{t(locale, 'overview.recent_activity')}</h2>
          <Button
            appearance="subtle"
            size="small"
            className="activity-history-link"
            onClick={onViewHistory}
          >
            {t(locale, 'overview.activity_all')}
          </Button>
        </div>
        {!isDesktopRuntime() ? (
          <Empty className="empty-activity flex-row justify-start text-start">
            <EmptyMedia variant="icon" className="empty-activity-mark m-0" aria-hidden="true">
              <HistoryRegular />
            </EmptyMedia>
            <EmptyDescription>
              <p>{t(locale, 'history.available')}</p>
            </EmptyDescription>
          </Empty>
        ) : recentHistoryFailed ? (
          <Alert variant="destructive" className="history-message border-0 bg-transparent p-0">
            <AlertDescription>{t(locale, 'history.load_failed')}</AlertDescription>
          </Alert>
        ) : recentEvents === null ? (
          <div className="history-loading" role="status">
            {t(locale, 'status.loading_history')}
          </div>
        ) : recentEvents.length === 0 ? (
          <Empty className="empty-activity flex-row justify-start text-start">
            <EmptyMedia variant="icon" className="empty-activity-mark m-0" aria-hidden="true">
              <HistoryRegular />
            </EmptyMedia>
            <EmptyHeader className="max-w-none items-start gap-0">
              <EmptyTitle>
                <h3>{t(locale, 'overview.no_activity_title')}</h3>
              </EmptyTitle>
              <EmptyDescription>
                <p>{t(locale, 'overview.no_activity_body')}</p>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ol className="recent-activity-list" aria-label={t(locale, 'overview.recent_activity')}>
            {recentEvents.slice(0, 3).map((event) => {
              const activityText = formatRecentActivity(event, locale)
              const filePath = getActivityFilePath(event)
              const activityProfileName =
                event.syncName ?? event.syncId ?? t(locale, 'history.unassigned')
              const pathExpanded = expandedActivityPaths.has(event.eventId)
              const pathPlacement = activityPathPlacements.get(event.eventId) ?? 'below'
              const setActivityPathOpen = (open: boolean) => {
                const trigger = activityPathTriggers.current.get(event.eventId)
                if (open && trigger) keepActivityPathTriggerVisible(trigger)
                const placement =
                  open && trigger && filePath
                    ? measureActivityPathPlacement(trigger, filePath)
                    : 'below'
                setExpandedActivityPaths((current) => {
                  const next = new Set(current)
                  if (open) next.add(event.eventId)
                  else next.delete(event.eventId)
                  return next
                })
                setActivityPathPlacements((current) => {
                  const next = new Map(current)
                  if (open) next.set(event.eventId, placement)
                  else next.delete(event.eventId)
                  return next
                })
              }
              return (
                <li key={event.eventId}>
                  <div className="recent-activity-main grid min-w-0 gap-1">
                    <strong>
                      {activityProfileName.length > 20 ? (
                        <Tooltip withArrow content={activityProfileName} relationship="label">
                          <span className="truncate" tabIndex={0}>
                            {activityProfileName}
                          </span>
                        </Tooltip>
                      ) : (
                        <span className="truncate">{activityProfileName}</span>
                      )}
                    </strong>
                    {activityText && (
                      <div className="recent-activity-description block min-w-0 wrap-anywhere">
                        {activityText}
                      </div>
                    )}
                    {filePath && (
                      <Tooltip withArrow content={filePath} relationship="description">
                        <span className="recent-activity-file-name truncate" tabIndex={0}>
                          {activityFileName(filePath)}
                        </span>
                      </Tooltip>
                    )}
                    {filePath && (
                      <div className="recent-activity-path-control flex items-center [gap:--spacing(1)_--spacing(2)] min-w-0">
                        <Popover
                          withArrow
                          open={pathExpanded}
                          positioning={{
                            position: pathPlacement,
                            align: 'start',
                            fallbackPositions:
                              pathPlacement === 'below'
                                ? ['above-start', 'below-end', 'above-end']
                                : ['below-start', 'above-end', 'below-end'],
                            overflowBoundaryPadding: 8,
                            autoSize: 'height',
                          }}
                          onOpenChange={(_, data) => setActivityPathOpen(data.open)}
                        >
                          <PopoverTrigger disableButtonEnhancement>
                            <Button
                              appearance="subtle"
                              size="small"
                              className="recent-activity-path-toggle"
                              onClick={() => setActivityPathOpen(!pathExpanded)}
                              data-path-placement={pathPlacement}
                              ref={(element) => {
                                if (element)
                                  activityPathTriggers.current.set(event.eventId, element)
                                else activityPathTriggers.current.delete(event.eventId)
                              }}
                              icon={pathExpanded ? <EyeOffRegular /> : <EyeRegular />}
                              aria-expanded={pathExpanded}
                            >
                              {t(
                                locale,
                                pathExpanded ? 'overview.hide_path' : 'overview.show_path',
                              )}
                            </Button>
                          </PopoverTrigger>
                          <PopoverSurface
                            className="recent-activity-full-path-popover"
                            onOpenAutoFocus={(event) => event.preventDefault()}
                          >
                            <span className="recent-activity-full-path">{filePath}</span>
                          </PopoverSurface>
                        </Popover>
                      </div>
                    )}
                  </div>
                  <time dateTime={event.time}>{formatActivityTime(event.time, formatLocale)}</time>
                </li>
              )
            })}
          </ol>
        )}
      </section>
    </section>
  )
}

function DashboardMetricValue({
  state,
  value,
  locale,
  formatLocale,
}: {
  state: MetricLoadState
  value: number | undefined
  locale: SupportedLocale
  formatLocale: string | undefined
}) {
  if (state === 'loading') {
    return <Spinner size="tiny" label={t(locale, 'overview.metric_loading')} />
  }
  if (state !== 'ready' || value === undefined) {
    return (
      <Text
        block
        size={300}
        className="dashboard-metric__value dashboard-metric__value--unavailable"
      >
        {t(locale, 'overview.metric_unavailable')}
      </Text>
    )
  }
  return (
    <Text block size={600} weight="semibold" className="dashboard-metric__value" aria-live="polite">
      {value.toLocaleString(formatLocale)}
    </Text>
  )
}

function getActivityFilePath(event: HistoryItem): string | null {
  if (event.messageKey !== 'copiedFile' && event.messageKey !== 'savedConflict') return null
  return event.filePath ?? event.detail ?? null
}

function measureActivityPathPlacement(trigger: HTMLElement, filePath: string): 'above' | 'below' {
  const surface = document.createElement('div')
  surface.className = 'recent-activity-full-path-popover'
  surface.style.position = 'fixed'
  surface.style.left = '-10000px'
  surface.style.top = '0'
  surface.style.visibility = 'hidden'
  surface.style.pointerEvents = 'none'
  surface.style.maxHeight = 'none'
  surface.style.overflow = 'visible'

  const path = document.createElement('span')
  path.className = 'recent-activity-full-path'
  path.textContent = filePath
  surface.append(path)
  document.body.append(surface)

  let requiredHeight: number
  try {
    // Allow room for the overlay padding and arrow, which the probe does not render.
    requiredHeight = surface.getBoundingClientRect().height + 40
  } finally {
    surface.remove()
  }

  const triggerBounds = trigger.getBoundingClientRect()
  const visualViewport = window.visualViewport
  const viewportTop = visualViewport?.offsetTop ?? 0
  const viewportBottom = viewportTop + (visualViewport?.height ?? window.innerHeight)
  const padding = 8
  const spaceAbove = Math.max(0, triggerBounds.top - viewportTop - padding)
  const spaceBelow = Math.max(0, viewportBottom - triggerBounds.bottom - padding)

  if (spaceBelow >= requiredHeight) return 'below'
  if (spaceAbove >= requiredHeight || spaceAbove > spaceBelow) return 'above'
  return 'below'
}

function keepActivityPathTriggerVisible(trigger: HTMLElement): void {
  const scroller = trigger.closest('.page-content')
  if (!(scroller instanceof HTMLElement)) return

  const visualViewport = window.visualViewport
  const viewportTop = visualViewport?.offsetTop ?? 0
  const viewportBottom = viewportTop + (visualViewport?.height ?? window.innerHeight)
  const statusBarTop =
    document.querySelector('.app-status-bar')?.getBoundingClientRect().top ?? viewportBottom
  const safeTop = viewportTop + 8
  const safeBottom = Math.max(safeTop, Math.min(viewportBottom - 8, statusBarTop - 8))
  const triggerBounds = trigger.getBoundingClientRect()
  const scrollDelta =
    triggerBounds.bottom > safeBottom
      ? triggerBounds.bottom - safeBottom
      : triggerBounds.top < safeTop
        ? triggerBounds.top - safeTop
        : 0
  if (scrollDelta === 0) return

  const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  scroller.scrollTop = Math.max(0, Math.min(maxScrollTop, scroller.scrollTop + scrollDelta))
}

function activityFileName(filePath: string): string {
  const normalizedPath = filePath.replace(/[\\/]+$/, '')
  return normalizedPath.split(/[\\/]/).pop() || filePath
}

function formatActivityTime(value: string, formatLocale?: string): string {
  const timestamp = new Date(value)
  return Number.isNaN(timestamp.getTime()) ? value : timestamp.toLocaleString(formatLocale)
}

function formatRecentActivity(event: HistoryItem, locale: SupportedLocale): string | null {
  if (event.messageKey === 'syncCleanupWarning')
    return t(locale, 'history.activity_cleanup_warning')
  if (event.messageKey === 'syncStreamMetadataWarning')
    return t(locale, 'history.activity_stream_metadata_warning')
  if (event.messageKey === 'syncAccessPolicyWarning')
    return t(locale, 'history.activity_access_policy_warning')
  if (event.messageKey === 'autoStartFailed') return t(locale, 'history.activity_auto_start_failed')
  if (event.messageKey === 'copiedFile') return t(locale, 'history.activity_copied_file')
  if (event.messageKey === 'savedConflict') return t(locale, 'history.activity_saved_conflict')
  if (event.messageKey === 'settingsRecovered')
    return t(locale, 'history.activity_settings_recovered')
  if (event.messageKey === 'syncFileFailed') return t(locale, 'history.activity_sync_file_failed')
  if (event.messageKey === 'syncFolderFailed')
    return t(locale, 'history.activity_sync_folder_failed')
  if (event.messageKey === 'watchLost') return t(locale, 'history.activity_watch_lost')
  if (event.messageKey === 'syncCancelled') return t(locale, 'history.activity_sync_cancelled')
  if (event.messageKey === 'syncCompletedWithErrors') {
    return t(locale, 'history.activity_sync_completed_with_errors', {
      copied: event.copied ?? 0,
      errors: event.errors ?? 0,
    })
  }
  if (event.messageKey === 'syncCompleted') {
    return t(locale, 'history.activity_sync_completed', {
      copied: event.copied ?? 0,
      skipped: event.skipped ?? 0,
    })
  }
  return event.message ?? event.detail ?? event.filePath ?? null
}
