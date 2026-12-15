/* global DataTransfer, ClipboardEvent, document, getComputedStyle */
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { chromium } = require('playwright')

const ui = path.resolve(__dirname, '..')
const output = path.resolve(
  ui,
  '../dist/test-results/remote-lan',
  new Date().toISOString().replace(/[:.]/g, '-'),
)
const fixtureName = 'remote_access::lan_browser_fixture::serve_for_playwright'

function startFixture(directory) {
  const appData = path.join(directory, 'app-data')
  const localAppData = path.join(directory, 'local-app-data')
  fs.mkdirSync(appData)
  fs.mkdirSync(localAppData)
  const child = spawn(
    'cargo',
    [
      'test',
      '--locked',
      '--lib',
      '--manifest-path',
      path.join(ui, 'src-tauri/Cargo.toml'),
      fixtureName,
      '--',
      '--exact',
      '--ignored',
      '--nocapture',
    ],
    {
      cwd: ui,
      env: {
        ...process.env,
        APPDATA: appData,
        LOCALAPPDATA: localAppData,
        ONESYNC_LAN_FIXTURE_DIR: directory,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )
  const log = fs.createWriteStream(path.join(output, 'rust-fixture.log'))
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => log.write(chunk))
  const closed = new Promise((resolve) => {
    child.once('error', (error) => {
      log.write(String(error))
      resolve({ error })
    })
    child.once('close', (code, signal) => {
      log.end()
      resolve({ code, signal })
    })
  })
  return { child, closed }
}

async function readReady(directory, closed) {
  const metadata = path.join(directory, 'ready.json')
  const deadline = Date.now() + 15 * 60_000
  while (Date.now() < deadline) {
    if (fs.existsSync(metadata)) return JSON.parse(fs.readFileSync(metadata, 'utf8'))
    const exit = await Promise.race([closed, delay(200, null)])
    if (exit) throw new Error('Rust LAN fixture exited before readiness; see rust-fixture.log.')
  }
  throw new Error('Rust LAN fixture readiness timed out; see rust-fixture.log.')
}

function request(origin, endpoint, rootCertificate) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      new URL(endpoint, origin),
      { ca: rootCertificate, agent: false },
      (res) => {
        const authorized = res.socket.authorized
        const protocol = res.socket.getProtocol()
        const publicKey = res.socket
          .getPeerX509Certificate()
          .publicKey.export({ type: 'spki', format: 'der' })
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () =>
          resolve({
            authorized,
            protocol,
            pin: createHash('sha256').update(publicKey).digest('base64'),
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          }),
        )
      },
    )
    req.setTimeout(5000, () => req.destroy(new Error('TLS fixture request timed out.')))
    req.on('error', reject)
  })
}

async function readBrowserApi(page, endpoint) {
  return page.evaluate(async (url) => {
    const response = await fetch(url, { credentials: 'same-origin' })
    return { status: response.status, body: await response.json() }
  }, endpoint)
}

async function screenshot(page, file) {
  await page.screenshot({ path: path.join(output, file), animations: 'disabled' })
}

