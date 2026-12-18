const assert = require('node:assert/strict')
const {
  assertCalendarKeyboardAndFit,
  assertNoHorizontalOverflow,
  selectLeapDayFromHistoryCalendar,
  expandAdvancedHistoryFilters,
} = require('./calendar-pointer-regression.cjs')
const {
  assertWheelRoundTrips,
  assertMaskedDateThroughKeys,
  verifyHostedPaste,
  dragWithTouch,
} = require('./browser-input-regression.cjs')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { chromium } = require('playwright')
const { assertTextContrast, primaryHoverContrast, textContrast } = require('./theme-contrast.cjs')
const { verifyNavigationPalette } = require('./navigation-palette.cjs')

const repositoryRoot = path.resolve(__dirname, '../..')
const assetsRoot = path.resolve(
  process.env.ONESYNC_REMOTE_ASSETS || path.join(__dirname, '../src-tauri/remote-assets'),
)
const outputRoot = path.join(repositoryRoot, 'dist/test-results/remote-shadcn-ui')
const runId = new Date().toISOString().replace(/[:.]/g, '-')
const output = path.join(outputRoot, runId)
const logo = fs.readFileSync(path.join(repositoryRoot, 'assets/brand/onesync.svg'))
const historyDownloadName = 'Báo cáo đồng bộ.png'
const historyDownloadPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMwDp35HwAEAQIh5c5mxQAAAABJRU5ErkJggg==',
  'base64',
)
const cspTestNonce = 'onesync-remote-csp-smoke-20261118'
const cspTestPolicy = `default-src 'self'; script-src 'self'; style-src 'self' 'nonce-${cspTestNonce}'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`

const profile = {
  id: 'remote-profile-1',
  name: 'LAN audit profile',
  mode: 'one-way',
  compareMode: 'fast',
  conflictPolicy: 'newest',
  status: 'running',
  includeSubfolders: true,
  includeHidden: false,
  autoStart: true,
  maxFileSizeMB: 0,
  maxConcurrentFiles: 8,
}

const populatedHistory = [
  {
    eventId: 'history-1',
    time: '2026-11-18T10:18:00Z',
    profileName: profile.name,
    level: 'success',
    operation: 'copy',
    messageKey: 'copiedFile',
    fileName: 'Screenshot 2026-11-18 report.png',
    bytes: 131072,
    copied: 1,
    skipped: 0,
    errors: 0,
    downloadable: true,
  },
  {
    eventId: 'history-2',
    time: '2026-11-18T10:17:00Z',
    profileName: profile.name,
    level: 'info',
    operation: 'sync',
    messageKey: 'syncPaused',
    fileName: null,
    bytes: null,
    copied: 0,
    skipped: 0,
    errors: 0,
    downloadable: false,
  },
]

let emptyMode = false
let overviewFailureMode = false
let bootstrapFailureMode = false
let manyHistoryMode = false
let manyProfilesMode = false
let extraHistoryEvents = []
let accountsEmptyMode = false
let deleteAccountRequests = 0
let unauthenticatedMode = false

function json(response, status, value) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(value))
}

function historyPage(url) {
  const params = url.searchParams
  const generatedHistory = manyHistoryMode
    ? Array.from({ length: 60 }, (_, index) => ({
        eventId: `history-page-${index + 1}`,
        time: new Date(Date.now() - index * 1000).toISOString(),
        profileName: profile.name,
        level: 'success',
        operation: 'copy',
        messageKey: 'copiedFile',
        fileName: `History page sample ${String(index + 1).padStart(3, '0')}.png`,
        bytes: 1024,
        copied: 1,
        skipped: 0,
        errors: 0,
        downloadable: true,
      }))
    : []
  const allItems = [...extraHistoryEvents, ...generatedHistory, ...populatedHistory]
  const matchingItems = (emptyMode ? [] : allItems).filter(
    (item) =>
      !params.get('fileNameQuery') ||
      item.fileName?.toLowerCase().includes(params.get('fileNameQuery').toLowerCase()),
  )
  const page = Number(params.get('page') || 1)
  const limit = Number(params.get('limit') || 50)
  const items = matchingItems.slice((page - 1) * limit, page * limit)
  return {
    items,
    total: matchingItems.length,
    files: items.filter((item) => item.fileName).length,
    bytes: items.reduce((sum, item) => sum + (item.bytes || 0), 0),
    issues: items.filter((item) => item.level === 'error' || item.level === 'warning').length,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(matchingItems.length / limit)),
    firstItem: items.length ? (page - 1) * limit + 1 : 0,
    lastItem: items.length ? (page - 1) * limit + items.length : 0,
  }
}

const application = {
  application: {
    name: 'OneSync',
    version: '1.0.6-beta.2',
    portable: false,
    developer: 'OneSync',
    releaseNotes: [
      {
        version: '1.0.6-beta.2',
        date: '2026-11-17',
        draft: false,
        title: { en: 'Remote access improvements', vi: 'Cải thiện truy cập từ xa' },
        items: {
          en: ['Added an embedded read-only LAN view.'],
          vi: ['Bổ sung trang LAN chỉ xem.'],
        },
      },
    ],
  },
  hostPreferences: {
    theme: 'system',
    language: 'en',
    formatLocale: 'en-US',
    launchAtLogin: false,
    startInTray: false,
    notificationsEnabled: true,
    remoteAccessEnabled: true,
  },
}

const mockAccounts = [
  {
    id: 'account-1',
    username: 'audit-admin',
    role: 'administrator',
    enabled: true,
    createdAt: '2026-11-17T08:00:00Z',
    lastLoginAt: '2026-11-18T10:00:00Z',
    mustChangePassword: false,
    activeSessions: 2,
  },
]

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch (error) {
        reject(error)
      }
    })
    request.on('error', reject)
  })
}

const server = http.createServer(async (request, response) => {
  response.setHeader('content-security-policy', cspTestPolicy)
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  if (url.pathname === '/__fixture/logged-out') {
    unauthenticatedMode = true
    return json(response, 200, { loggedOut: true })
  }
  if (url.pathname === '/__fixture/authenticated') {
    unauthenticatedMode = false
    return json(response, 200, { loggedOut: false })
  }
  if (url.pathname === '/__fixture/empty') {
    emptyMode = true
    manyHistoryMode = false
    manyProfilesMode = false
    extraHistoryEvents = []
    return json(response, 200, { empty: true })
  }
  if (url.pathname === '/__fixture/populated') {
    emptyMode = false
    overviewFailureMode = false
    manyHistoryMode = false
    manyProfilesMode = false
    extraHistoryEvents = []
    return json(response, 200, { empty: false })
  }
  if (url.pathname === '/__fixture/overview-failure') {
    overviewFailureMode = true
    return json(response, 200, { failing: true })
  }
  if (url.pathname === '/__fixture/bootstrap-failure') {
    bootstrapFailureMode = true
    return json(response, 200, { failing: true })
  }
  if (url.pathname === '/__fixture/bootstrap-recovery') {
    bootstrapFailureMode = false
    return json(response, 200, { failing: false })
  }
  if (url.pathname === '/__fixture/add-recent-events') {
    emptyMode = false
    manyHistoryMode = false
    extraHistoryEvents = Array.from({ length: 6 }, (_, index) => ({
      eventId: `automatic-history-${index + 1}`,
      time: new Date(Date.now() - index * 1000).toISOString(),
      profileName: profile.name,
      level: 'success',
      operation: 'copy',
      messageKey: 'copiedFile',
      fileName: `Automatic refresh ${index + 1}.png`,
      bytes: 2048,
      copied: 1,
      skipped: 0,
      errors: 0,
      downloadable: true,
    }))
    return json(response, 200, { events: extraHistoryEvents.length })
  }
  if (url.pathname === '/__fixture/many-history') {
    emptyMode = false
    manyHistoryMode = true
    extraHistoryEvents = []
    return json(response, 200, { total: 62 })
  }
  if (url.pathname === '/__fixture/many-profiles') {
    emptyMode = false
    manyProfilesMode = true
    return json(response, 200, { total: 27 })
  }
  if (url.pathname === '/__fixture/accounts-empty') {
    accountsEmptyMode = true
    return json(response, 200, { empty: true })
  }
  if (url.pathname === '/__fixture/accounts-populated') {
    accountsEmptyMode = false
    return json(response, 200, { empty: false })
  }
  if (url.pathname === '/api/bootstrap') {
    if (bootstrapFailureMode) return json(response, 503, { error: 'request_failed' })
    return json(response, 200, { administratorExists: true, selfRegistrationEnabled: true })
  }
  if (url.pathname === '/api/login') {
    const credentials = await readJson(request)
    if (credentials.username === 'invalid')
      return json(response, 401, { error: 'account_credentials_invalid' })
    unauthenticatedMode = false
    return json(response, 200, { signedOut: false })
  }
  if (url.pathname === '/api/logout') {
    unauthenticatedMode = true
    return json(response, 200, { signedOut: true })
  }
  if (url.pathname === '/api/register' || url.pathname === '/api/pair') {
    return json(response, 200, { signedOut: false })
  }
  if (url.pathname === '/api/v1/session') {
    if (unauthenticatedMode) return json(response, 401, { error: 'authentication_required' })
    return json(response, 200, {
      identity: { username: 'audit-admin', role: 'administrator', mustChangePassword: false },
    })
  }
  if (url.pathname === '/api/v1/overview') {
    if (overviewFailureMode) return json(response, 503, { error: 'request_failed' })
    return json(
      response,
      200,
      emptyMode
        ? {
            runningProfiles: 0,
            totalProfiles: 0,
            filesCopiedToday: 0,
            totalFileCopies: 0,
            profiles: [],
            progress: [],
          }
        : {
            runningProfiles: 1,
            totalProfiles: 1,
            filesCopiedToday: 1,
            totalFileCopies: 42,
            profiles: [profile],
            progress: [
              {
                profileName: profile.name,
                scanId: 2,
                phase: 'scanning',
                scanned: 8,
                processed: 6,
                total: 10,
                copied: 2,
                unchanged: 3,
                timestampUpdated: 0,
                skipped: 1,
                filtered: 0,
                oversized: 0,
                errors: 0,
                bytesCopied: 131072,
                watchersDegraded: 0,
              },
            ],
          },
    )
  }
  if (url.pathname === '/api/v1/profiles')
    return json(response, 200, {
      profiles: emptyMode
        ? []
        : manyProfilesMode
          ? Array.from({ length: 27 }, (_, index) => ({
              ...profile,
              id: 'remote-profile-' + (index + 1),
              name: 'LAN audit profile ' + String(index + 1).padStart(2, '0'),
              status: index % 3 === 0 ? 'running' : 'idle',
            }))
          : [profile],
    })
  if (url.pathname === '/api/v1/history') return json(response, 200, historyPage(url))
  if (url.pathname === '/api/v1/application') return json(response, 200, application)
  if (url.pathname === '/api/v1/accounts' && request.method === 'POST') {
    const created = await readJson(request)
    mockAccounts.push({
      id: `account-${mockAccounts.length + 1}`,
      username: String(created.username),
      role: created.role === 'administrator' ? 'administrator' : 'standard_user',
      enabled: true,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
      mustChangePassword: true,
      activeSessions: 0,
    })
    return json(response, 201, { created: true })
  }
  if (url.pathname === '/api/v1/accounts') {
    const query = (url.searchParams.get('query') || '').toLowerCase()
    const role = url.searchParams.get('role') || ''
    const filtered = (accountsEmptyMode ? [] : mockAccounts).filter(
      (account) =>
        (!query || account.username.toLowerCase().includes(query)) &&
        (!role || account.role === role),
    )
    const page = Number(url.searchParams.get('page') || 1)
    const limit = Number(url.searchParams.get('limit') || 25)
    return json(response, 200, {
      items: filtered.slice((page - 1) * limit, page * limit),
      total: filtered.length,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
      firstItem: filtered.length ? (page - 1) * limit + 1 : 0,
      lastItem: Math.min(filtered.length, page * limit),
    })
  }
  if (url.pathname.startsWith('/api/v1/accounts/')) {
    if (request.method === 'DELETE' && /^\/api\/v1\/accounts\/[^/]+$/.test(url.pathname))
      deleteAccountRequests += 1
    return json(response, 200, { updated: true })
  }
  if (url.pathname === '/api/v1/accounts/settings/registration')
    return json(response, 200, { administratorExists: true, selfRegistrationEnabled: true })
  if (url.pathname === '/api/v1/account/password') return json(response, 200, { changed: true })
  if (url.pathname === '/api/v1/history/history-1/download') {
    response.writeHead(200, {
      'content-type': 'image/png',
      'content-disposition': `attachment; filename="Bao cao dong bo.png"; filename*=UTF-8''${encodeURIComponent(historyDownloadName)}`,
    })
    return response.end(historyDownloadPng)
  }

  if (url.pathname === '/onesync.svg') {
    response.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8' })
    return response.end(logo)
  }
  const relative = url.pathname.replace(/^\/+/, '') || 'index.html'
  const file = path.resolve(assetsRoot, relative)
  if (
    !file.startsWith(`${assetsRoot}${path.sep}`) &&
    file !== path.join(assetsRoot, 'index.html')
  ) {
    response.writeHead(404)
    return response.end('not found')
  }
  const contentType = file.endsWith('.woff2')
    ? 'font/woff2'
    : file.endsWith('.jpg')
      ? 'image/jpeg'
      : file.endsWith('.svg')
        ? 'image/svg+xml'
        : file.endsWith('.css')
          ? 'text/css'
          : file.endsWith('.js')
            ? 'text/javascript'
            : 'text/html'
  fs.readFile(file, (error, body) => {
    if (error) {
      response.writeHead(404)
      response.end('not found')
      return
    }
    if (file === path.join(assetsRoot, 'index.html')) {
      const html = body.toString('utf8')
      if (html.split('__ONESYNC_CSP_NONCE__').length !== 2) {
        response.writeHead(500)
        response.end('remote index CSP nonce placeholder missing')
        return
      }
      body = Buffer.from(html.replace('__ONESYNC_CSP_NONCE__', cspTestNonce), 'utf8')
    }
    response.writeHead(200, { 'content-type': `${contentType}; charset=utf-8` })
    response.end(body)
  })
})

async function inspectAccountDeleteConfirmation(page, output, theme) {
  const deletesBefore = deleteAccountRequests
  const accountRow = page.getByRole('row').filter({ hasText: 'test-reader' })
  await accountRow.getByRole('button', { name: 'Manage', exact: true }).click()
  const manageDialog = page.getByRole('dialog', { name: 'test-reader', exact: true })
  const trigger = manageDialog.getByRole('button', { name: 'Delete account', exact: true })
  await trigger.click()
  const dialog = page.getByRole('alertdialog', { name: 'Delete account' })
  await dialog.waitFor()
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true })
  assert.equal(await cancel.evaluate((el) => el === document.activeElement), true)
  const verify = await dialog
    .getByRole('button', { name: 'Confirm', exact: true })
    .evaluate((el) => {
      const modal = el.closest('[role="alertdialog"]')
      const describedBy = modal.getAttribute('aria-describedby')
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      const paint = (color) => {
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
      }
      const luminance = () => {
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((n) =>
          (n /= 255) <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4,
        )
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      const layers = []
      for (let node = el; node; node = node.parentElement)
        layers.unshift(getComputedStyle(node).backgroundColor)
      paint('#fff')
      for (const color of layers) paint(color)
      const bg = luminance()
      paint(getComputedStyle(el).color)
      const fg = luminance()
      return {
        variant: el.dataset.variant,
        warning: document.getElementById(describedBy)?.textContent,
        theme: document.documentElement.dataset.theme,
        contrast: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05),
      }
    })
  assert.equal(verify.theme, theme)
  assert.equal(verify.variant, 'destructive')
  assert.ok(verify.warning?.length > 10)
  assert.ok(verify.contrast >= 4.5, JSON.stringify(verify))
  await page.screenshot({
    path: path.join(output, 'remote-delete-alert-' + theme + '.png'),
    animations: 'disabled',
  })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await trigger.waitFor({ state: 'visible' })
  assert.equal(await trigger.evaluate((el) => el === document.activeElement), true)
  await manageDialog.getByRole('button', { name: 'Close', exact: true }).click()
  await manageDialog.waitFor({ state: 'hidden' })
  // The named dialog can disappear before its exit animation restores the background.
  await accountRow.waitFor({ state: 'visible', timeout: 5000 })
  assert.equal(await accountRow.count(), 1, 'The fixture account row must remain accessible.')
  assert.equal(deleteAccountRequests, deletesBefore, 'Cancel must not send a DELETE request.')
  return verify
}

async function scanAccessibility(page, surface, selector = null) {
  // Serve only to the automation page without changing its CSP.
  const scriptURL = new URL('/__onesync-playwright-axe.js', page.url()).href
  await page.route(scriptURL, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: require('axe-core').source }),
  )
  try {
    await page.addScriptTag({ url: scriptURL })
  } finally {
    await page.unroute(scriptURL)
  }
  const checks = await page.evaluate(async (selector) => {
    const result = await window.axe.run(selector ?? document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    })
    return {
      passed: result.passes.length,
      violations: result.violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        targets: nodes.map(({ target }) => target),
      })),
    }
  }, selector)
  assert.ok(checks.passed > 0, 'axe did not scan the page')
  return { surface, ...checks }
}

async function verifyLanNavigationPalettes(browser, base) {
  for (const theme of ['light', 'dark']) {
    for (const { width, collapsed, touch } of [
      { width: 1440 },
      { width: 1440, collapsed: true },
      { width: 900 },
      { width: 900, collapsed: true },
      { width: 390 },
      { width: 390, touch: true },
    ]) {
      const context = await browser.newContext({
        locale: 'en-US',
        viewport: { width, height: 840 },
        hasTouch: Boolean(touch),
        isMobile: Boolean(touch),
        reducedMotion: 'reduce',
      })
      try {
        await context.addInitScript((palette) => {
          localStorage.setItem('onesync.remote.theme', palette)
        }, theme)
        const page = await context.newPage()
        await page.goto(base, { waitUntil: 'networkidle' })
        if (collapsed) {
          await page.getByRole('button', { name: 'Collapse navigation' }).click()
          await page.locator('.remote-shell--nav-collapsed').waitFor()
          await page.mouse.move(0, 0)
        }
        await verifyNavigationPalette(page, {
          surface: '.remote-sidebar',
          nav: '.remote-primary-nav',
          label: [
            'LAN',
            theme,
            width,
            collapsed ? 'collapsed' : 'default',
            touch ? 'touch' : 'mouse',
          ].join(' '),
          touch,
        })
      } finally {
        await context.close()
      }
    }
  }
}

async function verifyHistoryTouchGestures(browser, base, { requireSwipe = false } = {}) {
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })
  try {
    if (requireSwipe) {
      const fixture = await context.request.get(new URL('/__fixture/many-history', base).href)
      assert.ok(fixture.ok(), 'Seed scrollable History fixture')
    }
    const page = await context.newPage()
    await page.goto(base, { waitUntil: 'networkidle' })
    await page.locator('.remote-nav-item[data-route="history"]').tap()
    const row = page.locator('.remote-history-row--touch').first()
    await row.waitFor()
    assert.equal(await page.locator('.remote-history-touch-hint').count(), 0)
    const cdp = await context.newCDPSession(page)
    if (requireSwipe) {
      await row.evaluate((node) => {
        node.dataset.inputAuditCancel = ''
        for (const name of ['pointercancel', 'touchcancel']) {
          node.addEventListener(name, () => {
            node.dataset.inputAuditCancel += name + ' '
          })
        }
      })
      const dragRow = async (delta, fraction = 0.65) => {
        await row.evaluate((node) => {
          node.dataset.inputAuditCancel = ''
        })
        const box = await row.boundingBox()
        assert.ok(box)
        const start = {
          x: Math.round(box.x + box.width * fraction),
          y: Math.round(box.y + 12),
        }
        const hit = await row.evaluate((node, { x, y }) => {
          const element = document.elementFromPoint(x, y)
          return {
            hitsCell: element?.closest('td')?.parentElement === node,
            touchAction: element?.closest('td')
              ? getComputedStyle(element.closest('td')).touchAction
              : null,
          }
        }, start)
        assert.ok(
          hit.hitsCell,
          'Touch must start on the intended History cell: ' + JSON.stringify({ start, hit }),
        )
        assert.ok(
          hit.touchAction?.includes('pan-y'),
          'History cell must preserve native vertical panning',
        )
        await dragWithTouch(cdp, start, delta)
      }
      const actions = row.locator('.remote-history-mobile-details__swipe-actions')
      const detailsAction = actions.getByRole('button', { name: 'View event details' })
      const openWithSwipe = async () => {
        await dragRow({ dx: -88, dy: 1 })
        try {
          await detailsAction.waitFor({ timeout: 5000 })
          assert.equal(await row.getAttribute('data-swipe-open'), 'true')
        } catch (cause) {
          const cancelled = await row.getAttribute('data-input-audit-cancel')
          throw new Error(
            'Touch swipe did not reveal History actions: ' +
              (cancelled?.trim() || 'no cancellation reported'),
            { cause },
          )
        }
      }
      await openWithSwipe()
      await dragRow({ dx: 88, dy: 1 }, 0.35)
      await actions.waitFor({ state: 'hidden' })

      // The same touch surface must still allow the table's native vertical scroll.
      const scrollers =
        '.remote-history-page .remote-page__body, .remote-history-page .remote-table-scroll'
      const scrollRegions = page.locator(scrollers)
      const geometry = await scrollRegions.evaluateAll((regions) =>
        regions.map((el) => ({ top: el.scrollTop, range: el.scrollHeight - el.clientHeight })),
      )
      assert.ok(
        geometry.some(({ range }) => range >= 126),
        'History fixture must support vertical panning',
      )
      await dragRow({ dx: 0, dy: -126 })
      await page.waitForFunction(
        ({ scrollers, before }) =>
          [...document.querySelectorAll(scrollers)].some(
            (el, index) => el.scrollTop > before[index] + 12,
          ),
        { scrollers, before: geometry.map(({ top }) => top) },
        { timeout: 5000 },
      )
      assert.equal(await row.getAttribute('data-swipe-open'), null)

      // Do not start the next horizontal gesture while Chromium is still flinging
      // the previous vertical swipe or moving the row after a viewport change.
      const waitForHistoryToSettle = async () => {
        let previous = ''
        let stableSince = Date.now()
        for (let sample = 0; sample < 60; sample++) {
          const current = JSON.stringify(
            await scrollRegions.evaluateAll((regions) =>
              regions.map((el) => [el.scrollTop, el.scrollHeight, el.clientHeight, el.clientWidth]),
            ),
          )
          if (current !== previous) {
            previous = current
            stableSince = Date.now()
          } else if (Date.now() - stableSince >= 220) {
            return
          }
          await new Promise((resolve) => setTimeout(resolve, 32))
        }
        assert.fail('History scroll did not settle before the next gesture')
      }
      await waitForHistoryToSettle()
      await page.setViewportSize({ width: 320, height: 700 })
      await row.scrollIntoViewIfNeeded()
      await waitForHistoryToSettle()
      await openWithSwipe()
      // Chromium emulation can suppress a tap issued immediately after a drag.
      // Verify the action with a separate touch, after the gesture has ended.
      await page.waitForTimeout(400)
      await detailsAction.tap()
    } else {
      const rowBox = await row.boundingBox()
      assert.ok(rowBox)
      await page.touchscreen.tap(rowBox.x + 8, rowBox.y + 8)
    }
    const details = page.getByRole('dialog', { name: 'History event details' })
    await details.waitFor()
    await details.getByRole('button', { name: 'Close' }).last().tap()
    await details.waitFor({ state: 'hidden' })

    await page.setViewportSize({ width: 1440, height: 900 })
    const handle = page.getByRole('separator', { name: 'Resize the File column' })
    await handle.waitFor()
    const cell = page.locator('.remote-history-table th[data-history-column="file"]')
    const measure = () => cell.evaluate((node) => node.getBoundingClientRect().width)
    const before = await measure()
    const handleBox = await handle.boundingBox()
    assert.ok(handleBox)
    await dragWithTouch(
      cdp,
      {
        x: Math.round(handleBox.x + handleBox.width / 2),
        y: Math.round(handleBox.y + handleBox.height / 2),
      },
      { dx: 48, dy: 0 },
    )
    const after = await measure()
    assert.ok(after > before + 20, `Touch drag should widen the column (${before} -> ${after})`)
    return { detailsOpened: true, input: requireSwipe ? 'swipe' : 'tap', before, after }
  } finally {
    if (requireSwipe) await context.request.get(new URL('/__fixture/populated', base).href)
    await context.close()
  }
}

async function clickRoute(page, route, name) {
  await page.evaluate(() => {
    const shell = document.querySelector('.remote-shell')
    if (!shell) return
    const scrollRegions = shell.querySelectorAll(
      '.remote-content, .remote-page__body, .remote-table-scroll, .remote-account-table-scroll',
    )
    for (const element of scrollRegions) {
      const overflowY = getComputedStyle(element).overflowY
      if (
        (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
        element.scrollTop > 0
      ) {
        element.scrollTop = 0
        element.dispatchEvent(new Event('scroll'))
      }
    }
  })
  await page.waitForFunction(
    () => document.querySelector('.remote-shell')?.getAttribute('data-scroll-hidden') !== 'true',
  )
  await page.locator(`.remote-nav-item[data-route="${route}"]`).click()
  await page.getByRole('heading', { name, exact: true }).waitFor()
}

async function verifySessionRecoveryAndSearch(browser, base) {
  const checks = []
  for (const width of [390, 820, 1440]) {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({
        locale: 'en-US',
        viewport: { width, height: 844 },
        hasTouch: width <= 1024,
        colorScheme: theme,
      })
      page.setDefaultTimeout(6000)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      let releaseFirstQuery
      const firstQuery = new Promise((resolve) => {
        releaseFirstQuery = resolve
      })
      try {
        await page.goto(base)
        await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
        await clickRoute(page, 'accounts', 'Accounts')
        const search = page.getByRole('searchbox', { name: 'Search usernames' })
        const data = page.locator('.remote-account-data')
        await data.waitFor()
        // Hold the first read while real keystrokes arrive, without refocusing
        // the input or replacing its value with a single fill event.
        await page.route(/\/api\/v1\/accounts\?.*query=a$/, async (route) => {
          await firstQuery
          await route.continue()
        })
        await search.click()
        await Promise.all([
          page.waitForRequest(/\/api\/v1\/accounts\?.*query=a$/),
          page.keyboard.type('a'),
        ])
        await Promise.all([
          page.waitForResponse(/\/api\/v1\/accounts\?.*query=audit-admin$/),
          page.keyboard.type('udit-admin'),
        ])
        releaseFirstQuery()
        await data.waitFor()
        assert.equal(await search.inputValue(), 'audit-admin')
        assert.equal(await search.evaluate((input) => document.activeElement === input), true)
        assert.match(await data.innerText(), /audit-admin/)
        await page.screenshot({
          path: path.join(output, `account-search-${width}-${theme}.png`),
          animations: 'disabled',
        })

        const expired = theme === 'light'
        await page.route('**/api/v1/history/*/download', (route) =>
          route.fulfill({
            status: expired ? 401 : 403,
            json: { error: expired ? 'authentication_required' : 'password_change_required' },
          }),
        )
        await clickRoute(page, 'history', 'History')
        const table = page.locator('.remote-history-table')
        await table.waitFor()
        const compact = await page.locator('.remote-history-row--touch').first().isVisible()
        if (width === 390) assert.ok(compact)
        if (compact) {
          await page.locator('.remote-history-row--touch').first().tap()
          const dialog = page.getByRole('dialog', { name: 'History event details' })
          await dialog.getByRole('button', { name: 'Download' }).click()
        } else {
          await table
            .getByRole('button', { name: /^Download: / })
            .first()
            .click()
        }
        const input = page.locator(
          expired ? '.remote-auth-form input[name=username]' : 'input[name=currentPassword]',
        )
        await input.waitFor()
        assert.equal(await page.getByRole('dialog').count(), 0)
        assert.equal(
          await page
            .locator('.remote-history-details-dialog, .remote-history-table, [data-route=history]')
            .count(),
          0,
        )
        await input.click()
        await page.keyboard.type('fixture')
        assert.equal(await input.inputValue(), 'fixture')
        assert.deepEqual(errors, [])
        await page.screenshot({
          path: path.join(output, `session-recovery-${width}-${theme}.png`),
          animations: 'disabled',
        })
        checks.push({ width, theme, compact, status: expired ? 401 : 403 })
      } finally {
        releaseFirstQuery()
        await page.close()
      }
    }
  }
  return checks
}

