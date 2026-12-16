import { lazy, Suspense, useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { maskitoDate, maskitoWithDateDefaults } from '@maskito/kit'
import { useMaskito } from '@maskito/react'
import { CalendarDays } from 'lucide-react'
import { z } from 'zod'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { InputGroupButton } from '@/components/ui/input-group'
import { Input, type InputProps } from './primitives'

export type MaskedInputState = 'empty' | 'valid' | 'invalid' | 'incomplete'

type Props = Omit<InputProps, 'value' | 'onChange' | 'onInput' | 'type' | 'ref' | 'min' | 'max'> & {
  locale: string
  value: string
  onValueChange: (value: string, state: MaskedInputState) => void
  calendarLabel?: string
  calendarSide?: 'top' | 'bottom'
  min?: string
  max?: string
}

const isoParts = /^(\d{4})-(\d{2})-(\d{2})$/
const isoDate = z.iso.date()

function dateDisplay(value: string, mode: string, separator: string) {
  const parts = value.match(isoParts)
  if (!parts) return value
  const segments: Record<string, string> = { yyyy: parts[1], mm: parts[2], dd: parts[3] }
  return mode
    .split('/')
    .map((part) => segments[part])
    .join(separator)
}

function readDate(display: string, mode: string, separator: string, min?: string, max?: string) {
  if (display === '') return { next: '', state: 'empty' as const }
  const values = display.split(separator)
  const segments = mode.split('/')
  if (
    values.length < segments.length ||
    values.some((part, index) => part.length < segments[index]?.length)
  ) {
    return { next: display, state: 'incomplete' as const }
  }
  const date = Object.fromEntries(segments.map((segment, index) => [segment, values[index]]))
  const canonical = `${date.yyyy}-${date.mm}-${date.dd}`
  if (
    values.length !== segments.length ||
    canonical.startsWith('0000') ||
    !isoDate.safeParse(canonical).success ||
    (min && canonical < min) ||
    (max && canonical > max)
  ) {
    return { next: display, state: 'invalid' as const }
  }
  return { next: canonical, state: 'valid' as const }
}

function focusCalendarDay(event: Event) {
  event.preventDefault()
  // When the calendar chunk is warm, DayPicker may focus before the nested
  // Radix scope has taken over from the parent dialog. Refocus after takeover.
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget
      .querySelector<HTMLButtonElement>('[data-slot="calendar"] td[data-day] button[tabindex="0"]')
      ?.focus()
  }
  // On the first lazy load, DayPicker handles focus when it mounts.
}

const DatePickerCalendar = lazy(() => import('./DatePickerCalendar'))

