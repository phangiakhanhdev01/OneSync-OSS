const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

function readPackage(packageDir) {
  const manifestPath = path.join(packageDir, 'manifest.json')
  assert.ok(fs.lstatSync(manifestPath).isFile(), 'Expected a regular manifest.json file')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  assert.match(manifest.version, /^[0-9A-Za-z.+-]+$/)
  assert.match(manifest.buildId, /^[0-9A-Za-z.+-]+$/)
  assert.equal(manifest.architecture, 'x64')
  const exe = `OneSync-${manifest.version}-win-x64-portable.exe`
  const required = [exe, 'OneSyncPortable.flag', 'LICENSE', 'THIRD-PARTY-NOTICES.md'].sort()
  assert.deepEqual(manifest.artifacts.map(({ name }) => name).sort(), required)
  for (const { name, size, sha256 } of manifest.artifacts) {
    const file = path.join(packageDir, name)
    const info = fs.lstatSync(file)
    assert.ok(info.isFile(), `Expected regular package file: ${name}`)
    assert.equal(info.size, size, `Size mismatch: ${name}`)
    assert.equal(
      createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      sha256,
      `SHA-256 mismatch: ${name}`,
    )
  }
  return { manifest, exe }
}

function reservePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer().once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

async function waitForDriver(port, driver, getError) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (getError()) throw getError()
    if (driver.exitCode !== null) throw new Error(`tauri-driver exited: ${driver.exitCode}`)
    const ready = await fetch(`http://127.0.0.1:${port}/status`, {
      signal: AbortSignal.timeout(500),
    })
      .then((response) => response.ok)
      .catch(() => false)
    if (ready) return
    await delay(250)
  }
  throw new Error('Local tauri-driver did not become ready')
}

