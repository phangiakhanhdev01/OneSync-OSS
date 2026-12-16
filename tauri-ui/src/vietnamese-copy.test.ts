import { describe, expect, it } from 'vitest'
import { t } from './i18n'
import { getRemoteCopy } from './remote/copy'

describe('Tiếng Việt OneSync', () => {
  it('mô tả đúng thao tác đóng cửa sổ', () => {
    const desktop = t('vi', 'setting.minimize_tray')
    expect(desktop).toBe('Ẩn vào khay khi đóng cửa sổ')
    expect(getRemoteCopy(true).startInTray).toBe(desktop)
  })

  it('dùng cùng cách gọi ở Desktop và LAN', () => {
    const copy = getRemoteCopy(true)
    expect(copy.administrator).toBe('Quản trị viên')
    expect(copy.standardUser).toBe('Người dùng thường')
    expect(copy.guest).toBe('Khách')
    expect(copy.guestAccessShort).toBe('Khách')
    expect(copy.comfortable).toBe(t('vi', 'history.view_comfortable'))
    expect(copy.spacious).toBe(t('vi', 'history.view_spacious'))
  })

  it('không gọi mọi hồ sơ hoạt động là đang theo dõi hoặc đang đồng bộ', () => {
    expect(getRemoteCopy(true).profileWatchingMany).toBe('{count} hồ sơ đang hoạt động.')
    expect(t('vi', 'statusbar.background_running', { count: 3 })).toBe('3 hồ sơ đang hoạt động')
  })
})

describe('Plain English OneSync', () => {
  it('describes the close action and active profiles clearly', () => {
    const copy = getRemoteCopy(false)
    expect(t('en', 'setting.minimize_tray')).toBe('Hide to tray when closing')
    expect(copy.startInTray).toBe(t('en', 'setting.minimize_tray'))
    expect(copy.profileWatchingMany).toBe('{count} active profiles.')
  })

  it('uses short names for account roles', () => {
    const copy = getRemoteCopy(false)
    expect(copy.administrator).toBe('Admin')
    expect(copy.standardUser).toBe('User')
    expect(copy.guest).toBe('Guest')
  })
})
