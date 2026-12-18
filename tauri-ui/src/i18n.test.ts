import { describe, expect, it } from 'vitest'
import { historyMessageKeys } from './i18n'

describe('localized History search', () => {
  it('finds the stream data warning by its visible label in both languages', () => {
    expect(historyMessageKeys('en', 'additional file data')).toContain('syncStreamMetadataWarning')
    expect(historyMessageKeys('vi', 'dữ liệu bổ sung')).toContain('syncStreamMetadataWarning')
  })

  it('maps visible Vietnamese and English activity labels to message keys', () => {
    expect(historyMessageKeys('vi', 'Đã sao chép tệp')).toContain('copiedFile')
    expect(historyMessageKeys('vi', 'ĐÃ SAO CHÉP TỆP'.normalize('NFD'))).toContain('copiedFile')
    expect(historyMessageKeys('en', 'Automatic sync could not start')).toContain('autoStartFailed')
    expect(historyMessageKeys('vi', 'Không thể tự động bắt đầu đồng bộ')).toContain(
      'autoStartFailed',
    )
    expect(historyMessageKeys('en', 'Copied file')).toContain('copiedFile')
    expect(historyMessageKeys('vi', '   ')).toEqual([])
  })
})
