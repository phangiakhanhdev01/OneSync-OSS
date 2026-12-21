import { z } from 'zod'

export const MAX_PROFILE_NAME_LENGTH = 80
export const MAX_PROFILE_PATH_LENGTH = 32_767
export const MAX_PROFILE_PATTERN_LENGTH = 4_096
const bytesPerMegabyte = 1024 * 1024

export const calendarDate = z.iso.date().refine((value) => !value.startsWith('0000-'))
const optionalDate = z.union([calendarDate, z.literal(''), z.null()])
export const dateRange = z
  .object({ from: optionalDate, to: optionalDate })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ['to'], message: 'range' })

// history_date_bound requires years >= 1000 and advances the end date by one day.
// Deletion uses timestamps and keeps the full calendar range.
const historyFilterDate = optionalDate.refine((date) => !date || date >= '1000-01-01')
export const historyFilterDates = dateRange.safeExtend({
  from: historyFilterDate,
  to: historyFilterDate.refine((date) => date !== '9999-12-31'),
})

export function localDateAtStart(value: string): Date | null {
  const parsed = calendarDate.safeParse(value)
  if (!parsed.success) return null
  const [year, month, day] = parsed.data.split('-').map(Number)
  // setFullYear avoids the Date constructor's special handling of years 0–99.
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setHours(0, 0, 0, 0)
  return date.getDate() === day && date.getMonth() === month - 1 ? date : null
}

const decimalText = z
  .string()
  .trim()
  .regex(/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/)
  .transform(Number)
const integerText = z
  .string()
  .trim()
  .regex(/^[+-]?\d+$/)
  .transform(Number)
const nonnegativeNumber = z.number().nonnegative()
const nonnegativeInteger = z.int().nonnegative()
const emptyNumber = z
  .string()
  .trim()
  .pipe(z.literal(''))
  .transform(() => null)
export const profileSize = z.union([
  emptyNumber.transform(() => 0),
  decimalText.pipe(nonnegativeNumber),
])
export const desktopHistorySize = z.union([
  emptyNumber,
  decimalText
    .pipe(nonnegativeNumber.max(Number.MAX_SAFE_INTEGER / bytesPerMegabyte))
    .transform((megabytes) => Math.round(megabytes * bytesPerMegabyte)),
])
export const remoteHistorySize = z.union([emptyNumber, integerText.pipe(nonnegativeInteger)])
export const historySizeRange = z
  .object({ min: nonnegativeInteger.nullable(), max: nonnegativeInteger.nullable() })
  .refine(({ min, max }) => min === null || max === null || min <= max, { path: ['max'] })
export const pageNumber = (lastPage: number) => integerText.pipe(z.int().min(1).max(lastPage))
export const historyPeriod = z.enum([
  'today',
  'yesterday',
  'last7',
  'last30',
  'last90',
  'custom',
  'before',
  'all',
])
export const eventTypes = z.array(z.enum(['success', 'warning', 'error', 'info'])).min(1)

const controlCharacters = /\p{Cc}/u
const noControls = (value: string) => !controlCharacters.test(value)

function isAbsoluteProfilePath(value: string): boolean {
  const path = value.replace(/\//g, '\\')
  if (!path || path.length > MAX_PROFILE_PATH_LENGTH || !noControls(path) || /^\\\\\.\\/.test(path))
    return false
  // An incomplete extended path must not pass as a share on a server named "?".
  if (/^\\\\\?\\[a-z]:/i.test(path)) return /^\\\\\?\\[a-z]:\\/i.test(path)
  if (/^\\\\\?\\unc(?:\\|$)/i.test(path)) return /^\\\\\?\\unc\\[^\\]+\\[^\\]+(?:\\|$)/i.test(path)
  return /^[a-z]:\\/i.test(path) || /^\\\\[^\\]+\\[^\\]+(?:\\|$)/.test(path)
}

function normalizeProfilePathForOverlap(value: string): string {
  let path = value.replace(/\//g, '\\')
  // Extended Windows paths preserve trailing spaces in a folder name.
  if (!path.startsWith('\\\\?\\')) path = path.trimEnd()
  if (/^\\\\\?\\unc\\/i.test(path)) path = '\\\\' + path.slice(8)
  else if (/^\\\\\?\\[a-z]:\\/i.test(path)) path = path.slice(4)
  return path.replace(/\\+$/, '').toLowerCase()
}

const profilePath = z.string().refine(isAbsoluteProfilePath)
const profilePattern = z.string().max(MAX_PROFILE_PATTERN_LENGTH).refine(noControls)
const profileFileConcurrency = z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16)])
export const profileSchema = z
  .object({
    name: z
      .string()
      .refine(
        (value) =>
          Boolean(value.trim()) &&
          value.trim().length <= MAX_PROFILE_NAME_LENGTH &&
          noControls(value.trim()),
      ),
    source: profilePath,
    destination: profilePath,
    exclusions: profilePattern,
    includePatterns: profilePattern,
    maxFileSizeMB: nonnegativeNumber,
    maxConcurrentFiles: profileFileConcurrency,
  })
  .superRefine(({ source, destination }, context) => {
    const start = normalizeProfilePathForOverlap(source)
    const end = normalizeProfilePathForOverlap(destination)
    if (start === end || start.startsWith(end + '\\') || end.startsWith(start + '\\')) {
      context.addIssue({ code: 'custom', path: ['source'], message: 'overlap' })
    }
  })

export const fileConcurrency = profileFileConcurrency