async function adjustRemotePageScroll(page, delta) {
  return page.evaluate(async (scrollDelta) => {
    // Crossing the compact breakpoint animates the chrome and changes scroll geometry.
    // Wait for those transitions, rather than counting layout-driven motion as user input.
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    await nextFrame()
    await nextFrame()
    const chrome = [...document.querySelectorAll('.remote-shell, .remote-header, .remote-sidebar')]
    await Promise.allSettled(
      chrome.flatMap((element) => element.getAnimations().map((a) => a.finished)),
    )
    const shell = document.querySelector('.remote-shell')
    if (!shell) throw new Error('The authenticated remote shell is missing.')
    const candidates = [
      shell,
      ...shell.querySelectorAll(
        '.remote-content, .remote-page__body, .remote-table-scroll, .remote-account-table-scroll',
      ),
    ].filter((element) => {
      const overflowY = getComputedStyle(element).overflowY
      return (
        (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
        element.scrollHeight > element.clientHeight + 1
      )
    })
    const scroller =
      candidates.find((element) => element.classList.contains('remote-content')) ??
      candidates.at(-1)
    if (!scroller)
      throw new Error('The remote page has no vertical scroll region for the hide-on-scroll check.')
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    // The app intentionally ignores scroll events with changed geometry. Establish the
    // current geometry before moving scrollTop, even if layout did not emit a scroll event.
    scroller.dispatchEvent(new Event('scroll'))
    scroller.scrollTop = Math.max(0, Math.min(maxScroll, scroller.scrollTop + scrollDelta))
    scroller.dispatchEvent(new Event('scroll'))
    return {
      selector: scroller.className,
      scrollTop: Math.round(scroller.scrollTop),
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      maxScroll,
    }
  }, delta)
}

async function verifyVisualAudit(browser, base, captureConsole, pageErrors) {
  const context = await browser.newContext({
    viewport: { width: 320, height: 740 },
    locale: 'en-US',
    timezoneId: 'Asia/Ho_Chi_Minh',
    hasTouch: true,
  })
  const probe = await context.newPage()
  probe.setDefaultTimeout(7000)
  probe.on('console', captureConsole)
  probe.on('pageerror', (error) => pageErrors.push(error.message))
  const evidence = {}
  const historyEvent = populatedHistory[0]
  const previousTime = historyEvent.time
  const route = (name) => probe.locator('.remote-nav-item[data-route="' + name + '"]')
  const screenshot = (name) =>
    probe.screenshot({
      path: path.join(output, 'lan-audit-' + name + '.png'),
      animations: 'disabled',
    })
  try {
    await probe.request.get(new URL('/__fixture/logged-out', base).href)
    await probe.goto(base)
    await probe.getByRole('button', { name: 'Sign in', exact: true }).waitFor()
    await assertNoHorizontalOverflow(probe.locator('input[name="password"]').locator('..'))
    const typeOf = (control) =>
      control.evaluate((node) => {
        const style = getComputedStyle(node)
        return [style.fontSize, style.lineHeight, style.fontWeight]
      })
    assert.deepEqual(
      await typeOf(probe.locator('input[name="username"]')),
      ['16px', '24px', '400'],
      'Narrow Rhea text inputs keep their own typography',
    )
    assert.deepEqual(
      await typeOf(probe.getByRole('button', { name: 'Sign in', exact: true })),
      ['14px', '20px', '500'],
      'Rhea Button does not inherit the parent font weight',
    )
    const disclosure = probe.locator('.remote-auth-security')
    const download = disclosure.getByRole('link', { name: 'Download root CA certificate' })
    evidence.certificate = await download.evaluate((link) => ({
      height: link.closest('.remote-auth-security').getBoundingClientRect().height,
      decoration: getComputedStyle(link).textDecorationLine,
      href: link.getAttribute('href'),
      linkHeight: link.getBoundingClientRect().height,
      triggerHeight: link.parentElement
        .querySelector('.remote-certificate-trigger')
        ?.getBoundingClientRect().height,
    }))
    assert.ok(
      evidence.certificate.height < 145 && evidence.certificate.decoration.includes('underline'),
      JSON.stringify(evidence.certificate),
    )
    assert.equal(evidence.certificate.href, '/onesync-root-ca.crt')
    assert.ok(evidence.certificate.linkHeight >= 24 && evidence.certificate.triggerHeight >= 24)
    await disclosure.getByText(/Verify the SHA-256 fingerprint/).waitFor()
    await screenshot('security-320-light')
    await disclosure
      .getByRole('button', { name: 'Certificate installation help', exact: true })
      .press('Enter')
    await disclosure.getByText(/Trusted Root Certification Authorities/).waitFor()
    await disclosure
      .getByRole('button', { name: 'Certificate installation help', exact: true })
      .press('Enter')
    for (const name of ['Sign in', 'Connect as Guest', 'Create account']) {
      if (name === 'Connect as Guest')
        await probe.getByRole('tab', { name: 'Guest', exact: true }).click()
      if (name === 'Create account') {
        await probe.getByRole('tab', { name: 'Account', exact: true }).click()
        await probe.getByRole('button', { name: 'Create an account', exact: true }).click()
      }
      assert.equal(await probe.getByRole('button', { name, exact: true }).locator('svg').count(), 0)
    }
    await probe.locator('input[name="username"]').fill('audit-reader')
    await probe.locator('input[name="password"]').fill('AuditPassword123!')
    const confirm = probe.locator('input[name="confirmPassword"]')
    await assertNoHorizontalOverflow(probe.locator('input[name="password"]').locator('..'))
    await assertNoHorizontalOverflow(confirm.locator('..'))
    await confirm.fill('AnotherPassword123!')
    await probe.getByRole('button', { name: 'Create account', exact: true }).click()
    const mismatch = probe.getByText('The passwords do not match.', { exact: true })
    await mismatch.waitFor()
    assert.equal(await confirm.getAttribute('aria-invalid'), 'true')
    assert.equal(await confirm.evaluate((input) => input === document.activeElement), true)
    assert.ok(
      (await confirm.getAttribute('aria-describedby')).includes(await mismatch.getAttribute('id')),
    )
    await screenshot('confirmation-320-light')

    historyEvent.time = '2024-07-06T12:00:00Z'
    await probe.request.get(new URL('/__fixture/authenticated', base).href)
    await probe.reload()
    await route('history').click()
    const fixtureRow = probe
      .locator('.remote-history-table tbody tr')
      .filter({ hasText: historyEvent.fileName })
    const visibleCue = probe.locator('.remote-nav-cue--end')
    await visibleCue.waitFor()
    assert.equal(await visibleCue.evaluate((el) => getComputedStyle(el).pointerEvents), 'none')
    await fixtureRow.locator('[data-history-column="file"]').click()
    const dialog = probe.getByRole('dialog', { name: 'History event details' })
    const downloadFile = dialog.getByRole('button', { name: 'Download', exact: true })
    assert.equal(await downloadFile.getAttribute('data-variant'), 'default')
    const close = dialog.getByRole('button', { name: 'Close', exact: true }).last()
    assert.equal(await close.getAttribute('data-variant'), 'outline')
    await screenshot('download-actions-320-light')
    await Promise.all([probe.waitForEvent('download'), downloadFile.click()])
    const announcement = probe
      .locator('section[aria-live="polite"]:has([data-sonner-toaster])')
      .filter({ hasText: 'Download started.' })
    await announcement.waitFor({ state: 'attached' })
    evidence.toastAnnounced = true
    await close.click()
    await dialog.waitFor({ state: 'hidden' })
    await probe.waitForFunction(() => document.body.style.pointerEvents !== 'none')
    const toast = probe.locator('.onesync-toast').getByText('Download started.', { exact: true })
    await toast.waitFor()
    evidence.toast = await toast.evaluate((text) => {
      const rect = text.closest('.onesync-toast').getBoundingClientRect()
      const header = document.querySelector('.remote-header').getBoundingClientRect()
      const nav = document.querySelector('.remote-primary-nav').getBoundingClientRect()
      const hit = [...document.querySelectorAll('.remote-nav-item')].slice(0, 3).map((button) => {
        const box = button.getBoundingClientRect()
        return button.contains(
          document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
        )
      })
      const pointerEvents = getComputedStyle(text.closest('.onesync-toast')).pointerEvents
      return {
        top: rect.top,
        headerBottom: header.bottom,
        navBottom: nav.bottom,
        hit,
        pointerEvents,
      }
    })
    assert.ok(evidence.toast.top >= evidence.toast.headerBottom, JSON.stringify(evidence.toast))
    assert.deepEqual(evidence.toast.hit, [true, true, true], JSON.stringify(evidence.toast))
    assert.equal(evidence.toast.pointerEvents, 'none')
    await screenshot('toast-nav-320-light')
    await route('profiles').click()
    const sort = probe.getByRole('combobox', { name: 'Sort by name' })
    await sort.click()
    await probe.getByRole('option', { name: 'Name A–Z', exact: true }).waitFor()
    await probe.keyboard.press('Escape')
    await screenshot('profile-name-sort-320-light')

    await probe.evaluate(() => {
      localStorage.setItem('onesync.remote.language', 'vi')
      localStorage.setItem('onesync.remote.theme', 'dark')
    })
    await probe.reload()
    await route('history').click()
    const cell = fixtureRow.locator('[data-history-column="time"]')
    await cell.waitFor()
    evidence.dateBefore = await cell.innerText()
    await route('settings').click()
    await probe.getByText('en-US', { exact: true }).waitFor()
    await route('history').click()
    await cell.waitFor()
    evidence.dateAfter = await cell.innerText()
    assert.equal(evidence.dateAfter, evidence.dateBefore)
    assert.match(evidence.dateAfter, /6\/7\/24/)
    await screenshot('vi-history-320-dark')
    await probe.locator('.onesync-table-action-panel__trigger').first().click()
    const date = probe.locator('[role="dialog"] input[placeholder="DD/MM/YYYY"]').first()
    await date.fill('2024-07-06')
    assert.equal(await date.inputValue(), '06/07/2024')
    await screenshot('vi-date-mask-320-dark')
    await Promise.all([
      probe.waitForResponse((response) => {
        const url = new URL(response.url())
        return url.pathname === '/api/v1/history' && url.searchParams.get('from') === '2024-07-06'
      }),
      probe
        .locator('.onesync-table-action-panel__dialog button')
        .getByText(/Áp dụng bộ lọc/)
        .click(),
    ])
    evidence.isoRequest = '2024-07-06'
    await probe.request.get(new URL('/__fixture/empty', base).href)
    await probe.reload()
    await route('history').click()
    const footer = probe.locator('.remote-history-page .remote-pagination-row')
    await footer.getByRole('combobox').waitFor()
    assert.equal(await footer.locator('.page-navigation').count(), 0)
    await screenshot('empty-history-320-dark')
  } finally {
    historyEvent.time = previousTime
    await probe.request.get(new URL('/__fixture/populated', base).href)
    await probe.request.get(new URL('/__fixture/authenticated', base).href)
    await context.close()
  }
  fs.writeFileSync(
    path.join(output, 'lan-visual-audit-regression.json'),
    JSON.stringify(evidence, null, 2) + '\n',
  )
  return evidence
}

async function verifyFocusOwnership(browser, base) {
  const context = await browser.newContext({ locale: 'en-US' })
  const probe = await context.newPage()
  const results = []
  const errors = []
  probe.on('pageerror', (error) => errors.push(error.message))
  const navigate = (route) => probe.locator('.remote-nav-item[data-route="' + route + '"]').click()
  async function check(name, locator, kind) {
    await probe.keyboard.press('Tab')
    await locator.focus()
    const data = await locator.evaluate(async (node) => {
      const group = node.closest('[data-slot="input-group"]')
      await Promise.allSettled(
        [node, group].flatMap((part) => part?.getAnimations() ?? []).map((item) => item.finished),
      )
      function style(part) {
        if (!part) return null
        const css = getComputedStyle(part)
        const { x, y, width, height } = part.getBoundingClientRect()
        return {
          outline: css.outlineStyle,
          offset: css.outlineOffset,
          width: css.outlineWidth,
          color: css.outlineColor,
          shadow: css.boxShadow,
          rect: { x, y, width, height },
        }
      }
      return {
        focus: node.matches(':focus-visible'),
        target: style(node),
        group: style(group),
      }
    })
    results.push({ name, kind, ...data })
    await probe.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' })
  }
  try {
    for (const [width, theme, forcedColors] of [
      [320, 'light', 'none'],
      [1180, 'light', 'none'],
      [1180, 'dark', 'none'],
      [320, 'light', 'active'],
    ]) {
      const suffix = width + '-' + theme + '-' + forcedColors
      await probe.setViewportSize({ width, height: 780 })
      await probe.emulateMedia({ colorScheme: theme, forcedColors })
      await probe.goto(base)
      await probe.evaluate((value) => localStorage.setItem('onesync.remote.theme', value), theme)
      await probe.reload()
      await probe.locator('.remote-shell').waitFor()
      if (width === 320 && forcedColors === 'none') {
        const navigation = probe.locator('.remote-primary-nav')
        const expected = await navigation.locator('.remote-nav-item').count()
        const visited = new Set()
        for (let tab = 0; tab < 20 && visited.size < expected; tab++) {
          await probe.keyboard.press('Tab')
          const item = await navigation.evaluate(async (nav) => {
            // Allow native scroll and the nav's own nearest-edge reveal to settle.
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            )
            const active = document.activeElement
            if (!active?.matches('.remote-nav-item')) return null
            const outer = nav.getBoundingClientRect()
            const inner = active.getBoundingClientRect()
            return {
              route: active.dataset.route,
              visible: inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5,
            }
          })
          if (!item) continue
          assert.ok(item.visible, 'Tab must reveal all of ' + item.route)
          visited.add(item.route)
        }
        assert.equal(visited.size, expected, 'Tab must visit every LAN sidebar item')
        await probe.screenshot({ path: path.join(output, 'sidebar-last-keyboard-focus-320.png') })
      }
      await navigate('settings')
      const sidebarSettings = probe.locator('.remote-nav-item[data-route="settings"]')
      await check('sidebar-' + suffix, sidebarSettings, width === 320 ? 'inset' : 'rhea')
      if (width > 1024) {
        const toggle = probe.locator('.remote-sidebar__brand > button')
        const isCircular = (button) => {
          const { width, height } = button.getBoundingClientRect()
          const radius = Number.parseFloat(getComputedStyle(button).borderTopLeftRadius)
          return width === 32 && height === 32 && radius >= 16
        }
        await toggle.hover()
        assert.equal(await toggle.evaluate(isCircular), true, 'The expanded toggle is circular')
        await toggle.click()
        await probe.locator('.remote-sidebar[data-state="collapsed"]').waitFor()
        await toggle.hover()
        assert.equal(await toggle.evaluate(isCircular), true, 'The collapsed toggle is circular')
        await toggle.press('Enter')
        await probe.locator('.remote-sidebar[data-state="expanded"]').waitFor()
        await probe.locator('.remote-nav-item[data-route="overview"]').hover()
        const appearance = await sidebarSettings.evaluate(async (item) => {
          const sidebar = item.closest('.remote-sidebar')
          const hovered = sidebar.querySelector('.remote-nav-item:hover')
          await Promise.allSettled(
            [item, hovered].flatMap((node) =>
              (node?.getAnimations() ?? []).map((animation) => animation.finished),
            ),
          )
          const style = getComputedStyle(item)
          const surface = getComputedStyle(sidebar)
          const hoverStyle = getComputedStyle(hovered)
          const primary = style.getPropertyValue('--primary').trim()
          const foreground = style.getPropertyValue('--foreground').trim()
          const expectedHover = `color-mix(in oklch, ${primary}, ${foreground} 10%)`
          // The Vite bundle may minify OKLCH lightness to a percentage.
          const color = document.createElement('canvas').getContext('2d')
          const normalize = (value) => {
            color.fillStyle = value.trim()
            return color.fillStyle
          }
          return {
            radius: style.borderRadius,
            hoverRadius: hoverStyle.borderRadius,
            hover: normalize(hoverStyle.backgroundColor) === normalize(expectedHover),
            labelSize: style.fontSize,
            iconWidth: item.querySelector('svg').getBoundingClientRect().width,
            surface:
              normalize(surface.backgroundColor) ===
              normalize(surface.getPropertyValue('--sidebar')),
            selection:
              normalize(style.backgroundColor) === normalize(style.getPropertyValue('--primary')),
            marker:
              normalize(getComputedStyle(item, '::after').backgroundColor) ===
              normalize(style.getPropertyValue('--primary-foreground')),
            selectionText:
              normalize(style.color) === normalize(style.getPropertyValue('--primary-foreground')),
            hoverText:
              normalize(hoverStyle.color) ===
              normalize(hoverStyle.getPropertyValue('--primary-foreground')),
          }
        })
        assert.deepEqual(appearance, {
          radius: '8px',
          hoverRadius: '8px',
          hover: true,
          labelSize: '14px',
          iconWidth: 16,
          surface: true,
          selection: true,
          marker: true,
          selectionText: true,
          hoverText: true,
        })
      }
      const themeSelect = probe.getByRole('combobox', { name: 'Theme' })
      await check('select-' + suffix, themeSelect, forcedColors === 'active' ? 'inset' : 'rhea')
      await themeSelect.press('Enter')
      const options = probe.getByRole('option')
      await probe.locator('[role=option]:focus').waitFor()
      const movement = await options.evaluateAll((nodes) => {
        const current = nodes.indexOf(document.activeElement)
        const next = nodes.findIndex(
          (node, index) => index > current && node.getAttribute('aria-disabled') !== 'true',
        )
        const previous = nodes.findLastIndex(
          (node, index) => index < current && node.getAttribute('aria-disabled') !== 'true',
        )
        return next >= 0 ? { key: 'ArrowDown', index: next } : { key: 'ArrowUp', index: previous }
      })
      assert.ok(movement.index >= 0, 'Theme select must offer another enabled option')
      await probe.keyboard.press(movement.key)
      const destination = options.nth(movement.index)
      // Radix schedules keyboard focus after the key event. Never sample the old option.
      await probe.waitForFunction((index) => {
        const selected = document.querySelectorAll('[role=option]')[index]
        return selected && selected === document.activeElement
      }, movement.index)
      const activeOption = await destination.evaluate(async (node) => {
        await Promise.allSettled(node.getAnimations().map((animation) => animation.finished))
        const css = getComputedStyle(node)
        return [css.outlineStyle, css.outlineWidth, css.outlineColor, css.backgroundColor]
      })
      if (forcedColors === 'none') {
        assert.ok(
          activeOption[0] === 'none' ||
            activeOption[1] === '0px' ||
            activeOption[2] === 'rgba(0, 0, 0, 0)',
        )
        assert.notEqual(activeOption[3], 'rgba(0, 0, 0, 0)')
      } else assert.deepEqual(activeOption.slice(0, 2), ['solid', '2px'])
      await probe.keyboard.press('Escape')
      await probe.getByRole('option').first().waitFor({ state: 'hidden' })
      const help = probe.locator('.remote-settings-page .remote-help-trigger').first()
      await check('help-trigger-' + suffix, help, 'inset')
      await help.press('Enter')
      const helpSurface = probe.locator('.remote-help-surface').first()
      await helpSurface.waitFor()
      const arrow = await helpSurface.evaluate((node) => {
        const arrow = node.querySelector('[data-onesync-arrow]')
        const rect = arrow.getBoundingClientRect()
        const pane = node.getBoundingClientRect()
        return {
          overflow: getComputedStyle(node).overflow,
          arrowArea: rect.width * rect.height,
          outside: rect.top < pane.top || rect.bottom > pane.bottom,
        }
      })
      assert.equal(arrow.overflow, 'visible', 'Help arrow must not share the clipping scrollport')
      assert.ok(arrow.arrowArea > 0 && arrow.outside)
      await probe.screenshot({
        path: path.join(output, 'help-arrow-' + suffix + '.png'),
        animations: 'disabled',
      })
      await probe.keyboard.press('Escape')
      await helpSurface.waitFor({ state: 'hidden' })
      await navigate('history')
      const filter = probe.getByRole('button', { name: 'Filter', exact: true })
      await check('history-filter-' + suffix, filter, width === 320 ? 'inset' : 'rhea')
      await filter.click()
      const date = probe
        .locator('input[data-slot="input-group-control"][placeholder="MM/DD/YYYY"]')
        .first()
      await check('history-date-' + suffix, date, width === 320 ? 'group' : 'rhea-group')
      await check(
        'history-calendar-' + suffix,
        date.locator('..').getByRole('button').first(),
        'inset',
      )
      if (width === 320) {
        const dialog = probe.getByRole('dialog', { name: 'Filter', exact: true })
        await expandAdvancedHistoryFilters(dialog)
        const maxSize = dialog.getByRole('textbox', { name: 'Maximum size (bytes)', exact: true })
        await check('filter-last-field-' + suffix, maxSize, 'inset')
        const gap = await maxSize.evaluate((node) => {
          const viewport = node.closest('.onesync-table-action-panel__content')
          return viewport.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom
        })
        assert.ok(gap >= 3, 'Leave room at the end of the filter scrollport')
        const close = dialog.getByRole('button', { name: 'Close', exact: true })
        await check('filter-close-x-' + suffix, close, 'inset')
        const { width: w, height: h } = await close.boundingBox()
        assert.equal(w, 40)
        assert.equal(h, 40)
      }
      if (forcedColors === 'active') {
        // Exercise the component's invalid-state contract independently of
        // the fixture's particular History form error presentation.
        await date.evaluate((node) => node.setAttribute('aria-invalid', 'true'))
        await date.focus()
        const invalid = await date.evaluate((node) => {
          const css = getComputedStyle(node.closest('[data-slot="input-group"]'))
          return { outline: css.outlineStyle, border: css.borderTopStyle }
        })
        assert.deepEqual(invalid, { outline: 'solid', border: 'dashed' })
        await date.evaluate((node) => node.removeAttribute('aria-invalid'))
      }
      await probe.keyboard.press('Escape')
      await navigate('accounts')
      await check('accounts-filter-' + suffix, filter, width === 320 ? 'inset' : 'rhea')
      await navigate('profiles')
      await check(
        'profiles-search-' + suffix,
        probe.locator('input[type="search"]:visible').first(),
        forcedColors === 'active' ? 'group' : 'rhea-group',
      )
    }
    await probe.request.get(new URL('/__fixture/logged-out', base).href)
    await probe.reload()
    await check('auth-fallback', probe.getByRole('textbox', { name: 'Username' }), 'fallback')
    await probe.emulateMedia({ forcedColors: 'none' })
    await check('auth-rhea-username', probe.getByRole('textbox', { name: 'Username' }), 'rhea')
    await check(
      'auth-rhea-sign-in',
      probe.getByRole('button', { name: 'Sign in', exact: true }),
      'rhea',
    )
    await probe.getByRole('tab', { name: 'Guest', exact: true }).press('Enter')
    await probe.emulateMedia({ forcedColors: 'active' })
    const code = probe.getByRole('textbox', { name: 'Pairing code', exact: true })
    await probe.keyboard.press('Tab')
    await code.focus()
    const slot = probe.locator('[data-slot=input-otp-slot][data-active=true]')
    assert.deepEqual(
      await slot.evaluate((node) => {
        const css = getComputedStyle(node)
        return [css.outlineStyle, css.outlineWidth, css.boxShadow]
      }),
      ['solid', '2px', 'none'],
      'The visible pairing cell must own the forced-colors cue',
    )
    const failures = results.filter(({ kind, focus, target, group }) => {
      const noOutline = (node) =>
        node.outline === 'none' || node.width === '0px' || node.color === 'rgba(0, 0, 0, 0)'
      if (kind === 'rhea') return !focus || !noOutline(target) || !target.shadow.includes('3px')
      if (kind === 'rhea-group')
        return (
          !focus ||
          !noOutline(target) ||
          !group ||
          !noOutline(group) ||
          !group.shadow.includes('3px')
        )
      if (!focus) return true
      if (kind === 'inset')
        return (
          target.outline !== 'solid' || parseFloat(target.offset) >= 0 || target.shadow !== 'none'
        )
      if (kind === 'group') {
        return (
          target.outline !== 'none' ||
          group?.outline !== 'solid' ||
          parseFloat(group.offset) >= 0 ||
          group.shadow !== 'none'
        )
      }
      return target.outline !== 'solid'
    })
    assert.deepEqual(errors, [])
    assert.deepEqual(
      failures.map(({ name }) => name),
      [],
    )
    return results
  } finally {
    fs.writeFileSync(
      path.join(output, 'lan-focus-ownership.json'),
      JSON.stringify({ results, errors }, null, 2),
    )
    await context.close()
  }
}

async function verifyResizeOverlays(browser, base) {
  const context = await browser.newContext({
    viewport: { width: 320, height: 540 },
    locale: 'en-US',
  })
  const probe = await context.newPage()
  probe.setDefaultTimeout(7000)
  const pageErrors = []
  probe.on('pageerror', (error) => pageErrors.push(error.message))
  const results = []
  try {
    await probe.goto(base)
    await probe.locator('.remote-shell').waitFor()
    for (const { width, height, theme } of [
      { width: 320, height: 360, theme: 'light' },
      { width: 760, height: 650, theme: 'dark' },
      { width: 761, height: 650, theme: 'light' },
      { width: 1024, height: 768, theme: 'dark' },
      { width: 1025, height: 768, theme: 'light' },
      { width: 1039, height: 768, theme: 'dark' },
      { width: 1040, height: 768, theme: 'light' },
      { width: 1072, height: 768, theme: 'dark' },
      { width: 1073, height: 768, theme: 'light' },
      { width: 1180, height: 810, theme: 'dark' },
    ]) {
      await probe.setViewportSize({ width, height })
      await probe.evaluate(
        (nextTheme) => localStorage.setItem('onesync.remote.theme', nextTheme),
        theme,
      )
      await probe.reload()
      await probe.locator('.remote-shell').waitFor()
      for (const [route, label] of [
        ['history', 'Filter'],
        ['history', 'Sort'],
        ['accounts', 'Filter'],
      ]) {
        await probe.locator('.remote-nav-item[data-route="' + route + '"]').click()
        await probe.getByRole('button', { name: label, exact: true }).click()
        const surface = probe.locator('.onesync-table-action-panel__surface:visible')
        await surface.waitFor()
        const measurement = await surface.evaluate(async (panel) => {
          await Promise.allSettled(panel.getAnimations().map((animation) => animation.finished))
          const box = panel.getBoundingClientRect()
          const summary = (el) => ({
            className: el.getAttribute('class'),
            name: el.getAttribute('aria-label') ?? el.getAttribute('placeholder'),
            slot: el.getAttribute('data-slot'),
            height: Math.round(el.getBoundingClientRect().height),
            width: el.clientWidth,
            scrollWidth: el.scrollWidth,
          })
          const content = panel.querySelector('.onesync-table-action-panel__content')
          const bounds = content.getBoundingClientRect()
          const overflow = [...content.querySelectorAll('*')]
            .filter((el) => {
              const child = el.getBoundingClientRect()
              return (
                child.width > 1 &&
                child.height > 1 &&
                (child.left < bounds.left - 1 || child.right > bounds.right + 1)
              )
            })
            .map(summary)
          const scrollers = [panel, content].map((el) => {
            const previous = el.scrollLeft
            el.scrollLeft = 100
            const maxScroll = el.scrollLeft
            el.scrollLeft = previous
            return { ...summary(el), maxScroll }
          })
          return {
            kind: panel.classList.contains('onesync-table-action-panel__dialog')
              ? 'dialog'
              : 'popover',
            left: Math.round(box.left),
            right: Math.round(box.right),
            controls: [
              ...content.querySelectorAll(
                '[data-slot="input"], [data-slot="input-group"], [data-slot="select-trigger"]',
              ),
            ].map(summary),
            actions: [
              ...panel.querySelectorAll(
                '[data-slot="dialog-footer"] [data-slot="button"], .onesync-table-action-panel__actions [data-slot="button"]',
              ),
            ].map(summary),
            scrollers,
            overflow,
          }
        })
        results.push({ width, height, theme, route, label, ...measurement })
        fs.writeFileSync(
          path.join(output, 'lan-overlay-resize.json'),
          JSON.stringify({ results, pageErrors }, null, 2) + '\n',
        )
        if (
          route === 'history' &&
          label === 'Filter' &&
          [320, 760, 761, 1025, 1180].includes(width)
        ) {
          await probe.screenshot({
            path: path.join(output, 'resize-history-filter-' + width + '.png'),
            animations: 'disabled',
          })
        }
        await probe.keyboard.press('Escape')
        await surface.waitFor({ state: 'hidden' })
      }
    }
  } finally {
    await context.close()
  }

  assert.deepEqual(pageErrors, [])
  for (const item of results) {
    const expected = item.width <= 760 ? 40 : 32
    assert.ok(
      item.controls.length > 0 && item.controls.every(({ height }) => height === expected),
      JSON.stringify(item),
    )
    assert.ok(
      item.scrollers.every(({ maxScroll }) => maxScroll === 0),
      JSON.stringify(item),
    )
    assert.ok(item.left >= 0 && item.right <= item.width, JSON.stringify(item))
  }
  return results
}