async function run() {
  assert.equal(
    process.platform,
    'win32',
    'The Rust LAN browser fixture currently uses the Windows Tauri runtime.',
  )
  fs.mkdirSync(output, { recursive: true })
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'onesync-lan-'))
  const { child, closed } = startFixture(directory)
  let browser
  let result
  try {
    const fixture = await readReady(directory, closed)
    const origin = fixture.origin
    assert.match(origin, /^https:\/\/127\.0\.0\.1:\d+$/)
    const index = await request(origin, '/', fixture.rootCertificate)
    assert.equal(index.status, 200)
    assert.equal(index.authorized, true)
    assert.match(index.protocol, /^TLSv1\.[23]$/)
    const csp = index.headers['content-security-policy']
    const nonce = csp.match(/style-src 'self' 'nonce-([^']+)'/)?.[1]
    assert.ok(nonce && index.body.includes(`content="${nonce}"`))
    assert.ok(!csp.includes('unsafe-inline'))
    const caDownload = await request(origin, '/onesync-root-ca.crt', fixture.rootCertificate)
    assert.equal(caDownload.status, 200)
    assert.equal(caDownload.body.trim(), fixture.rootCertificate.trim())

    // The certificate chain and IP SAN already passed Node's normal TLS checks.
    // Chromium accepts only this fixture's ephemeral key, not all invalid certs.
    const launch = { headless: true, args: [`--ignore-certificate-errors-spki-list=${index.pin}`] }
    try {
      browser = await chromium.launch({ ...launch, channel: 'msedge' })
    } catch {
      browser = await chromium.launch(launch)
    }
    const pageErrors = []
    const cspErrors = []
    async function newPage(viewport) {
      const context = await browser.newContext({ locale: 'en-US', viewport })
      // Even a changed page cannot use this test to reach any outside service.
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
      )
      const page = await context.newPage()
      page.setDefaultTimeout(12_000)
      page.on('pageerror', (error) => pageErrors.push(error.message))
      // Observe browser security diagnostics over CDP. Injecting an in-page
      // binding and init script would itself produce a blocked eval on load.
      const devTools = await context.newCDPSession(page)
      devTools.on('Log.entryAdded', ({ entry }) => {
        if (entry.source === 'security' && entry.level === 'error') cspErrors.push(entry.text)
      })
      await devTools.send('Log.enable')
      await page.goto(origin)
      await page.getByRole('heading', { name: 'Account sign in', exact: true }).waitFor()
      return { context, page }
    }

    const guest = await newPage({ width: 320, height: 740 })
    assert.equal((await readBrowserApi(guest.page, '/api/v1/session')).status, 401)
    assert.equal((await readBrowserApi(guest.page, '/api/v1/profiles')).status, 401)
    await screenshot(guest.page, 'sign-in-mobile.png')
    await guest.page.getByRole('tab', { name: 'Guest', exact: true }).press('Enter')
    assert.equal(
      await guest.page
        .getByRole('tab', { name: 'Guest', exact: true })
        .getAttribute('aria-selected'),
      'true',
    )
    const code = guest.page.getByRole('textbox', { name: 'Pairing code', exact: true })
    await code.evaluate((input, text) => {
      const data = new DataTransfer()
      data.setData('text/plain', text)
      input.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    }, fixture.pairingCode)
    const pair = guest.page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/pair',
    )
    await guest.page.getByRole('button', { name: 'Connect as Guest', exact: true }).click()
    assert.equal((await pair).status(), 200)
    await guest.page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    assert.equal((await readBrowserApi(guest.page, '/api/v1/session')).body.identity.role, 'guest')
    const overview = await readBrowserApi(guest.page, '/api/v1/overview')
    assert.equal(overview.status, 200)
    assert.equal(overview.body.totalFileCopies, 42)
    assert.equal(overview.body.filesCopiedToday, 1)
    const cookies = await guest.context.cookies(origin)
    const session = cookies.find(({ name }) => name === '__Host-onesync_session')
    assert.ok(
      session?.httpOnly && session.secure && session.sameSite === 'Lax' && session.path === '/',
    )
    assert.equal((await readBrowserApi(guest.page, '/api/v1/accounts')).status, 403)
    assert.equal(await guest.page.locator('[data-route="accounts"]').count(), 0)
    await guest.page.reload()
    await guest.page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await guest.page.locator('[data-route="profiles"]').click()
    await guest.page.getByText('LAN Smoke Profile', { exact: true }).waitFor()
    await screenshot(guest.page, 'guest-profiles-mobile.png')
    await guest.page.locator('[data-route="history"]').click()
    await guest.page.getByText('lan-smoke.txt', { exact: true }).waitFor()
    await guest.page.getByRole('button', { name: 'Account actions', exact: true }).click()
    await guest.page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
    await guest.page.getByRole('heading', { name: 'Account sign in', exact: true }).waitFor()
    assert.equal((await readBrowserApi(guest.page, '/api/v1/session')).status, 401)

    const admin = await newPage({ width: 1440, height: 900 })
    await admin.page.getByRole('textbox', { name: 'Username' }).fill(fixture.administrator)
    await admin.page.getByLabel(/^Password/).fill(fixture.administratorPassword)
    await admin.page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await admin.page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    const adminOverview = await readBrowserApi(admin.page, '/api/v1/overview')
    assert.equal(adminOverview.status, 200)
    assert.equal(adminOverview.body.totalFileCopies, overview.body.totalFileCopies)
    assert.equal(adminOverview.body.filesCopiedToday, overview.body.filesCopiedToday)
    assert.equal(
      (await readBrowserApi(admin.page, '/api/v1/session')).body.identity.role,
      'administrator',
    )
    const accounts = await readBrowserApi(admin.page, '/api/v1/accounts')
    assert.equal(accounts.status, 200)
    assert.ok(accounts.body.items.some(({ username }) => username === fixture.administrator))
    await admin.page.locator('[data-route="accounts"]').click()
    await admin.page.getByRole('heading', { name: 'Accounts', exact: true }).waitFor()
    await admin.page.getByText(fixture.administrator, { exact: true }).first().waitFor()
    await screenshot(admin.page, 'admin-accounts-desktop.png')
    await admin.page.locator('[data-route="history"]').click()
    await admin.page.getByText('lan-smoke.txt', { exact: true }).first().waitFor()
    const downloaded = admin.page.waitForEvent('download')
    await admin.page.getByRole('button', { name: 'Download: lan-smoke.txt', exact: true }).click()
    const file = await downloaded
    assert.equal(file.suggestedFilename(), 'lan-smoke.txt')
    assert.equal(fs.readFileSync(await file.path(), 'utf8'), 'OneSync LAN smoke fixture.\n')

    const toast = admin.page.locator('[data-sonner-toast]').filter({ hasText: 'Download started.' })
    await toast.waitFor()
    assert.equal(await toast.evaluate((node) => getComputedStyle(node).pointerEvents), 'none')
    assert.equal(
      await toast.evaluate((node) => node.closest('[aria-live]')?.getAttribute('aria-live')),
      'polite',
    )
    await screenshot(admin.page, 'history-download-desktop.png')
    await admin.page.getByRole('button', { name: 'Filter', exact: true }).press('Enter')
    const filter = admin.page.getByRole('dialog', { name: 'Filter', exact: true })
    const input = filter.getByRole('textbox', { name: 'From date', exact: true })
    await input.fill('2025-04-12')
    const calendar = filter.getByRole('button', { name: 'Open calendar: From date', exact: true })
    await calendar.press('Enter')
    const picker = admin.page.getByRole('dialog', { name: 'Open calendar: From date', exact: true })
    await picker.getByRole('combobox', { name: 'Choose the Year' }).selectOption('2024')
    await picker.getByRole('combobox', { name: 'Choose the Month' }).selectOption('1')
    await picker.getByRole('button', { name: /February 29.*2024/ }).press('Enter')
    await picker.waitFor({ state: 'hidden' })
    assert.equal(await input.inputValue(), '02/29/2024')
    assert.equal(await calendar.evaluate((node) => node === document.activeElement), true)
    await admin.page.keyboard.press('Escape')
    await filter.waitFor({ state: 'hidden' })

    assert.deepEqual(pageErrors, [])
    assert.deepEqual(cspErrors, [])
    result = {
      passed: true,
      fixture: 'one-time loopback Rust TLS listener',
      tls: index.protocol,
      flows: [
        'signed-out',
        'guest pairing',
        'session persistence',
        'role authorization',
        'profiles',
        'history download, Sonner polite announcement and ISO calendar selection',
        'guest sign-out',
        'administrator sign-in',
        'accounts',
      ],
      accessibility: ['named controls', 'keyboard tab selection'],
      pageErrors,
      cspErrors,
    }
  } finally {
    fs.closeSync(fs.openSync(path.join(directory, 'stop'), 'w'))
    try {
      await browser?.close()
    } finally {
      const exit = await Promise.race([closed, delay(8000, null, { ref: false })])
      if (!exit) child.kill()
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
      if (result) assert.equal(exit?.code, 0, 'Rust fixture did not shut down cleanly.')
    }
  }
  fs.writeFileSync(path.join(output, 'result.json'), `${JSON.stringify(result, null, 2)}\n`)
  console.log(`Playwright LAN smoke passed: ${output}`)
}

run().catch((error) => {
  fs.mkdirSync(output, { recursive: true })
  fs.writeFileSync(
    path.join(output, 'failure.json'),
    `${JSON.stringify({ message: error.message }, null, 2)}\n`,
  )
  console.error(error.message)
  console.error(`LAN smoke evidence: ${output}`)
  process.exitCode = 1
})