export function MaskedDateInput({
  locale,
  value,
  onValueChange,
  calendarLabel,
  calendarSide = 'bottom',
  className,
  min,
  max,
  placeholder,
  disabled,
  readOnly,
  onPaste,
  ...props
}: Props) {
  const params = useMemo(() => maskitoWithDateDefaults({ locale }), [locale])
  const { mode, separator } = params
  const options = useMemo(() => {
    const date = maskitoDate(params)
    // Keep the locale's date shape, but don't let Maskito correct impossible
    // segments or clamp dates in filters/deletions.
    return {
      ...date,
      preprocessors: [
        ({ elementState, data }: Parameters<(typeof date.preprocessors)[number]>[0]) => ({
          elementState,
          data: dateDisplay(data, params.mode, params.separator),
        }),
        ...date.preprocessors.slice(0, -1),
      ],
      postprocessors: [],
    }
  }, [params])
  const mask = useMaskito({ options })
  const [calendarOpen, setCalendarOpen] = useState(false)
  // A date picker above the history deletion footer needs room for six weeks.
  // Use the existing centered calendar on shorter windows instead of flipping
  // the popup down over the deletion action.
  const calendarQuery =
    calendarSide === 'top' ? '(max-width: 1024px), (max-height: 759px)' : '(max-height: 500px)'
  const subscribeCalendarSize = useCallback(
    (change: () => void) => {
      const media = window.matchMedia?.(calendarQuery)
      media?.addEventListener('change', change)
      return () => media?.removeEventListener('change', change)
    },
    [calendarQuery],
  )
  const shortViewport = useSyncExternalStore(
    subscribeCalendarSize,
    () => window.matchMedia?.(calendarQuery).matches ?? false,
    () => false,
  )
  const [edit, setEdit] = useState(() => ({
    locale,
    source: value,
    display: dateDisplay(value, mode, separator),
    sent: value,
  }))
  if (edit.source !== value || edit.locale !== locale) {
    setEdit({
      locale,
      source: value,
      sent: value,
      display:
        edit.locale === locale && edit.sent === value
          ? edit.display
          : dateDisplay(value, mode, separator),
    })
  }

  const publish = (display: string) => {
    const { next, state } = readDate(display, mode, separator, min, max)
    setEdit({ locale, source: value, display, sent: next })
    onValueChange(next, state)
  }
  const canonical = readDate(edit.display, mode, separator, min, max)
  const trigger = (
    <InputGroupButton
      type="button"
      variant="ghost"
      size="icon-sm"
      className="onesync-touch-target onesync-calendar-trigger"
      aria-label={calendarLabel}
    >
      <CalendarDays aria-hidden="true" />
    </InputGroupButton>
  )
  const calendar = (
    <Suspense fallback={null}>
      <DatePickerCalendar
        value={canonical.state === 'valid' ? canonical.next : undefined}
        locale={locale}
        min={min}
        max={max}
        onSelect={(next) => {
          publish(dateDisplay(next, mode, separator))
          setCalendarOpen(false)
        }}
      />
    </Suspense>
  )
  const picker =
    !calendarLabel || disabled || readOnly ? undefined : shortViewport ? (
      <Dialog open={calendarOpen} onOpenChange={setCalendarOpen}>
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          data-onesync-calendar-surface=""
          className="onesync-calendar-dialog w-max max-w-[calc(100vw-16px)] overflow-visible p-0"
          onOpenAutoFocus={focusCalendarDay}
        >
          <DialogTitle className="sr-only">{calendarLabel}</DialogTitle>
          <div className="max-h-[calc(100dvh-16px)] overflow-x-hidden overflow-y-auto">
            {calendar}
          </div>
        </DialogContent>
      </Dialog>
    ) : (
      <Popover modal open={calendarOpen} onOpenChange={setCalendarOpen}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent
          aria-label={calendarLabel}
          align="end"
          side={calendarSide}
          avoidCollisions={calendarSide !== 'top'}
          collisionPadding={8}
          data-onesync-calendar-surface=""
          className="onesync-calendar-popover w-auto max-w-[calc(100vw-16px)] overflow-visible p-0"
          onOpenAutoFocus={focusCalendarDay}
        >
          <div className="max-h-(--radix-popover-content-available-height) overflow-x-hidden overflow-y-auto">
            {calendar}
          </div>
        </PopoverContent>
      </Popover>
    )

  return (
    <Input
      {...props}
      ref={mask}
      className={cn(picker && 'onesync-date-input', className)}
      type="text"
      inputMode="numeric"
      disabled={disabled}
      readOnly={readOnly}
      value={edit.display}
      placeholder={placeholder ?? mode.replaceAll('/', separator).toUpperCase()}
      contentAfter={picker ?? props.contentAfter}
      onInputCapture={(event) => {
        const input = event.currentTarget
        if (isoParts.test(input.value)) input.value = dateDisplay(input.value, mode, separator)
        props.onInputCapture?.(event)
      }}
      onInput={(event) => publish(event.currentTarget.value)}
      onPaste={(event) => {
        onPaste?.(event)
        if (event.defaultPrevented) return
        const text = event.clipboardData.getData('text').trim()
        if (!isoParts.test(text)) return
        event.preventDefault()
        publish(dateDisplay(text, mode, separator))
      }}
    />
  )
}
