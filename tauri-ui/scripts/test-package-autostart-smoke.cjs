const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { chromium } = require('playwright')

const SSH_TARGET = process.env.ONESYNC_VMWARE_SSH_TARGET || 'onesync-vmware'

function readRunValue() {
  const script = [
    "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Run')",
    "$value = if ($key) { $key.GetValue('OneSync', $null) } else { $null }",
    "if ($null -eq $value) { Write-Output '__ONESYNC__null' } else { Write-Output ('__ONESYNC__' + (ConvertTo-Json -InputObject $value -Compress)) }",
  ].join('\n')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const result = spawnSync(
    'ssh.exe',
    [
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=5',
      SSH_TARGET,
      'powershell.exe',
      '-NoProfile',
      '-EncodedCommand',
      encoded,
    ],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024 },
  )

  if (result.error || result.status !== 0) {
    throw new Error(
      `Unable to inspect the Windows OneSync Run value: ${result.error?.message ?? result.stderr ?? result.stdout}`,
    )
  }
  const jsonLine = result.stdout.split(/\r?\n/).find((line) => line.startsWith('__ONESYNC__'))
  if (!jsonLine) throw new Error(`Windows did not return the OneSync Run value: ${result.stdout}`)
  return JSON.parse(jsonLine.slice('__ONESYNC__'.length))
}

async function setPreference(page, label, checked) {
  const control = page.getByRole('switch', { name: label, exact: true })
  if ((await control.isChecked()) !== checked) await control.click()
}

async function run() {
  const cdpUrl = process.argv[2]
  if (!cdpUrl) throw new Error('Usage: node scripts/test-package-autostart-smoke.cjs <cdp-url>')

  const browser = await chromium.connectOverCDP(cdpUrl)
  let page
  let before
  let beforeRunValue
  const result = { result: 'failed' }

  try {
    const pages = browser.contexts().flatMap((context) => context.pages())
    page = pages.find((candidate) => candidate.url().includes('tauri.localhost')) || pages[0]
    assert.ok(page, 'The installed Setup WebView was not found.')
    const appInfo = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_app_info'))
    assert.equal(appInfo.portable, false)
    result.version = appInfo.version

    before = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_settings'))
    beforeRunValue = readRunValue()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
    await setPreference(page, 'Launch at sign-in', true)
    await setPreference(page, 'Minimize to the system tray', true)
    await page.waitForFunction(
      async () => {
        const settings = await window.__TAURI_INTERNALS__.invoke('get_settings')
        return settings.launchAtLogin && settings.startInTray
      },
      null,
      { timeout: 10_000 },
    )

    result.enabledSettings = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('get_settings'),
    )
    result.enabledRunValue = readRunValue()
    assert.match(result.enabledRunValue, /OneSync\\OneSync\.exe/i)
    assert.match(result.enabledRunValue, /--hidden/i)

    await setPreference(page, 'Launch at sign-in', before.launchAtLogin)
    await setPreference(page, 'Minimize to the system tray', before.startInTray)
    await page.waitForFunction(
      async (expected) => {
        const settings = await window.__TAURI_INTERNALS__.invoke('get_settings')
        return (
          settings.launchAtLogin === expected.launchAtLogin &&
          settings.startInTray === expected.startInTray
        )
      },
      { launchAtLogin: before.launchAtLogin, startInTray: before.startInTray },
      { timeout: 10_000 },
    )

    result.restoredSettings = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('get_settings'),
    )
    result.restoredRunValue = readRunValue()
    assert.equal(result.restoredRunValue, beforeRunValue)
    result.result = 'passed'
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } finally {
    if (page && before) {
      await page
        .evaluate(
          async (settings) =>
            window.__TAURI_INTERNALS__.invoke('update_application_preferences', {
              launchAtLogin: settings.launchAtLogin,
              startInTray: settings.startInTray,
            }),
          before,
        )
        .catch(() => {})
    }
    await browser.close().catch(() => {})
  }
}

run().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`)
  process.exitCode = 1
})
