const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { chromium } = require('playwright')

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

async function run() {
  const [cdpUrl, profileName, sourceDirectory, fileName] = process.argv.slice(2)
  if (!cdpUrl || !profileName || !sourceDirectory || !fileName) {
    throw new Error(
      'Usage: node scripts/test-package-notification-smoke.cjs <cdp-url> <profile-name> <source-directory> <file-name>',
    )
  }

  const result = { result: 'failed', profileName, fileName, pageErrors: [], consoleErrors: [] }
  const browser = await chromium.connectOverCDP(cdpUrl)
  const sourceFile = path.join(os.tmpdir(), `onesync-notification-${process.pid}-${Date.now()}.txt`)
  let notificationsWereEnabled = false
  let page

  try {
    const pages = browser.contexts().flatMap((context) => context.pages())
    page = pages.find((candidate) => candidate.url().includes('tauri.localhost')) || pages[0]
    assert.ok(page, 'The packaged OneSync WebView was not found.')
    page.on('pageerror', (error) => result.pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') result.consoleErrors.push(message.text())
    })

    const profile = (
      await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('list_profiles'))
    ).find((item) => item.name === profileName)
    assert.ok(profile, `The test profile was not found: ${profileName}`)
    result.profileId = profile.id
    result.initialSettings = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('get_settings'),
    )

    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const notificationSwitch = page.getByRole('switch', { name: 'Copy notifications', exact: true })
    if (!(await notificationSwitch.isChecked())) {
      await notificationSwitch.click()
      await page
        .waitForFunction(
          async () => {
            const settings = await window.__TAURI_INTERNALS__.invoke('get_settings')
            return settings.notificationsEnabled === true
          },
          null,
          { timeout: 10_000 },
        )
        .catch(async (error) => {
          const alert = await page
            .getByRole('alert')
            .allTextContents()
            .catch(() => [])
          throw new Error(
            `Windows did not grant copy-notification permission: ${alert.join(' | ') || error.message}`,
          )
        })
      notificationsWereEnabled = true
    }
    result.notificationsEnabled = (
      await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_settings'))
    ).notificationsEnabled
    result.permissionGranted = await page
      .evaluate(() =>
        window.__TAURI_INTERNALS__.invoke('plugin:notification|is_permission_granted'),
      )
      .catch(() => null)

    result.notificationConstructorAvailable = await page.evaluate(() => {
      const NativeNotification = window.__onesyncOriginalNotification ?? window.Notification
      if (typeof NativeNotification !== 'function') return false
      window.__onesyncOriginalNotification = NativeNotification
      window.__onesyncNotificationCount = 0
      window.__onesyncNotificationShowEvents = 0
      window.__onesyncNotificationErrorEvents = 0
      Object.defineProperty(window, 'Notification', {
        configurable: true,
        value: new Proxy(NativeNotification, {
          construct(target, args) {
            window.__onesyncNotificationCount += 1
            const notification = Reflect.construct(target, args, target)
            notification.addEventListener('show', () => {
              window.__onesyncNotificationShowEvents += 1
            })
            notification.addEventListener('error', () => {
              window.__onesyncNotificationErrorEvents += 1
            })
            return notification
          },
        }),
      })
      return true
    })

    await page.getByRole('button', { name: 'Profiles', exact: true }).click()
    const resumeButton = page.getByRole('button', {
      name: `Resume sync for ${profileName}`,
      exact: true,
    })
    if (await resumeButton.count()) {
      await resumeButton.click()
    } else {
      await page.getByRole('button', { name: `Run sync for ${profileName}`, exact: true }).click()
    }
    await page.getByText('Monitoring', { exact: true }).waitFor({ timeout: 15_000 })

    fs.writeFileSync(sourceFile, 'OneSync Windows notification smoke fixture')
    const transfer = spawnSync(
      'scp.exe',
      [
        '-o',
        'BatchMode=yes',
        '-q',
        sourceFile,
        `onesync-vmware:${sourceDirectory.replaceAll('\\', '/')}/${fileName}`,
      ],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024 },
    )
    if (transfer.error || transfer.status !== 0) {
      throw new Error(
        `Unable to place notification fixture in the monitored source: ${transfer.error?.message ?? transfer.stderr ?? transfer.stdout}`,
      )
    }

    await page.getByRole('button', { name: 'History', exact: true }).click()
    result.history = await waitForCopy(page, profile.id, fileName)
    await page.waitForTimeout(1500)
    result.notificationConstructorCalls = await page.evaluate(
      () => window.__onesyncNotificationCount ?? 0,
    )
    result.notificationShowEvents = await page.evaluate(
      () => window.__onesyncNotificationShowEvents ?? 0,
    )
    result.notificationErrorEvents = await page.evaluate(
      () => window.__onesyncNotificationErrorEvents ?? 0,
    )
    result.notificationPermission = await page.evaluate(
      () => window.Notification?.permission ?? 'unavailable',
    )
    assert.equal(result.notificationsEnabled, true)
    assert.ok(
      result.notificationConstructorAvailable,
      'The WebView notification API should be available.',
    )
    assert.ok(
      result.notificationConstructorCalls > 0,
      'The copy activity should dispatch a native notification request.',
    )
    assert.deepEqual(result.pageErrors, [])
    assert.deepEqual(result.consoleErrors, [])

    result.notificationRequestedAt = new Date().toISOString()
    const observationWindowMs = Math.max(
      0,
      Math.min(30_000, Number(process.env.ONESYNC_NOTIFICATION_SMOKE_HOLD_MS) || 0),
    )
    if (observationWindowMs > 0) {
      process.stdout.write(
        '[notification-smoke] native notification request dispatched; observation window open\n',
      )
      await page.waitForTimeout(observationWindowMs)
    }

    result.result = 'passed'
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } finally {
    if (notificationsWereEnabled) {
      await page
        ?.getByRole('button', { name: 'Settings', exact: true })
        .click()
        .catch(() => {})
      const notificationSwitch = page?.getByRole('switch', {
        name: 'Copy notifications',
        exact: true,
      })
      if (notificationSwitch && (await notificationSwitch.isChecked().catch(() => false))) {
        await notificationSwitch.click().catch(() => {})
      }
    }
    await page
      ?.evaluate(() => {
        if (window.__onesyncOriginalNotification) {
          Object.defineProperty(window, 'Notification', {
            configurable: true,
            value: window.__onesyncOriginalNotification,
          })
          delete window.__onesyncOriginalNotification
          delete window.__onesyncNotificationCount
          delete window.__onesyncNotificationShowEvents
          delete window.__onesyncNotificationErrorEvents
        }
      })
      .catch(() => {})
    await page
      ?.evaluate(() => window.__TAURI_INTERNALS__.invoke('stop_all_sync_profiles'))
      .catch(() => {})
    fs.rmSync(sourceFile, { force: true })
    await browser.close().catch(() => {})
  }
}

run().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`)
  process.exitCode = 1
})