async function run() {
  assert.equal(process.platform, 'win32', 'This Portable smoke runs on Windows')
  const args = process.argv.slice(2)
  const [dir, tauriDriver, edgeDriver] = args
  const validateOnly = args.length === 2 && tauriDriver === '--validate-only'
  if (!validateOnly && (args.length !== 3 || !dir || !tauriDriver || !edgeDriver)) {
    throw new Error(
      'Usage: node scripts/probe-package-wdio.cjs <package-dir> <tauri-driver.exe> <msedgedriver.exe> | <package-dir> --validate-only',
    )
  }
  const packageDir = path.resolve(dir)
  const { manifest, exe } = readPackage(packageDir)
  const evidence = {
    buildId: manifest.buildId,
    version: manifest.version,
    sha256: manifest.artifacts.find(({ name }) => name === exe).sha256,
  }
  if (validateOnly) {
    console.log(JSON.stringify({ ...evidence, result: 'validated' }))
    return
  }

  // Portable and Setup share a single-instance identity. Never start while another copy runs.
  const running = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name = 'OneSync.exe' OR Name LIKE 'OneSync-%.exe'\" -ErrorAction Stop | Select-Object -ExpandProperty ProcessId",
    ],
    { windowsHide: true, encoding: 'utf8' },
  )
  assert.equal(running.status, 0, 'Could not check for an existing OneSync process')
  assert.equal(running.stdout.trim(), '', 'Close other OneSync instances before this probe')
  const driverPath = fs.realpathSync(tauriDriver)
  const edgePath = fs.realpathSync(edgeDriver)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onesync-portable-wdio-'))
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
  let driver
  let browser
  const routes = []
  let stage = 'fixture setup'
  let failure
  let cleanupFailure
  const app = path.join(root, exe)
  try {
    fs.copyFileSync(path.join(packageDir, exe), app, fs.constants.COPYFILE_EXCL)
    fs.copyFileSync(
      path.join(packageDir, 'OneSyncPortable.flag'),
      path.join(root, 'OneSyncPortable.flag'),
      fs.constants.COPYFILE_EXCL,
    )
    for (const relative of ['appdata', 'localappdata', 'webview'])
      fs.mkdirSync(path.join(root, relative))
    const servers = await Promise.all([reservePort(), reservePort()])
    const [port, nativePort] = servers.map((server) => server.address().port)
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
    const env = { ...process.env }
    for (const key of Object.keys(env)) {
      if (/^(?:ONESYNC_|WEBVIEW2_)/i.test(key)) delete env[key]
    }
    Object.assign(env, {
      APPDATA: path.join(root, 'appdata'),
      LOCALAPPDATA: path.join(root, 'localappdata'),
      WEBVIEW2_USER_DATA_FOLDER: path.join(root, 'webview'),
    })
    stage = 'driver startup'
    driver = spawn(
      driverPath,
      ['--port', String(port), '--native-port', String(nativePort), '--native-driver', edgePath],
      { cwd: root, env, windowsHide: true, stdio: ['ignore', 2, 'inherit'] },
    )
    let launchError
    driver.on('error', (error) => {
      launchError = error
    })
    await waitForDriver(port, driver, () => launchError)
    const { remote } = await import('webdriverio')
    stage = 'WebDriver session creation'
    browser = await remote({
      hostname: '127.0.0.1',
      port,
      path: '/',
      logLevel: process.env.ONESYNC_WDIO_PACKAGE_LOG === 'debug' ? 'debug' : 'error',
      connectionRetryCount: 0,
      connectionRetryTimeout: 35000,
      capabilities: {
        browserName: 'tauri',
        'wdio:enforceWebDriverClassic': true,
        'tauri:options': {
          application: app,
          webviewOptions: {
            userDataFolder: env.WEBVIEW2_USER_DATA_FOLDER,
            additionalBrowserArguments: ['--disable-gpu'],
          },
        },
      },
    })
    stage = 'Waiting for the Portable WebView runtime'
    // EdgeDriver can establish its session on the initial blank WebView before Tauri loads.
    await browser.waitUntil(
      () => browser.execute(() => typeof globalThis.__TAURI_INTERNALS__?.invoke === 'function'),
      { timeout: 15000, interval: 150, timeoutMsg: 'Tauri IPC did not initialize in the WebView' },
    )
    stage = 'Portable runtime and empty profiles'
    const appInfo = await browser.execute(() =>
      globalThis.__TAURI_INTERNALS__.invoke('get_app_info'),
    )
    assert.equal(appInfo.name, 'OneSync')
    assert.equal(appInfo.version, manifest.version)
    assert.equal(appInfo.portable, true)
    assert.ok(fs.lstatSync(path.join(root, 'OneSyncData')).isDirectory())
    assert.deepEqual(
      await browser.execute(() => globalThis.__TAURI_INTERNALS__.invoke('list_profiles')),
      [],
    )
    for (const route of ['Overview', 'Profiles', 'History', 'Settings', 'About']) {
      stage = 'Opening ' + route
      await browser.$(`button=${route}`).click()
      await browser.$(`h1=${route}`).waitForDisplayed({ timeout: 10000 })
      routes.push(route)
    }
    console.error('Portable session and five routes passed; cleaning up fixture')
  } catch (error) {
    failure = new Error('Portable probe failed during ' + stage, { cause: error })
  }

  try {
    try {
      await browser?.deleteSession()
    } finally {
      if (driver?.pid && driver.exitCode === null) {
        spawnSync('taskkill.exe', ['/PID', String(driver.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
      }
      // Only finish the process launched from this unique temp copy, never a user-installed process.
      const cleanup = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:ONESYNC_SMOKE_CLEANUP_EXE } | Stop-Process -Force -ErrorAction Stop',
        ],
        {
          env: { ...process.env, ONESYNC_SMOKE_CLEANUP_EXE: app },
          windowsHide: true,
          encoding: 'utf8',
        },
      )
      assert.equal(
        cleanup.status,
        0,
        `Could not verify isolated process cleanup: ${cleanup.stderr || cleanup.error}`,
      )
      await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 })
    }
  } catch (error) {
    cleanupFailure = new Error('Could not clean up the isolated Portable fixture', { cause: error })
  }
  if (failure && cleanupFailure)
    throw new AggregateError([failure, cleanupFailure], 'Probe and cleanup failed')
  if (failure || cleanupFailure) throw failure || cleanupFailure
  console.log(JSON.stringify({ ...evidence, result: 'passed', portable: true, routes }))
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
