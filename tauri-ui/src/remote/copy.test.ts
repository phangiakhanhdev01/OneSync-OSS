import { expect, it, vi } from 'vitest'
import * as i18n from '../i18n'
import { getRemoteCopy } from './copy'

it('gets the History date-range label from shared localization in both languages', () => {
  const translate = vi.spyOn(i18n, 't').mockImplementation((locale, key) => `${locale}:${key}`)
  try {
    expect(getRemoteCopy(false).dateRangeFilter).toBe('en:history.filter_date_range')
    expect(getRemoteCopy(true).dateRangeFilter).toBe('vi:history.filter_date_range')
  } finally {
    translate.mockRestore()
  }
})
