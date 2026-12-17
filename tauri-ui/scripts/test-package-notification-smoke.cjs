const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function fixtureId(profiles, expected) {
  assert.equal(profiles.length, 1, 'Expected only the newly created fixture')
  const [profile] = profiles
  for (const key of ['name', 'source', 'destination']) assert.equal(profile[key], expected[key])
  assert.ok(typeof profile.id === 'string' && profile.id.length > 0, 'Missing fixture profile ID')
  return profile.id
}

async function withFixtureWatcher(id, start, work, stop) {
  try {
    await start()
    return await work()
  } finally {
    // A click can reach the app even when the driver times out waiting for it.
    await stop(id)
  }
}

async function waitForCopy(page, profileId, fileName) {
  const deadline = Date.now() + 30_000
  let history
  while (Date.now() < deadline) {
    history = await page.evaluate(
      (syncId) =>
        window.__TAURI_INTERNALS__.invoke('query_history', {
          filters: { level: null, syncId, query: '', from: null, to: null },
          options: {
            page: 1,
            limit: 100,
            sortKey: 'time',
            sortDirection: 'desc',
            includeUnassigned: false,
          },
        }),
      profileId,
    )
    if (
      history.items.some(
        (event) => event.filePath?.endsWith(fileName) && event.messageKey === 'copiedFile',
      )
    )
      return history
    await page.waitForTimeout(250)
  }
  throw new Error(
    `History did not record notification fixture ${fileName}: ${JSON.stringify(history?.summary)}`,
  )
}

// Only the hosted harness calls this: it launched and verified the PID/loopback
// WebView, created the profile and both directories, and owns the watcher.
async function notificationSmoke(page, profileId, source) {
  const settings = () => page.evaluate(() => globalThis.__TAURI_INTERNALS__.invoke('get_settings'))
  const openSettings = () =>
    page.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click()
  const toggle = page.getByRole('switch', { name: 'Copy notifications', exact: true })
  const wasEnabled = (await settings()).notificationsEnabled
  const fileName = 'notification-' + randomUUID() + '.txt'
  let probeInstalled = false
  const errors = []
  const onError = (error) => errors.push(error.message)
  const onConsole = (message) => {
    if (message.type() === 'error') errors.push(message.text())
  }
  page.on('pageerror', onError)
  page.on('console', onConsole)
  try {
    if (!wasEnabled) {
      await openSettings()
      await toggle.click()
      await page.waitForFunction(
        async () =>
          (await globalThis.__TAURI_INTERNALS__.invoke('get_settings')).notificationsEnabled,
      )
    }
    await page.evaluate((expected) => {
      const original = window.Notification
      if (typeof original !== 'function' || window.__onesyncNotificationProbe) {
        throw new Error('Expected a clean native notification API in the fixture')
      }
      const state = {
        descriptor: Object.getOwnPropertyDescriptor(window, 'Notification'),
        calls: 0,
      }
      Object.defineProperty(window, 'Notification', {
        configurable: true,
        value: new Proxy(original, {
          construct(target, args) {
            const notification = Reflect.construct(target, args, target)
            if (args[1]?.body?.includes(expected)) state.calls++
            return notification
          },
        }),
      })
      window.__onesyncNotificationProbe = state
    }, fileName)
    probeInstalled = true
    await fs.writeFile(path.join(source, fileName), 'OneSync notification fixture', { flag: 'wx' })
    await waitForCopy(page, profileId, fileName)
    await page.waitForFunction(() => window.__onesyncNotificationProbe.calls > 0)
    const calls = await page.evaluate(() => window.__onesyncNotificationProbe.calls)
    assert.deepEqual(errors, [])
    return { notificationConstructorCalls: calls, fileName }
  } finally {
    page.off('pageerror', onError)
    page.off('console', onConsole)
    try {
      if (probeInstalled)
        await page.evaluate(() => {
          const state = window.__onesyncNotificationProbe
          if (!state) return
          if (state.descriptor) Object.defineProperty(window, 'Notification', state.descriptor)
          else delete window.Notification
          delete window.__onesyncNotificationProbe
        })
    } finally {
      if (!wasEnabled && (await settings()).notificationsEnabled) {
        await openSettings()
        await toggle.click()
        await page.waitForFunction(
          async () =>
            !(await globalThis.__TAURI_INTERNALS__.invoke('get_settings')).notificationsEnabled,
        )
      }
    }
  }
}

if (require.main === module) {
  console.error(
    'Use the disposable hosted Setup fixture; standalone WebView endpoints are not accepted.',
  )
  process.exitCode = 1
}

module.exports = { fixtureId, withFixtureWatcher, notificationSmoke }
