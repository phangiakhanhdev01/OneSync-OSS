const assert = require('node:assert/strict')
const { chromium } = require('playwright')

async function run() {
  const [runtime, cdpUrl, source, destination, fileName] = process.argv.slice(2)
  if (!['setup', 'portable'].includes(runtime) || !cdpUrl || !source || !destination || !fileName) {
    throw new Error(
      'Usage: node scripts/test-package-smoke.cjs <setup|portable> <cdp-url> <source> <destination> <file-name>',
    )
  }

  const result = {
    result: 'failed',
    runtime,
    routes: [],
    copiedFile: fileName,
    profilePaused: false,
    pageErrors: [],
    consoleErrors: [],
  }
  const browser = await chromium.connectOverCDP(cdpUrl)

  try {
    const pages = browser.contexts().flatMap((context) => context.pages())
    const page = pages.find((candidate) => candidate.url().includes('tauri.localhost')) || pages[0]
    assert.ok(page, 'The packaged OneSync WebView was not found.')
    page.on('pageerror', (error) => result.pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') result.consoleErrors.push(message.text())
    })

    const appInfo = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_app_info'))
    assert.equal(appInfo.name, 'OneSync')
    assert.equal(appInfo.portable, runtime === 'portable')
    result.version = appInfo.version
    result.dataMode = appInfo.portable ? 'portable' : 'setup'

    for (const route of ['Overview', 'Profiles', 'History', 'Settings', 'About']) {
      await page.getByRole('button', { name: route, exact: true }).click()
      await page.getByRole('heading', { name: route, exact: true }).waitFor()
      result.routes.push(route)
    }

    assert.deepEqual(
      await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('list_profiles')),
      [],
      'The isolated Setup or Portable data location should start without profiles.',
    )

    const profileName = `Package smoke ${runtime}`
    await page.getByRole('button', { name: 'Profiles', exact: true }).click()
    await page.getByRole('button', { name: 'Add profile', exact: true }).click()
    await page.getByRole('textbox', { name: 'Profile name', exact: true }).fill(profileName)
    await page.getByRole('textbox', { name: 'Source folder', exact: true }).fill(source)
    await page.getByRole('textbox', { name: 'Destination folder', exact: true }).fill(destination)
    await page.getByRole('button', { name: 'Save profile', exact: true }).click()
    await page.getByRole('heading', { name: profileName, exact: true }).waitFor()

    const profileId = await page.evaluate(
      (name) =>
        window.__TAURI_INTERNALS__
          .invoke('list_profiles')
          .then((profiles) => profiles.find((profile) => profile.name === name)?.id),
      profileName,
    )
    assert.ok(profileId, 'The saved profile should be returned by the Rust backend.')
    await page.getByRole('button', { name: `Run sync for ${profileName}`, exact: true }).click()
    await page.getByText('Monitoring', { exact: true }).waitFor({ timeout: 30_000 })
    await page.getByRole('button', { name: 'History', exact: true }).click()
    await page
      .locator('.history-file-path-label')
      .filter({ hasText: fileName })
      .first()
      .waitFor({ timeout: 30_000 })

    result.profileId = profileId
    result.history = await page.evaluate(
      async (id) =>
        window.__TAURI_INTERNALS__.invoke('query_history', {
          filters: { level: null, syncId: id, query: '', from: null, to: null },
          options: {
            page: 1,
            limit: 25,
            sortKey: 'time',
            sortDirection: 'desc',
            includeUnassigned: false,
          },
        }),
      profileId,
    )
    assert.ok(
      result.history.items.some(
        (event) => event.filePath?.endsWith(fileName) && event.messageKey === 'copiedFile',
      ),
      'History should record the copied fixture file.',
    )
    result.dashboardStats = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('get_dashboard_stats'),
    )
    assert.ok(result.dashboardStats.totalFiles > 0)

    await page.getByRole('button', { name: 'Profiles', exact: true }).click()
    await page.getByRole('button', { name: 'Pause all', exact: true }).click()
    await page
      .getByText('No profiles watching folders', { exact: true })
      .waitFor({ timeout: 30_000 })
    result.profilePaused = true
    assert.deepEqual(result.pageErrors, [])
    assert.deepEqual(result.consoleErrors, [])
    result.result = 'passed'
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } finally {
    await browser.close().catch(() => {})
  }
}

run().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`)
  process.exitCode = 1
})
