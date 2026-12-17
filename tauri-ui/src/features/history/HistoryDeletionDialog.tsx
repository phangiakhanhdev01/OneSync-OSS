import { MaskedDateInput } from '@/components/MaskedDateInput'
import {
  calendarDate,
  dateRange,
  eventTypes,
  historyPeriod,
  localDateAtStart,
} from '@/lib/input-validation'
import type { z } from 'zod'
import { useEffect, useRef, useState } from 'react'
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Option,
} from '@/components/primitives'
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
import { FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field'
import {
  deleteHistory,
  previewHistoryDeletion,
  type HistoryDeletePreview,
  type HistoryDeleteResult,
  type HistoryDeleteScope,
  type HistoryEventType,
} from '../../services/desktop'
import { t, type SupportedLocale } from '../../i18n'
import useDestructiveButtonStyles from '../../styles/useDestructiveButtonStyles'

type DeletionPeriod = z.infer<typeof historyPeriod>

const allHistoryTypes: HistoryEventType[] = ['success', 'warning', 'error', 'info']

function nextLocalDay(value: Date): Date {
  const next = new Date(value)
  next.setDate(next.getDate() + 1)
  next.setHours(0, 0, 0, 0)
  return next
}

function scopeForDeletion(
  period: DeletionPeriod | null,
  from: string,
  to: string,
  before: string,
  types: HistoryEventType[],
): HistoryDeleteScope | null {
  if (!period || !eventTypes.safeParse(types).success) return null
  let start: Date | null = null
  let endExclusive: Date | null = null
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  if (period === 'today') {
    start = today
    endExclusive = nextLocalDay(today)
  } else if (period === 'yesterday') {
    endExclusive = today
    start = new Date(today)
    start.setDate(start.getDate() - 1)
  } else if (period === 'last7' || period === 'last30' || period === 'last90') {
    const days = Number(period.slice(4))
    start = new Date(today)
    start.setDate(start.getDate() - days + 1)
    endExclusive = nextLocalDay(today)
  } else if (period === 'custom') {
    start = localDateAtStart(from)
    const end = localDateAtStart(to)
    if (!start || !end || !dateRange.safeParse({ from, to }).success) return null
    endExclusive = nextLocalDay(end)
  } else if (period === 'before') {
    endExclusive = localDateAtStart(before)
    if (!endExclusive) return null
  }

  return {
    startMs: start?.getTime() ?? null,
    endExclusiveMs: endExclusive?.getTime() ?? null,
    types: [...types],
  }
}

export default function HistoryDeletionDialog({
  open,
  locale,
  formatLocale = Intl.DateTimeFormat().resolvedOptions().locale,
  onClose,
  onDeleted,
  returnFocusRef,
}: {
  open: boolean
  locale: SupportedLocale
  formatLocale?: string
  onClose: () => void
  onDeleted: (result: HistoryDeleteResult) => void
  returnFocusRef?: React.RefObject<HTMLButtonElement | null>
}) {
  const destructiveButtonStyles = useDestructiveButtonStyles()
  const [period, setPeriod] = useState<DeletionPeriod | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [before, setBefore] = useState('')
  const [types, setTypes] = useState<HistoryEventType[]>(allHistoryTypes)
  const [preview, setPreview] = useState<HistoryDeletePreview | null>(null)
  const previewCount = preview?.count ?? null
  const [isPreviewing, setIsPreviewing] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [failed, setFailed] = useState(false)
  const previewRequestId = useRef(0)

  useEffect(() => {
    if (open) return
    // This dialog stays mounted between sessions. Drop both completed and
    // pending previews, including when the parent closes it after deletion.
    previewRequestId.current += 1
    setPeriod(null)
    setFrom('')
    setTo('')
    setBefore('')
    setTypes(allHistoryTypes)
    setPreview(null)
    setIsPreviewing(false)
    setConfirming(false)
    setFailed(false)
  }, [open])

  async function refreshPreview(
    nextPeriod: DeletionPeriod | null,
    nextFrom: string,
    nextTo: string,
    nextBefore: string,
    nextTypes: HistoryEventType[],
  ) {
    const nextScope = scopeForDeletion(nextPeriod, nextFrom, nextTo, nextBefore, nextTypes)
    const requestId = ++previewRequestId.current
    setPreview(null)
    setFailed(false)
    if (!nextScope) {
      setIsPreviewing(false)
      return
    }

    setIsPreviewing(true)
    try {
      const result = await previewHistoryDeletion(nextScope)
      if (requestId === previewRequestId.current) setPreview(result)
    } catch {
      if (requestId === previewRequestId.current) setFailed(true)
    } finally {
      if (requestId === previewRequestId.current) setIsPreviewing(false)
    }
  }

  function changePeriod(value: string | undefined) {
    const parsed = historyPeriod.safeParse(value)
    if (!parsed.success) return
    const nextPeriod = parsed.data
    setPeriod(nextPeriod)
    setFrom('')
    setTo('')
    setBefore('')
    void refreshPreview(nextPeriod, '', '', '', types)
  }

  function changeTypes(eventType: HistoryEventType, checked: boolean) {
    const nextTypes = checked
      ? [...types, eventType]
      : types.filter((current) => current !== eventType)
    setTypes(nextTypes)
    void refreshPreview(period, from, to, before, nextTypes)
  }

  function changeDate(field: 'from' | 'to' | 'before', value: string) {
    const nextFrom = field === 'from' ? value : from
    const nextTo = field === 'to' ? value : to
    const nextBefore = field === 'before' ? value : before
    if (field === 'from') setFrom(value)
    if (field === 'to') setTo(value)
    if (field === 'before') setBefore(value)
    void refreshPreview(period, nextFrom, nextTo, nextBefore, types)
  }

  async function confirmDeletion() {
    if (!preview || preview.count === 0 || isDeleting) return
    setIsDeleting(true)
    setFailed(false)
    let result: HistoryDeleteResult
    try {
      result = await deleteHistory(preview)
    } catch {
      setFailed(true)
      return
    } finally {
      setIsDeleting(false)
    }
    setConfirming(false)
    onDeleted(result)
    onClose()
  }

  function closeDialog() {
    if (isDeleting) return
    previewRequestId.current += 1
    setConfirming(false)
    onClose()
  }

  const showPreviewFailure = failed && !confirming
  const hasInvalidDate =
    (period === 'custom' &&
      [from, to].some((date) => date && !calendarDate.safeParse(date).success)) ||
    (period === 'before' && before && !calendarDate.safeParse(before).success)
  const incompleteKey =
    types.length === 0
      ? 'history.delete_no_types'
      : hasInvalidDate
        ? 'history.filter_invalid_date'
        : period === 'custom' && (!from || !to)
          ? 'history.delete_choose_dates'
          : period === 'before' && !before
            ? 'history.delete_choose_before_date'
            : period === 'custom' && !dateRange.safeParse({ from, to }).success
              ? 'history.delete_invalid_range'
              : 'history.delete_choose_period'

  return (
    <Dialog
      open={open}
      onOpenChange={(_, data) => {
        if (!data.open) closeDialog()
      }}
    >
      <DialogSurface
        className="history-delete-surface"
        onCloseAutoFocus={(event) => {
          if (!returnFocusRef?.current?.isConnected) return
          event.preventDefault()
          returnFocusRef.current.focus()
        }}
      >
        <DialogBody className="onesync-dialog-body">
          <DialogTitle>{t(locale, 'history.delete_title')}</DialogTitle>
          <FieldGroup className="history-delete-form grid">
            <Field label={t(locale, 'history.delete_period')}>
              <Dropdown
                aria-label={t(locale, 'history.delete_period_aria')}
                value={
                  period
                    ? t(
                        locale,
                        period === 'all' ? 'history.delete_all_dates' : `history.delete_${period}`,
                      )
                    : t(locale, 'history.delete_choose_period')
                }
                selectedOptions={period ? [period] : []}
                onOptionSelect={(_, data) => changePeriod(data.optionValue)}
              >
                <Option value="today">{t(locale, 'history.delete_today')}</Option>
                <Option value="yesterday">{t(locale, 'history.delete_yesterday')}</Option>
                <Option value="last7">{t(locale, 'history.delete_last7')}</Option>
                <Option value="last30">{t(locale, 'history.delete_last30')}</Option>
                <Option value="last90">{t(locale, 'history.delete_last90')}</Option>
                <Option value="custom">{t(locale, 'history.delete_custom')}</Option>
                <Option value="before">{t(locale, 'history.delete_before')}</Option>
                <Option value="all">{t(locale, 'history.delete_all_dates')}</Option>
              </Dropdown>
            </Field>
            {period === 'custom' && (
              <FieldGroup className="history-delete-dates grid">
                <Field label={t(locale, 'history.delete_from')}>
                  <MaskedDateInput
                    locale={formatLocale}
                    calendarSide="top"
                    calendarLabel={
                      t(locale, 'history.open_calendar') + ': ' + t(locale, 'history.delete_from')
                    }
                    value={from}
                    onValueChange={(value) => changeDate('from', value)}
                  />
                </Field>
                <Field label={t(locale, 'history.delete_to')}>
                  <MaskedDateInput
                    locale={formatLocale}
                    calendarSide="top"
                    calendarLabel={
                      t(locale, 'history.open_calendar') + ': ' + t(locale, 'history.delete_to')
                    }
                    value={to}
                    onValueChange={(value) => changeDate('to', value)}
                  />
                </Field>
              </FieldGroup>
            )}
            {period === 'before' && (
              <Field label={t(locale, 'history.delete_before_date')}>
                <MaskedDateInput
                  locale={formatLocale}
                  calendarSide="top"
                  calendarLabel={
                    t(locale, 'history.open_calendar') +
                    ': ' +
                    t(locale, 'history.delete_before_date')
                  }
                  value={before}
                  onValueChange={(value) => changeDate('before', value)}
                />
              </Field>
            )}
            <FieldSet className="history-delete-types grid">
              <FieldLegend variant="label" className="mb-0 font-normal">
                {t(locale, 'history.delete_types')}
              </FieldLegend>
              {allHistoryTypes.map((eventType) => (
                <Checkbox
                  key={eventType}
                  label={t(locale, `history.filters_${eventType}`)}
                  checked={types.includes(eventType)}
                  disabled={isDeleting}
                  onChange={(_, data) => changeTypes(eventType, data.checked === true)}
                />
              ))}
            </FieldSet>
            <div
              className="history-delete-preview"
              aria-live="polite"
              role={showPreviewFailure ? 'alert' : 'status'}
            >
              {showPreviewFailure
                ? t(locale, 'history.delete_failed')
                : isPreviewing
                  ? t(locale, 'history.delete_preview_loading')
                  : previewCount === null
                    ? t(locale, incompleteKey)
                    : previewCount === 0
                      ? t(locale, 'history.delete_preview_empty')
                      : t(locale, 'history.delete_preview_count', { count: previewCount })}
            </div>
          </FieldGroup>
          <AlertDialog
            open={open && confirming}
            onOpenChange={(next) => {
              if (!isDeleting) setConfirming(next)
            }}
          >
            <DialogActions className="history-delete-actions">
              <Button appearance="secondary" onClick={closeDialog}>
                {t(locale, 'button.cancel')}
              </Button>
              <AlertDialogTrigger asChild>
                <Button
                  appearance="secondary"
                  className={destructiveButtonStyles.button}
                  data-destructive-action="true"
                  disabled={isPreviewing || previewCount === null || previewCount === 0 || failed}
                >
                  {t(locale, 'history.delete_selected')}
                </Button>
              </AlertDialogTrigger>
            </DialogActions>
            <AlertDialogContent className="history-delete-surface">
              <AlertDialogHeader>
                <AlertDialogTitle>{t(locale, 'history.delete_confirm_title')}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t(locale, 'history.delete_confirm_body', { count: previewCount ?? 0 })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              {failed && <p role="alert">{t(locale, 'history.delete_failed')}</p>}
              <AlertDialogFooter className="history-delete-actions">
                <AlertDialogCancel disabled={isDeleting}>
                  {t(locale, 'button.cancel')}
                </AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  className={destructiveButtonStyles.button}
                  data-destructive-action="true"
                  disabled={isDeleting}
                  onClick={(event) => {
                    event.preventDefault()
                    void confirmDeletion()
                  }}
                >
                  {t(locale, 'history.delete_confirm_button')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
