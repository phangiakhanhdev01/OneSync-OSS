import { z } from 'zod'
import { endOfYear, format, parseISO, setYear, startOfYear, startOfMonth } from 'date-fns'
import { de, enGB, enUS, fr, ja, vi } from 'react-day-picker/locale'
import { Calendar } from '@/components/ui/calendar'

const isoDate = z.iso.date()

const pickerLocales = { de, 'en-GB': enGB, fr, ja, vi }

function calendarLocale(locale: string) {
  if (locale === 'en-GB') return pickerLocales['en-GB']
  switch (locale.split('-')[0]) {
    case 'de':
      return pickerLocales.de
    case 'fr':
      return pickerLocales.fr
    case 'ja':
      return pickerLocales.ja
    case 'vi':
      return pickerLocales.vi
    default:
      return enUS
  }
}

export default function DatePickerCalendar({
  value,
  locale,
  min,
  max,
  onSelect,
}: {
  value?: string
  locale: string
  min?: string
  max?: string
  onSelect: (date: string) => void
}) {
  const selected = value ? parseISO(value) : undefined
  const lower = min && isoDate.safeParse(min).success ? parseISO(min) : undefined
  const upper = max && isoDate.safeParse(max).success ? parseISO(max) : undefined
  const today = new Date()
  const initial =
    selected ?? (lower && today < lower ? lower : upper && today > upper ? upper : today)
  // Text entry remains unrestricted by the navigation window. Include any
  // typed/limited date in the year dropdown instead of snapping to today.
  const startMonth = lower
    ? startOfMonth(lower)
    : startOfYear(
        setYear(today, Math.max(1, Math.min(today.getFullYear() - 100, initial.getFullYear()))),
      )
  const endMonth = upper
    ? startOfMonth(upper)
    : endOfYear(setYear(today, Math.max(today.getFullYear() + 20, initial.getFullYear())))
  return (
    <Calendar
      className="onesync-date-calendar"
      mode="single"
      required
      autoFocus
      captionLayout="dropdown"
      navLayout="after"
      locale={calendarLocale(locale)}
      labels={
        calendarLocale(locale).code === 'vi'
          ? { labelMonthDropdown: () => 'Chọn tháng', labelYearDropdown: () => 'Chọn năm' }
          : undefined
      }
      selected={selected}
      defaultMonth={initial}
      startMonth={startMonth}
      endMonth={endMonth}
      disabled={[...(lower ? [{ before: lower }] : []), ...(upper ? [{ after: upper }] : [])]}
      onSelect={(date) => {
        onSelect(format(date, 'yyyy-MM-dd'))
      }}
    />
  )
}