;(async () => {
  let browser
  let touchContext
  let overviewOverlayMetrics
  let overviewOverlayDarkMetrics
  let remoteHistoryViewMetrics
  let auth320Layout
  let authHelpGeometry
  let registration320Layout
  let registrationHelpGeometry
  let authPasswordToggleGeometry
  let registrationPasswordToggleGeometry
  let authDarkHelpGeometry
  let registrationDarkHelpGeometry
  let profileSortDropdownGeometry
  let accountsFilterPopoverMetrics
  let accountsFilterDarkPopoverMetrics
  let accountPasswordMobileLayout
  let accountPasswordTabletLayout
  let accountPasswordShortValidation
  let accountPasswordDarkShortValidation
  let touchInteractionMetrics
  let touchPaginationMetrics = {}
  let historyDateThemeLight
  let historyDateThemeDark
  const pageErrors = []
  const consoleErrors = []
  const expectedFixtureHttpFailures = []
  const destructiveDialogChecks = []
  fs.mkdirSync(output, { recursive: true })
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = 'http://127.0.0.1:' + server.address().port + '/'
    try {
      browser = await chromium.launch({ headless: true, channel: 'msedge' })
    } catch {
      browser = await chromium.launch({ headless: true })
    }

    if (process.argv.includes('--session-recovery')) {
      const checks = await verifySessionRecoveryAndSearch(browser, base)
      console.log(JSON.stringify({ checks, evidence: output }))
      return
    }
    await verifyLanNavigationPalettes(browser, base)
    if (process.argv.includes('--navigation-palette-only')) {
      console.log('LAN navigation palette: 12 cases passed')
      return
    }

    const context = await browser.newContext({
      locale: 'en-US',
      viewport: { width: 1440, height: 1000 },
    })
    await context.addInitScript(() => {
      if (!localStorage.getItem('onesync.remote.theme'))
        localStorage.setItem('onesync.remote.theme', 'light')
    })
    const page = await context.newPage()
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const captureConsole = (message) => {
      if (message.type() !== 'error') return
      const text = message.text()
      // These 503 and 401 responses are injected to verify error presentation and recovery paths.
      if (text.includes('503 (Service Unavailable)') || text.includes('401 (Unauthorized)'))
        expectedFixtureHttpFailures.push(text)
      else
        consoleErrors.push(
          text + (message.location().url ? ' [' + message.location().url + ']' : ''),
        )
    }
    page.on('console', captureConsole)
    await page.goto(base, { waitUntil: 'networkidle' })
    // Exercise the signed-out retry against the real session status, before the wider UI smoke.
    const bootstrapRecovery = []
    if (process.argv.includes('--focus-ownership')) {
      const checks = await verifyFocusOwnership(browser, base)
      console.log(JSON.stringify({ focusChecks: checks.length, evidence: output }))
      return
    }
    if (process.argv.includes('--resize-overlays')) {
      const overlays = await verifyResizeOverlays(browser, base)
      console.log(JSON.stringify({ overlayChecks: overlays.length, evidence: output }))
      return
    }
    if (!process.argv.includes('--bootstrap-recovery-only')) {
      const visualAudit = await verifyVisualAudit(browser, base, captureConsole, pageErrors)
      if (process.argv.includes('--visual-audit-only')) {
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log(JSON.stringify({ visualAudit, evidence: output }))
        return
      }
    }
    await page.request.get(new URL('/__fixture/logged-out', base).href)
    for (const { theme, width, height } of [
      { theme: 'dark', width: 320, height: 740 },
      { theme: 'light', width: 1440, height: 1000 },
    ]) {
      await page.setViewportSize({ width, height })
      await page.evaluate((value) => localStorage.setItem('onesync.remote.theme', value), theme)
      await page.request.get(new URL('/__fixture/bootstrap-failure', base).href)
      await page.reload({ waitUntil: 'networkidle' })
      const error = page.getByText('OneSync will try to connect again automatically.', {
        exact: false,
      })
      await error.waitFor()
      const alertContrast = await textContrast(error)
      assertTextContrast(alertContrast, 'LAN error description (' + theme + ')')
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
      const before = 'remote-signed-out-retry-' + theme + '-' + width + '.png'
      await page.screenshot({
        path: path.join(output, before),
        fullPage: true,
        animations: 'disabled',
      })
      const [bootstrapResponse, sessionResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/bootstrap' && response.status() === 200,
          { timeout: 8000 },
        ),
        page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/session', {
          timeout: 8000,
        }),
        page.request.get(new URL('/__fixture/bootstrap-recovery', base).href),
      ])
      assert.equal(sessionResponse.status(), 401)
      await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ timeout: 8000 })
      await error.waitFor({ state: 'detached' })
      const primaryContrast = await primaryHoverContrast(
        page.getByRole('button', { name: 'Sign in', exact: true }),
      )
      assertTextContrast(primaryContrast.normal, 'LAN Sign in (' + theme + ')')
      assertTextContrast(primaryContrast.hover, 'LAN Sign in hover (' + theme + ')')
      const after = 'remote-signed-out-recovered-' + theme + '-' + width + '.png'
      await page.screenshot({
        path: path.join(output, after),
        fullPage: true,
        animations: 'disabled',
      })
      bootstrapRecovery.push({
        width,
        height,
        theme,
        bootstrapStatus: bootstrapResponse.status(),
        sessionStatus: sessionResponse.status(),
        alertContrast,
        primaryContrast,
        before,
        after,
      })
    }
    const bootstrapEvidence = path.join(output, 'bootstrap-recovery.json')
    fs.writeFileSync(bootstrapEvidence, JSON.stringify(bootstrapRecovery, null, 2) + '\n')
    if (process.argv.includes('--bootstrap-recovery-only')) {
      console.log(JSON.stringify({ bootstrapRecovery, evidence: bootstrapEvidence }))
      return
    }

    await page.request.get(new URL('/__fixture/authenticated', base).href)
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await page.getByText('Scan 2', { exact: true }).waitFor()
    await verifySessionRecoveryAndSearch(browser, base)
    if (process.argv.includes('--touch-swipe-audit')) {
      const touchGestures = await verifyHistoryTouchGestures(browser, base, { requireSwipe: true })
      console.log(JSON.stringify({ touchGestures, evidence: output }))
      return
    }
    if (process.argv.includes('--pr-smoke')) {
      await clickRoute(page, 'settings', 'Settings')
      const settings = page.locator('.remote-settings-page')
      await settings.waitFor()
      await settings.getByText('Hide to tray when closing', { exact: true }).waitFor()
      assert.equal(
        await settings.getByText('This preference only applies', { exact: false }).count(),
        0,
      )
      assert.equal(
        await settings
          .getByText('This language sets text, dates, and numbers', { exact: false })
          .count(),
        0,
      )
      const settingsHelp = settings.locator('.remote-help-trigger').first()
      await settingsHelp.press('Enter')
      const settingsHelpSurface = page
        .locator('.remote-help-surface')
        .filter({ hasText: 'This preference only applies' })
      await settingsHelpSurface.waitFor()
      await page.keyboard.press('Escape')
      await settingsHelpSurface.waitFor({ state: 'hidden' })
      await clickRoute(page, 'accounts', 'Accounts')
      await page.getByRole('button', { name: 'Create account', exact: true }).click()
      const createDialog = page.getByRole('dialog', { name: 'Create account' })
      await createDialog.waitFor()
      const role = createDialog.getByRole('combobox', { name: 'Role' })
      await role.click()
      await page.getByRole('option', { name: 'Admin', exact: true }).click()
      assert.equal(await createDialog.locator('input[name=role]').inputValue(), 'administrator')
      await role.click()
      await page.getByRole('option', { name: 'User', exact: true }).click()
      assert.equal(await createDialog.locator('input[name=role]').inputValue(), 'standard_user')
      assert.equal(
        await createDialog
          .getByText('The user must change their password at first sign-in.', { exact: false })
          .count(),
        0,
      )
      const accountHelp = createDialog.locator('.remote-help-trigger')
      await accountHelp.press('Enter')
      const accountHelpSurface = page
        .locator('.remote-help-surface')
        .filter({ hasText: 'The user must change their password at first sign-in.' })
      await accountHelpSurface.waitFor()
      await page.keyboard.press('Escape')
      await accountHelpSurface.waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await createDialog.waitFor({ state: 'hidden' })
      await clickRoute(page, 'overview', 'Overview')
      await page.setViewportSize({ width: 390, height: 500 })
      const wheelRoundTrips = await assertWheelRoundTrips(page, {
        scrollport: '.remote-content',
        shell: '.remote-shell',
        keepScrollportHeight: true,
      })
      await page.setViewportSize({ width: 1440, height: 1000 })
      const touchGestures = await verifyHistoryTouchGestures(browser, base, { requireSwipe: true })
      const headerSurfaces = [
        await require('./page-header-contract.cjs').verifyPageHeader(
          page.locator('.remote-header'),
          'body',
        ),
      ]
      await page.screenshot({
        path: path.join(output, 'remote-header-1440-light.png'),
        animations: 'disabled',
      })
      const axeScans = []
      if (process.argv.includes('--axe')) {
        axeScans.push(await scanAccessibility(page, 'overview'))
        await page.screenshot({
          path: path.join(output, 'remote-axe-overview.png'),
          animations: 'disabled',
        })
      }
      await page.evaluate(() => localStorage.setItem('onesync.remote.language', 'vi'))
      await page.setViewportSize({ width: 320, height: 800 })
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForFunction(() => document.documentElement.lang === 'vi')
      await page
        .locator('.remote-overview-sync-banner')
        .getByText(/\d+ hồ sơ đang hoạt động\./)
        .waitFor()
      await clickRoute(page, 'settings', 'Cài đặt')
      await page.getByText('Ẩn vào khay khi đóng cửa sổ', { exact: true }).waitFor()
      await clickRoute(page, 'overview', 'Tổng quan')
      await page.evaluate(() => localStorage.setItem('onesync.remote.theme', 'dark'))
      await page.reload({ waitUntil: 'networkidle' })
      await page.locator('.remote-header').waitFor()
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
      headerSurfaces.push(
        await require('./page-header-contract.cjs').verifyPageHeader(
          page.locator('.remote-header'),
          'body',
        ),
      )

      await page.screenshot({
        path: path.join(output, 'remote-header-320-dark.png'),
        animations: 'disabled',
      })
      if (process.argv.includes('--axe')) {
        axeScans.push(await scanAccessibility(page, 'page-header-vi-320-dark', '.remote-header'))
      }
      // Keep the existing full-page light-theme History filter check.
      await page.evaluate(() => localStorage.setItem('onesync.remote.theme', 'light'))
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')

      await page.locator('.remote-nav-item[data-route="history"]').click()
      await page.locator('.onesync-table-action-panel__trigger').first().click()
      const startDate = page.getByLabel('Từ ngày', { exact: true })
      const keyboardOrder = await assertMaskedDateThroughKeys(page, {
        from: startDate,
        to: page.getByLabel('Đến ngày', { exact: true }),
        digits: '29022024',
        printed: '29/02/2024',
      })
      const paste = await verifyHostedPaste(page, startDate, '2024-02-29', '29/02/2024')
      await startDate.press('Control+a')
      await page.keyboard.press('Backspace')
      assert.equal(await selectLeapDayFromHistoryCalendar(page, startDate), '29/02/2024')
      await page.setViewportSize({ width: 320, height: 470 })
      await assertCalendarKeyboardAndFit(page, startDate)
      await assertCalendarKeyboardAndFit(
        page,
        page
          .locator('.onesync-table-action-panel__surface:visible input[inputmode=numeric]')
          .nth(1),
      )
      const shortDate = await selectLeapDayFromHistoryCalendar(
        page,
        startDate,
        async (menu, year) => {
          const response = await page.waitForResponse(
            (candidate) => new URL(candidate.url()).pathname === '/api/v1/history',
            { timeout: 12_000 },
          )
          assert.equal(response.status(), 200)
          await response.finished()
          await page.evaluate(
            () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
          )
          assert.equal(
            await year.getAttribute('aria-expanded'),
            'true',
            'History refresh must leave the year menu open',
          )
          assert.ok(
            await menu.isVisible(),
            'History refresh must preserve the visible year options',
          )
        },
      )
      assert.equal(shortDate, '29/02/2024')
      await page.setViewportSize({ width: 320, height: 800 })
      assert.equal(await startDate.inputValue(), '29/02/2024')
      if (process.argv.includes('--axe')) {
        axeScans.push(await scanAccessibility(page, 'history-filters-vi-320'))
        await page.screenshot({
          path: path.join(output, 'remote-axe-history-vi-320.png'),
          animations: 'disabled',
        })
      }
      const [historyResponse] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url())
          return url.pathname === '/api/v1/history' && url.searchParams.get('from') === '2024-02-29'
        }),
        page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click(),
      ])
      assert.equal(historyResponse.status(), 200)
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      const blockingAxe = axeScans.some((scan) =>
        scan.violations.some(({ impact }) => impact === 'serious' || impact === 'critical'),
      )
      const result = {
        result: blockingAxe ? 'failed' : 'passed',
        mode: 'pr-smoke',
        inputInteractions: { wheelRoundTrips, touchGestures, keyboardOrder, paste },
        headerSurfaces,
        bootstrapRecovery,
        isoDate: '2024-02-29',
        pageErrors,
        consoleErrors,
        axeScans,
        evidence: output,
      }
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n')
      assert.ok(!blockingAxe, 'LAN axe scans reported a serious or critical issue; see result.json')
      console.log(JSON.stringify(result))
      return
    }

    const overviewBannerImage = await page
      .locator('.remote-overview-sync-banner__image')
      .evaluate((image) => ({
        complete: image.complete,
        naturalWidth: image.naturalWidth,
        source: new URL(image.src).pathname,
      }))
    assert.ok(
      overviewBannerImage.complete && overviewBannerImage.naturalWidth > 0,
      JSON.stringify(overviewBannerImage),
    )
    const badgeThemeChecks = []
    const badgePage = await context.newPage()
    await badgePage.route('**/api/v1/overview', async (route) => {
      const response = await route.fetch()
      const overview = await response.json()
      const profiles = overview.profiles.map((item) => ({ ...item, status: 'error' }))
      await route.fulfill({ response, json: { ...overview, profiles } })
    })
    try {
      for (const { theme, width } of [
        { theme: 'light', width: 390 },
        { theme: 'dark', width: 1440 },
      ]) {
        await badgePage.setViewportSize({ width, height: 800 })
        await badgePage.goto(base, { waitUntil: 'networkidle' })
        await badgePage.evaluate(
          (value) => localStorage.setItem('onesync.remote.theme', value),
          theme,
        )
        await badgePage.reload({ waitUntil: 'networkidle' })
        const badge = badgePage
          .locator('.remote-profile-card [data-slot="badge"][data-tone="danger"]')
          .first()
        await badge.waitFor()
        assert.equal(await badgePage.locator('html').getAttribute('data-theme'), theme)
        const title = badgePage.locator('.remote-profile-card__name').first()
        const titleLines = await title.evaluate((element) => {
          const range = document.createRange()
          range.selectNodeContents(element)
          return new Set([...range.getClientRects()].map((rect) => rect.top)).size
        })
        assert.equal(
          titleLines,
          1,
          'short LAN profile name should not collapse into a narrow column',
        )
        const contrast = await textContrast(badge)
        assertTextContrast(contrast, 'LAN profile error badge (' + theme + ')')
        const file = 'remote-token-error-badge-' + theme + '-' + width + '.png'
        await badgePage.screenshot({
          path: path.join(output, file),
          fullPage: true,
          animations: 'disabled',
        })
        badgeThemeChecks.push({ theme, width, contrast, titleLines, file })
      }
    } finally {
      await badgePage
        .evaluate(() => localStorage.setItem('onesync.remote.theme', 'light'))
        .catch(() => {})
      await badgePage.close()
    }
    overviewOverlayMetrics = await page
      .locator('.remote-overview-sync-banner__content')
      .evaluate((content) => {
        const style = getComputedStyle(content)
        const color = style.backgroundColor
        const rgbaAlpha = color.match(/^rgba\([^,]+,\s*[^,]+,\s*[^,]+,\s*([\d.]+)\)$/i)?.[1]
        const modernAlpha = color.match(/\/\s*([\d.]+)\s*\)$/)?.[1]
        return {
          backgroundColor: color,
          alpha: Number(rgbaAlpha ?? modernAlpha ?? 1),
          backdropFilter: style.backdropFilter,
          contentBounds: (() => {
            const rect = content.getBoundingClientRect()
            return { left: rect.left, right: rect.right }
          })(),
        }
      })
    assert.ok(
      overviewOverlayMetrics.alpha < 1,
      `Sync status surface should let the banner image show through: ${JSON.stringify(overviewOverlayMetrics)}`,
    )
    assert.match(
      overviewOverlayMetrics.backdropFilter,
      /blur\(/,
      `Sync status surface should soften the banner behind its text: ${JSON.stringify(overviewOverlayMetrics)}`,
    )
    const cspStyleMetrics = await page.evaluate(() => {
      const nonce =
        document.querySelector('meta[name="onesync-csp-nonce"]')?.getAttribute('content') ?? null
      const styleTags = [...document.querySelectorAll('style')]
      return {
        nonce,
        styleTags: styleTags.map((style) => ({
          nonce: style.nonce,
          ruleCount: (() => {
            try {
              return style.sheet?.cssRules.length ?? 0
            } catch {
              return 0
            }
          })(),
        })),
        providerStyleAttribute:
          document.querySelector('.remote-provider')?.getAttribute('style') ?? null,
      }
    })
    assert.equal(cspStyleMetrics.nonce, cspTestNonce, JSON.stringify(cspStyleMetrics))
    assert.ok(cspStyleMetrics.styleTags.length > 0, JSON.stringify(cspStyleMetrics))
    assert.ok(
      cspStyleMetrics.styleTags.every(({ nonce }) => nonce === cspTestNonce),
      JSON.stringify(cspStyleMetrics),
    )
    assert.equal(cspStyleMetrics.providerStyleAttribute, null, JSON.stringify(cspStyleMetrics))
    const initialGeometry = await page.evaluate(() => ({
      viewport: { width: innerWidth, height: innerHeight, scrollY },
      shell: (() => {
        const rect = document.querySelector('.remote-shell')?.getBoundingClientRect()
        return rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      })(),
      heading: (() => {
        const rect = document.querySelector('.remote-header h1')?.getBoundingClientRect()
        return (
          rect && {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            visibility: getComputedStyle(document.querySelector('.remote-header h1')).visibility,
          }
        )
      })(),
      portalNodes: [...document.querySelectorAll('[data-portal-node]')].map((node) => {
        const rect = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          position: style.position,
          zIndex: style.zIndex,
          pointerEvents: style.pointerEvents,
          background: style.backgroundColor,
          visibility: style.visibility,
        }
      }),
      center: (() => {
        const node = document.elementFromPoint(innerWidth / 2, innerHeight / 2)
        return (
          node && {
            tag: node.tagName,
            className: typeof node.className === 'string' ? node.className : '',
            text: node.textContent?.trim().slice(0, 80),
          }
        )
      })(),
    }))
    console.log(JSON.stringify({ initialGeometry }))
    await page.screenshot({
      path: path.join(output, 'remote-overview-data-light.png'),
      animations: 'disabled',
    })

    await page.setViewportSize({ width: 390, height: 640 })
    // Let the browser deliver the breakpoint change before dispatching the first scroll event.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
    await adjustRemotePageScroll(page, -10000)
    const metricStrip = await page.locator('.remote-metric-grid').evaluate((grid) => ({
      count: grid.querySelectorAll('dt').length,
      columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      gap: getComputedStyle(grid).columnGap,
      border: getComputedStyle(grid).borderTopWidth,
    }))
    assert.deepEqual(metricStrip, { count: 4, columns: 2, gap: '0px', border: '1px' })
    const sharedMobileCaption = await page
      .locator('.remote-metric-card__label')
      .first()
      .evaluate((label) => {
        const { fontSize, lineHeight } = getComputedStyle(label)
        return { fontSize, lineHeight }
      })
    assert.deepEqual(sharedMobileCaption, { fontSize: '10px', lineHeight: '14px' })
    const mobileChromeAtTop = await page.locator('.remote-shell').getAttribute('data-scroll-hidden')
    assert.equal(mobileChromeAtTop, 'false')
    const readMobileScrollport = () =>
      page.locator('.remote-content').evaluate((element) => {
        const { y, height } = element.getBoundingClientRect()
        return { y, height }
      })
    const compactTitle = page.locator('.remote-header h1')
    const headingBefore = await compactTitle.textContent()
    const naturalHeaderHeight = await page
      .locator('.remote-header')
      .evaluate((node) => node.offsetHeight)
    await compactTitle.evaluate((node) => {
      node.textContent = 'Đổi mật khẩu để tiếp tục và xác minh quyền truy cập tài khoản OneSync'
    })
    await page.waitForFunction((originalHeight) => {
      const header = document.querySelector('.remote-header')
      const title = header?.querySelector('h1')?.getBoundingClientRect()
      const first = document
        .querySelector('.remote-content > .remote-page')
        ?.getBoundingClientRect()
      return Boolean(
        header &&
        title &&
        first &&
        header.offsetHeight > originalHeight &&
        title.bottom <= header.getBoundingClientRect().bottom &&
        first.top >= header.getBoundingClientRect().bottom,
      )
    }, naturalHeaderHeight)
    await compactTitle.evaluate((node, text) => {
      node.textContent = text
    }, headingBefore)
    await page.waitForFunction((originalHeight) => {
      const header = document.querySelector('.remote-header')
      return header?.offsetHeight === originalHeight
    }, naturalHeaderHeight)
    const scrollportBeforeHide = await readMobileScrollport()
    await adjustRemotePageScroll(page, 14)
    assert.equal(await page.locator('.remote-shell').getAttribute('data-scroll-hidden'), 'false')
    await adjustRemotePageScroll(page, -14)
    const mobileOverviewScroll = await adjustRemotePageScroll(page, 160)
    assert.ok(mobileOverviewScroll.scrollTop > 0, JSON.stringify(mobileOverviewScroll))
    await page.waitForFunction(
      () => document.querySelector('.remote-shell')?.getAttribute('data-scroll-hidden') === 'true',
    )
    await page.waitForFunction(() => {
      const header = document.querySelector('.remote-header')?.getBoundingClientRect()
      const navigation = document.querySelector('.remote-sidebar')?.getBoundingClientRect()
      return Boolean(header && navigation && header.bottom < 1 && navigation.bottom < 1)
    })
    const mobileChromeHidden = await page.evaluate(() => ({
      headerBottom:
        document.querySelector('.remote-header')?.getBoundingClientRect().bottom ?? null,
      navigationBottom:
        document.querySelector('.remote-sidebar')?.getBoundingClientRect().bottom ?? null,
    }))
    assert.ok(
      mobileChromeHidden.headerBottom !== null &&
        mobileChromeHidden.headerBottom < 1 &&
        mobileChromeHidden.navigationBottom !== null &&
        mobileChromeHidden.navigationBottom < 1,
      JSON.stringify(mobileChromeHidden),
    )
    assert.deepEqual(
      await readMobileScrollport(),
      scrollportBeforeHide,
      'Hiding the mobile chrome must not resize or move the LAN scrollport.',
    )
    await page.screenshot({
      path: path.join(output, 'remote-overview-scroll-hidden-mobile-light.png'),
      animations: 'disabled',
    })
    await adjustRemotePageScroll(page, -12)
    assert.equal(await page.locator('.remote-shell').getAttribute('data-scroll-hidden'), 'true')
    assert.equal(await page.locator('.remote-header').getAttribute('inert'), '')
    assert.equal(await page.locator('.remote-sidebar').getAttribute('inert'), '')
    await adjustRemotePageScroll(page, -30)
    await page.waitForFunction(
      () => document.querySelector('.remote-shell')?.getAttribute('data-scroll-hidden') === 'false',
    )
    await page.screenshot({
      path: path.join(output, 'remote-overview-scroll-revealed-mobile-light.png'),
      animations: 'disabled',
    })

    await page.setViewportSize({ width: 900, height: 560 })
    await clickRoute(page, 'settings', 'Settings')
    await page.getByRole('combobox', { name: 'Browser language' }).waitFor()
    await adjustRemotePageScroll(page, -10000)
    const tabletChromeScroll = await adjustRemotePageScroll(page, 90)
    assert.ok(tabletChromeScroll.scrollTop > 0, JSON.stringify(tabletChromeScroll))
    await page.waitForFunction(
      () => document.querySelector('.remote-shell')?.getAttribute('data-scroll-hidden') === 'true',
    )
    await page.waitForFunction(() => {
      const header = document.querySelector('.remote-header')?.getBoundingClientRect()
      const navigation = document.querySelector('.remote-sidebar')?.getBoundingClientRect()
      return Boolean(
        header &&
        navigation &&
        header.bottom < 1 &&
        navigation.right < 1 &&
        document.querySelector('.remote-main')?.getBoundingClientRect().left === 0,
      )
    })
    const tabletChromeHidden = await page.evaluate(() => ({
      headerBottom:
        document.querySelector('.remote-header')?.getBoundingClientRect().bottom ?? null,
      navigationRight:
        document.querySelector('.remote-sidebar')?.getBoundingClientRect().right ?? null,
    }))
    assert.ok(
      tabletChromeHidden.headerBottom !== null &&
        tabletChromeHidden.headerBottom < 1 &&
        tabletChromeHidden.navigationRight !== null &&
        tabletChromeHidden.navigationRight < 1,
      JSON.stringify(tabletChromeHidden),
    )
    await page.screenshot({
      path: path.join(output, 'remote-settings-scroll-hidden-tablet-light.png'),
      animations: 'disabled',
    })
    await adjustRemotePageScroll(page, -30)
    await page.waitForFunction(
      () => document.querySelector('.remote-shell')?.getAttribute('data-scroll-hidden') === 'false',
    )
    await page.screenshot({
      path: path.join(output, 'remote-settings-scroll-revealed-tablet-light.png'),
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'overview', 'Overview')

    await page.evaluate(() => fetch('/__fixture/logged-out'))
    await page.reload({ waitUntil: 'networkidle' })
    await page.locator('.remote-auth-surface').waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-light-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const authPasswordInput = page.locator('.remote-auth-password-input input[name="password"]')
    await authPasswordInput.fill('SamplePassword123!')
    const authPasswordRevealMetrics = await authPasswordInput.evaluate((input) => ({
      customButtonCount:
        input
          .closest('.remote-auth-password-input')
          ?.querySelectorAll('.onesync-password-visibility').length ?? 0,
      nativeRevealHidden: [...document.styleSheets].some((sheet) => {
        try {
          return [...sheet.cssRules].some(
            (rule) =>
              rule.selectorText?.includes('.onesync-password-input input::-ms-reveal') &&
              rule.style?.display === 'none',
          )
        } catch {
          return false
        }
      }),
    }))
    assert.deepEqual(
      authPasswordRevealMetrics,
      { customButtonCount: 1, nativeRevealHidden: true },
      JSON.stringify(authPasswordRevealMetrics),
    )
    const authVisibilityButton = page.locator('.onesync-password-visibility').first()
    await authVisibilityButton.hover()
    const authVisibilityHoverBackground = await authVisibilityButton.evaluate(
      (button) => getComputedStyle(button).backgroundColor,
    )
    assert.equal(
      authVisibilityHoverBackground,
      'rgba(0, 0, 0, 0)',
      `Password eye hover must not add a square background: ${authVisibilityHoverBackground}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-password-reveal-light-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await authVisibilityButton.click()
    const authVisibilitySelectedMetrics = await authVisibilityButton.evaluate((button) => ({
      pressed: button.getAttribute('aria-pressed'),
      backgroundColor: getComputedStyle(button).backgroundColor,
      focused: document.activeElement === button,
    }))
    assert.equal(
      authVisibilitySelectedMetrics.pressed,
      'true',
      JSON.stringify(authVisibilitySelectedMetrics),
    )
    assert.equal(
      authVisibilitySelectedMetrics.backgroundColor,
      'rgba(0, 0, 0, 0)',
      `Selected password eye must not add a square background: ${JSON.stringify(authVisibilitySelectedMetrics)}`,
    )
    assert.equal(
      authVisibilitySelectedMetrics.focused,
      true,
      JSON.stringify(authVisibilitySelectedMetrics),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-password-revealed-selected-light-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await authVisibilityButton.click()
    await page.mouse.move(0, 0)
    await authPasswordInput.fill('')
    await page.setViewportSize({ width: 320, height: 740 })
    auth320Layout = await page.locator('.remote-auth-shell').evaluate((shell) => {
      const surface = shell.querySelector('.remote-auth-surface')
      const bounds = surface.getBoundingClientRect()
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        left: Math.round(bounds.left),
        right: Math.round(bounds.right),
      }
    })
    assert.equal(auth320Layout.document, 320, JSON.stringify(auth320Layout))
    assert.ok(
      auth320Layout.left >= 0 && auth320Layout.right <= auth320Layout.viewport,
      `Sign-in surface must fit the 320px viewport: ${JSON.stringify(auth320Layout)}`,
    )
    const loginPassword = page.locator('.remote-auth-form input[name="password"]')
    authPasswordToggleGeometry = await page
      .locator('.onesync-password-visibility')
      .evaluate((button) => {
        const rect = button.getBoundingClientRect()
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          viewportWidth: innerWidth,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }
      })
    assert.ok(
      authPasswordToggleGeometry.width > 0 && authPasswordToggleGeometry.height > 0,
      JSON.stringify(authPasswordToggleGeometry),
    )
    assert.ok(
      authPasswordToggleGeometry.left >= 0 &&
        authPasswordToggleGeometry.right <= authPasswordToggleGeometry.viewportWidth,
      `Sign-in password visibility control must fit the narrow viewport: ${JSON.stringify(authPasswordToggleGeometry)}`,
    )
    await page.getByRole('button', { name: 'Show password' }).click()
    assert.equal(await loginPassword.getAttribute('type'), 'text')
    await page.getByRole('button', { name: 'Hide password' }).click()
    assert.equal(await loginPassword.getAttribute('type'), 'password')
    const authHelpTrigger = page.locator('.remote-auth-heading .remote-help-trigger')
    await authHelpTrigger.hover()
    const authHelpSurface = page.locator('.remote-help-surface').last()
    await authHelpSurface.waitFor({ state: 'visible' })
    authHelpGeometry = await authHelpSurface.evaluate((surface) => {
      const rect = surface.getBoundingClientRect()
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        scrollWidth: surface.scrollWidth,
        clientWidth: surface.clientWidth,
      }
    })
    assert.ok(
      authHelpGeometry.left >= 0 && authHelpGeometry.right <= authHelpGeometry.viewportWidth,
      `Sign-in help must stay inside the narrow viewport: ${JSON.stringify(authHelpGeometry)}`,
    )
    assert.ok(
      authHelpGeometry.top >= 0 && authHelpGeometry.bottom <= authHelpGeometry.viewportHeight,
      `Sign-in help must stay inside the viewport height: ${JSON.stringify(authHelpGeometry)}`,
    )
    assert.ok(
      authHelpGeometry.scrollWidth <= authHelpGeometry.clientWidth + 1,
      JSON.stringify(authHelpGeometry),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-help-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.mouse.move(0, 0)
    await authHelpSurface.waitFor({ state: 'hidden' })
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('tab', { name: 'Guest', exact: true }).click()
    const pairing = page.getByRole('textbox', { name: 'Pairing code', exact: true })
    const otpChecks = await pairing.evaluate((el) => {
      const slots = [
        ...el
          .closest('[data-input-otp-container]')
          .querySelectorAll('[data-slot="input-otp-slot"]'),
      ]
      return {
        slots: slots.length,
        fits: slots.every((slot) => {
          const box = slot.getBoundingClientRect()
          return box.left >= 0 && box.right <= innerWidth
        }),
        nonce: document.querySelector('style#input-otp-style')?.nonce,
      }
    })
    assert.deepEqual(otpChecks, { slots: 12, fits: true, nonce: cspTestNonce })
    for (const value of ['ab12-cd34-ef56', 'ab12cd34ef56']) {
      await pairing.fill('')
      await pairing.evaluate((input, text) => {
        input.focus()
        const data = new DataTransfer()
        data.setData('text/plain', text)
        input.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        )
      }, value)
      assert.equal(await pairing.inputValue(), 'AB12CD34EF56')
    }
    await page.screenshot({
      path: path.join(output, 'remote-pairing-otp-320.png'),
      animations: 'disabled',
    })
    await page.getByRole('tab', { name: 'Account', exact: true }).click()

    await page.setViewportSize({ width: 390, height: 844 })
    const authNarrowLayout = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(
      authNarrowLayout.document,
      authNarrowLayout.viewport,
      JSON.stringify(authNarrowLayout),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-light-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('textbox', { name: 'Username' }).fill('invalid')
    await page.getByRole('textbox', { name: 'Password' }).fill('incorrect-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByText('The username or password is incorrect.', { exact: true }).waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-error-light-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    const authErrorNarrowLayout = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(
      authErrorNarrowLayout.document,
      authErrorNarrowLayout.viewport,
      JSON.stringify(authErrorNarrowLayout),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-error-light-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'Create an account', exact: true }).click()
    await page.getByRole('textbox', { name: 'Username' }).fill('new-reader')
    await page
      .getByRole('textbox', { name: 'Create password', exact: true })
      .fill('CorrectPassword123!')
    await page.getByRole('textbox', { name: 'Confirm password' }).fill('DifferentPassword123!')
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await page.getByText('The passwords do not match.', { exact: true }).waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-auth-register-error-light-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 320, height: 740 })
    registration320Layout = await page.locator('.remote-auth-shell').evaluate((shell) => {
      const surface = shell.querySelector('.remote-auth-surface')
      const bounds = surface.getBoundingClientRect()
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        left: Math.round(bounds.left),
        right: Math.round(bounds.right),
      }
    })
    assert.equal(registration320Layout.document, 320, JSON.stringify(registration320Layout))
    assert.ok(
      registration320Layout.left >= 0 &&
        registration320Layout.right <= registration320Layout.viewport,
      `Registration surface must fit the 320px viewport: ${JSON.stringify(registration320Layout)}`,
    )
    const registrationPassword = page.locator('.remote-auth-form input[name="password"]')
    const registrationConfirmation = page.locator('.remote-auth-form input[name="confirmPassword"]')
    const registrationVisibilityButtons = page.getByRole('button', { name: 'Show password' })
    assert.equal(await registrationVisibilityButtons.count(), 2)
    registrationPasswordToggleGeometry = await page
      .locator('.onesync-password-visibility')
      .evaluateAll((buttons) =>
        buttons.map((button) => {
          const rect = button.getBoundingClientRect()
          return {
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            viewportWidth: innerWidth,
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        }),
      )
    assert.ok(
      registrationPasswordToggleGeometry.length === 2 &&
        registrationPasswordToggleGeometry.every(
          (geometry) =>
            geometry.width > 0 &&
            geometry.height > 0 &&
            geometry.left >= 0 &&
            geometry.right <= geometry.viewportWidth,
        ),
      `Registration password visibility controls must fit the narrow viewport: ${JSON.stringify(registrationPasswordToggleGeometry)}`,
    )
    await registrationVisibilityButtons.first().click()
    assert.equal(await registrationPassword.getAttribute('type'), 'text')
    assert.equal(await registrationConfirmation.getAttribute('type'), 'password')
    await page.getByRole('button', { name: 'Hide password' }).click()
    assert.equal(await registrationPassword.getAttribute('type'), 'password')
    await registrationVisibilityButtons.nth(1).scrollIntoViewIfNeeded()
    await registrationVisibilityButtons.nth(1).click()
    assert.equal(await registrationConfirmation.getAttribute('type'), 'text')
    assert.equal(await registrationPassword.getAttribute('type'), 'password')
    await page.screenshot({
      path: path.join(output, 'remote-auth-register-password-revealed-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Hide password' }).click()
    assert.equal(await registrationConfirmation.getAttribute('type'), 'password')
    const registrationHelpTrigger = page.locator('.remote-auth-heading .remote-help-trigger')
    await registrationHelpTrigger.hover()
    const registrationHelpSurface = page.locator('.remote-help-surface').last()
    await registrationHelpSurface.waitFor({ state: 'visible' })
    registrationHelpGeometry = await registrationHelpSurface.evaluate((surface) => {
      const rect = surface.getBoundingClientRect()
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        scrollWidth: surface.scrollWidth,
        clientWidth: surface.clientWidth,
      }
    })
    assert.ok(
      registrationHelpGeometry.left >= 0 &&
        registrationHelpGeometry.right <= registrationHelpGeometry.viewportWidth,
      `Registration help must stay inside the narrow viewport: ${JSON.stringify(registrationHelpGeometry)}`,
    )
    assert.ok(
      registrationHelpGeometry.top >= 0 &&
        registrationHelpGeometry.bottom <= registrationHelpGeometry.viewportHeight,
      `Registration help must stay inside the viewport height: ${JSON.stringify(registrationHelpGeometry)}`,
    )
    assert.ok(
      registrationHelpGeometry.scrollWidth <= registrationHelpGeometry.clientWidth + 1,
      JSON.stringify(registrationHelpGeometry),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-register-help-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.mouse.move(0, 0)
    await registrationHelpSurface.waitFor({ state: 'hidden' })
    await page.screenshot({
      path: path.join(output, 'remote-auth-register-error-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const registrationVisibilityButtonCounts = await page
      .locator('.remote-auth-password-input')
      .evaluateAll((fields) =>
        fields.map((field) => field.querySelectorAll('.onesync-password-visibility').length),
      )
    assert.deepEqual(
      registrationVisibilityButtonCounts,
      [1, 1],
      JSON.stringify(registrationVisibilityButtonCounts),
    )
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('textbox', { name: 'Username' }).fill('audit-admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await page.evaluate(() => fetch('/__fixture/logged-out'))
    await page.evaluate(() => localStorage.setItem('onesync.remote.theme', 'dark'))
    await page.reload({ waitUntil: 'networkidle' })
    await page.locator('.remote-auth-surface').waitFor()
    const authDarkTheme = await page.evaluate(() => localStorage.getItem('onesync.remote.theme'))
    assert.equal(authDarkTheme, 'dark')
    await page.setViewportSize({ width: 320, height: 740 })
    await page.locator('.remote-auth-heading .remote-help-trigger').hover()
    const authDarkHelp = page.locator('.remote-help-surface').last()
    await authDarkHelp.waitFor({ state: 'visible' })
    authDarkHelpGeometry = await authDarkHelp.evaluate((surface) => {
      const rect = surface.getBoundingClientRect()
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
      }
    })
    assert.ok(
      authDarkHelpGeometry.left >= 0 &&
        authDarkHelpGeometry.right <= authDarkHelpGeometry.viewportWidth &&
        authDarkHelpGeometry.top >= 0 &&
        authDarkHelpGeometry.bottom <= authDarkHelpGeometry.viewportHeight,
      JSON.stringify(authDarkHelpGeometry),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-help-dark-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.mouse.move(0, 0)
    await authDarkHelp.waitFor({ state: 'hidden' })
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-dark-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Create an account', exact: true }).click()
    await page.locator('.remote-auth-heading .remote-help-trigger').hover()
    const registrationDarkHelp = page.locator('.remote-help-surface').last()
    await registrationDarkHelp.waitFor({ state: 'visible' })
    registrationDarkHelpGeometry = await registrationDarkHelp.evaluate((surface) => {
      const rect = surface.getBoundingClientRect()
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
      }
    })
    assert.ok(
      registrationDarkHelpGeometry.left >= 0 &&
        registrationDarkHelpGeometry.right <= registrationDarkHelpGeometry.viewportWidth &&
        registrationDarkHelpGeometry.top >= 0 &&
        registrationDarkHelpGeometry.bottom <= registrationDarkHelpGeometry.viewportHeight,
      JSON.stringify(registrationDarkHelpGeometry),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-register-help-dark-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.mouse.move(0, 0)
    await registrationDarkHelp.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-dark-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const darkAuthPasswordInput = page.locator('.remote-auth-password-input input[name="password"]')
    await darkAuthPasswordInput.fill('SamplePassword123!')
    const darkAuthPasswordRevealMetrics = await darkAuthPasswordInput.evaluate((input) => ({
      customButtonCount:
        input
          .closest('.remote-auth-password-input')
          ?.querySelectorAll('.onesync-password-visibility').length ?? 0,
      nativeRevealHidden: [...document.styleSheets].some((sheet) => {
        try {
          return [...sheet.cssRules].some(
            (rule) =>
              rule.selectorText?.includes('.onesync-password-input input::-ms-reveal') &&
              rule.style?.display === 'none',
          )
        } catch {
          return false
        }
      }),
    }))
    assert.deepEqual(
      darkAuthPasswordRevealMetrics,
      { customButtonCount: 1, nativeRevealHidden: true },
      JSON.stringify(darkAuthPasswordRevealMetrics),
    )
    const darkAuthVisibilityButton = page.locator('.onesync-password-visibility').first()
    await darkAuthVisibilityButton.hover()
    const darkAuthVisibilityHoverBackground = await darkAuthVisibilityButton.evaluate(
      (button) => getComputedStyle(button).backgroundColor,
    )
    assert.equal(
      darkAuthVisibilityHoverBackground,
      'rgba(0, 0, 0, 0)',
      `Password eye hover must not add a square background in dark theme: ${darkAuthVisibilityHoverBackground}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-password-reveal-dark-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await darkAuthVisibilityButton.click()
    const darkAuthVisibilitySelectedMetrics = await darkAuthVisibilityButton.evaluate((button) => ({
      pressed: button.getAttribute('aria-pressed'),
      backgroundColor: getComputedStyle(button).backgroundColor,
      focused: document.activeElement === button,
    }))
    assert.equal(
      darkAuthVisibilitySelectedMetrics.pressed,
      'true',
      JSON.stringify(darkAuthVisibilitySelectedMetrics),
    )
    assert.equal(
      darkAuthVisibilitySelectedMetrics.backgroundColor,
      'rgba(0, 0, 0, 0)',
      `Selected password eye must not add a square background in dark theme: ${JSON.stringify(darkAuthVisibilitySelectedMetrics)}`,
    )
    assert.equal(
      darkAuthVisibilitySelectedMetrics.focused,
      true,
      JSON.stringify(darkAuthVisibilitySelectedMetrics),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-password-revealed-selected-dark-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await darkAuthVisibilityButton.click()
    await page.mouse.move(0, 0)
    await darkAuthPasswordInput.fill('')
    await page.setViewportSize({ width: 390, height: 844 })
    const authDarkNarrowLayout = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(
      authDarkNarrowLayout.document,
      authDarkNarrowLayout.viewport,
      JSON.stringify(authDarkNarrowLayout),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-dark-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('textbox', { name: 'Username' }).fill('invalid')
    await page.getByRole('textbox', { name: 'Password' }).fill('incorrect-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByText('The username or password is incorrect.', { exact: true }).waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-error-dark-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    const authDarkErrorNarrowLayout = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(
      authDarkErrorNarrowLayout.document,
      authDarkErrorNarrowLayout.viewport,
      JSON.stringify(authDarkErrorNarrowLayout),
    )
    await page.screenshot({
      path: path.join(output, 'remote-auth-login-error-dark-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.evaluate(async () => {
      await fetch('/__fixture/authenticated')
      localStorage.setItem('onesync.remote.theme', 'light')
    })
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await page.getByText('Scan 2', { exact: true }).waitFor()

    const desktopLayout = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
      metrics: document.querySelectorAll('.remote-metric-item').length,
      navItems: document.querySelectorAll('.remote-nav-item').length,
    }))
    assert.equal(desktopLayout.document, desktopLayout.viewport)
    assert.equal(desktopLayout.metrics, 4)
    assert.equal(desktopLayout.navItems, 7)
    const desktopNavMarker = await page
      .locator('.remote-nav-item[aria-current="page"]')
      .evaluate((item) => {
        const marker = getComputedStyle(item, '::after')
        return { insetInlineStart: marker.insetInlineStart, width: marker.width }
      })
    assert.equal(desktopNavMarker.insetInlineStart, '4px', JSON.stringify(desktopNavMarker))
    const remoteHeaderControls = await page.locator('.remote-header').evaluate((header) => ({
      height: Math.round(header.getBoundingClientRect().height),
      switches: header.querySelectorAll('[data-slot=switch]').length,
      titledElements: header.querySelectorAll('[title]').length,
      tooltips: header.querySelectorAll('[role="tooltip"]').length,
      pageHelpTriggers: header.querySelectorAll('.remote-help-trigger').length,
      repeatedFooter: document.querySelectorAll('.remote-footer').length,
      manualRefreshButtons: document.querySelectorAll(
        '.remote-content [data-slot=button][aria-label="Refresh"]',
      ).length,
    }))
    assert.deepEqual(
      remoteHeaderControls,
      {
        height: 64,
        switches: 0,
        titledElements: 0,
        tooltips: 0,
        pageHelpTriggers: 0,
        repeatedFooter: 0,
        manualRefreshButtons: 0,
      },
      JSON.stringify(remoteHeaderControls),
    )

    await page.evaluate(() => fetch('/__fixture/bootstrap-failure'))
    await page.reload({ waitUntil: 'networkidle' })
    await page.locator('.remote-auth-shell [data-slot=alert]').waitFor()
    assert.equal(
      await page.locator('.remote-auth-shell [data-slot=button]').count(),
      0,
      'Bootstrap errors should not expose a manual refresh button.',
    )
    await page.screenshot({
      path: path.join(output, 'remote-bootstrap-error-auto-retry.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.evaluate(() => fetch('/__fixture/bootstrap-recovery'))
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ timeout: 8000 })

    await page.evaluate(() => fetch('/__fixture/overview-failure'))
    await clickRoute(page, 'profiles', 'Profiles')
    await clickRoute(page, 'overview', 'Overview')
    await page.locator('.remote-page-error').waitFor()
    const errorRecoveryControls = await page
      .locator('.remote-page-error [data-slot=button]')
      .count()
    assert.equal(
      errorRecoveryControls,
      0,
      'Remote page errors should recover through automatic refresh, without a manual refresh/retry button.',
    )
    await page.evaluate(() => fetch('/__fixture/populated'))
    await page.locator('.remote-page-error').waitFor({ state: 'detached', timeout: 8000 })
    await page.getByText('Scan 2', { exact: true }).waitFor()

    await page.evaluate(() => fetch('/__fixture/add-recent-events'))
    await page
      .locator('.remote-recent-item__file')
      .filter({ hasText: 'Automatic refresh 1.png' })
      .waitFor({ timeout: 8000 })
    const autoRefreshedRecentCount = await page.locator('.remote-recent-list li').count()
    assert.equal(
      autoRefreshedRecentCount,
      5,
      `Overview should auto-refresh and cap recent activity at five events: ${autoRefreshedRecentCount}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-overview-recent-limit-five.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.evaluate(() => fetch('/__fixture/populated'))
    await page.waitForFunction(
      () =>
        !document.querySelector('.remote-recent-list')?.textContent?.includes('Automatic refresh'),
      null,
      { timeout: 8000 },
    )
    await page.setViewportSize({ width: 390, height: 844 })
    const overviewMobileHeader = await page.locator('.remote-header').evaluate((header) => {
      const title = header.querySelector('.remote-header__title')
      const actions = header.querySelector('.remote-header__actions')
      const menu = header.querySelector('.remote-account-menu-trigger')
      if (!title || !actions || !menu)
        throw new Error('Mobile Overview header actions are missing.')
      const titleBounds = title.getBoundingClientRect()
      const actionBounds = actions.getBoundingClientRect()
      const menuBounds = menu.getBoundingClientRect()
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        titleCenter: (titleBounds.top + titleBounds.bottom) / 2,
        actionCenter: (actionBounds.top + actionBounds.bottom) / 2,
        menuWidth: menuBounds.width,
        menuRight: menuBounds.right,
      }
    })
    assert.equal(
      overviewMobileHeader.document,
      overviewMobileHeader.viewport,
      JSON.stringify(overviewMobileHeader),
    )
    assert.ok(
      Math.abs(overviewMobileHeader.titleCenter - overviewMobileHeader.actionCenter) <= 2,
      JSON.stringify(overviewMobileHeader),
    )
    assert.ok(
      overviewMobileHeader.menuWidth >= 44 &&
        overviewMobileHeader.menuRight <= overviewMobileHeader.viewport,
      JSON.stringify(overviewMobileHeader),
    )
    await page.screenshot({
      path: path.join(output, 'remote-overview-data-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })

    await clickRoute(page, 'settings', 'Settings')
    const help = page.locator('.remote-settings-page .remote-help-trigger').first()
    await help.hover({ timeout: 1500 }).catch(() => {})
    const helpSurface = page
      .locator('.remote-help-surface')
      .filter({ hasText: 'This preference only applies' })
      .first()
    await helpSurface.waitFor({ state: 'visible' })
    const helpArrow = await helpSurface.evaluate((surface) => {
      const arrow = surface.querySelector('[data-onesync-arrow], [data-slot=tooltip-content] svg')
      const scrollPane = surface.querySelector('.onesync-help-scroll')
      return {
        arrowRendered: Boolean(arrow),
        arrowBounds: arrow ? Math.round(arrow.getBoundingClientRect().width) : 0,
        scrollHeight: scrollPane.scrollHeight,
        clientHeight: scrollPane.clientHeight,
        maxHeight: getComputedStyle(scrollPane).maxHeight,
        overflow: getComputedStyle(scrollPane).overflowY,
      }
    })
    assert.ok(
      helpArrow.arrowRendered && helpArrow.arrowBounds > 0,
      `Popover should have its Radix arrow: ${JSON.stringify(helpArrow)}`,
    )
    assert.ok(
      helpArrow.scrollHeight <= helpArrow.clientHeight + 1,
      `Short help text should not scroll while space remains: ${JSON.stringify(helpArrow)}`,
    )
    assert.ok(
      parseFloat(helpArrow.maxHeight) >= 600,
      `Help popovers should use available viewport space: ${JSON.stringify(helpArrow)}`,
    )
    assert.ok(
      await helpSurface.evaluate(
        (surface) =>
          Boolean(surface.closest('[data-radix-popper-content-wrapper]')) &&
          !surface.closest('.remote-provider'),
      ),
      'Popover should be positioned in the Radix portal outside the app shell.',
    )
    await page.screenshot({
      path: path.join(output, 'remote-settings-help-popover.png'),
      animations: 'disabled',
    })
    await page.mouse.move(0, 0)

    await clickRoute(page, 'profiles', 'Profiles')
    await page.getByText('LAN audit profile', { exact: true }).waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-profile-list-populated.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({
      path: path.join(output, 'remote-profile-list-populated-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'Read-only details' }).click()
    const profileDialog = page.getByRole('dialog', { name: 'LAN audit profile' })
    await profileDialog.waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-profile-details-dialog.png'),
      animations: 'disabled',
    })
    await profileDialog.getByRole('button', { name: 'Close', exact: true }).click()

    await page.evaluate(() => fetch('/__fixture/many-profiles'))
    await clickRoute(page, 'overview', 'Overview')
    await clickRoute(page, 'profiles', 'Profiles')
    await page.getByText('LAN audit profile 01', { exact: true }).waitFor()
    await page.getByText('Showing 1–25 of 27').waitFor()
    const profileWidePagination = await page.locator('.remote-profiles-page').evaluate((root) => {
      const footer = root.querySelector('.remote-pagination-wrap')
      const summary = footer.querySelector('.remote-pagination-summary').getBoundingClientRect()
      const controls = footer.querySelector('.remote-pagination-controls').getBoundingClientRect()
      const footerBounds = footer.getBoundingClientRect()
      return {
        summaryLeft: Math.round(summary.left),
        controlsLeft: Math.round(controls.left),
        controlsRight: Math.round(controls.right),
        footerLeft: Math.round(footerBounds.left),
        footerRight: Math.round(footerBounds.right),
        overlaps:
          summary.left < controls.right &&
          summary.right > controls.left &&
          summary.top < controls.bottom &&
          summary.bottom > controls.top,
        summaryInBody: Boolean(root.querySelector('.remote-page__body .remote-pagination-summary')),
      }
    })
    assert.ok(
      profileWidePagination.summaryLeft <= profileWidePagination.controlsLeft,
      JSON.stringify(profileWidePagination),
    )
    assert.ok(
      profileWidePagination.controlsRight >= profileWidePagination.footerRight - 1,
      JSON.stringify(profileWidePagination),
    )
    assert.equal(profileWidePagination.overlaps, false, JSON.stringify(profileWidePagination))
    assert.equal(profileWidePagination.summaryInBody, false, JSON.stringify(profileWidePagination))
    await page.screenshot({
      path: path.join(output, 'remote-profiles-multipage-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 320, height: 844 })
    profileSortDropdownGeometry = await page.locator('.remote-profiles-page').evaluate((root) => {
      const toolbar = root.querySelector('.remote-page-toolbar')
      const field = toolbar.querySelector('[data-slot=field]:not(.remote-search-field)')
      const control = field.querySelector('[data-slot=select-trigger]')
      const toolbarRect = toolbar.getBoundingClientRect()
      const fieldRect = field.getBoundingClientRect()
      const controlRect = control.getBoundingClientRect()
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        toolbarRight: Math.round(toolbarRect.right),
        fieldRight: Math.round(fieldRect.right),
        controlRight: Math.round(controlRect.right),
        fieldWidth: Math.round(fieldRect.width),
        controlWidth: Math.round(controlRect.width),
      }
    })
    assert.equal(
      profileSortDropdownGeometry.document,
      320,
      JSON.stringify(profileSortDropdownGeometry),
    )
    assert.ok(
      profileSortDropdownGeometry.controlWidth > 0 &&
        profileSortDropdownGeometry.controlRight <= profileSortDropdownGeometry.fieldRight + 1,
      `Profile sort control must stay inside its Field at 320px: ${JSON.stringify(profileSortDropdownGeometry)}`,
    )
    assert.ok(
      profileSortDropdownGeometry.fieldRight <= profileSortDropdownGeometry.toolbarRight + 1,
      `Profile sort Field must stay inside its toolbar at 320px: ${JSON.stringify(profileSortDropdownGeometry)}`,
    )
    const profileSortDropdown = page.getByRole('combobox', { name: 'Sort by name' })
    await profileSortDropdown.click()
    await page.getByRole('option', { name: 'Name A–Z', exact: true }).waitFor()
    const profileSortPopup = page.getByRole('listbox').last()
    const profileSortPopupGeometry = await profileSortPopup.evaluate((listbox) => {
      const surface = listbox.closest('[data-slot=popover-content]') ?? listbox
      const rect = surface.getBoundingClientRect()
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
        viewport: innerWidth,
      }
    })
    assert.ok(
      profileSortPopupGeometry.left >= 0 &&
        profileSortPopupGeometry.right <= profileSortPopupGeometry.viewport,
      `Profile sort popup must stay inside the 320px viewport: ${JSON.stringify(profileSortPopupGeometry)}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-profiles-sort-popup-320.png'),
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await page.screenshot({
      path: path.join(output, 'remote-profiles-multipage-mobile-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const profilePaginationLayout = await page.locator('.remote-profiles-page').evaluate((root) => {
      const body = root.querySelector('.remote-page__body')
      const pagination = root.querySelector('.remote-pagination-wrap')
      const bodyBounds = body.getBoundingClientRect()
      const paginationBounds = pagination.getBoundingClientRect()
      const summaryContainer = pagination.querySelector('.remote-pagination-summary')
      const compactSummary = summaryContainer.querySelector('.remote-pagination-summary__compact')
      const visibleSummary =
        compactSummary && getComputedStyle(compactSummary).display !== 'none'
          ? compactSummary
          : (summaryContainer.querySelector('.remote-pagination-summary__full') ?? summaryContainer)
      const summaryBounds = visibleSummary.getBoundingClientRect()
      const controlsBounds = pagination
        .querySelector('.remote-pagination-controls')
        .getBoundingClientRect()
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        bodyBottom: Math.round(bodyBounds.bottom),
        paginationTop: Math.round(paginationBounds.top),
        overlaps: bodyBounds.bottom > paginationBounds.top + 1,
        summaryLeft: Math.round(summaryBounds.left),
        footerLeft: Math.round(paginationBounds.left),
        controlsRight: Math.round(controlsBounds.right),
        footerRight: Math.round(paginationBounds.right),
        summaryControlsOverlap:
          summaryBounds.left < controlsBounds.right &&
          summaryBounds.right > controlsBounds.left &&
          summaryBounds.top < controlsBounds.bottom &&
          summaryBounds.bottom > controlsBounds.top,
        pagerButtons: Array.from(pagination.querySelectorAll('button')).map((button) => ({
          name: button.getAttribute('aria-label') || button.textContent.trim(),
          height: Math.round(button.getBoundingClientRect().height),
        })),
      }
    })
    assert.equal(profilePaginationLayout.document, 320, JSON.stringify(profilePaginationLayout))
    assert.equal(profilePaginationLayout.overlaps, false, JSON.stringify(profilePaginationLayout))
    assert.ok(
      profilePaginationLayout.summaryLeft <= profilePaginationLayout.footerLeft + 1,
      JSON.stringify(profilePaginationLayout),
    )
    assert.ok(
      profilePaginationLayout.controlsRight <= profilePaginationLayout.footerRight + 1,
      JSON.stringify(profilePaginationLayout),
    )
    assert.equal(
      profilePaginationLayout.summaryControlsOverlap,
      false,
      JSON.stringify(profilePaginationLayout),
    )
    assert.ok(
      profilePaginationLayout.pagerButtons.every((button) => button.height >= 40),
      JSON.stringify(profilePaginationLayout),
    )
    await page.getByRole('button', { name: 'Last page' }).click()
    await page.getByText('LAN audit profile 27', { exact: true }).waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-profiles-multipage-last-page-320.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await clickRoute(page, 'settings', 'Settings')
    const browserTheme = page.getByRole('combobox', { name: 'Theme' })
    await browserTheme.waitFor()
    await browserTheme.click()
    await page.getByRole('option', { name: 'Use device setting' }).click()
    await page.screenshot({
      path: path.join(output, 'remote-settings-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const browserLanguage = page.getByRole('combobox', { name: 'Browser language' })
    await browserLanguage.click()
    await page.getByRole('option', { name: 'Tiếng Việt' }).click()
    await page.getByRole('heading', { name: 'Cài đặt', exact: true }).waitFor()
    await page.waitForFunction(
      () =>
        document.documentElement.lang === 'vi' &&
        localStorage.getItem('onesync.remote.language') === 'vi',
    )
    await page.screenshot({
      path: path.join(output, 'remote-settings-vietnamese-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: 'Tổng quan', exact: true }).waitFor()
    await page.waitForFunction(() => document.documentElement.lang === 'vi')
    await clickRoute(page, 'settings', 'Cài đặt')
    await page.getByRole('combobox', { name: 'Ngôn ngữ trình duyệt' }).waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-settings-vietnamese-persisted.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('.remote-nav-item[data-route="history"]').click()
    await page.locator('.onesync-table-action-panel__trigger').first().click()
    const vietnameseDate = page.getByLabel('Từ ngày', { exact: true })
    await vietnameseDate.fill('2024-02-29')
    assert.equal(await vietnameseDate.inputValue(), '29/02/2024')
    await page.screenshot({
      path: path.join(output, 'remote-history-date-mask-vi.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await clickRoute(page, 'settings', 'Cài đặt')
    const localizedBrowserLanguage = page.getByRole('combobox', { name: 'Ngôn ngữ trình duyệt' })
    await localizedBrowserLanguage.click()
    await page.getByRole('option', { name: 'English', exact: true }).click()
    await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    // Resizing reveals the selected route. Depending on scroll anchoring,
    // Settings can already be at the right edge; the cue then belongs on the left.
    await page.waitForFunction(() => {
      const nav = document.querySelector('.remote-primary-nav')
      const viewport = nav?.closest('.remote-primary-nav-viewport')
      const selected = nav?.querySelector('.remote-nav-item[aria-current="page"]')
      if (!nav || !viewport || !selected) return false
      const max = nav.scrollWidth - nav.clientWidth
      const visibleStart = nav.getBoundingClientRect().left + nav.clientLeft
      const bounds = selected.getBoundingClientRect()
      return (
        innerWidth === 390 &&
        max > 2 &&
        bounds.left >= visibleStart - 1 &&
        bounds.right <= visibleStart + nav.clientWidth + 1 &&
        (viewport.getAttribute('data-scroll-before') === 'true') === nav.scrollLeft > 1 &&
        (viewport.getAttribute('data-scroll-after') === 'true') === nav.scrollLeft < max - 1
      )
    })
    const settingsMobileLayout = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(
      settingsMobileLayout.document,
      settingsMobileLayout.viewport,
      JSON.stringify(settingsMobileLayout),
    )
    const mobileNavGeometry = await page.evaluate(() => {
      const nav = document.querySelector('.remote-primary-nav')
      const viewport = nav.closest('.remote-primary-nav-viewport')
      const navStyle = getComputedStyle(nav)
      const navRect = nav.getBoundingClientRect()
      const selected = nav.querySelector('.remote-nav-item[aria-current="page"]')
      const selectedRect = selected?.getBoundingClientRect()
      const brand = nav.closest('.remote-sidebar')?.querySelector('.remote-sidebar__brand')
      const icon = selected?.querySelector('.onesync-nav-icon')
      const label = selected?.querySelector('.remote-nav-item__label')
      const marker = selected && getComputedStyle(selected, '::after')
      const selectedBounds = selectedRect
        ? { left: selectedRect.left, width: selectedRect.width }
        : null
      const markerCenter =
        selectedBounds && marker
          ? selectedBounds.left +
            (selectedBounds.width - Number.parseFloat(marker.width)) / 2 +
            Number.parseFloat(marker.width) / 2
          : null
      const iconRect = icon?.getBoundingClientRect()
      const labelRect = label?.getBoundingClientRect()
      const visibleStart = navRect.left + nav.clientLeft
      const visibleEnd = visibleStart + nav.clientWidth
      return {
        display: navStyle.display,
        flexDirection: navStyle.flexDirection,
        flexWrap: navStyle.flexWrap,
        overflowX: navStyle.overflowX,
        scrollbarWidth: navStyle.scrollbarWidth,
        scrollCueBefore: viewport?.getAttribute('data-scroll-before') === 'true',
        scrollCueAfter: viewport?.getAttribute('data-scroll-after') === 'true',
        scrollLeft: nav.scrollLeft,
        scrollWidth: nav.scrollWidth,
        clientWidth: nav.clientWidth,
        selectedVisible: Boolean(
          selectedRect &&
          selectedRect.left >= visibleStart - 1 &&
          selectedRect.right <= visibleEnd + 1,
        ),
        brandDisplay: brand ? getComputedStyle(brand).display : null,
        navTooltips: nav.querySelectorAll('[title], [data-tooltip-content]').length,
        markerWidth: marker ? Number.parseFloat(marker.width) : 0,
        markerCenter,
        iconCenter: iconRect ? iconRect.left + iconRect.width / 2 : null,
        labelCenter: labelRect ? labelRect.left + labelRect.width / 2 : null,
        bounds: (() => {
          return {
            left: Math.round(navRect.left),
            right: Math.round(navRect.right),
            width: Math.round(navRect.width),
          }
        })(),
        items: Array.from(nav.querySelectorAll('.remote-nav-item')).map((item) => {
          const rect = item.getBoundingClientRect()
          return {
            label: item.textContent.trim(),
            left: Math.round(rect.left),
            top: Math.round(rect.top),
            width: Math.round(rect.width),
          }
        }),
        directChildren: Array.from(nav.children).map((child) => ({
          tag: child.tagName,
          className: child.className,
          display: getComputedStyle(child).display,
          childCount: child.children.length,
        })),
      }
    })
    const mobileNavRows = new Set(mobileNavGeometry.items.map((item) => item.top))
    assert.equal(mobileNavGeometry.items.length, 7)
    assert.equal(
      mobileNavRows.size,
      1,
      `Horizontal mobile navigation must stay on one row: ${JSON.stringify(mobileNavGeometry)}`,
    )
    assert.equal(mobileNavGeometry.flexWrap, 'nowrap', JSON.stringify(mobileNavGeometry))
    assert.equal(mobileNavGeometry.overflowX, 'auto', JSON.stringify(mobileNavGeometry))
    assert.equal(mobileNavGeometry.scrollbarWidth, 'none', JSON.stringify(mobileNavGeometry))
    assert.ok(
      mobileNavGeometry.scrollWidth > mobileNavGeometry.clientWidth,
      JSON.stringify(mobileNavGeometry),
    )
    assert.ok(
      mobileNavGeometry.selectedVisible,
      `The selected route should stay visible: ${JSON.stringify(mobileNavGeometry)}`,
    )
    const mobileNavMaxScroll = mobileNavGeometry.scrollWidth - mobileNavGeometry.clientWidth
    assert.deepEqual(
      [mobileNavGeometry.scrollCueBefore, mobileNavGeometry.scrollCueAfter],
      [mobileNavGeometry.scrollLeft > 1, mobileNavGeometry.scrollLeft < mobileNavMaxScroll - 1],
      `Remote nav cues should match the scrollable directions: ${JSON.stringify(mobileNavGeometry)}`,
    )
    assert.equal(mobileNavGeometry.brandDisplay, 'none', JSON.stringify(mobileNavGeometry))
    assert.equal(mobileNavGeometry.navTooltips, 0, JSON.stringify(mobileNavGeometry))
    assert.ok(
      mobileNavGeometry.markerWidth > 0 &&
        Math.abs(mobileNavGeometry.markerCenter - mobileNavGeometry.iconCenter) <= 2 &&
        Math.abs(mobileNavGeometry.markerCenter - mobileNavGeometry.labelCenter) <= 2,
      `Horizontal nav icon, label, and active marker should share one center axis: ${JSON.stringify(mobileNavGeometry)}`,
    )
    const selectedNavItem = page.locator('.remote-nav-item[aria-current="page"]')
    const selectedFillBeforeHover = await selectedNavItem.evaluate(
      (item) => getComputedStyle(item).backgroundColor,
    )
    await selectedNavItem.hover()
    const selectedFillOnHover = await selectedNavItem.evaluate(
      (item) => getComputedStyle(item).backgroundColor,
    )
    assert.equal(
      selectedFillOnHover,
      selectedFillBeforeHover,
      'Hover must preserve the selected navigation fill.',
    )
    await page.mouse.move(0, 0)
    const mobileAccountActions = page.getByRole('button', { name: 'Account actions' })
    const mobileAccountActionsBounds = await mobileAccountActions.boundingBox()
    assert.ok(
      mobileAccountActionsBounds &&
        mobileAccountActionsBounds.width >= 44 &&
        mobileAccountActionsBounds.height >= 40,
      `The compact account menu must meet the 40px shared control size: ${JSON.stringify(mobileAccountActionsBounds)}`,
    )
    await mobileAccountActions.click()
    const mobileAccountMenu = page.getByRole('menu')
    await mobileAccountMenu.waitFor()
    await mobileAccountMenu.getByRole('menuitem', { name: 'Switch account' }).waitFor()
    await mobileAccountMenu.getByRole('menuitem', { name: 'Sign out' }).waitFor()
    await page.keyboard.press('Escape')
    await mobileAccountMenu.waitFor({ state: 'hidden' })
    await page.screenshot({
      path: path.join(output, 'remote-settings-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 320, height: 740 })
    await page.waitForTimeout(100)
    const mobileNav320Geometry = await page.evaluate(() => {
      const nav = document.querySelector('.remote-primary-nav')
      const navStyle = getComputedStyle(nav)
      const navRect = nav.getBoundingClientRect()
      const selected = nav.querySelector('.remote-nav-item[aria-current="page"]')
      const selectedRect = selected?.getBoundingClientRect()
      const visibleStart = navRect.left + nav.clientLeft
      const visibleEnd = visibleStart + nav.clientWidth
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        rows: new Set(
          Array.from(nav.querySelectorAll('.remote-nav-item')).map((item) =>
            Math.round(item.getBoundingClientRect().top),
          ),
        ).size,
        flexWrap: navStyle.flexWrap,
        overflowX: navStyle.overflowX,
        scrollbarWidth: navStyle.scrollbarWidth,
        scrollWidth: nav.scrollWidth,
        clientWidth: nav.clientWidth,
        scrollLeft: nav.scrollLeft,
        selectedBounds: selectedRect
          ? { left: selectedRect.left, right: selectedRect.right }
          : null,
        navBounds: { left: navRect.left, right: navRect.right },
        selectedVisible: Boolean(
          selectedRect &&
          selectedRect.left >= visibleStart - 1 &&
          selectedRect.right <= visibleEnd + 1,
        ),
      }
    })
    assert.equal(
      mobileNav320Geometry.document,
      mobileNav320Geometry.viewport,
      JSON.stringify(mobileNav320Geometry),
    )
    assert.equal(mobileNav320Geometry.rows, 1, JSON.stringify(mobileNav320Geometry))
    assert.equal(mobileNav320Geometry.flexWrap, 'nowrap', JSON.stringify(mobileNav320Geometry))
    assert.equal(mobileNav320Geometry.overflowX, 'auto', JSON.stringify(mobileNav320Geometry))
    assert.equal(mobileNav320Geometry.scrollbarWidth, 'none', JSON.stringify(mobileNav320Geometry))
    assert.ok(
      mobileNav320Geometry.scrollWidth > mobileNav320Geometry.clientWidth,
      JSON.stringify(mobileNav320Geometry),
    )
    assert.ok(mobileNav320Geometry.selectedVisible, JSON.stringify(mobileNav320Geometry))
    const settingsNavItem = page.locator('.remote-nav-item[data-route="settings"]')
    const accountSelector = '.remote-nav-item[data-route="account"]'
    const accountNavItem = page.locator(accountSelector)
    await settingsNavItem.focus()
    // Use real Tab presses. The scroll reveal runs on the next animation frame.
    for (let step = 0; step < 3; step += 1) {
      await page.keyboard.press('Tab')
      if (await accountNavItem.evaluate((item) => document.activeElement === item)) break
    }
    await page.waitForFunction(
      (selector) => {
        const item = document.querySelector(selector)
        const nav = item?.closest('.remote-primary-nav')
        if (!nav || document.activeElement !== item || !item.matches(':focus-visible')) return false
        const navBounds = nav.getBoundingClientRect()
        const itemBounds = item.getBoundingClientRect()
        const visibleStart = navBounds.left + nav.clientLeft
        const visibleEnd = visibleStart + nav.clientWidth
        return itemBounds.left >= visibleStart - 1 && itemBounds.right <= visibleEnd + 1
      },
      accountSelector,
      { timeout: 5000 },
    )
    await page.locator('.remote-nav-item[data-route="settings"]').focus()
    await page.mouse.move(0, 0)
    await page.screenshot({
      path: path.join(output, 'remote-settings-mobile-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const settingsBorders = await require('./page-header-contract.cjs').verifyBorders(page, [
      ['.remote-settings-row', 'bottom', '0px'],
      ['.remote-settings-row + .remote-settings-row', 'top', '1px'],
      ['.remote-settings-list > div', 'bottom', '0px'],
    ])

    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'about', 'About')
    await page.screenshot({
      path: path.join(output, 'remote-about-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const aboutBorders = await require('./page-header-contract.cjs').verifyBorders(page, [
      ['.remote-about-page .remote-settings-list > div', 'bottom', '0px'],
      ['.remote-release-note:last-child', 'bottom', '0px'],
    ])
    await page.getByRole('button', { name: 'Sync guide' }).click()
    await page.getByRole('dialog', { name: 'Quick guide to OneSync' }).waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-about-guide-dialog.png'),
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Close', exact: true }).click()

    await page.getByRole('button', { name: 'History', exact: true }).click()
    const historyBorders = await require('./page-header-contract.cjs').verifyBorders(page, [
      ['.remote-history-toolbar', 'bottom', '0px'],
      ['.remote-history-page .remote-table-scroll', 'bottom', '0px'],
      ['.remote-history-page .remote-pagination-row', 'top', '1px'],
    ])
    await page.getByRole('heading', { name: 'History', exact: true }).waitFor()
    await page.locator('.remote-history-table tbody tr').first().waitFor()
    await page.getByRole('combobox', { name: 'Rows per page' }).waitFor()
    assert.equal(
      await page.locator('.remote-history-page .remote-page-size [data-slot=field-label]').count(),
      0,
      'History pagination should not render a visible page-size label.',
    )
    const historyPaginationGeometry = await page
      .locator('.remote-pagination-row')
      .evaluate((row) => {
        const rowRect = row.getBoundingClientRect()
        const summaryContainer = row.querySelector('.remote-pagination-summary')
        const compactSummary = summaryContainer.querySelector('.remote-pagination-summary__compact')
        const visibleSummary =
          compactSummary && getComputedStyle(compactSummary).display !== 'none'
            ? compactSummary
            : (summaryContainer.querySelector('.remote-pagination-summary__full') ??
              summaryContainer)
        const summaryRect = visibleSummary.getBoundingClientRect()
        const controlsGroupRect = row
          .querySelector('.remote-pagination-controls-group')
          .getBoundingClientRect()
        const pageSize = row.querySelector('.remote-page-size')
        const pageSizeRect = pageSize.getBoundingClientRect()
        const pageSizeControlRect = pageSize
          .querySelector('[data-slot=select-trigger]')
          .getBoundingClientRect()
        const navigation = row.querySelector('.page-navigation')
        const navigationRect = navigation.getBoundingClientRect()
        return {
          row: { left: rowRect.left, right: rowRect.right, width: rowRect.width },
          summary: {
            left: summaryRect.left,
            right: summaryRect.right,
            top: summaryRect.top,
            bottom: summaryRect.bottom,
          },
          controlsGroup: {
            left: controlsGroupRect.left,
            right: controlsGroupRect.right,
            top: controlsGroupRect.top,
            bottom: controlsGroupRect.bottom,
          },
          summaryControlsOverlap:
            summaryRect.left < controlsGroupRect.right &&
            summaryRect.right > controlsGroupRect.left &&
            summaryRect.top < controlsGroupRect.bottom &&
            summaryRect.bottom > controlsGroupRect.top,
          pageSize: {
            left: pageSizeRect.left,
            right: pageSizeRect.right,
            width: pageSizeRect.width,
          },
          pageSizeControl: { left: pageSizeControlRect.left, right: pageSizeControlRect.right },
          navigation: {
            left: navigationRect.left,
            right: navigationRect.right,
            width: navigationRect.width,
          },
        }
      })
    assert.ok(
      historyPaginationGeometry.pageSizeControl.right <=
        historyPaginationGeometry.pageSize.right + 1,
      `History page-size control must stay inside its field: ${JSON.stringify(historyPaginationGeometry)}`,
    )
    assert.ok(
      historyPaginationGeometry.pageSizeControl.right <=
        historyPaginationGeometry.navigation.left + 1,
      `History page-size control must not overlap navigation: ${JSON.stringify(historyPaginationGeometry)}`,
    )
    assert.ok(
      historyPaginationGeometry.navigation.right <= historyPaginationGeometry.row.right + 1,
      `History navigation must fit inside its row: ${JSON.stringify(historyPaginationGeometry)}`,
    )
    assert.ok(
      historyPaginationGeometry.summary.left <= historyPaginationGeometry.row.left + 1,
      JSON.stringify(historyPaginationGeometry),
    )
    assert.ok(
      historyPaginationGeometry.controlsGroup.right >= historyPaginationGeometry.row.right - 1,
      JSON.stringify(historyPaginationGeometry),
    )
    assert.equal(
      historyPaginationGeometry.summaryControlsOverlap,
      false,
      JSON.stringify(historyPaginationGeometry),
    )
    assert.equal(
      await page.getByRole('combobox', { name: 'Rows per page' }).count(),
      1,
      'History page size must retain an accessible name.',
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-data-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const [historyDownload] = await Promise.all([
      page.waitForEvent('download'),
      page
        .locator('.remote-history-table tbody [data-history-column="download"]')
        .getByRole('button')
        .click(),
    ])
    const historyDownloadedBytes = await fs.promises.readFile(await historyDownload.path())
    assert.equal(historyDownload.suggestedFilename(), historyDownloadName)
    assert.deepEqual(historyDownloadedBytes, historyDownloadPng)
    const historyCellAlignment = await page
      .locator('.remote-history-table th, .remote-history-table td')
      .evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell).textAlign))
    assert.ok(
      historyCellAlignment.length && historyCellAlignment.every((value) => value === 'left'),
    )
    const fileHeader = page.locator('.remote-history-table th[data-history-column="file"]')
    const beforeResizeGeometry = await page.locator('.remote-history-table').evaluate((table) => {
      const rect = table.getBoundingClientRect()
      const widths = Object.fromEntries(
        Array.from(table.querySelectorAll('th[data-history-column]')).map((cell) => [
          cell.getAttribute('data-history-column'),
          Math.round(cell.getBoundingClientRect().width),
        ]),
      )
      return { left: rect.left, width: rect.width, widths }
    })
    const widthBefore = await fileHeader.evaluate((cell) => cell.getBoundingClientRect().width)
    const fileResizer = page.getByRole('separator', { name: 'Resize the File column' })
    const box = await fileResizer.boundingBox()
    assert.ok(box)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 50, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
    const widthAfter = await fileHeader.evaluate((cell) => cell.getBoundingClientRect().width)
    assert.ok(
      widthAfter > widthBefore + 20,
      `Resizable column should grow (${widthBefore} -> ${widthAfter})`,
    )
    const afterPointerResizeGeometry = await page
      .locator('.remote-history-table')
      .evaluate((table) => {
        const rect = table.getBoundingClientRect()
        const widths = Object.fromEntries(
          Array.from(table.querySelectorAll('th[data-history-column]')).map((cell) => [
            cell.getAttribute('data-history-column'),
            Math.round(cell.getBoundingClientRect().width),
          ]),
        )
        return { left: rect.left, width: rect.width, widths }
      })
    assert.ok(
      Math.abs(afterPointerResizeGeometry.left - beforeResizeGeometry.left) <= 1,
      JSON.stringify({ beforeResizeGeometry, afterPointerResizeGeometry }),
    )
    for (const key of Object.keys(beforeResizeGeometry.widths)) {
      if (key === 'file') continue
      assert.ok(
        Math.abs(afterPointerResizeGeometry.widths[key] - beforeResizeGeometry.widths[key]) <= 1,
        `${key} column moved during file resize: ${JSON.stringify({ beforeResizeGeometry, afterPointerResizeGeometry })}`,
      )
    }
    assert.ok(
      Math.abs(
        afterPointerResizeGeometry.width -
          beforeResizeGeometry.width -
          (afterPointerResizeGeometry.widths.file - beforeResizeGeometry.widths.file),
      ) <= 3,
      JSON.stringify({ beforeResizeGeometry, afterPointerResizeGeometry }),
    )
    const fileResizeHandle = page.getByRole('separator', { name: 'Resize the File column' })
    await fileResizeHandle.focus()
    const widthBeforeKeyboardResize = await fileHeader.evaluate(
      (cell) => cell.getBoundingClientRect().width,
    )
    await page.keyboard.press('ArrowRight')
    const widthAfterKeyboardResize = await fileHeader.evaluate(
      (cell) => cell.getBoundingClientRect().width,
    )
    assert.ok(
      widthAfterKeyboardResize > widthBeforeKeyboardResize + 8,
      `Keyboard resize should use the rendered width (${widthBeforeKeyboardResize} -> ${widthAfterKeyboardResize})`,
    )
    const savedColumnWidths = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('onesync.remote.history-column-widths') || '{}'),
    )
    assert.deepEqual(Object.keys(savedColumnWidths).sort(), [
      'action',
      'download',
      'file',
      'profile',
      'size',
      'status',
      'time',
    ])
    await page.evaluate(
      () => document.activeElement instanceof HTMLElement && document.activeElement.blur(),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-resized.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('.remote-file-name').first().hover()
    const fileTooltip = page
      .getByRole('tooltip')
      .filter({ hasText: 'Screenshot 2026-11-18 report.png' })
      .first()
    await fileTooltip.waitFor({ state: 'visible' })
    const tooltipGeometry = await fileTooltip.evaluate((surface) => {
      const arrow = surface.querySelector('[data-onesync-arrow], [data-slot=tooltip-content] svg')
      const bounds = surface.getBoundingClientRect()
      return {
        left: Math.round(bounds.left),
        right: Math.round(bounds.right),
        width: Math.round(bounds.width),
        arrow: Boolean(arrow),
      }
    })
    assert.ok(
      tooltipGeometry.left >= 0 &&
        tooltipGeometry.right <= page.viewportSize().width &&
        tooltipGeometry.arrow,
      JSON.stringify(tooltipGeometry),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-tooltip.png'),
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await page.getByLabel('From date', { exact: true }).waitFor()
    const historyFilterArrow = await page
      .locator('.onesync-table-action-panel__surface--filter')
      .evaluate((surface) => {
        const arrow = surface.querySelector('[data-onesync-arrow], [data-slot=tooltip-content] svg')
        const bounds = arrow?.getBoundingClientRect()
        const contentBottom = surface
          .querySelector('.onesync-table-action-panel__content')
          .getBoundingClientRect().bottom
        const actionsTop = surface
          .querySelector('.onesync-table-action-panel__actions')
          .getBoundingClientRect().top
        return {
          rendered: Boolean(bounds && bounds.width > 0 && bounds.height > 0),
          width: Math.round(bounds?.width ?? 0),
          height: Math.round(bounds?.height ?? 0),
          contentBottom: Math.round(contentBottom),
          actionsTop: Math.round(actionsTop),
        }
      })
    assert.ok(
      historyFilterArrow.rendered,
      `Unified History Filter popover must render its arrow: ${JSON.stringify(historyFilterArrow)}`,
    )
    assert.ok(
      historyFilterArrow.actionsTop >= historyFilterArrow.contentBottom,
      `History Filter actions must not cover the fields: ${JSON.stringify(historyFilterArrow)}`,
    )
    historyDateThemeLight = await page
      .getByLabel('From date', { exact: true })
      .evaluate((input) => ({
        rootTheme: document.documentElement.getAttribute('data-theme'),
        rootColorScheme: getComputedStyle(document.documentElement).colorScheme,
        inputColorScheme: getComputedStyle(input).colorScheme,
      }))
    assert.deepEqual(
      historyDateThemeLight,
      { rootTheme: 'light', rootColorScheme: 'light', inputColorScheme: 'light' },
      JSON.stringify(historyDateThemeLight),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-filter-popover.png'),
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Sort', exact: true }).click()
    const historySortPopover = page.locator(
      '.onesync-table-action-panel__surface--sort.onesync-table-action-panel__popover',
    )
    await historySortPopover.waitFor({ state: 'visible' })
    const historySortMetrics = await historySortPopover.evaluate((surface) => {
      const contentBottom = surface
        .querySelector('.onesync-table-action-panel__content')
        .getBoundingClientRect().bottom
      const actionsTop = surface
        .querySelector('.onesync-table-action-panel__actions')
        .getBoundingClientRect().top
      return {
        arrow: Boolean(
          surface.querySelector('[data-onesync-arrow]')?.getBoundingClientRect().width,
        ),
        contentBottom: Math.round(contentBottom),
        actionsTop: Math.round(actionsTop),
      }
    })
    assert.ok(historySortMetrics.arrow, 'Unified History Sort popover must render its arrow.')
    assert.ok(
      historySortMetrics.actionsTop >= historySortMetrics.contentBottom,
      `History Sort actions must not cover the fields: ${JSON.stringify(historySortMetrics)}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-sort-popover.png'),
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'View', exact: true }).click()
    await page.getByRole('menuitemradio', { name: 'Comfortable' }).waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-history-view-menu.png'),
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'View', exact: true }).click()
    await page.getByRole('menuitemradio', { name: 'Spacious' }).click()
    await page.waitForFunction(() =>
      document
        .querySelector('.remote-history-page')
        ?.classList.contains('remote-history-page--spacious'),
    )
    remoteHistoryViewMetrics = await page.locator('.remote-history-page').evaluate((root) => {
      const fileName = root.querySelector('.remote-file-name')
      const action = root.querySelector('.remote-history-action')
      const cell = root.querySelector('.remote-history-table td')
      return {
        density: [...root.classList].find(
          (name) =>
            name.startsWith('remote-history-page--') && name !== 'remote-history-page--paginated',
        ),
        storedDensity: localStorage.getItem('onesync.remote.history-density'),
        fileNameWhiteSpace: fileName && getComputedStyle(fileName).whiteSpace,
        actionWhiteSpace: action && getComputedStyle(action).whiteSpace,
        rowPaddingTop: cell && getComputedStyle(cell).paddingTop,
      }
    })
    assert.equal(
      remoteHistoryViewMetrics.density,
      'remote-history-page--spacious',
      JSON.stringify(remoteHistoryViewMetrics),
    )
    assert.equal(
      remoteHistoryViewMetrics.storedDensity,
      'spacious',
      JSON.stringify(remoteHistoryViewMetrics),
    )
    assert.equal(
      remoteHistoryViewMetrics.fileNameWhiteSpace,
      'normal',
      `Spacious view should reveal full file names: ${JSON.stringify(remoteHistoryViewMetrics)}`,
    )
    assert.equal(
      remoteHistoryViewMetrics.actionWhiteSpace,
      'normal',
      `Spacious view should wrap activity text: ${JSON.stringify(remoteHistoryViewMetrics)}`,
    )
    assert.notEqual(
      remoteHistoryViewMetrics.rowPaddingTop,
      '9px',
      `Spacious view should visibly increase row spacing: ${JSON.stringify(remoteHistoryViewMetrics)}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-spacious.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForFunction(
      () =>
        document.querySelector('.remote-history-page')?.getAttribute('data-history-compact') ===
        'true',
    )
    const remoteHistorySpaciousMobileMetrics = await page
      .locator('.remote-history-page')
      .evaluate((root) => {
        const fileName = root.querySelector('.remote-file-name')
        const cell = root.querySelector('.remote-history-table td')
        return {
          density: [...root.classList].find(
            (name) =>
              name.startsWith('remote-history-page--') && name !== 'remote-history-page--paginated',
          ),
          compact: root.getAttribute('data-history-compact'),
          fileNameWhiteSpace: fileName && getComputedStyle(fileName).whiteSpace,
          rowPaddingTop: cell && getComputedStyle(cell).paddingTop,
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: innerWidth,
        }
      })
    assert.equal(
      remoteHistorySpaciousMobileMetrics.density,
      'remote-history-page--spacious',
      JSON.stringify(remoteHistorySpaciousMobileMetrics),
    )
    assert.equal(
      remoteHistorySpaciousMobileMetrics.fileNameWhiteSpace,
      'normal',
      JSON.stringify(remoteHistorySpaciousMobileMetrics),
    )
    assert.equal(
      remoteHistorySpaciousMobileMetrics.rowPaddingTop,
      '15px',
      JSON.stringify(remoteHistorySpaciousMobileMetrics),
    )
    assert.equal(
      remoteHistorySpaciousMobileMetrics.documentWidth,
      remoteHistorySpaciousMobileMetrics.viewportWidth,
      JSON.stringify(remoteHistorySpaciousMobileMetrics),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-spacious-mobile-390.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'View', exact: true }).click()
    await page.getByRole('menuitemradio', { name: 'Comfortable' }).click()
    await page.waitForFunction(() =>
      document
        .querySelector('.remote-history-page')
        ?.classList.contains('remote-history-page--comfortable'),
    )
    assert.equal(
      await page.evaluate(() => localStorage.getItem('onesync.remote.history-density')),
      'comfortable',
    )

    const remoteHistoryResponsive = []
    for (const width of [320, 390, 540, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      await page.waitForFunction(() => {
        const root = document.querySelector('.remote-history-page')
        if (!root) return false
        const compact = root.getBoundingClientRect().width < 760
        const visibleColumns = Array.from(
          root.querySelectorAll('.remote-history-table thead th'),
        ).filter((cell) => getComputedStyle(cell).display !== 'none')
        return (
          root.getAttribute('data-history-compact') === String(compact) &&
          visibleColumns.length === (compact ? 3 : 7)
        )
      })
      const layout = await page.locator('.remote-history-page').evaluate((root) => {
        const tableScroll = root.querySelector('.remote-table-scroll')
        const table = root.querySelector('.remote-history-table')
        const pageBody = root.querySelector('.remote-page__body')
        const pagination = root.querySelector('.remote-pagination-row')
        const summaryContainer = pagination.querySelector('.remote-pagination-summary')
        const compactSummary = summaryContainer.querySelector('.remote-pagination-summary__compact')
        const paginationSummary =
          compactSummary && getComputedStyle(compactSummary).display !== 'none'
            ? compactSummary
            : (summaryContainer.querySelector('.remote-pagination-summary__full') ??
              summaryContainer)
        const paginationControlsGroup = pagination.querySelector(
          '.remote-pagination-controls-group',
        )
        const toolbar = root.querySelector('.remote-history-toolbar')
        const tableActions = toolbar.querySelector('.remote-history-toolbar__table-actions')
        const toolbarActions = toolbar.querySelector('.remote-history-toolbar__actions')
        const viewControl = toolbarActions.querySelector('button[aria-label="View"]')
        const buttonToken = getComputedStyle(document.documentElement)
          .getPropertyValue('--onesync-form-control-height')
          .trim()
        const buttonHeights = Array.from(
          document.querySelectorAll(
            '.remote-header [data-slot=button], #remote-content [data-slot=button]',
          ),
        )
          .filter((button) => getComputedStyle(button).display !== 'none')
          .map((button) => ({
            name: button.getAttribute('aria-label') || button.textContent?.trim() || '',
            height: Math.round(button.getBoundingClientRect().height),
            computedHeight: getComputedStyle(button).height,
          }))
        const bounds = (element) => {
          const rect = element.getBoundingClientRect()
          return {
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        }
        const compact = root.getAttribute('data-history-compact') === 'true'
        return {
          viewport: innerWidth,
          formControlToken: getComputedStyle(document.documentElement)
            .getPropertyValue('--onesync-form-control-height')
            .trim(),
          buttonToken,
          buttonHeights,
          document: document.documentElement.scrollWidth,
          pageWidth: Math.round(root.getBoundingClientRect().width),
          pagination: {
            row: bounds(pagination),
            summary: bounds(paginationSummary),
            controlsGroup: bounds(paginationControlsGroup),
            controlsScrollWidth: paginationControlsGroup.scrollWidth,
            controlsClientWidth: paginationControlsGroup.clientWidth,
            summaryControlsOverlap: (() => {
              const summaryBounds = paginationSummary.getBoundingClientRect()
              const controlsBounds = paginationControlsGroup.getBoundingClientRect()
              return (
                summaryBounds.left < controlsBounds.right &&
                summaryBounds.right > controlsBounds.left &&
                summaryBounds.top < controlsBounds.bottom &&
                summaryBounds.bottom > controlsBounds.top
              )
            })(),
          },
          compact,
          columns: Array.from(root.querySelectorAll('.remote-history-table thead th'))
            .filter((cell) => getComputedStyle(cell).display !== 'none')
            .map((cell) => cell.getAttribute('data-history-column')),
          table: bounds(table),
          tableScroll: {
            clientWidth: tableScroll?.clientWidth ?? 0,
            scrollWidth: tableScroll?.scrollWidth ?? 0,
            overflowX: tableScroll ? getComputedStyle(tableScroll).overflowX : null,
          },
          resizersVisible: Array.from(root.querySelectorAll('.remote-history-resizer')).some(
            (handle) => getComputedStyle(handle).display !== 'none',
          ),
          plainHeaders: root.querySelectorAll('.remote-history-table thead button').length === 0,
          mobileLabels: Array.from(
            root.querySelectorAll('.remote-history-mobile-details .visually-hidden'),
          ).map((label) => {
            const style = getComputedStyle(label)
            const rect = label.getBoundingClientRect()
            return {
              width: rect.width,
              height: rect.height,
              clipPath: style.clipPath,
              overflow: style.overflow,
            }
          }),
          viewControl: viewControl ? bounds(viewControl) : null,
          filterGeometry: {
            search: bounds(toolbar.querySelector('.remote-history-toolbar__search')),
            tableActions: bounds(tableActions),
            actions: bounds(toolbarActions),
            overlaps: (() => {
              const tableActionBounds = tableActions.getBoundingClientRect()
              const actionBounds = toolbarActions.getBoundingClientRect()
              return (
                tableActionBounds.left < actionBounds.right &&
                tableActionBounds.right > actionBounds.left &&
                tableActionBounds.top < actionBounds.bottom &&
                tableActionBounds.bottom > actionBounds.top
              )
            })(),
          },
          scrollOwnership: {
            bodyOverflowY: getComputedStyle(pageBody).overflowY,
            tableOverflowY: getComputedStyle(tableScroll).overflowY,
            bodyBottom: Math.round(pageBody.getBoundingClientRect().bottom),
            paginationTop: Math.round(pagination.getBoundingClientRect().top),
          },
          smallTargets: Array.from(
            root.querySelectorAll(
              'button:not([disabled]), [role="button"]:not([aria-disabled="true"])',
            ),
          )
            .map((button) => ({
              name: button.getAttribute('aria-label') || button.textContent?.trim() || '',
              height: Math.round(button.getBoundingClientRect().height),
              computedHeight: getComputedStyle(button).height,
              minHeight: getComputedStyle(button).minHeight,
            }))
            .filter(
              (button) =>
                button.height > 0 &&
                (parseFloat(button.computedHeight) < 40 || parseFloat(button.minHeight) < 40),
            ),
        }
      })
      assert.equal(
        layout.document,
        width,
        `History page must not widen the document at ${width}px: ${JSON.stringify(layout)}`,
      )
      assert.ok(
        layout.pagination.summary.left <= layout.pagination.row.left + 1,
        `History range should stay on the left: ${JSON.stringify(layout.pagination)}`,
      )
      assert.ok(
        layout.pagination.controlsGroup.right >= layout.pagination.row.right - 1,
        `History controls should stay on the right: ${JSON.stringify(layout.pagination)}`,
      )
      assert.equal(
        layout.pagination.summaryControlsOverlap,
        false,
        `History range and controls must not overlap: ${JSON.stringify(layout.pagination)}`,
      )
      assert.ok(
        layout.pagination.controlsScrollWidth <= layout.pagination.controlsClientWidth + 1,
        `History controls must not be clipped: ${JSON.stringify(layout.pagination)}`,
      )
      if (width === 320)
        assert.ok(
          layout.pagination.controlsGroup.left > layout.pagination.row.left + 24,
          `At minimum width the controls should remain a compact right-aligned group: ${JSON.stringify(layout.pagination)}`,
        )
      assert.ok(
        layout.table.width >= layout.tableScroll.clientWidth - 1,
        `History table should fill available table width before overflowing: ${JSON.stringify(layout)}`,
      )
      assert.equal(
        layout.formControlToken,
        width <= 760 ? '40px' : '32px',
        `Form controls must use the responsive shared token at ${width}px: ${JSON.stringify(layout)}`,
      )
      assert.ok(
        layout.viewControl && layout.viewControl.left >= 0 && layout.viewControl.right <= width,
        `History View menu must remain inside the viewport at ${width}px: ${JSON.stringify(layout)}`,
      )
      assert.equal(
        layout.plainHeaders,
        true,
        `History column headings must contain no filter/sort buttons at ${width}px: ${JSON.stringify(layout)}`,
      )
      assert.ok(
        Math.abs(layout.filterGeometry.tableActions.top - layout.filterGeometry.actions.top) <= 1,
        'LAN History tools should stay together when the toolbar wraps',
      )
      if (width === 540)
        assert.ok(
          Math.abs(layout.filterGeometry.search.top - layout.filterGeometry.actions.top) <= 1,
          'LAN History search and tools should fit in one row at 540 px',
        )
      assert.equal(
        layout.filterGeometry.overlaps,
        false,
        `History Filter/Sort and View groups must not overlap at ${width}px: ${JSON.stringify(layout.filterGeometry)}`,
      )
      assert.ok(
        layout.scrollOwnership.bodyBottom <= layout.scrollOwnership.paginationTop + 1,
        `History content and pagination must not overlap at ${width}px: ${JSON.stringify(layout.scrollOwnership)}`,
      )
      assert.ok(
        layout.buttonHeights.every((button) => button.computedHeight === layout.buttonToken),
        `Remote Buttons must use the shared form-control height at ${width}px: ${JSON.stringify(layout.buttonHeights.filter((button) => button.computedHeight !== layout.buttonToken))}`,
      )
      if (layout.compact) {
        assert.deepEqual(layout.columns, ['time', 'file', 'details'], JSON.stringify(layout))
        assert.ok(
          layout.tableScroll.scrollWidth <= layout.tableScroll.clientWidth + 1,
          `Compact History must fit without a sideways table scroll at ${width}px: ${JSON.stringify(layout)}`,
        )
        if (width <= 760) {
          assert.equal(
            layout.scrollOwnership.bodyOverflowY,
            'auto',
            JSON.stringify(layout.scrollOwnership),
          )
          assert.equal(
            layout.scrollOwnership.tableOverflowY,
            'visible',
            JSON.stringify(layout.scrollOwnership),
          )
        }
        assert.equal(layout.resizersVisible, false, JSON.stringify(layout))
        assert.ok(
          layout.mobileLabels.length > 0 &&
            layout.mobileLabels.every(
              (label) => label.width <= 1 && label.height <= 1 && label.clipPath === 'inset(50%)',
            ),
          `Compact History field labels must be available to assistive technology without adding visible wrapping: ${JSON.stringify(layout.mobileLabels)}`,
        )
        if (width <= 760)
          assert.deepEqual(
            layout.smallTargets,
            [],
            `Phone History controls must meet the 40px shared size: ${JSON.stringify(layout)}`,
          )
      } else {
        assert.deepEqual(
          layout.columns,
          ['time', 'file', 'profile', 'status', 'action', 'size', 'download'],
          JSON.stringify(layout),
        )
        assert.equal(layout.resizersVisible, true, JSON.stringify(layout))
        assert.equal(
          layout.scrollOwnership.bodyOverflowY,
          'hidden',
          JSON.stringify(layout.scrollOwnership),
        )
        assert.equal(
          layout.scrollOwnership.tableOverflowY,
          'auto',
          JSON.stringify(layout.scrollOwnership),
        )
      }
      remoteHistoryResponsive.push(layout)
      if (width === 320 || width === 390) {
        await page.screenshot({
          path: path.join(output, `remote-history-mobile-${width}.png`),
          fullPage: true,
          animations: 'disabled',
        })
        if (width === 320) {
          await page.getByRole('button', { name: 'Filter', exact: true }).click()
          const filterDialog = page.getByRole('dialog', { name: 'Filter' })
          await filterDialog.waitFor()
          await expandAdvancedHistoryFilters(filterDialog)
          await filterDialog.getByRole('searchbox', { name: 'Filter activity' }).waitFor()
          const filterDialogBounds = await filterDialog.evaluate((surface) => {
            const bounds = surface.getBoundingClientRect()
            const content = surface
              .querySelector('.onesync-table-action-panel__content')
              ?.getBoundingClientRect()
            const actions = surface
              .querySelector('[data-slot=dialog-footer]')
              ?.getBoundingClientRect()
            return {
              top: Math.round(bounds.top),
              bottom: Math.round(bounds.bottom),
              left: Math.round(bounds.left),
              right: Math.round(bounds.right),
              viewport: innerHeight,
              viewportWidth: innerWidth,
              contentBottom: Math.round(content?.bottom ?? 0),
              actionsBottom: Math.round(actions?.bottom ?? 0),
              actionsTop: Math.round(actions?.top ?? 0),
            }
          })
          assert.ok(
            filterDialogBounds.top >= 0 && filterDialogBounds.bottom <= filterDialogBounds.viewport,
            'Compact History Filter dialog must fit the viewport: ' +
              JSON.stringify(filterDialogBounds),
          )
          assert.ok(
            filterDialogBounds.left >= 0 &&
              filterDialogBounds.right <= filterDialogBounds.viewportWidth,
            'Compact History Filter dialog must not overflow horizontally: ' +
              JSON.stringify(filterDialogBounds),
          )
          assert.ok(
            filterDialogBounds.actionsTop >= filterDialogBounds.contentBottom,
            'Compact History Filter actions must not cover fields: ' +
              JSON.stringify(filterDialogBounds),
          )
          assert.ok(
            filterDialogBounds.actionsBottom <= filterDialogBounds.bottom + 1,
            'Compact History Filter actions must remain inside the dialog: ' +
              JSON.stringify(filterDialogBounds),
          )
          await page.screenshot({
            path: path.join(output, 'remote-history-filter-dialog-mobile-320.png'),
            animations: 'disabled',
          })
          await filterDialog.getByRole('button', { name: 'Close' }).click()

          await page.getByRole('button', { name: 'Sort', exact: true }).click()
          const sortDialog = page.getByRole('dialog', { name: 'Sort' })
          await sortDialog.waitFor()
          const sortDialogBounds = await sortDialog.evaluate((surface) => {
            const bounds = surface.getBoundingClientRect()
            const content = surface
              .querySelector('.onesync-table-action-panel__content')
              ?.getBoundingClientRect()
            const actions = surface
              .querySelector('[data-slot=dialog-footer]')
              ?.getBoundingClientRect()
            return {
              left: Math.round(bounds.left),
              right: Math.round(bounds.right),
              bottom: Math.round(bounds.bottom),
              viewportWidth: innerWidth,
              contentBottom: Math.round(content?.bottom ?? 0),
              actionsBottom: Math.round(actions?.bottom ?? 0),
              actionsTop: Math.round(actions?.top ?? 0),
            }
          })
          assert.ok(
            sortDialogBounds.left >= 0 && sortDialogBounds.right <= sortDialogBounds.viewportWidth,
            'Compact History Sort dialog must not overflow: ' + JSON.stringify(sortDialogBounds),
          )
          assert.ok(
            sortDialogBounds.actionsTop >= sortDialogBounds.contentBottom,
            'Compact History Sort actions must not cover fields: ' +
              JSON.stringify(sortDialogBounds),
          )
          assert.ok(
            sortDialogBounds.actionsBottom <= sortDialogBounds.bottom + 1,
            'Compact History Sort actions must remain inside the dialog: ' +
              JSON.stringify(sortDialogBounds),
          )
          await page.screenshot({
            path: path.join(output, 'remote-history-sort-dialog-mobile-320.png'),
            animations: 'disabled',
          })
          await sortDialog.getByRole('button', { name: 'Close' }).click()
        }
      } else if (width === 768 || width === 1024) {
        await page.screenshot({
          path: path.join(output, `remote-history-tablet-${width}.png`),
          fullPage: true,
          animations: 'disabled',
        })
      }
    }
    await page.evaluate(() => fetch('/__fixture/many-history'))
    await clickRoute(page, 'history', 'History')
    await page.locator('.page-navigation--multi-page').waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    const paginatedToolbar = page.locator('.remote-history-toolbar')
    const paginatedBody = page.locator('.remote-history-page .remote-page__body')
    const paginatedBodyBefore = (await paginatedBody.boundingBox()).height
    const paginatedToolbarBefore = (await paginatedToolbar.boundingBox()).y
    await adjustRemotePageScroll(page, 180)
    await page.waitForFunction(() => {
      const shell = document.querySelector('.remote-shell')
      return (
        shell?.getAttribute('data-scroll-hidden') === 'true' &&
        shell?.getAttribute('data-scroll-expanded') === 'true'
      )
    })
    assert.ok(
      (await paginatedBody.boundingBox()).height > paginatedBodyBefore + 50,
      'Mobile History must reclaim the chrome height for its results.',
    )
    await adjustRemotePageScroll(page, -100000)
    await page.waitForFunction(() => {
      const shell = document.querySelector('.remote-shell')
      return (
        shell?.getAttribute('data-scroll-hidden') === 'false' &&
        shell?.getAttribute('data-scroll-expanded') === 'false'
      )
    })
    assert.ok(
      Math.abs((await paginatedToolbar.boundingBox()).y - paginatedToolbarBefore) <= 1,
      'Returning to the top must restore the History filters to their original position.',
    )
    const historyMultiPagePagination = await page
      .locator('.remote-history-page')
      .evaluate((root) => {
        const row = root.querySelector('.remote-pagination-row')
        const pageSize = row.querySelector('.remote-page-size [data-slot=select-trigger]')
        const pageSizeField = row.querySelector('.remote-page-size')
        const navigation = row.querySelector('.remote-pagination-controls')
        const pageBounds = root.getBoundingClientRect()
        const rowBounds = row.getBoundingClientRect()
        const pageSizeBounds = pageSize.getBoundingClientRect()
        const navigationBounds = navigation.getBoundingClientRect()
        const navigationButtons = Array.from(navigation.querySelectorAll('button')).map(
          (button) => ({
            text: button.textContent.trim(),
            bounds: button.getBoundingClientRect(),
          }),
        )
        const buttonsOverlap = navigationButtons.some((button, index) =>
          navigationButtons
            .slice(index + 1)
            .some(
              (other) =>
                button.bounds.left < other.bounds.right - 1 &&
                button.bounds.right > other.bounds.left + 1 &&
                button.bounds.top < other.bounds.bottom - 1 &&
                button.bounds.bottom > other.bounds.top + 1,
            ),
        )
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          contentWidth: document.querySelector('.remote-content').clientWidth,
          rowHeight: Math.round(rowBounds.height),
          rowWidth: Math.round(rowBounds.width),
          rowScrollWidth: row.scrollWidth,
          pageSize: {
            left: Math.round(pageSizeBounds.left),
            right: Math.round(pageSizeBounds.right),
            top: Math.round(pageSizeBounds.top),
          },
          pageSizeField: {
            width: Math.round(pageSizeField.getBoundingClientRect().width),
            computedWidth: getComputedStyle(pageSizeField).width,
            minWidth: getComputedStyle(pageSizeField).minWidth,
            flexBasis: getComputedStyle(pageSizeField).flexBasis,
            dropdownWidth: getComputedStyle(pageSize).width,
            dropdownMinWidth: getComputedStyle(pageSize).minWidth,
          },
          navigation: {
            left: Math.round(navigationBounds.left),
            right: Math.round(navigationBounds.right),
            top: Math.round(navigationBounds.top),
            width: Math.round(navigationBounds.width),
          },
          sharedRow: Math.abs(navigationBounds.top - pageSizeBounds.top) <= 2,
          gap: Math.round(navigationBounds.left - pageSizeBounds.right),
          anchoredToPage: pageBounds.bottom - rowBounds.bottom,
          multiPage: navigation.classList.contains('page-navigation--multi-page'),
          buttonTexts: navigationButtons.map((button) => button.text),
          buttonsOverlap,
        }
      })
    assert.equal(
      historyMultiPagePagination.document,
      390,
      JSON.stringify(historyMultiPagePagination),
    )
    assert.ok(historyMultiPagePagination.multiPage, JSON.stringify(historyMultiPagePagination))
    assert.ok(
      historyMultiPagePagination.sharedRow && historyMultiPagePagination.gap >= 4,
      `History page size and navigation should share one row when space permits: ${JSON.stringify(historyMultiPagePagination)}`,
    )
    assert.ok(
      historyMultiPagePagination.buttonTexts.every((text) => text === ''),
      `Pagination actions should show icons only: ${JSON.stringify(historyMultiPagePagination)}`,
    )
    assert.equal(
      historyMultiPagePagination.buttonsOverlap,
      false,
      `Pagination icons must not overlap: ${JSON.stringify(historyMultiPagePagination)}`,
    )
    assert.ok(
      historyMultiPagePagination.rowScrollWidth <= historyMultiPagePagination.contentWidth + 1,
      JSON.stringify(historyMultiPagePagination),
    )
    assert.ok(
      historyMultiPagePagination.anchoredToPage >= 0 &&
        historyMultiPagePagination.anchoredToPage <= 32,
      `History pagination should stay at the bottom of the page scroll viewport: ${JSON.stringify(historyMultiPagePagination)}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-pagination-sticky-mobile.png'),
      animations: 'disabled',
    })
    await page.evaluate(() => fetch('/__fixture/add-recent-events'))
    const autoRefreshedHistoryFile = page
      .locator('.remote-history-table .remote-file-name')
      .filter({ hasText: 'Automatic refresh 1.png' })
    await autoRefreshedHistoryFile.waitFor({ timeout: 8000 })
    const autoRefreshedHistoryVisible = (await autoRefreshedHistoryFile.count()) === 1
    await page.evaluate(() => fetch('/__fixture/populated'))
    await page.setViewportSize({ width: 320, height: 740 })
    const historyPaginationMinimumWidth = await page
      .locator('.remote-history-page')
      .evaluate((root) => ({
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        row: root.querySelector('.remote-pagination-row').getBoundingClientRect().width,
        rowScrollWidth: root.querySelector('.remote-pagination-row').scrollWidth,
        contentWidth: document.querySelector('.remote-content').clientWidth,
        pageSizeTop: root
          .querySelector('.remote-page-size [data-slot=select-trigger]')
          .getBoundingClientRect().top,
        pageSizeRight: root
          .querySelector('.remote-page-size [data-slot=select-trigger]')
          .getBoundingClientRect().right,
        navigationTop: root.querySelector('.remote-pagination-controls').getBoundingClientRect()
          .top,
        navigationLeft: root.querySelector('.remote-pagination-controls').getBoundingClientRect()
          .left,
      }))
    assert.equal(
      historyPaginationMinimumWidth.document,
      320,
      JSON.stringify(historyPaginationMinimumWidth),
    )
    assert.ok(
      historyPaginationMinimumWidth.rowScrollWidth <=
        historyPaginationMinimumWidth.contentWidth + 1,
      JSON.stringify(historyPaginationMinimumWidth),
    )
    assert.ok(
      Math.abs(
        historyPaginationMinimumWidth.navigationTop - historyPaginationMinimumWidth.pageSizeTop,
      ) <= 2,
      `Single-page History arrows should stay beside page size when they fit at 320px: ${JSON.stringify(historyPaginationMinimumWidth)}`,
    )
    assert.ok(
      historyPaginationMinimumWidth.navigationLeft >=
        historyPaginationMinimumWidth.pageSizeRight + 4,
      JSON.stringify(historyPaginationMinimumWidth),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-pagination-sticky-320.png'),
      animations: 'disabled',
    })
    await page.evaluate(() => fetch('/__fixture/populated'))

    const responsivePageOverflow = []
    for (const width of [320, 390, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      for (const [route, title] of [
        ['overview', 'Overview'],
        ['profiles', 'Profiles'],
        ['history', 'History'],
        ['settings', 'Settings'],
        ['about', 'About'],
        ['accounts', 'Accounts'],
        ['account', 'My account'],
      ]) {
        await clickRoute(page, route, title)
        const layout = await page.evaluate(() => {
          const content = document.querySelector('.remote-content')
          const rect = content.getBoundingClientRect()
          return {
            route: document.querySelector('.remote-header h1')?.textContent?.trim() ?? '',
            viewport: innerWidth,
            document: document.documentElement.scrollWidth,
            contentWidth: Math.round(rect.width),
            contentScrollWidth: content.scrollWidth,
            contentLeft: Math.round(rect.left),
            contentRight: Math.round(rect.right),
          }
        })
        assert.equal(
          layout.document,
          width,
          `Web page must not widen the viewport: ${JSON.stringify(layout)}`,
        )
        assert.ok(
          layout.contentRight <= width && layout.contentLeft >= 0,
          `Web content must remain inside the viewport: ${JSON.stringify(layout)}`,
        )
        assert.ok(
          layout.contentScrollWidth <= layout.contentWidth + 1,
          `Web content must not contain clipped horizontal overflow: ${JSON.stringify(layout)}`,
        )
        responsivePageOverflow.push(layout)
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })

    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await page.evaluate(() => fetch('/__fixture/empty'))
    await clickRoute(page, 'history', 'History')
    await page.getByText('No History events yet.').waitFor()
    await page
      .locator('.remote-history-page .remote-pagination-summary')
      .filter({ hasText: 'Showing 0–0 of 0' })
      .waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-history-empty-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    const emptyHistoryMobile = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(
      emptyHistoryMobile.document,
      emptyHistoryMobile.viewport,
      JSON.stringify(emptyHistoryMobile),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-empty-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    await page.getByText('No profiles yet.').waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-overview-empty-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await clickRoute(page, 'profiles', 'Profiles')
    await page.getByText('No profiles yet.').waitFor()
    await page
      .locator('.remote-profiles-page .remote-pagination-summary')
      .filter({ hasText: 'Showing 0–0 of 0' })
      .waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-profiles-empty-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({
      path: path.join(output, 'remote-profiles-empty-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'Overview', exact: true }).click()

    await page.setViewportSize({ width: 390, height: 844 })
    const mobileLayout = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(mobileLayout.document, mobileLayout.viewport)
    await page.screenshot({
      path: path.join(output, 'remote-overview-empty-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 320, height: 740 })
    const minimumMobileLayout = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(minimumMobileLayout.document, minimumMobileLayout.viewport)
    await page.screenshot({
      path: path.join(output, 'remote-overview-empty-320.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'Accounts', exact: true }).click()
    await page.getByRole('heading', { name: 'Accounts', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await page
      .locator('.onesync-table-action-panel__surface--filter.onesync-table-action-panel__popover')
      .waitFor({ state: 'visible' })
    await page.screenshot({
      path: path.join(output, 'remote-accounts-filter-popover-dark.png'),
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    const accountDialog = page.getByRole('dialog', { name: 'Create account' })
    await accountDialog.waitFor()
    const remoteAccountDialogControlMetrics = await accountDialog
      .locator(
        ':is([data-slot=input],[data-slot=input-group]), [data-slot=select-trigger], .onesync-search-box, [data-slot=select-trigger], [data-slot=input][type=number]',
      )
      .evaluateAll((controls) =>
        controls.map((control) => ({
          height: Math.round(control.getBoundingClientRect().height),
          computedHeight: getComputedStyle(control).height,
          computedMinHeight: getComputedStyle(control).minHeight,
          dialogClass: control.closest('.remote-dialog')?.className ?? null,
          token: getComputedStyle(document.documentElement)
            .getPropertyValue('--onesync-form-control-height')
            .trim(),
        })),
      )
    assert.equal(remoteAccountDialogControlMetrics.length, 4)
    assert.ok(
      remoteAccountDialogControlMetrics.every(({ computedHeight }) => computedHeight === '32px') &&
        Math.max(...remoteAccountDialogControlMetrics.map(({ height }) => height)) -
          Math.min(...remoteAccountDialogControlMetrics.map(({ height }) => height)) <=
          1,
      `Wide remote account controls should share the 32px token: ${JSON.stringify(remoteAccountDialogControlMetrics)}`,
    )
    const wideAccountDialogButtonHeights = await accountDialog
      .locator('[data-slot=button]')
      .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).height))
    assert.ok(
      wideAccountDialogButtonHeights.length > 0 &&
        wideAccountDialogButtonHeights.every((height) => height === '32px'),
      JSON.stringify(wideAccountDialogButtonHeights),
    )
    await page.screenshot({
      path: path.join(output, 'remote-account-dialog.png'),
      animations: 'disabled',
    })
    await accountDialog.getByRole('button', { name: 'Help' }).hover()
    const dialogHelp = page
      .locator('[data-slot=popover-content]')
      .filter({ hasText: 'The user must change their password at first sign-in.' })
      .first()
    await dialogHelp.waitFor({ state: 'visible' })
    await page.screenshot({
      path: path.join(output, 'remote-account-dialog-help.png'),
      animations: 'disabled',
    })
    await page.mouse.move(0, 0)
    await dialogHelp.waitFor({ state: 'hidden' })
    await accountDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await accountDialog.waitFor({ state: 'hidden' })

    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    const accountCreateForm = page.getByRole('dialog', { name: 'Create account' })
    await accountCreateForm.getByRole('textbox', { name: 'Username' }).fill('test-reader')
    await accountCreateForm
      .getByRole('textbox', { name: 'Temporary password' })
      .fill('ExamplePassword123!')
    await accountCreateForm
      .getByRole('textbox', { name: 'Confirm password' })
      .fill('ExamplePassword123!')
    await accountCreateForm.getByRole('button', { name: 'Create account' }).click()
    await page.getByRole('row').filter({ hasText: 'test-reader' }).waitFor()
    await page
      .locator('.onesync-toast')
      .filter({ hasText: 'Account created. The user must change the password at first sign in.' })
      .waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-account-created-toast.png'),
      fullPage: true,
      animations: 'disabled',
    })
    destructiveDialogChecks.push(await inspectAccountDeleteConfirmation(page, output, 'light'))

    await page.setViewportSize({ width: 1440, height: 1000 })
    const accountWideLayout = await page.locator('.remote-accounts-page').evaluate((root) => {
      const bounds = (element) => {
        const rect = element.getBoundingClientRect()
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
        }
      }
      const filterToolbar = root.querySelector('.remote-account-toolbar')
      const filterButton = filterToolbar.querySelector('.onesync-table-action-panel__trigger')
      const search = filterToolbar.querySelector('.remote-account-toolbar__search')
      const pageSize = root.querySelector('.remote-page-size')
      const pageSizeControl = pageSize.querySelector('[data-slot=select-trigger]')
      const pagination = root.querySelector('.page-navigation')
      const paginationRow = root.querySelector('.remote-pagination-row')
      const summaryContainer = root.querySelector('.remote-pagination-summary')
      const compactSummary = summaryContainer.querySelector('.remote-pagination-summary__compact')
      const paginationSummary =
        compactSummary && getComputedStyle(compactSummary).display !== 'none'
          ? compactSummary
          : (summaryContainer.querySelector('.remote-pagination-summary__full') ?? summaryContainer)
      const paginationControlsGroup = root.querySelector('.remote-pagination-controls-group')
      const filter = bounds(filterButton)
      const size = bounds(pageSize)
      const sizeControl = bounds(pageSizeControl)
      const page = bounds(pagination)
      const row = bounds(paginationRow)
      const summary = bounds(paginationSummary)
      const controlsGroup = bounds(paginationControlsGroup)
      const table = root.querySelector('.remote-account-table-scroll')
      const tableElement = table.querySelector('.remote-account-table')
      const tableBounds = bounds(tableElement)
      const tableScrollBounds = bounds(table)
      const cards = root.querySelector('.remote-account-card-list')
      const accountMenuTrigger = root
        .closest('.remote-shell')
        ?.querySelector('.remote-account-menu-trigger')
      const controlStyles = [
        pageSize,
        pageSize.querySelector(
          ':is([data-slot=input],[data-slot=input-group],[data-slot=select-trigger])',
        ),
        pageSize.querySelector('[data-slot=select-trigger]'),
        pageSizeControl,
      ]
        .filter(Boolean)
        .map((element) => ({
          className: element.className,
          rect: bounds(element),
          width: getComputedStyle(element).width,
          minWidth: getComputedStyle(element).minWidth,
          inlineStyle: element.getAttribute('style'),
        }))
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        filter,
        size,
        sizeControl,
        controlStyles,
        page,
        row,
        summary,
        controlsGroup,
        summaryControlsOverlap:
          summary.left < controlsGroup.right &&
          summary.right > controlsGroup.left &&
          summary.top < controlsGroup.bottom &&
          summary.bottom > controlsGroup.top,
        tableDisplay: getComputedStyle(table).display,
        cardsDisplay: getComputedStyle(cards).display,
        cardCount: cards.children.length,
        accountMenuTriggerDisplay: accountMenuTrigger
          ? getComputedStyle(accountMenuTrigger).display
          : null,
        filterButtonWithinToolbar:
          filter.left >= bounds(filterToolbar).left && filter.right <= bounds(filterToolbar).right,
        searchOutsideFilter: Boolean(
          search && search.closest('.onesync-table-action-panel') === null,
        ),
        searchWithinToolbar: Boolean(
          search &&
          bounds(search).left >= bounds(filterToolbar).left &&
          bounds(search).right <= bounds(filterToolbar).right,
        ),
        pageSizeControlWithinWrapper:
          sizeControl.left >= size.left && sizeControl.right <= size.right + 1,
        pageSizeToNavigationGap: page.left - sizeControl.right,
        navigationBelowPageSize: page.top >= size.bottom,
        table: {
          width: tableBounds.right - tableBounds.left,
          clientWidth: table.clientWidth,
          scrollWidth: table.scrollWidth,
          overflowX: getComputedStyle(table).overflowX,
          blankRight: tableScrollBounds.right - tableBounds.right,
        },
      }
    })
    assert.equal(
      accountWideLayout.document,
      accountWideLayout.viewport,
      JSON.stringify(accountWideLayout),
    )
    assert.ok(
      accountWideLayout.summary.left <= accountWideLayout.row.left + 1,
      JSON.stringify(accountWideLayout),
    )
    assert.ok(
      accountWideLayout.controlsGroup.right >= accountWideLayout.row.right - 1,
      JSON.stringify(accountWideLayout),
    )
    assert.equal(accountWideLayout.summaryControlsOverlap, false, JSON.stringify(accountWideLayout))
    await page.getByRole('combobox', { name: 'Rows per page' }).waitFor()
    assert.equal(
      await page.locator('.remote-accounts-page .remote-page-size [data-slot=field-label]').count(),
      0,
      'Accounts pagination should not render a visible page-size label.',
    )
    assert.notEqual(accountWideLayout.tableDisplay, 'none', JSON.stringify(accountWideLayout))
    assert.equal(accountWideLayout.cardsDisplay, 'none', JSON.stringify(accountWideLayout))
    assert.equal(
      accountWideLayout.accountMenuTriggerDisplay,
      'none',
      JSON.stringify(accountWideLayout),
    )
    assert.ok(
      accountWideLayout.filterButtonWithinToolbar,
      `Account Filter button must stay inside its toolbar: ${JSON.stringify(accountWideLayout)}`,
    )
    assert.ok(
      accountWideLayout.searchOutsideFilter && accountWideLayout.searchWithinToolbar,
      `Account quick search must stay visible outside Filter: ${JSON.stringify(accountWideLayout)}`,
    )
    assert.ok(
      accountWideLayout.pageSizeControlWithinWrapper,
      `Account page-size Dropdown must stay inside its container: ${JSON.stringify(accountWideLayout)}`,
    )
    assert.ok(
      accountWideLayout.table.width >= accountWideLayout.table.clientWidth - 1,
      `Account table should use available width instead of stopping short: ${JSON.stringify(accountWideLayout.table)}`,
    )
    assert.ok(
      accountWideLayout.table.scrollWidth <= accountWideLayout.table.clientWidth + 1 ||
        accountWideLayout.table.overflowX === 'auto',
      `Any wider Account table must remain horizontally reachable: ${JSON.stringify(accountWideLayout.table)}`,
    )
    assert.ok(
      accountWideLayout.pageSizeToNavigationGap >= 12,
      `Account page-size control and navigation must not touch or overlap: ${JSON.stringify(accountWideLayout)}`,
    )
    const accountQuickSearch = page.getByRole('searchbox', { name: 'Search usernames' })
    await accountQuickSearch.fill('test-reader')
    await page.getByRole('row').filter({ hasText: 'test-reader' }).waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-accounts-quick-search-wide.png'),
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    const accountsFilterPopover = page
      .locator('.onesync-table-action-panel__surface--filter.onesync-table-action-panel__popover')
      .last()
    await accountsFilterPopover.waitFor({ state: 'visible' })
    assert.equal(
      await accountsFilterPopover.getByRole('searchbox', { name: 'Search usernames' }).count(),
      0,
    )
    accountsFilterPopoverMetrics = await accountsFilterPopover.evaluate((surface) => {
      const bounds = surface.getBoundingClientRect()
      const field = surface.querySelector('.remote-account-filter-fields')?.getBoundingClientRect()
      const control = surface.querySelector('[data-slot=select-trigger]')?.getBoundingClientRect()
      return {
        width: Math.round(bounds.width),
        left: Math.round(bounds.left),
        right: Math.round(bounds.right),
        viewport: innerWidth,
        fieldWidth: Math.round(field?.width ?? 0),
        controlWidth: Math.round(control?.width ?? 0),
      }
    })
    assert.ok(
      accountsFilterPopoverMetrics.width <= 400,
      `Single-field account filters should use a compact panel: ${JSON.stringify(accountsFilterPopoverMetrics)}`,
    )
    assert.ok(
      accountsFilterPopoverMetrics.controlWidth >= 300 &&
        accountsFilterPopoverMetrics.controlWidth <= accountsFilterPopoverMetrics.fieldWidth,
      JSON.stringify(accountsFilterPopoverMetrics),
    )
    assert.ok(
      accountsFilterPopoverMetrics.left >= 0 &&
        accountsFilterPopoverMetrics.right <= accountsFilterPopoverMetrics.viewport,
      JSON.stringify(accountsFilterPopoverMetrics),
    )
    await page.screenshot({
      path: path.join(output, 'remote-accounts-filter-popover-wide.png'),
      animations: 'disabled',
    })
    await accountsFilterPopover.getByRole('combobox', { name: 'Filter role' }).click()
    await page.getByRole('option', { name: 'User' }).click()
    await accountsFilterPopover.getByRole('button', { name: 'Apply filters' }).click()
    await page.getByRole('row').filter({ hasText: 'test-reader' }).waitFor()
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await page
      .locator('.onesync-table-action-panel__surface--filter.onesync-table-action-panel__popover')
      .last()
      .getByRole('button', { name: 'Clear filters' })
      .click()
    await page.getByRole('row').filter({ hasText: 'audit-admin' }).waitFor()

    const accountScrollOwnership = await page
      .locator('.remote-content--paginated')
      .evaluate((content) => {
        const page = content.querySelector('.remote-accounts-page')
        const body = page?.querySelector('.remote-page__body')
        const pagination = page?.querySelector('.remote-pagination-row')
        const pageBounds = page?.getBoundingClientRect()
        const bodyBounds = body?.getBoundingClientRect()
        const paginationBounds = pagination?.getBoundingClientRect()
        return {
          outerOverflowY: getComputedStyle(content).overflowY,
          innerOverflowY: body ? getComputedStyle(body).overflowY : null,
          document: document.documentElement.scrollWidth,
          pageBottom: pageBounds?.bottom,
          bodyBottom: bodyBounds?.bottom,
          paginationTop: paginationBounds?.top,
          paginationBottom: paginationBounds?.bottom,
        }
      })
    assert.equal(
      accountScrollOwnership.outerOverflowY,
      'hidden',
      JSON.stringify(accountScrollOwnership),
    )
    assert.equal(
      accountScrollOwnership.innerOverflowY,
      'auto',
      JSON.stringify(accountScrollOwnership),
    )
    assert.ok(
      (accountScrollOwnership.bodyBottom ?? Infinity) <=
        (accountScrollOwnership.paginationTop ?? -Infinity) + 1,
      JSON.stringify(accountScrollOwnership),
    )
    assert.ok(
      (accountScrollOwnership.paginationBottom ?? Infinity) <=
        (accountScrollOwnership.pageBottom ?? -Infinity) + 1,
      JSON.stringify(accountScrollOwnership),
    )
    await page.mouse.move(1, 1)
    const accountBorders = await require('./page-header-contract.cjs').verifyBorders(page, [
      ['.remote-account-controls', 'bottom', '1px'],
      ['.remote-account-toolbar', 'bottom', '0px'],
      ['.remote-accounts-page .remote-pagination-row', 'top', '1px'],
    ])
    await page.screenshot({
      path: path.join(output, 'remote-accounts-populated-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await page.setViewportSize({ width: 1024, height: 800 })
    await page.waitForTimeout(220)
    const accountTabletLayout = await page.locator('.remote-accounts-page').evaluate((root) => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
      headerHeight: Math.round(
        document.querySelector('.remote-header').getBoundingClientRect().height,
      ),
      headerToken: getComputedStyle(document.documentElement)
        .getPropertyValue('--onesync-page-header-height')
        .trim(),
      headerPaddingBlock: getComputedStyle(document.querySelector('.remote-header')).paddingBlock,
      headerTitleHeight: Math.round(
        document.querySelector('.remote-header__title').getBoundingClientRect().height,
      ),
      headerActionsHeight: Math.round(
        document.querySelector('.remote-header__actions').getBoundingClientRect().height,
      ),
      tableDisplay: getComputedStyle(root.querySelector('.remote-account-table-scroll')).display,
      cardsDisplay: getComputedStyle(root.querySelector('.remote-account-card-list')).display,
      cardCount: root.querySelectorAll('.remote-account-card').length,
      cardColumns: getComputedStyle(
        root.querySelector('.remote-account-card-list'),
      ).gridTemplateColumns.split(' ').length,
    }))
    assert.equal(
      accountTabletLayout.document,
      accountTabletLayout.viewport,
      JSON.stringify(accountTabletLayout),
    )
    assert.equal(accountTabletLayout.headerToken, '56px', JSON.stringify(accountTabletLayout))
    assert.ok(accountTabletLayout.headerHeight <= 64, JSON.stringify(accountTabletLayout))
    assert.equal(accountTabletLayout.tableDisplay, 'none', JSON.stringify(accountTabletLayout))
    assert.notEqual(accountTabletLayout.cardsDisplay, 'none', JSON.stringify(accountTabletLayout))
    assert.equal(accountTabletLayout.cardCount, 2, JSON.stringify(accountTabletLayout))
    assert.equal(accountTabletLayout.cardColumns, 2, JSON.stringify(accountTabletLayout))
    await page.screenshot({
      path: path.join(output, 'remote-accounts-populated-tablet.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await page.setViewportSize({ width: 390, height: 844 })
    const accountMobileLayout = await page.locator('.remote-accounts-page').evaluate((root) => {
      const bounds = (element) => {
        const rect = element.getBoundingClientRect()
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
        }
      }
      const filterToolbar = root.querySelector('.remote-account-toolbar')
      const filterButton = filterToolbar.querySelector('.onesync-table-action-panel__trigger')
      const pageSize = root.querySelector('.remote-page-size')
      const pageSizeControl = pageSize.querySelector('[data-slot=select-trigger]')
      const pagination = root.querySelector('.page-navigation')
      const paginationRow = root.querySelector('.remote-pagination-row')
      const summaryContainer = root.querySelector('.remote-pagination-summary')
      const compactSummary = summaryContainer.querySelector('.remote-pagination-summary__compact')
      const paginationSummary =
        compactSummary && getComputedStyle(compactSummary).display !== 'none'
          ? compactSummary
          : (summaryContainer.querySelector('.remote-pagination-summary__full') ?? summaryContainer)
      const paginationControlsGroup = root.querySelector('.remote-pagination-controls-group')
      const filter = bounds(filterButton)
      const filterToolbarBounds = bounds(filterToolbar)
      const size = bounds(pageSize)
      const sizeControl = bounds(pageSizeControl)
      const page = bounds(pagination)
      const row = bounds(paginationRow)
      const summary = bounds(paginationSummary)
      const controlsGroup = bounds(paginationControlsGroup)
      const table = root.querySelector('.remote-account-table-scroll')
      const cards = root.querySelector('.remote-account-card-list')
      const cardTopPositions = Array.from(cards.querySelectorAll('.remote-account-card')).map(
        (card) => Math.round(card.getBoundingClientRect().top),
      )
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        filter,
        filterButtonWithinToolbar:
          filter.left >= filterToolbarBounds.left && filter.right <= filterToolbarBounds.right,
        size,
        sizeControl,
        page,
        row,
        summary,
        controlsGroup,
        summaryControlsOverlap:
          summary.left < controlsGroup.right &&
          summary.right > controlsGroup.left &&
          summary.top < controlsGroup.bottom &&
          summary.bottom > controlsGroup.top,
        tableDisplay: getComputedStyle(table).display,
        cardsDisplay: getComputedStyle(cards).display,
        cardCount: cards.querySelectorAll('.remote-account-card').length,
        cardRows: new Set(cardTopPositions).size,
        smallCardButtons: Array.from(cards.querySelectorAll('button'))
          .map((button) => Math.round(button.getBoundingClientRect().height))
          .filter((height) => height > 0 && height < 40),
        pageSizeControlWithinWrapper:
          sizeControl.left >= size.left && sizeControl.right <= size.right + 1,
        pageSizeToNavigationGap: page.left - sizeControl.right,
        navigationSharesPageSizeRow: Math.abs(page.top - sizeControl.top) <= 2,
      }
    })
    assert.equal(
      accountMobileLayout.document,
      accountMobileLayout.viewport,
      JSON.stringify(accountMobileLayout),
    )
    assert.equal(accountMobileLayout.tableDisplay, 'none', JSON.stringify(accountMobileLayout))
    assert.notEqual(accountMobileLayout.cardsDisplay, 'none', JSON.stringify(accountMobileLayout))
    assert.equal(accountMobileLayout.cardCount, 2, JSON.stringify(accountMobileLayout))
    assert.equal(
      accountMobileLayout.cardRows,
      2,
      `Phone account cards must use one column: ${JSON.stringify(accountMobileLayout)}`,
    )
    assert.deepEqual(accountMobileLayout.smallCardButtons, [], JSON.stringify(accountMobileLayout))
    assert.ok(
      accountMobileLayout.filterButtonWithinToolbar &&
        accountMobileLayout.filter.left >= 0 &&
        accountMobileLayout.filter.right <= accountMobileLayout.viewport,
      `Account Filter button should remain in the mobile toolbar: ${JSON.stringify(accountMobileLayout)}`,
    )
    assert.ok(
      accountMobileLayout.summary.left <= accountMobileLayout.row.left + 1,
      JSON.stringify(accountMobileLayout),
    )
    assert.ok(
      accountMobileLayout.controlsGroup.right <= accountMobileLayout.row.right + 1,
      JSON.stringify(accountMobileLayout),
    )
    assert.equal(
      accountMobileLayout.summaryControlsOverlap,
      false,
      JSON.stringify(accountMobileLayout),
    )
    assert.ok(
      accountMobileLayout.pageSizeControlWithinWrapper,
      `Mobile account page-size Dropdown must stay inside its container: ${JSON.stringify(accountMobileLayout)}`,
    )
    assert.ok(
      accountMobileLayout.navigationSharesPageSizeRow &&
        accountMobileLayout.pageSizeToNavigationGap >= 12,
      `Account pagination should stay on one row with spacing when its controls fit: ${JSON.stringify(accountMobileLayout)}`,
    )
    await page.setViewportSize({ width: 320, height: 740 })
    const accountMinimumPagination = await page
      .locator('.remote-accounts-page')
      .evaluate((root) => {
        const pageSize = root
          .querySelector('.remote-page-size [data-slot=select-trigger]')
          .getBoundingClientRect()
        const navigation = root.querySelector('.remote-pagination-controls').getBoundingClientRect()
        const row = root.querySelector('.remote-pagination-row')
        const summaryContainer = root.querySelector('.remote-pagination-summary')
        const compactSummary = summaryContainer.querySelector('.remote-pagination-summary__compact')
        const visibleSummary =
          compactSummary && getComputedStyle(compactSummary).display !== 'none'
            ? compactSummary
            : (summaryContainer.querySelector('.remote-pagination-summary__full') ??
              summaryContainer)
        const summary = visibleSummary.getBoundingClientRect()
        const controlsGroup = root
          .querySelector('.remote-pagination-controls-group')
          .getBoundingClientRect()
        const rowBounds = row.getBoundingClientRect()
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          rowWidth: rowBounds.width,
          rowScrollWidth: row.scrollWidth,
          summaryLeft: Math.round(summary.left),
          summaryRight: Math.round(summary.right),
          rowLeft: Math.round(rowBounds.left),
          summaryTop: Math.round(summary.top),
          summaryBottom: Math.round(summary.bottom),
          controlsGroupLeft: Math.round(controlsGroup.left),
          controlsGroupRight: Math.round(controlsGroup.right),
          controlsGroupTop: Math.round(controlsGroup.top),
          controlsGroupBottom: Math.round(controlsGroup.bottom),
          rowRight: Math.round(rowBounds.right),
          pageSizeTop: Math.round(pageSize.top),
          pageSizeRight: Math.round(pageSize.right),
          navigationTop: Math.round(navigation.top),
          navigationLeft: Math.round(navigation.left),
        }
      })
    assert.equal(accountMinimumPagination.document, 320, JSON.stringify(accountMinimumPagination))
    assert.ok(
      accountMinimumPagination.rowScrollWidth <= accountMinimumPagination.rowWidth + 1,
      JSON.stringify(accountMinimumPagination),
    )
    assert.ok(
      accountMinimumPagination.summaryLeft <= accountMinimumPagination.rowLeft + 1,
      JSON.stringify(accountMinimumPagination),
    )
    assert.ok(
      accountMinimumPagination.controlsGroupRight <= accountMinimumPagination.rowRight + 1,
      JSON.stringify(accountMinimumPagination),
    )
    assert.equal(
      accountMinimumPagination.summaryLeft < accountMinimumPagination.controlsGroupRight &&
        accountMinimumPagination.summaryRight > accountMinimumPagination.controlsGroupLeft &&
        accountMinimumPagination.controlsGroupTop < accountMinimumPagination.summaryBottom &&
        accountMinimumPagination.controlsGroupBottom > accountMinimumPagination.summaryTop,
      false,
      JSON.stringify(accountMinimumPagination),
    )
    assert.ok(
      Math.abs(accountMinimumPagination.navigationTop - accountMinimumPagination.pageSizeTop) <= 2,
      `Single-page Accounts controls should stay beside page size when they fit at 320px: ${JSON.stringify(accountMinimumPagination)}`,
    )
    assert.ok(
      accountMinimumPagination.navigationLeft >= accountMinimumPagination.pageSizeRight + 4,
      JSON.stringify(accountMinimumPagination),
    )
    await page.screenshot({
      path: path.join(output, 'remote-accounts-pagination-320.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    const accountFilterDialog = page.getByRole('dialog', { name: 'Filter' })
    await accountFilterDialog.waitFor()
    const accountFilterDialogLayout = await accountFilterDialog.evaluate((dialog) => {
      const search = dialog.querySelector('input[type="search"]')
      const role = dialog.querySelector('[data-slot=select-trigger]')?.getBoundingClientRect()
      const bounds = dialog.getBoundingClientRect()
      const content = dialog
        .querySelector('.onesync-table-action-panel__content')
        ?.getBoundingClientRect()
      const actions = dialog.querySelector('[data-slot=dialog-footer]')?.getBoundingClientRect()
      return {
        left: Math.round(bounds.left),
        right: Math.round(bounds.right),
        viewport: innerWidth,
        hasQuickSearch: Boolean(search),
        roleTop: Math.round(role?.top ?? 0),
        contentBottom: Math.round(content?.bottom ?? 0),
        actionsTop: Math.round(actions?.top ?? 0),
      }
    })
    assert.ok(
      accountFilterDialogLayout.left >= 0 &&
        accountFilterDialogLayout.right <= accountFilterDialogLayout.viewport,
      JSON.stringify(accountFilterDialogLayout),
    )
    assert.equal(
      accountFilterDialogLayout.hasQuickSearch,
      false,
      `Quick search must remain outside the Filter dialog: ${JSON.stringify(accountFilterDialogLayout)}`,
    )
    assert.ok(
      accountFilterDialogLayout.actionsTop >= accountFilterDialogLayout.contentBottom,
      `Mobile account filter actions must not cover fields: ${JSON.stringify(accountFilterDialogLayout)}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-accounts-filter-dialog-mobile.png'),
      animations: 'disabled',
    })
    await accountFilterDialog.getByRole('button', { name: 'Close' }).click()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-accounts-populated-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.evaluate(() => fetch('/__fixture/accounts-empty'))
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    await clickRoute(page, 'accounts', 'Accounts')
    await page.getByText('No accounts yet.').waitFor()
    await page
      .locator('.remote-accounts-page .remote-pagination-summary')
      .filter({ hasText: 'Showing 0–0 of 0' })
      .waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-accounts-empty-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-accounts-empty-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'account', 'My account')
    await page.getByRole('heading', { name: 'My account', exact: true }).waitFor()
    const passwordFieldState = await page
      .locator('.remote-account-password-form')
      .evaluate((form) => {
        const newPassword = form.querySelector('input[name="newPassword"]')
        const confirmField = form
          .querySelector('input[name="confirmPassword"]')
          ?.closest('[data-slot=field]')
        const submitButton = form.querySelector('button[type="submit"]')
        const rect = form.getBoundingClientRect()
        const confirmBounds = confirmField?.getBoundingClientRect()
        const submitBounds = submitButton?.getBoundingClientRect()
        return {
          width: Math.round(rect.width),
          sectionWidth: Math.round(
            form.closest('.remote-password-section').getBoundingClientRect().width,
          ),
          columnCount: new Set(
            [...form.children].map((child) => Math.round(child.getBoundingClientRect().left)),
          ).size,
          confirmBottom: Math.round(confirmBounds?.bottom ?? 0),
          submitTop: Math.round(submitBounds?.top ?? 0),
          rootTheme: document.documentElement.getAttribute('data-theme'),
          rootColorScheme: getComputedStyle(document.documentElement).colorScheme,
          invalid: newPassword?.getAttribute('aria-invalid') === 'true',
          validationMessages: form.querySelectorAll('[data-slot=field-error]').length,
          validationVisible: [...form.querySelectorAll('[data-slot=field-error]')].some(
            (message) => getComputedStyle(message).display !== 'none',
          ),
        }
      })
    assert.equal(passwordFieldState.invalid, false, JSON.stringify(passwordFieldState))
    assert.equal(passwordFieldState.validationMessages, 0, JSON.stringify(passwordFieldState))
    assert.equal(passwordFieldState.validationVisible, false, JSON.stringify(passwordFieldState))
    assert.equal(passwordFieldState.rootTheme, 'light', JSON.stringify(passwordFieldState))
    assert.equal(passwordFieldState.rootColorScheme, 'light', JSON.stringify(passwordFieldState))
    assert.ok(passwordFieldState.width >= 500, JSON.stringify(passwordFieldState))
    assert.equal(
      passwordFieldState.columnCount,
      1,
      `The desktop password form must stay in one column: ${JSON.stringify(passwordFieldState)}`,
    )
    assert.ok(passwordFieldState.sectionWidth <= 720, JSON.stringify(passwordFieldState))
    assert.ok(
      passwordFieldState.submitTop >= passwordFieldState.confirmBottom,
      `The submit action must follow the confirmation field: ${JSON.stringify(passwordFieldState)}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-account-password-light-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const newPasswordInput = page.locator('.remote-account-password-form input[name="newPassword"]')
    await newPasswordInput.fill('short')
    await newPasswordInput.blur()
    accountPasswordShortValidation = await page
      .locator('.remote-account-password-form')
      .evaluate((form) => {
        const message = form.querySelector('[data-slot=field-error]')
        return {
          visible: Boolean(message && getComputedStyle(message).display !== 'none'),
          text: message?.textContent?.trim() ?? null,
          invalid:
            form.querySelector('input[name="newPassword"]')?.getAttribute('aria-invalid') ===
            'true',
        }
      })
    assert.deepEqual(
      accountPasswordShortValidation,
      { visible: true, text: 'Use at least 12 characters.', invalid: true },
      JSON.stringify(accountPasswordShortValidation),
    )
    await page.screenshot({
      path: path.join(output, 'remote-account-password-short-validation-light-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await newPasswordInput.fill('ValidPassword123!')
    await newPasswordInput.blur()
    assert.equal(
      await page.locator('.remote-account-password-form [data-slot=field-error]').count(),
      0,
    )
    await newPasswordInput.fill('')
    await newPasswordInput.blur()
    await page.setViewportSize({ width: 1024, height: 900 })
    await page.waitForTimeout(220)
    accountPasswordTabletLayout = await page
      .locator('.remote-account-password-form')
      .evaluate((form) => ({
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        columnCount: new Set(
          [...form.children].map((child) => Math.round(child.getBoundingClientRect().left)),
        ).size,
        width: Math.round(form.getBoundingClientRect().width),
      }))
    assert.equal(
      accountPasswordTabletLayout.document,
      accountPasswordTabletLayout.viewport,
      JSON.stringify(accountPasswordTabletLayout),
    )
    assert.equal(
      accountPasswordTabletLayout.columnCount,
      1,
      JSON.stringify(accountPasswordTabletLayout),
    )
    await page.screenshot({
      path: path.join(output, 'remote-account-password-light-tablet.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(220)
    accountPasswordMobileLayout = await page
      .locator('.remote-account-password-form')
      .evaluate((form) => ({
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        columnCount: new Set(
          [...form.children].map((child) => Math.round(child.getBoundingClientRect().left)),
        ).size,
        width: Math.round(form.getBoundingClientRect().width),
      }))
    assert.equal(
      accountPasswordMobileLayout.document,
      accountPasswordMobileLayout.viewport,
      JSON.stringify(accountPasswordMobileLayout),
    )
    assert.equal(
      accountPasswordMobileLayout.columnCount,
      1,
      JSON.stringify(accountPasswordMobileLayout),
    )
    const passwordMobileLayout = {
      viewport: accountPasswordMobileLayout.viewport,
      document: accountPasswordMobileLayout.document,
    }
    const mobileHeaderGeometry = await page.locator('.remote-header').evaluate((header) => {
      const title = header.querySelector('.remote-header__title')
      const actions = header.querySelector('.remote-header__actions')
      if (!title || !actions) throw new Error('Remote page header layout is incomplete.')
      const titleBounds = title.getBoundingClientRect()
      const actionBounds = actions.getBoundingClientRect()
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        headerHeight: Math.round(header.getBoundingClientRect().height),
        titleTop: titleBounds.top,
        titleBottom: titleBounds.bottom,
        actionsTop: actionBounds.top,
        actionsBottom: actionBounds.bottom,
        titleRight: titleBounds.right,
        actionsLeft: actionBounds.left,
      }
    })
    assert.equal(
      mobileHeaderGeometry.document,
      mobileHeaderGeometry.viewport,
      JSON.stringify(mobileHeaderGeometry),
    )
    assert.equal(mobileHeaderGeometry.headerHeight, 52, JSON.stringify(mobileHeaderGeometry))
    assert.ok(
      Math.abs(
        (mobileHeaderGeometry.titleTop + mobileHeaderGeometry.titleBottom) / 2 -
          (mobileHeaderGeometry.actionsTop + mobileHeaderGeometry.actionsBottom) / 2,
      ) <= 2,
      JSON.stringify(mobileHeaderGeometry),
    )
    assert.ok(
      mobileHeaderGeometry.titleRight + 8 <= mobileHeaderGeometry.actionsLeft,
      JSON.stringify(mobileHeaderGeometry),
    )
    await page.screenshot({
      path: path.join(output, 'remote-account-password-light-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'accounts', 'Accounts')
    await page.getByRole('heading', { name: 'Accounts', exact: true }).waitFor()

    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    const narrowDialog = page.getByRole('dialog', { name: 'Create account' })
    await narrowDialog.waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    const narrowAccountControlMetrics = await narrowDialog
      .locator(
        ':is([data-slot=input],[data-slot=input-group]), [data-slot=select-trigger], .onesync-search-box, [data-slot=select-trigger], [data-slot=input][type=number]',
      )
      .evaluateAll((controls) =>
        controls.map((control) => ({
          height: Math.round(control.getBoundingClientRect().height),
          computedHeight: getComputedStyle(control).height,
        })),
      )
    assert.equal(narrowAccountControlMetrics.length, 4)
    assert.ok(
      narrowAccountControlMetrics.every(({ computedHeight }) => computedHeight === '40px') &&
        Math.max(...narrowAccountControlMetrics.map(({ height }) => height)) -
          Math.min(...narrowAccountControlMetrics.map(({ height }) => height)) <=
          1,
      `Narrow remote account controls should share the 40px token: ${JSON.stringify(narrowAccountControlMetrics)}`,
    )
    const narrowAccountDialogButtonHeights = await narrowDialog
      .locator('[data-slot=button]')
      .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).height))
    assert.ok(
      narrowAccountDialogButtonHeights.length > 0 &&
        narrowAccountDialogButtonHeights.every((height) => height === '40px'),
      JSON.stringify(narrowAccountDialogButtonHeights),
    )
    // A viewport resize can take a rendered frame to update vw-based widths.
    await page.waitForFunction(
      (dialog) => {
        const { left, right } = dialog.getBoundingClientRect()
        return left >= -1 && right <= innerWidth + 1
      },
      await narrowDialog.elementHandle(),
      { timeout: 1500 },
    )
    const narrowDialogBounds = await narrowDialog.evaluate((dialog) => {
      const rect = dialog.getBoundingClientRect()
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
        viewport: innerWidth,
      }
    })
    assert.ok(
      narrowDialogBounds.left >= 0 && narrowDialogBounds.right <= narrowDialogBounds.viewport,
      JSON.stringify(narrowDialogBounds),
    )
    await page.screenshot({
      path: path.join(output, 'remote-account-dialog-mobile.png'),
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Close', exact: true }).click()

    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'profiles', 'Profiles')
    await page.mouse.move(1, 1)
    assert.equal(
      await page.locator('.remote-nav-item[data-route="profiles"]').getAttribute('aria-current'),
      'page',
    )
    const lightNavIconState = await page
      .locator('.remote-nav-item[data-route="overview"]:not([aria-current="page"]):not(:hover)')
      .evaluate((item) => {
        const icon = item.querySelector('.onesync-nav-icon svg')
        return {
          theme: item.closest('.remote-shell')?.getAttribute('data-theme'),
          itemColor: getComputedStyle(item).color,
          iconColor: icon ? getComputedStyle(icon).color : null,
          iconStroke: icon?.getAttribute('stroke') ?? null,
        }
      })
    assert.equal(lightNavIconState.theme, 'light', JSON.stringify(lightNavIconState))
    assert.equal(
      lightNavIconState.iconColor,
      lightNavIconState.itemColor,
      `Light navigation icons must inherit the themed foreground: ${JSON.stringify(lightNavIconState)}`,
    )
    assert.equal(lightNavIconState.iconStroke, 'currentColor', JSON.stringify(lightNavIconState))
    await page.evaluate(() => localStorage.setItem('onesync.remote.theme', 'dark'))
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await page.locator('.remote-shell[data-theme="dark"]').waitFor()
    await clickRoute(page, 'profiles', 'Profiles')
    await page.mouse.move(1, 1)
    assert.equal(
      await page.locator('.remote-nav-item[data-route="profiles"]').getAttribute('aria-current'),
      'page',
    )
    const darkNavIconState = await page
      .locator('.remote-nav-item[data-route="overview"]:not([aria-current="page"]):not(:hover)')
      .evaluate((item) => {
        const icon = item.querySelector('.onesync-nav-icon svg')
        return {
          theme: item.closest('.remote-shell')?.getAttribute('data-theme'),
          itemColor: getComputedStyle(item).color,
          iconColor: icon ? getComputedStyle(icon).color : null,
          iconStroke: icon?.getAttribute('stroke') ?? null,
        }
      })
    assert.equal(darkNavIconState.theme, 'dark', JSON.stringify(darkNavIconState))
    assert.equal(
      darkNavIconState.iconColor,
      darkNavIconState.itemColor,
      `Dark navigation icons must inherit the themed foreground: ${JSON.stringify(darkNavIconState)}`,
    )
    assert.equal(darkNavIconState.iconStroke, 'currentColor', JSON.stringify(darkNavIconState))
    assert.notEqual(
      darkNavIconState.itemColor,
      lightNavIconState.itemColor,
      `Inactive navigation foregrounds should respond to theme changes: ${JSON.stringify({ lightNavIconState, darkNavIconState })}`,
    )
    await clickRoute(page, 'overview', 'Overview')
    await page.getByText('No recent activity', { exact: true }).waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-overview-empty-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({
      path: path.join(output, 'remote-overview-empty-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 420 })
    await adjustRemotePageScroll(page, -10000)
    const darkEmptyScroll = await adjustRemotePageScroll(page, 160)
    assert.ok(darkEmptyScroll.scrollTop > 0, JSON.stringify(darkEmptyScroll))
    await page.waitForFunction(
      () => document.querySelector('.remote-shell')?.getAttribute('data-scroll-hidden') === 'true',
    )
    await page.screenshot({
      path: path.join(output, 'remote-overview-empty-scroll-hidden-mobile-dark.png'),
      animations: 'disabled',
    })
    await adjustRemotePageScroll(page, -30)
    await page.waitForFunction(
      () => document.querySelector('.remote-shell')?.getAttribute('data-scroll-hidden') === 'false',
    )
    await page.screenshot({
      path: path.join(output, 'remote-overview-empty-scroll-revealed-mobile-dark.png'),
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'profiles', 'Profiles')
    await page.getByText('No profiles yet.').waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-profiles-empty-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({
      path: path.join(output, 'remote-profiles-empty-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'history', 'History')
    await page.getByText('No History events yet.').waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-history-empty-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    const emptyHistoryDarkMobile = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(
      emptyHistoryDarkMobile.document,
      emptyHistoryDarkMobile.viewport,
      JSON.stringify(emptyHistoryDarkMobile),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-empty-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'settings', 'Settings')
    await page.getByRole('combobox', { name: 'Browser language' }).waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-settings-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    const darkSettingsMobileLayout = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(
      darkSettingsMobileLayout.document,
      darkSettingsMobileLayout.viewport,
      JSON.stringify(darkSettingsMobileLayout),
    )
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-settings-dark-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'account', 'My account')
    const darkPasswordState = await page
      .locator('.remote-account-password-form')
      .evaluate((form) => ({
        invalid:
          form.querySelector('input[name="newPassword"]')?.getAttribute('aria-invalid') === 'true',
        validationMessages: form.querySelectorAll('[data-slot=field-error]').length,
        columnCount: new Set(
          [...form.children].map((child) => Math.round(child.getBoundingClientRect().left)),
        ).size,
        rootTheme: document.documentElement.getAttribute('data-theme'),
        rootColorScheme: getComputedStyle(document.documentElement).colorScheme,
      }))
    assert.deepEqual(
      darkPasswordState,
      {
        invalid: false,
        validationMessages: 0,
        columnCount: 1,
        rootTheme: 'dark',
        rootColorScheme: 'dark',
      },
      JSON.stringify(darkPasswordState),
    )
    await page.screenshot({
      path: path.join(output, 'remote-account-password-dark-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const darkNewPasswordInput = page.locator(
      '.remote-account-password-form input[name="newPassword"]',
    )
    await darkNewPasswordInput.fill('short')
    await darkNewPasswordInput.blur()
    accountPasswordDarkShortValidation = await page
      .locator('.remote-account-password-form')
      .evaluate((form) => {
        const message = form.querySelector('[data-slot=field-error]')
        return {
          visible: Boolean(message && getComputedStyle(message).display !== 'none'),
          text: message?.textContent?.trim() ?? null,
          invalid:
            form.querySelector('input[name="newPassword"]')?.getAttribute('aria-invalid') ===
            'true',
        }
      })
    assert.deepEqual(
      accountPasswordDarkShortValidation,
      { visible: true, text: 'Use at least 12 characters.', invalid: true },
      JSON.stringify(accountPasswordDarkShortValidation),
    )
    await page.screenshot({
      path: path.join(output, 'remote-account-password-short-validation-dark-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await darkNewPasswordInput.fill('')
    await darkNewPasswordInput.blur()
    await page.setViewportSize({ width: 1024, height: 900 })
    const darkPasswordTabletLayout = await page
      .locator('.remote-account-password-form')
      .evaluate((form) => ({
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        columnCount: new Set(
          [...form.children].map((child) => Math.round(child.getBoundingClientRect().left)),
        ).size,
      }))
    assert.equal(
      darkPasswordTabletLayout.document,
      darkPasswordTabletLayout.viewport,
      JSON.stringify(darkPasswordTabletLayout),
    )
    assert.equal(darkPasswordTabletLayout.columnCount, 1, JSON.stringify(darkPasswordTabletLayout))
    await page.screenshot({
      path: path.join(output, 'remote-account-password-dark-tablet.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({
      path: path.join(output, 'remote-account-password-dark-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.evaluate(() => fetch('/__fixture/populated'))
    await clickRoute(page, 'overview', 'Overview')
    await page.getByText('Scan 2', { exact: true }).waitFor()
    await page.mouse.move(1, 1)
    overviewOverlayDarkMetrics = await page
      .locator('.remote-overview-sync-banner__content')
      .evaluate((content) => {
        const style = getComputedStyle(content)
        const color = style.backgroundColor
        const rgbaAlpha = color.match(/^rgba\([^,]+,\s*[^,]+,\s*[^,]+,\s*([\d.]+)\)$/i)?.[1]
        const modernAlpha = color.match(/\/\s*([\d.]+)\s*\)$/)?.[1]
        return {
          backgroundColor: color,
          alpha: Number(rgbaAlpha ?? modernAlpha ?? 1),
          backdropFilter: style.backdropFilter,
        }
      })
    assert.ok(
      overviewOverlayDarkMetrics.alpha < 1,
      `Dark sync status should show its banner image through the surface: ${JSON.stringify(overviewOverlayDarkMetrics)}`,
    )
    assert.match(
      overviewOverlayDarkMetrics.backdropFilter,
      /blur\(/,
      JSON.stringify(overviewOverlayDarkMetrics),
    )
    await page.screenshot({
      path: path.join(output, 'remote-overview-data-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({
      path: path.join(output, 'remote-overview-data-dark-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'profiles', 'Profiles')
    await page.getByText('LAN audit profile', { exact: true }).waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-profile-list-populated-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({
      path: path.join(output, 'remote-profile-list-populated-dark-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await clickRoute(page, 'history', 'History')
    await page.locator('.remote-history-table tbody tr').first().waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-history-data-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    const populatedHistoryDarkMobile = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.equal(
      populatedHistoryDarkMobile.document,
      populatedHistoryDarkMobile.viewport,
      JSON.stringify(populatedHistoryDarkMobile),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-data-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await page.getByLabel('From date', { exact: true }).waitFor()
    historyDateThemeDark = await page
      .getByLabel('From date', { exact: true })
      .evaluate((input) => ({
        rootTheme: document.documentElement.getAttribute('data-theme'),
        rootColorScheme: getComputedStyle(document.documentElement).colorScheme,
        inputColorScheme: getComputedStyle(input).colorScheme,
      }))
    assert.deepEqual(
      historyDateThemeDark,
      { rootTheme: 'dark', rootColorScheme: 'dark', inputColorScheme: 'dark' },
      JSON.stringify(historyDateThemeDark),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-filter-popover-dark.png'),
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Sort', exact: true }).click()
    await page
      .locator('.onesync-table-action-panel__surface--sort.onesync-table-action-panel__popover')
      .waitFor({ state: 'visible' })
    await page.screenshot({
      path: path.join(output, 'remote-history-sort-popover-dark.png'),
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 320, height: 844 })
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    const darkFilterDialog = page.getByRole('dialog', { name: 'Filter' })
    await darkFilterDialog.waitFor()
    const darkDetailBounds = await darkFilterDialog.evaluate((surface) => {
      const bounds = surface.getBoundingClientRect()
      const actions = surface.querySelector('[data-slot=dialog-footer]')?.getBoundingClientRect()
      return {
        top: Math.round(bounds.top),
        bottom: Math.round(bounds.bottom),
        left: Math.round(bounds.left),
        right: Math.round(bounds.right),
        viewport: innerHeight,
        viewportWidth: innerWidth,
        actionsBottom: Math.round(actions?.bottom ?? 0),
      }
    })
    assert.ok(
      darkDetailBounds.top >= 0 && darkDetailBounds.bottom <= darkDetailBounds.viewport,
      'Dark compact History Filter dialog should fit the viewport: ' +
        JSON.stringify(darkDetailBounds),
    )
    assert.ok(
      darkDetailBounds.left >= 0 && darkDetailBounds.right <= darkDetailBounds.viewportWidth,
      'Dark compact History Filter dialog must not overflow horizontally: ' +
        JSON.stringify(darkDetailBounds),
    )
    assert.ok(
      darkDetailBounds.actionsBottom <= darkDetailBounds.bottom + 1,
      'Dark compact History Filter actions should remain inside the dialog: ' +
        JSON.stringify(darkDetailBounds),
    )
    await page.screenshot({
      path: path.join(output, 'remote-history-filter-dialog-mobile-320-dark.png'),
      animations: 'disabled',
    })
    await darkFilterDialog.getByRole('button', { name: 'Close' }).click()
    await page.getByRole('button', { name: 'Sort', exact: true }).click()
    const darkSortDialog = page.getByRole('dialog', { name: 'Sort' })
    await darkSortDialog.waitFor()
    await page.screenshot({
      path: path.join(output, 'remote-history-sort-dialog-mobile-320-dark.png'),
      animations: 'disabled',
    })
    await darkSortDialog.getByRole('button', { name: 'Close' }).click()
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'Accounts', exact: true }).click()
    await page.getByRole('heading', { name: 'Accounts', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    const darkAccountDialog = page.getByRole('dialog', { name: 'Create account' })
    await darkAccountDialog.waitFor()
    const darkAccountControlHeights = await darkAccountDialog
      .locator(
        ':is([data-slot=input],[data-slot=input-group]), [data-slot=select-trigger], .onesync-search-box, [data-slot=select-trigger], [data-slot=input][type=number]',
      )
      .evaluateAll((controls) => controls.map((control) => getComputedStyle(control).height))
    assert.ok(darkAccountControlHeights.length > 0)
    assert.ok(
      darkAccountControlHeights.every((height) => height === '32px'),
      `Dark remote account controls should share the 32px token: ${JSON.stringify(darkAccountControlHeights)}`,
    )
    await page.screenshot({
      path: path.join(output, 'remote-account-dialog-dark.png'),
      animations: 'disabled',
    })
    await darkAccountDialog.getByRole('button', { name: 'Close', exact: true }).click()

    await page.evaluate(() => fetch('/__fixture/accounts-populated'))
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    await clickRoute(page, 'accounts', 'Accounts')
    await page.getByRole('row').filter({ hasText: 'audit-admin' }).waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-accounts-populated-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    destructiveDialogChecks.push(await inspectAccountDeleteConfirmation(page, output, 'dark'))
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    const darkAccountsFilterPopover = page
      .locator('.onesync-table-action-panel__surface--filter.onesync-table-action-panel__popover')
      .last()
    await darkAccountsFilterPopover.waitFor({ state: 'visible' })
    accountsFilterDarkPopoverMetrics = await darkAccountsFilterPopover.evaluate((surface) => {
      const bounds = surface.getBoundingClientRect()
      const control = surface.querySelector('[data-slot=select-trigger]')?.getBoundingClientRect()
      return {
        width: Math.round(bounds.width),
        left: Math.round(bounds.left),
        right: Math.round(bounds.right),
        viewport: innerWidth,
        controlWidth: Math.round(control?.width ?? 0),
        background: getComputedStyle(surface).backgroundColor,
      }
    })
    assert.ok(
      accountsFilterDarkPopoverMetrics.width <= 400 &&
        accountsFilterDarkPopoverMetrics.left >= 0 &&
        accountsFilterDarkPopoverMetrics.right <= accountsFilterDarkPopoverMetrics.viewport,
      JSON.stringify(accountsFilterDarkPopoverMetrics),
    )
    await page.screenshot({
      path: path.join(output, 'remote-accounts-filter-popover-dark-layout.png'),
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-accounts-populated-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.evaluate(() => fetch('/__fixture/accounts-empty'))
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    await clickRoute(page, 'accounts', 'Accounts')
    await page.getByText('No accounts yet.').waitFor()
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-accounts-empty-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.mouse.move(1, 1)
    await page.screenshot({
      path: path.join(output, 'remote-accounts-empty-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1440, height: 1000 })

    await page.evaluate(() => fetch('/__fixture/authenticated'))
    await page.evaluate(() => fetch('/__fixture/populated'))
    await page.evaluate(() => fetch('/__fixture/accounts-populated'))
    touchContext = await browser.newContext({
      locale: 'en-US',
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    await touchContext.addInitScript(() => {
      if (!localStorage.getItem('onesync.remote.theme'))
        localStorage.setItem('onesync.remote.theme', 'light')
    })
    const touchPage = await touchContext.newPage()
    touchPage.on('pageerror', (error) => pageErrors.push(error.message))
    touchPage.on('console', captureConsole)
    await touchPage.goto(base, { waitUntil: 'networkidle' })
    await touchPage.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    touchInteractionMetrics = await touchPage.evaluate(() => ({
      pointer: matchMedia('(pointer: coarse)').matches,
      anyPointer: matchMedia('(any-pointer: coarse)').matches,
      hover: matchMedia('(hover: none)').matches,
      viewportHeight: getComputedStyle(document.documentElement)
        .getPropertyValue('--onesync-visual-viewport-height')
        .trim(),
    }))
    assert.ok(
      touchInteractionMetrics.anyPointer && touchInteractionMetrics.hover,
      JSON.stringify(touchInteractionMetrics),
    )
    assert.equal(
      touchInteractionMetrics.viewportHeight,
      '844px',
      JSON.stringify(touchInteractionMetrics),
    )

    await clickRoute(touchPage, 'profiles', 'Profiles')
    const touchProfileCard = touchPage
      .locator('[data-slot=card]')
      .filter({ has: touchPage.getByRole('button', { name: 'Read-only details' }) })
      .first()
    await touchProfileCard.waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-populated-touch-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const touchProfileDetailsButton = touchProfileCard.getByRole('button', {
      name: 'Read-only details',
    })
    const touchProfileTarget = await touchProfileDetailsButton.evaluate((button) => {
      const bounds = button.getBoundingClientRect()
      const hitStyle = getComputedStyle(button, '::before')
      const inlineInset = Math.abs(Number.parseFloat(hitStyle.left) || 0)
      const blockInset = Math.abs(Number.parseFloat(hitStyle.top) || 0)
      return {
        width: bounds.width,
        height: bounds.height,
        hitWidth: bounds.width + inlineInset * 2,
        hitHeight: bounds.height + blockInset * 2,
      }
    })
    assert.ok(
      touchProfileTarget.hitWidth >= 44 && touchProfileTarget.hitHeight >= 44,
      JSON.stringify(touchProfileTarget),
    )
    const touchProfileDetailsBox = await touchProfileDetailsButton.boundingBox()
    assert.ok(touchProfileDetailsBox)
    await touchPage.touchscreen.tap(
      touchProfileDetailsBox.x + touchProfileDetailsBox.width / 2,
      touchProfileDetailsBox.y + touchProfileDetailsBox.height / 2,
    )
    const touchProfileDetails = touchPage.getByRole('dialog', { name: 'LAN audit profile' })
    await touchProfileDetails.waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-profile-details-touch-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchProfileDetails.getByRole('button', { name: 'Close' }).click()

    await touchPage.evaluate(() => fetch('/__fixture/many-profiles'))
    await touchPage.setViewportSize({ width: 600, height: 844 })
    await touchPage.waitForTimeout(220)
    await clickRoute(touchPage, 'overview', 'Overview')
    await clickRoute(touchPage, 'profiles', 'Profiles')
    await touchPage.getByText('LAN audit profile 01', { exact: true }).waitFor()
    touchPaginationMetrics.profiles600 = await touchPage
      .locator('.remote-profiles-page')
      .evaluate((root) => {
        const footer = root.querySelector('.remote-pagination-wrap')
        const header = document.querySelector('.remote-header')
        const summary = footer.querySelector('.remote-pagination-summary').getBoundingClientRect()
        const controls = footer.querySelector('.remote-pagination-controls')
        const controlsBounds = controls.getBoundingClientRect()
        const footerBounds = footer.getBoundingClientRect()
        const buttons = [...controls.querySelectorAll('button')]
        const centerY = (rect) => (rect.top + rect.bottom) / 2
        const touchTargets = buttons.map((button) => {
          const bounds = button.getBoundingClientRect()
          const hitStyle = getComputedStyle(button, '::before')
          const inlineInset = Math.abs(Number.parseFloat(hitStyle.left) || 0)
          const blockInset = Math.abs(Number.parseFloat(hitStyle.top) || 0)
          return {
            width: bounds.width,
            height: bounds.height,
            hitWidth: bounds.width + inlineInset * 2,
            hitHeight: bounds.height + blockInset * 2,
          }
        })
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          headerHeight: Math.round(header.getBoundingClientRect().height),
          footerHeight: Math.round(footerBounds.height),
          summaryCenter: Math.round(centerY(summary)),
          controlsCenter: Math.round(centerY(controlsBounds)),
          overlaps:
            summary.left < controlsBounds.right &&
            summary.right > controlsBounds.left &&
            summary.top < controlsBounds.bottom &&
            summary.bottom > controlsBounds.top,
          buttonRows: new Set(
            buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
          ).size,
          touchTargets,
        }
      })
    assert.equal(
      touchPaginationMetrics.profiles600.document,
      600,
      JSON.stringify(touchPaginationMetrics.profiles600),
    )
    assert.equal(
      touchPaginationMetrics.profiles600.headerHeight,
      52,
      JSON.stringify(touchPaginationMetrics.profiles600),
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.profiles600.summaryCenter -
          touchPaginationMetrics.profiles600.controlsCenter,
      ) <= 2,
      `Touch Profiles Showing and controls should share one row at 600px: ${JSON.stringify(touchPaginationMetrics.profiles600)}`,
    )
    assert.equal(
      touchPaginationMetrics.profiles600.overlaps,
      false,
      JSON.stringify(touchPaginationMetrics.profiles600),
    )
    assert.equal(
      touchPaginationMetrics.profiles600.buttonRows,
      1,
      JSON.stringify(touchPaginationMetrics.profiles600),
    )
    assert.ok(
      touchPaginationMetrics.profiles600.touchTargets.every(
        (target) => target.hitWidth >= 44 && target.hitHeight >= 44,
      ),
      JSON.stringify(touchPaginationMetrics.profiles600.touchTargets),
    )
    assert.ok(
      touchPaginationMetrics.profiles600.footerHeight <= 52,
      JSON.stringify(touchPaginationMetrics.profiles600),
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-pagination-touch-600-light.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await touchPage.setViewportSize({ width: 390, height: 844 })
    await touchPage.waitForTimeout(220)
    touchPaginationMetrics.profiles390 = await touchPage
      .locator('.remote-profiles-page')
      .evaluate((root) => {
        const footer = root.querySelector('.remote-pagination-wrap')
        const header = document.querySelector('.remote-header')
        const summary = footer.querySelector('.remote-pagination-summary').getBoundingClientRect()
        const controls = footer.querySelector('.remote-pagination-controls')
        const controlsBounds = controls.getBoundingClientRect()
        const footerBounds = footer.getBoundingClientRect()
        const buttons = [...controls.querySelectorAll('button')]
        const centerY = (rect) => (rect.top + rect.bottom) / 2
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          headerHeight: Math.round(header.getBoundingClientRect().height),
          footerHeight: Math.round(footerBounds.height),
          summaryCenter: Math.round(centerY(summary)),
          controlsCenter: Math.round(centerY(controlsBounds)),
          overlaps:
            summary.left < controlsBounds.right &&
            summary.right > controlsBounds.left &&
            summary.top < controlsBounds.bottom &&
            summary.bottom > controlsBounds.top,
          buttonRows: new Set(
            buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
          ).size,
        }
      })
    assert.equal(
      touchPaginationMetrics.profiles390.document,
      390,
      JSON.stringify(touchPaginationMetrics.profiles390),
    )
    assert.equal(
      touchPaginationMetrics.profiles390.headerHeight,
      52,
      JSON.stringify(touchPaginationMetrics.profiles390),
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.profiles390.summaryCenter -
          touchPaginationMetrics.profiles390.controlsCenter,
      ) <= 2,
      `Compact Showing and Profiles controls should share one row when their measured content fits at 390px: ${JSON.stringify(touchPaginationMetrics.profiles390)}`,
    )
    assert.equal(
      touchPaginationMetrics.profiles390.overlaps,
      false,
      JSON.stringify(touchPaginationMetrics.profiles390),
    )
    assert.equal(
      touchPaginationMetrics.profiles390.buttonRows,
      1,
      JSON.stringify(touchPaginationMetrics.profiles390),
    )
    assert.ok(
      touchPaginationMetrics.profiles390.footerHeight <= 52,
      JSON.stringify(touchPaginationMetrics.profiles390),
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-pagination-touch-390-light.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await touchPage.evaluate(() => fetch('/__fixture/populated'))
    await clickRoute(touchPage, 'overview', 'Overview')
    await clickRoute(touchPage, 'accounts', 'Accounts')
    const touchAccountsPagination390 = await touchPage
      .locator('.remote-accounts-page')
      .evaluate((root) => {
        const footer = root.querySelector('.remote-pagination-row')
        const summary = footer.querySelector('.remote-pagination-summary').getBoundingClientRect()
        const controls = footer
          .querySelector('.remote-pagination-controls-group')
          .getBoundingClientRect()
        const pageSize = footer
          .querySelector('.remote-page-size [data-slot=select-trigger]')
          .getBoundingClientRect()
        const navigation = footer
          .querySelector('.remote-pagination-controls')
          .getBoundingClientRect()
        const footerBounds = footer.getBoundingClientRect()
        const centerY = (rect) => (rect.top + rect.bottom) / 2
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          footerHeight: Math.round(footerBounds.height),
          summaryCenter: Math.round(centerY(summary)),
          controlsCenter: Math.round(centerY(controls)),
          pageSizeCenter: Math.round(centerY(pageSize)),
          navigationCenter: Math.round(centerY(navigation)),
          pageSizeRight: Math.round(pageSize.right),
          navigationLeft: Math.round(navigation.left),
        }
      })
    assert.equal(
      touchAccountsPagination390.document,
      390,
      JSON.stringify(touchAccountsPagination390),
    )
    assert.ok(
      Math.abs(
        touchAccountsPagination390.summaryCenter - touchAccountsPagination390.controlsCenter,
      ) <= 2,
      `Touch Accounts Showing and controls should share one row when they fit: ${JSON.stringify(touchAccountsPagination390)}`,
    )
    assert.ok(
      Math.abs(
        touchAccountsPagination390.pageSizeCenter - touchAccountsPagination390.navigationCenter,
      ) <= 2,
      JSON.stringify(touchAccountsPagination390),
    )
    assert.ok(
      touchAccountsPagination390.navigationLeft >= touchAccountsPagination390.pageSizeRight + 4,
      JSON.stringify(touchAccountsPagination390),
    )
    assert.ok(
      touchAccountsPagination390.footerHeight <= 52,
      JSON.stringify(touchAccountsPagination390),
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-accounts-pagination-touch-390-light.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await clickRoute(touchPage, 'overview', 'Overview')
    await clickRoute(touchPage, 'profiles', 'Profiles')

    await touchPage.setViewportSize({ width: 1024, height: 768 })
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-populated-touch-tablet-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.evaluate(() => fetch('/__fixture/many-history'))
    await touchPage.setViewportSize({ width: 600, height: 844 })
    await touchPage.waitForTimeout(220)
    await clickRoute(touchPage, 'history', 'History')
    await touchPage.locator('.remote-history-page .page-navigation--multi-page').waitFor()
    touchPaginationMetrics.history600 = await touchPage
      .locator('.remote-history-page')
      .evaluate((root) => {
        const footer = root.querySelector('.remote-pagination-row')
        const summary = footer.querySelector('.remote-pagination-summary').getBoundingClientRect()
        const pageSize = footer
          .querySelector('.remote-page-size [data-slot=select-trigger]')
          .getBoundingClientRect()
        const navigation = footer.querySelector('.remote-pagination-controls')
        const navigationBounds = navigation.getBoundingClientRect()
        const footerBounds = footer.getBoundingClientRect()
        const buttons = [...navigation.querySelectorAll('button')]
        const centerY = (rect) => (rect.top + rect.bottom) / 2
        const touchTargets = buttons.map((button) => {
          const bounds = button.getBoundingClientRect()
          const hitStyle = getComputedStyle(button, '::before')
          const inlineInset = Math.abs(Number.parseFloat(hitStyle.left) || 0)
          const blockInset = Math.abs(Number.parseFloat(hitStyle.top) || 0)
          return {
            width: bounds.width,
            height: bounds.height,
            hitWidth: bounds.width + inlineInset * 2,
            hitHeight: bounds.height + blockInset * 2,
          }
        })
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          footerHeight: Math.round(footerBounds.height),
          summaryCenter: Math.round(centerY(summary)),
          pageSizeCenter: Math.round(centerY(pageSize)),
          navigationCenter: Math.round(centerY(navigationBounds)),
          buttonRows: new Set(
            buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
          ).size,
          touchTargets,
        }
      })
    assert.equal(
      touchPaginationMetrics.history600.document,
      600,
      JSON.stringify(touchPaginationMetrics.history600),
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.history600.summaryCenter -
          touchPaginationMetrics.history600.pageSizeCenter,
      ) <= 2,
      `Touch History Showing and controls should share a row at 600px: ${JSON.stringify(touchPaginationMetrics.history600)}`,
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.history600.pageSizeCenter -
          touchPaginationMetrics.history600.navigationCenter,
      ) <= 2,
      JSON.stringify(touchPaginationMetrics.history600),
    )
    assert.equal(
      touchPaginationMetrics.history600.buttonRows,
      1,
      JSON.stringify(touchPaginationMetrics.history600),
    )
    assert.ok(
      touchPaginationMetrics.history600.touchTargets.every(
        (target) => target.hitWidth >= 44 && target.hitHeight >= 44,
      ),
      JSON.stringify(touchPaginationMetrics.history600.touchTargets),
    )
    assert.ok(
      touchPaginationMetrics.history600.footerHeight <= 52,
      JSON.stringify(touchPaginationMetrics.history600),
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-pagination-touch-600-light.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await touchPage.setViewportSize({ width: 390, height: 844 })
    await touchPage.waitForTimeout(220)
    touchPaginationMetrics.history390 = await touchPage
      .locator('.remote-history-page')
      .evaluate((root) => {
        const footer = root.querySelector('.remote-pagination-row')
        const summary = footer.querySelector('.remote-pagination-summary').getBoundingClientRect()
        const pageSize = footer
          .querySelector('.remote-page-size [data-slot=select-trigger]')
          .getBoundingClientRect()
        const controlsGroup = footer
          .querySelector('.remote-pagination-controls-group')
          .getBoundingClientRect()
        const navigation = footer.querySelector('.remote-pagination-controls')
        const navigationBounds = navigation.getBoundingClientRect()
        const footerBounds = footer.getBoundingClientRect()
        const buttons = [...navigation.querySelectorAll('button')].filter(
          (button) => button.getClientRects().length > 0,
        )
        const centerY = (rect) => (rect.top + rect.bottom) / 2
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          footerHeight: Math.round(footerBounds.height),
          summaryCenter: Math.round(centerY(summary)),
          pageSizeCenter: Math.round(centerY(pageSize)),
          controlsCenter: Math.round(centerY(controlsGroup)),
          overlaps:
            summary.left < controlsGroup.right &&
            summary.right > controlsGroup.left &&
            summary.top < controlsGroup.bottom &&
            summary.bottom > controlsGroup.top,
          pageSizeTop: Math.round(pageSize.top),
          navigationTop: Math.round(navigationBounds.top),
          navigationRows: new Set(
            buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
          ).size,
          visibleExtremeShortcuts: [
            ...navigation.querySelectorAll('.page-navigation__extreme-button'),
          ].filter((button) => getComputedStyle(button).display !== 'none').length,
        }
      })
    assert.equal(
      touchPaginationMetrics.history390.document,
      390,
      JSON.stringify(touchPaginationMetrics.history390),
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.history390.summaryCenter -
          touchPaginationMetrics.history390.pageSizeCenter,
      ) <= 2,
      `Compact History range and page size should share a row at 390px: ${JSON.stringify(touchPaginationMetrics.history390)}`,
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.history390.pageSizeCenter -
          touchPaginationMetrics.history390.controlsCenter,
      ) <= 2,
      JSON.stringify(touchPaginationMetrics.history390),
    )
    assert.equal(
      touchPaginationMetrics.history390.overlaps,
      false,
      JSON.stringify(touchPaginationMetrics.history390),
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.history390.pageSizeTop -
          touchPaginationMetrics.history390.navigationTop,
      ) <= 2,
      JSON.stringify(touchPaginationMetrics.history390),
    )
    assert.equal(
      touchPaginationMetrics.history390.navigationRows,
      1,
      JSON.stringify(touchPaginationMetrics.history390),
    )
    assert.equal(
      touchPaginationMetrics.history390.visibleExtremeShortcuts,
      0,
      JSON.stringify(touchPaginationMetrics.history390),
    )
    assert.ok(
      touchPaginationMetrics.history390.footerHeight <= 52,
      JSON.stringify(touchPaginationMetrics.history390),
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-pagination-touch-390-light.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await touchPage.setViewportSize({ width: 1024, height: 768 })
    await clickRoute(touchPage, 'history', 'History')
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-populated-touch-tablet-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.setViewportSize({ width: 390, height: 844 })
    const touchHistoryRow = touchPage.locator('.remote-history-row--touch').first()
    await touchHistoryRow.waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-populated-touch-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const touchHistoryBox = await touchHistoryRow.boundingBox()
    assert.ok(touchHistoryBox)
    await touchPage.touchscreen.tap(touchHistoryBox.x + 8, touchHistoryBox.y + 8)
    const touchHistoryDetails = touchPage.getByRole('dialog', { name: 'History event details' })
    await touchHistoryDetails.waitFor()
    assert.equal(
      await touchPage.evaluate(() => window.getSelection()?.toString() ?? ''),
      '',
      'Opening History details should clear incidental text selection.',
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-details-touch-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const mobileHistoryTargetMetrics = await touchPage
      .locator('.remote-history-mobile-details__actions [data-slot=button]')
      .first()
      .evaluate((button) => {
        const bounds = button.getBoundingClientRect()
        const hitStyle = getComputedStyle(button, '::before')
        const inlineInset = Math.abs(Number.parseFloat(hitStyle.left) || 0)
        const blockInset = Math.abs(Number.parseFloat(hitStyle.top) || 0)
        return {
          width: bounds.width,
          height: bounds.height,
          hitWidth: bounds.width + inlineInset * 2,
          hitHeight: bounds.height + blockInset * 2,
        }
      })
    assert.ok(
      mobileHistoryTargetMetrics.hitWidth >= 44 && mobileHistoryTargetMetrics.hitHeight >= 44,
      JSON.stringify(mobileHistoryTargetMetrics),
    )
    await touchHistoryDetails.getByRole('button', { name: 'Close' }).last().click()
    const swipeRowBox = await touchHistoryRow.boundingBox()
    assert.ok(swipeRowBox)
    const swipeX = Math.round(swipeRowBox.x + swipeRowBox.width * 0.48)
    const swipeY = Math.round(swipeRowBox.y + swipeRowBox.height / 2)
    await touchHistoryRow.dispatchEvent('pointerdown', {
      pointerId: 7,
      pointerType: 'touch',
      clientX: swipeX,
      clientY: swipeY,
    })
    const swipeTrackingAfterStart = await touchHistoryRow.getAttribute('data-swipe-tracking')
    await touchHistoryRow.dispatchEvent('pointermove', {
      pointerId: 7,
      pointerType: 'touch',
      clientX: swipeX - 72,
      clientY: swipeY + 1,
    })
    const swipeTrackingAfterMove = await touchHistoryRow.getAttribute('data-swipe-tracking')
    await touchHistoryRow.dispatchEvent('pointerup', {
      pointerId: 7,
      pointerType: 'touch',
      clientX: swipeX - 72,
      clientY: swipeY + 1,
    })
    await touchPage.waitForTimeout(80)
    const swipeOpenState = await touchHistoryRow.getAttribute('data-swipe-open')
    assert.equal(
      swipeOpenState,
      'true',
      JSON.stringify({
        swipeTrackingAfterStart,
        swipeTrackingAfterMove,
        swipeOpenState,
        swipeX,
        swipeY,
        swipeRowBox,
      }),
    )
    await touchPage.locator('.remote-history-mobile-details__swipe-actions').waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-swipe-actions-touch-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage
      .locator('.remote-history-mobile-details__swipe-actions')
      .getByRole('button', { name: 'View event details' })
      .click()
    await touchPage.getByRole('dialog', { name: 'History event details' }).waitFor()
    await touchPage.getByRole('button', { name: 'Close' }).last().click()

    await touchPage.setViewportSize({ width: 1440, height: 900 })
    await touchPage.waitForFunction(
      () => document.querySelectorAll('.remote-history-resizer').length > 0,
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-populated-touch-wide-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const coarseResizeMenu = touchPage.getByRole('button', { name: 'Adjust the File column' })
    await coarseResizeMenu.waitFor()
    const coarseResizerWidth = await touchPage
      .getByRole('separator', { name: 'Resize the File column' })
      .evaluate((handle) => getComputedStyle(handle).width)
    assert.equal(coarseResizerWidth, '24px')
    const touchWidthBefore = await touchPage
      .locator('.remote-history-table th[data-history-column="file"]')
      .evaluate((cell) => cell.getBoundingClientRect().width)
    const coarseMenuBox = await coarseResizeMenu.boundingBox()
    assert.ok(coarseMenuBox)
    await touchPage.touchscreen.tap(
      coarseMenuBox.x + coarseMenuBox.width / 2,
      coarseMenuBox.y + coarseMenuBox.height / 2,
    )
    await touchPage.getByRole('menuitem', { name: 'Wider' }).waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-column-adjust-menu-touch-wide.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.getByRole('menuitem', { name: 'Wider' }).click()
    const touchWidthAfter = await touchPage
      .locator('.remote-history-table th[data-history-column="file"]')
      .evaluate((cell) => cell.getBoundingClientRect().width)
    assert.ok(
      touchWidthAfter > touchWidthBefore,
      JSON.stringify({ touchWidthBefore, touchWidthAfter }),
    )
    const touchResizeHandle = touchPage.getByRole('separator', { name: 'Resize the File column' })
    const touchResizeBox = await touchResizeHandle.boundingBox()
    assert.ok(touchResizeBox)
    assert.equal(
      await touchResizeHandle.evaluate((handle) => getComputedStyle(handle).touchAction),
      'pan-y',
    )
    const touchDragWidthBefore = await touchPage
      .locator('.remote-history-table th[data-history-column="file"]')
      .evaluate((cell) => cell.getBoundingClientRect().width)
    const touchDragStartX = touchResizeBox.x + touchResizeBox.width / 2
    const touchDragY = touchResizeBox.y + touchResizeBox.height / 2
    await touchResizeHandle.dispatchEvent('pointerdown', {
      pointerId: 19,
      pointerType: 'touch',
      clientX: touchDragStartX,
      clientY: touchDragY,
    })
    await touchResizeHandle.dispatchEvent('pointermove', {
      pointerId: 19,
      pointerType: 'touch',
      clientX: touchDragStartX + 48,
      clientY: touchDragY,
    })
    await touchResizeHandle.dispatchEvent('pointerup', {
      pointerId: 19,
      pointerType: 'touch',
      clientX: touchDragStartX + 48,
      clientY: touchDragY,
    })
    const touchDragWidthAfter = await touchPage
      .locator('.remote-history-table th[data-history-column="file"]')
      .evaluate((cell) => cell.getBoundingClientRect().width)
    assert.ok(
      touchDragWidthAfter > touchDragWidthBefore + 20,
      JSON.stringify({ touchDragWidthBefore, touchDragWidthAfter }),
    )

    await touchPage.evaluate(() => localStorage.setItem('onesync.remote.theme', 'dark'))
    await touchPage.reload({ waitUntil: 'networkidle' })
    await touchPage.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await touchPage.setViewportSize({ width: 600, height: 844 })
    await clickRoute(touchPage, 'history', 'History')
    touchPaginationMetrics.history600Dark = await touchPage
      .locator('.remote-history-page')
      .evaluate((root) => {
        const footer = root.querySelector('.remote-pagination-row')
        const summary = footer.querySelector('.remote-pagination-summary').getBoundingClientRect()
        const pageSize = footer
          .querySelector('.remote-page-size [data-slot=select-trigger]')
          .getBoundingClientRect()
        const navigation = footer
          .querySelector('.remote-pagination-controls')
          .getBoundingClientRect()
        const centerY = (rect) => (rect.top + rect.bottom) / 2
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          summaryCenter: Math.round(centerY(summary)),
          pageSizeCenter: Math.round(centerY(pageSize)),
          navigationCenter: Math.round(centerY(navigation)),
          theme: document.documentElement.getAttribute('data-theme'),
        }
      })
    assert.equal(
      touchPaginationMetrics.history600Dark.document,
      600,
      JSON.stringify(touchPaginationMetrics.history600Dark),
    )
    assert.equal(
      touchPaginationMetrics.history600Dark.theme,
      'dark',
      JSON.stringify(touchPaginationMetrics.history600Dark),
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.history600Dark.summaryCenter -
          touchPaginationMetrics.history600Dark.pageSizeCenter,
      ) <= 2,
      JSON.stringify(touchPaginationMetrics.history600Dark),
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.history600Dark.pageSizeCenter -
          touchPaginationMetrics.history600Dark.navigationCenter,
      ) <= 2,
      JSON.stringify(touchPaginationMetrics.history600Dark),
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-pagination-touch-600-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.setViewportSize({ width: 390, height: 844 })
    await clickRoute(touchPage, 'profiles', 'Profiles')
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-populated-touch-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    const darkProfileDetailsButton = touchPage
      .getByRole('button', { name: 'Read-only details' })
      .first()
    const darkProfileDetailsBox = await darkProfileDetailsButton.boundingBox()
    assert.ok(darkProfileDetailsBox)
    await touchPage.touchscreen.tap(
      darkProfileDetailsBox.x + darkProfileDetailsBox.width / 2,
      darkProfileDetailsBox.y + darkProfileDetailsBox.height / 2,
    )
    await touchPage.getByRole('dialog', { name: 'LAN audit profile' }).waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-profile-details-touch-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.getByRole('button', { name: 'Close' }).click()
    await touchPage.setViewportSize({ width: 1024, height: 768 })
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-populated-touch-tablet-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await clickRoute(touchPage, 'history', 'History')
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-populated-touch-tablet-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.setViewportSize({ width: 1440, height: 900 })
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-populated-touch-wide-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.setViewportSize({ width: 390, height: 844 })
    const darkTouchHistoryRow = touchPage.locator('.remote-history-row--touch').first()
    await darkTouchHistoryRow.scrollIntoViewIfNeeded()
    const darkTouchHistoryBox = await darkTouchHistoryRow.boundingBox()
    assert.ok(darkTouchHistoryBox)
    await touchPage.touchscreen.tap(darkTouchHistoryBox.x + 8, darkTouchHistoryBox.y + 8)
    await touchPage.getByRole('dialog', { name: 'History event details' }).waitFor()
    assert.equal(
      await touchPage.evaluate(() => window.getSelection()?.toString() ?? ''),
      '',
      'Opening dark-theme History details should clear incidental text selection.',
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-details-touch-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.getByRole('button', { name: 'Close' }).last().click()

    await touchPage.evaluate(() => fetch('/__fixture/empty'))
    await clickRoute(touchPage, 'overview', 'Overview')
    await touchPage.setViewportSize({ width: 600, height: 844 })
    await clickRoute(touchPage, 'history', 'History')
    await touchPage.getByText('No History events yet.').waitFor()
    touchPaginationMetrics.historyEmpty600Dark = await touchPage
      .locator('.remote-history-page')
      .evaluate((root) => {
        const footer = root.querySelector('.remote-pagination-row')
        const summary = footer.querySelector('.remote-pagination-summary').getBoundingClientRect()
        const pageSize = footer
          .querySelector('.remote-page-size [data-slot=select-trigger]')
          .getBoundingClientRect()
        const footerBounds = footer.getBoundingClientRect()
        const centerY = (rect) => (rect.top + rect.bottom) / 2
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          footerHeight: Math.round(footerBounds.height),
          summaryCenter: Math.round(centerY(summary)),
          pageSizeCenter: Math.round(centerY(pageSize)),
        }
      })
    assert.equal(
      touchPaginationMetrics.historyEmpty600Dark.document,
      600,
      JSON.stringify(touchPaginationMetrics.historyEmpty600Dark),
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.historyEmpty600Dark.summaryCenter -
          touchPaginationMetrics.historyEmpty600Dark.pageSizeCenter,
      ) <= 2,
      JSON.stringify(touchPaginationMetrics.historyEmpty600Dark),
    )
    assert.ok(
      touchPaginationMetrics.historyEmpty600Dark.footerHeight <= 52,
      JSON.stringify(touchPaginationMetrics.historyEmpty600Dark),
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-empty-pagination-touch-600-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.setViewportSize({ width: 390, height: 844 })
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-empty-touch-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await clickRoute(touchPage, 'profiles', 'Profiles')
    await touchPage.getByText('No profiles yet.').waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-empty-touch-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await touchPage.evaluate(() => localStorage.setItem('onesync.remote.theme', 'light'))
    await touchPage.reload({ waitUntil: 'networkidle' })
    await touchPage.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await clickRoute(touchPage, 'history', 'History')
    await touchPage.getByText('No History events yet.').waitFor()
    touchPaginationMetrics.historyEmpty390 = await touchPage
      .locator('.remote-history-page')
      .evaluate((root) => {
        const footer = root.querySelector('.remote-pagination-row')
        const summary = footer.querySelector('.remote-pagination-summary').getBoundingClientRect()
        const pageSize = footer
          .querySelector('.remote-page-size [data-slot=select-trigger]')
          .getBoundingClientRect()
        const footerBounds = footer.getBoundingClientRect()
        return {
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          footerHeight: Math.round(footerBounds.height),
          summaryCenter: Math.round((summary.top + summary.bottom) / 2),
          pageSizeCenter: Math.round((pageSize.top + pageSize.bottom) / 2),
        }
      })
    assert.equal(
      touchPaginationMetrics.historyEmpty390.document,
      390,
      JSON.stringify(touchPaginationMetrics.historyEmpty390),
    )
    assert.ok(
      Math.abs(
        touchPaginationMetrics.historyEmpty390.summaryCenter -
          touchPaginationMetrics.historyEmpty390.pageSizeCenter,
      ) <= 2,
      JSON.stringify(touchPaginationMetrics.historyEmpty390),
    )
    assert.ok(
      touchPaginationMetrics.historyEmpty390.footerHeight <= 52,
      JSON.stringify(touchPaginationMetrics.historyEmpty390),
    )
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-empty-touch-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await clickRoute(touchPage, 'profiles', 'Profiles')
    await touchPage.getByText('No profiles yet.').waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-empty-touch-mobile-light.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await touchPage.evaluate(() => localStorage.setItem('onesync.remote.theme', 'dark'))
    await touchPage.reload({ waitUntil: 'networkidle' })
    await touchPage.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await clickRoute(touchPage, 'history', 'History')
    await touchPage.getByText('No History events yet.').waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-empty-touch-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await clickRoute(touchPage, 'profiles', 'Profiles')
    await touchPage.getByText('No profiles yet.').waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-empty-touch-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchPage.setViewportSize({ width: 1024, height: 768 })
    await clickRoute(touchPage, 'history', 'History')
    await touchPage.screenshot({
      path: path.join(output, 'remote-history-empty-touch-tablet-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await clickRoute(touchPage, 'profiles', 'Profiles')
    await touchPage.getByText('No profiles yet.').waitFor()
    await touchPage.screenshot({
      path: path.join(output, 'remote-profiles-empty-touch-tablet-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })

    await touchPage.setViewportSize({ width: 390, height: 430 })
    await touchPage.evaluate(() => fetch('/__fixture/logged-out'))
    await touchPage.reload({ waitUntil: 'networkidle' })
    await touchPage.locator('.remote-auth-surface').waitFor()
    const narrowKeyboardField = touchPage.locator('.remote-auth-form input[name="password"]')
    await narrowKeyboardField.focus()
    await touchPage.waitForTimeout(180)
    const keyboardSafetyMetrics = await touchPage.evaluate(() => {
      const field = document.querySelector('.remote-auth-form input[name="password"]')
      const rect = field?.getBoundingClientRect()
      return {
        visualViewportHeight: getComputedStyle(document.documentElement)
          .getPropertyValue('--onesync-visual-viewport-height')
          .trim(),
        viewport: innerHeight,
        fieldTop: Math.round(rect?.top ?? -1),
        fieldBottom: Math.round(rect?.bottom ?? -1),
        documentWidth: document.documentElement.scrollWidth,
      }
    })
    assert.equal(
      keyboardSafetyMetrics.visualViewportHeight,
      '430px',
      JSON.stringify(keyboardSafetyMetrics),
    )
    assert.ok(
      keyboardSafetyMetrics.fieldTop >= 0 &&
        keyboardSafetyMetrics.fieldBottom <= keyboardSafetyMetrics.viewport,
      JSON.stringify(keyboardSafetyMetrics),
    )
    assert.equal(keyboardSafetyMetrics.documentWidth, 390, JSON.stringify(keyboardSafetyMetrics))
    await touchPage.screenshot({
      path: path.join(output, 'remote-auth-keyboard-safe-touch-mobile-dark.png'),
      fullPage: true,
      animations: 'disabled',
    })
    await touchContext.close()
    touchContext = undefined

    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`)
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`)

    const result = {
      result: 'passed',
      badgeThemeChecks,
      sharedMobileCaption,
      pageBorders: { settingsBorders, aboutBorders, historyBorders, accountBorders },
      metricStrip,
      destructiveDialogChecks,
      desktopLayout,
      mobileLayout,
      minimumMobileLayout,
      accountWideLayout,
      accountTabletLayout,
      accountMobileLayout,
      remoteHistoryResponsive,
      historyMultiPagePagination,
      responsivePageOverflow,
      autoRefreshedRecentCount,
      autoRefreshedHistoryVisible,
      overviewBannerImage,
      overviewOverlayMetrics,
      overviewOverlayDarkMetrics,
      remoteHistoryViewMetrics,
      remoteHistorySpaciousMobileMetrics,
      historyDownload: {
        fileName: historyDownload.suggestedFilename(),
        bytes: historyDownloadedBytes.length,
      },
      auth320Layout,
      authHelpGeometry,
      registration320Layout,
      registrationHelpGeometry,
      authPasswordToggleGeometry,
      registrationPasswordToggleGeometry,
      authDarkHelpGeometry,
      registrationDarkHelpGeometry,
      profileSortDropdownGeometry,
      accountsFilterPopoverMetrics,
      accountsFilterDarkPopoverMetrics,
      accountPasswordWideLayout: passwordFieldState,
      accountPasswordShortValidation,
      accountPasswordDarkShortValidation,
      touchInteractionMetrics: {
        ...touchInteractionMetrics,
        mobileHistoryTargets: mobileHistoryTargetMetrics,
        profileDetailsTarget: touchProfileTarget,
        keyboardSafetyMetrics,
        coarseResizerWidth,
        touchDragWidths: { before: touchDragWidthBefore, after: touchDragWidthAfter },
      },
      touchPaginationMetrics,
      accountPasswordTabletLayout,
      accountPasswordMobileLayout,
      historyDateThemeLight,
      historyDateThemeDark,
      overviewMobileHeader,
      accountScrollOwnership,
      remoteHeaderControls,
      desktopNavMarker,
      passwordFieldState,
      passwordMobileLayout,
      mobileHeaderGeometry,
      cspStyleMetrics,
      authDarkTheme,
      authNarrowLayout,
      authDarkNarrowLayout,
      remoteAccountDialogControlMetrics,
      narrowAccountControlMetrics,
      darkAccountControlHeights,
      narrowDialogBounds,
      helpArrow,
      historyPaginationGeometry,
      mobileNavGeometry,
      mobileNav320Geometry,
      resizedColumn: { before: widthBefore, after: widthAfter },
      screenshots: fs.readdirSync(output).filter((name) => name.endsWith('.png')),
      pageErrors,
      consoleErrors,
      expectedFixtureHttpFailures,
      evidence: output,
    }
    fs.writeFileSync(path.join(output, 'result.json'), `${JSON.stringify(result, null, 2)}\n`)
    console.log(JSON.stringify(result))
  } catch (error) {
    fs.writeFileSync(
      path.join(output, 'failure.json'),
      `${JSON.stringify({ message: error.message, stack: error.stack }, null, 2)}\n`,
    )
    console.error(error)
    process.exitCode = 1
  } finally {
    if (touchContext) await touchContext.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    await new Promise((resolve) => server.close(resolve))
  }
})()
