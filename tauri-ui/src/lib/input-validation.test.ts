import { describe, expect, it } from 'vitest'
import {
  calendarDate,
  dateRange,
  desktopHistorySize,
  historyFilterDates,
  historySizeRange,
  MAX_PROFILE_PATH_LENGTH,
  pageNumber,
  profileSize,
  profileSchema,
  localDateAtStart,
  remoteHistorySize,
} from './input-validation'

describe('shared date validation', () => {
  it('uses real calendar dates and distinguishes incomplete entries from empty ranges', () => {
    expect(calendarDate.safeParse('2024-02-29').success).toBe(true)
    for (const invalid of ['0000-01-01', '2026-02-29', '2024-04-31', '15/12/', '2026-4-1']) {
      expect(calendarDate.safeParse(invalid).success).toBe(false)
    }
    expect(dateRange.safeParse({ from: '', to: '2026-02-01' }).success).toBe(true)
    expect(dateRange.safeParse({ from: '2026-02-02', to: '2026-02-01' }).success).toBe(false)
    expect(dateRange.safeParse({ from: '03/', to: '' }).success).toBe(false)
    const local = localDateAtStart('2024-02-29')!
    expect([local.getFullYear(), local.getMonth(), local.getDate(), local.getHours()]).toEqual([
      2024, 1, 29, 0,
    ])
  })

  it('restricts only query filters to the native calendar and its exclusive end date', () => {
    expect(historyFilterDates.safeParse({ from: '', to: null }).success).toBe(true)
    expect(historyFilterDates.safeParse({ from: '1000-01-01', to: '9999-12-30' }).success).toBe(
      true,
    )
    expect(historyFilterDates.safeParse({ from: '9999-12-31', to: '' }).success).toBe(true)
    expect(historyFilterDates.safeParse({ from: '0999-12-31', to: null }).success).toBe(false)
    expect(historyFilterDates.safeParse({ from: '', to: '0999-12-31' }).success).toBe(false)
    expect(historyFilterDates.safeParse({ from: null, to: '9999-12-31' }).success).toBe(false)
    expect(historyFilterDates.safeParse({ from: '2026-02-02', to: '2026-02-01' }).success).toBe(
      false,
    )
    expect(dateRange.safeParse({ from: '0001-01-01', to: '9999-12-31' }).success).toBe(true)
  })
})

describe('shared number validation', () => {
  it('keeps an empty size optional without accepting negative, incomplete or out-of-bounds numbers', () => {
    expect(profileSize.parse('')).toBe(0)
    expect(profileSize.parse('1.5')).toBe(1.5)
    expect(desktopHistorySize.parse('1.5')).toBe(1572864)
    expect(remoteHistorySize.parse('123')).toBe(123)
    for (const invalid of ['-5', '1.', '1e2', '0x20', 'Infinity'])
      expect(profileSize.safeParse(invalid).success).toBe(false)
    expect(remoteHistorySize.safeParse('1.5').success).toBe(false)
    expect(remoteHistorySize.safeParse('9007199254740992').success).toBe(false)
    expect(historySizeRange.safeParse({ min: 5, max: 4 }).success).toBe(false)
    expect(historySizeRange.safeParse({ min: null, max: 0 }).success).toBe(true)
    expect(pageNumber(20).parse('12')).toBe(12)
    expect(pageNumber(20).safeParse('0').success).toBe(false)
    expect(pageNumber(20).safeParse('21').success).toBe(false)
  })
})

describe('profile form schema', () => {
  const base = {
    name: 'Đồng bộ',
    source: 'C:\\from',
    destination: 'D:\\to',
    exclusions: '*.tmp',
    includePatterns: '',
    maxFileSizeMB: 0,
    maxConcurrentFiles: 4,
  }
  it('retains original text, accepts UNC, and rejects overlapping paths', () => {
    expect(profileSchema.parse({ ...base, name: ' spaced ' }).name).toBe(' spaced ')
    expect(profileSchema.safeParse({ ...base, source: '\\\\host\\share' }).success).toBe(true)
    expect(profileSchema.safeParse({ ...base, destination: 'C:\\FROM\\child' }).success).toBe(false)
    expect(profileSchema.safeParse({ ...base, maxFileSizeMB: -5 }).success).toBe(false)
  })

  it('compares extended Windows paths with their ordinary aliases', () => {
    const destination = '\\\\?\\C:\\FROM\\child'
    expect(profileSchema.safeParse({ ...base, destination }).success).toBe(false)
    expect(profileSchema.safeParse({ ...base, source: destination }).success).toBe(true)
    expect(profileSchema.safeParse({ ...base, destination: '\\\\?\\C:\\from ' }).success).toBe(true)
    expect(
      profileSchema.safeParse({
        ...base,
        source: '\\\\?\\UNC\\host\\share',
        destination: '\\\\host\\share\\child',
      }).success,
    ).toBe(false)
  })

  it('validates the literal path sent to the native command', () => {
    for (const source of [
      ' C:\\from',
      'C:\\from\t',
      'C:\\from'.padEnd(MAX_PROFILE_PATH_LENGTH + 1),
      '\\\\?\\C:',
      '\\\\?\\UNC',
      '\\\\?\\UNC\\host',
    ]) {
      expect(profileSchema.safeParse({ ...base, source }).success).toBe(false)
    }
    const source = '\\\\?\\Volume{01234567-89ab-cdef-0123-456789abcdef}\\folder'
    expect(profileSchema.parse({ ...base, source }).source).toBe(source)
  })
})
