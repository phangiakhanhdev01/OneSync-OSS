const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const net = require('node:net')
const path = require('node:path')
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const { isOneSyncPageUrl } = require('./native-ui-page-url.cjs')

const exec = promisify(execFile)
const { version: baseline } = require('../../config/setup-upgrade-baseline.json')
const profile = 'Hosted update fixture'
const filename = 'hosted-upgrade-probe.txt'
const contents = 'OneSync Setup upgrade test\n'

function hostedRunner(env, platform) {
  return (
    env.GITHUB_ACTIONS === 'true' &&
    env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    platform === 'win32'
  )
}

function setupTarget(mode, version = '') {
  if (mode === 'baseline' && !version) return baseline
  assert.ok(mode === 'draft' || mode === 'public', 'Invalid Setup test mode')
  assert.match(version, /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/)
  const supported = baseline.split('.').map(Number)
  const firstDifference = version
    .split('.')
    .map((part, index) => Number(part) - supported[index])
    .find((difference) => difference !== 0)
  assert.ok(firstDifference > 0, 'Use a newer stable version')
  return version
}

function uninstallChoice(mode, choice = 'none') {
  assert.ok(['none', 'keep', 'delete'].includes(choice), 'Invalid uninstall choice')
  assert.ok(
    choice === 'none' || mode === 'baseline' || mode === 'draft',
    'Do not uninstall in public update runs',
  )
  return choice
}

// Exercise both Portable paths before relaunching Setup: its startup routine
// would otherwise repair the registration and hide the regression.
async function verifyAutostartIsolation({
  binary,
  portable,
  target,
  launch,
  invoke,
  readRunValues,
}) {
  const setup = await invoke('get_app_info')
  assert.equal(setup.portable, false)
  assert.equal(setup.version, target)
  const { launchAtLogin, startInTray } = await invoke('get_settings')
  const original = await readRunValues()
  let switched = false
  try {
    const saved = await invoke('update_application_preferences', {
      launchAtLogin: true,
      startInTray,
    })
    assert.equal(saved.launchAtLogin, true)
    const registered = await readRunValues()
    const command = '"' + binary.toLowerCase() + '" --hidden'
    assert.ok(
      Object.values(registered).some((value) => value?.toLowerCase() === command),
      'Expected the Setup Run value to start the installed OneSync in hidden mode',
    )

    switched = true
    await launch(portable)
    const info = await invoke('get_app_info')
    assert.equal(info.portable, true, 'The package must use its Portable marker')
    assert.equal(info.version, target)
    assert.deepEqual(await readRunValues(), registered, 'Portable startup changed Setup Run')
    assert.deepEqual(await invoke('list_profiles'), [], 'Portable loaded Setup profiles')
    const sidecar = await invoke('get_settings')
    assert.equal(sidecar.launchAtLogin, false)
    const updated = await invoke('update_application_preferences', {
      launchAtLogin: true,
      startInTray: !sidecar.startInTray,
    })
    assert.equal(updated.startInTray, !sidecar.startInTray)
    assert.equal(updated.launchAtLogin, false)
    assert.deepEqual(await readRunValues(), registered, 'Portable preferences changed Setup Run')

    await launch(binary)
    switched = false
    const reloaded = await invoke('get_settings')
    assert.equal(reloaded.launchAtLogin, true, 'Portable changed Setup preferences')
    assert.equal(reloaded.startInTray, startInTray, 'Portable changed Setup preferences')
  } finally {
    if (switched) await launch(binary)
    await invoke('update_application_preferences', { launchAtLogin, startInTray })
    assert.deepEqual(await readRunValues(), original, 'Setup Run was not restored')
  }
}

async function exists(file) {
  try {
    await fs.lstat(file)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function until(read, description, timeout = 60_000) {
  const end = Date.now() + timeout
  do {
    const value = await read()
    if (value) return value
    await delay(400)
  } while (Date.now() < end)
  throw new Error('Timed out: ' + description)
}

async function port() {
  const server = net.createServer()
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  )
  const value = server.address().port
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  return value
}

async function main() {
  assert.ok(
    hostedRunner(process.env, process.platform),
    'Use a disposable GitHub-hosted Windows runner',
  )
  const mode = process.env.ONESYNC_UPGRADE_MODE
  const target = setupTarget(mode, process.env.ONESYNC_UPGRADE_VERSION)
  const uninstall = uninstallChoice(mode, process.env.ONESYNC_UNINSTALL_CHOICE)
  const { chromium } = require('playwright')
  const root = await fs.mkdtemp(path.join(process.env.RUNNER_TEMP, 'onesync-setup-'))
  const install = path.join(root, 'app')
  const binary = path.join(install, 'OneSync.exe')
  const evidence = path.resolve(__dirname, '../../dist/test-results/hosted-setup-upgrade')
  const assets = path.join(process.env.RUNNER_TEMP, 'onesync-upgrade-assets')
  const source = path.join(root, 'source')
  const destination = path.join(root, 'destination')
  await Promise.all(
    [evidence, source, destination].map((dir) => fs.mkdir(dir, { recursive: true })),
  )
  await fs.writeFile(path.join(source, filename), contents)
  const report = {
    mode,
    baseline,
    target,
    account: 'GitHub-hosted runner',
    standardUserUacTested: false,
    uninstall,
    steps: [],
  }
  const mark = (step) => {
    console.log(step)
    report.steps.push(step)
  }
  async function installSetup(name) {
    // NSIS /D must be last and must not be wrapped in quotes. Invoke via PowerShell on this VM.
    await exec(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$p=Start-Process -FilePath $env:ONESYNC_INSTALLER -ArgumentList ('/S /D=' + $env:ONESYNC_INSTALL_DIR) -WindowStyle Hidden -PassThru -Wait; if ($p.ExitCode -ne 0) { exit $p.ExitCode }",
      ],
      {
        timeout: 120_000,
        env: {
          ...process.env,
          ONESYNC_INSTALLER: path.join(assets, name),
          ONESYNC_INSTALL_DIR: install,
        },
      },
    )
    await fs.access(binary)
  }
  let browser
  let child
  let page
  let activeBinary = binary
  async function readRunValues() {
    const { stdout } = await exec(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        [
          "$ErrorActionPreference = 'Stop'",
          "$key = '\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'",
          '@{',
          "  HKCU = [Microsoft.Win32.Registry]::GetValue(('HKEY_CURRENT_USER' + $key), 'OneSync', $null)",
          "  HKLM = [Microsoft.Win32.Registry]::GetValue(('HKEY_LOCAL_MACHINE' + $key), 'OneSync', $null)",
          '} | ConvertTo-Json -Compress',
        ].join('\n'),
      ],
      { timeout: 15_000 },
    )
    return JSON.parse(stdout)
  }
  async function runningPid() {
    const { stdout } = await exec(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_Process -Filter "Name=\'OneSync.exe\'" | Where-Object { $_.ExecutablePath -eq $env:ONESYNC_EXPECTED_EXE } | Select-Object -First 1 -ExpandProperty ProcessId',
      ],
      { env: { ...process.env, ONESYNC_EXPECTED_EXE: activeBinary }, timeout: 15_000 },
    )
    return Number(stdout.trim()) || 0
  }
  async function stop() {
    if (browser) await browser.close().catch(() => {})
    browser = null
    page = null
    const running = await runningPid()
    if (running) {
      await exec('taskkill.exe', ['/PID', String(running), '/T', '/F']).catch(async (error) => {
        if ((await runningPid()) === running) throw error
      })
    }
    await until(async () => !(await runningPid()), 'OneSync process to exit')
  }
  async function launch(executable = binary) {
    await stop()
    activeBinary = executable
    const debug = await port()
    child = spawn(executable, [], {
      cwd: path.dirname(executable),
      windowsHide: true,
      env: {
        ...process.env,
        WEBVIEW2_USER_DATA_FOLDER: path.join(
          root,
          executable === binary ? 'webview' : 'portable-webview',
        ),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + debug,
      },
      stdio: 'ignore',
    })
    child.once('error', (error) => console.error('Cannot launch installed OneSync:', error))
    const endpoint = 'http://127.0.0.1:' + debug
    await until(
      async () => (await fetch(endpoint + '/json/version').catch(() => null))?.ok,
      'WebView2 debugger',
    )
    browser = await chromium.connectOverCDP(endpoint)
    page = await until(
      () =>
        browser
          .contexts()
          .flatMap((context) => context.pages())
          .find((candidate) => isOneSyncPageUrl(candidate.url(), false)),
      'OneSync window',
    )
    page.setDefaultTimeout(30_000)
    await page.waitForFunction(() => typeof globalThis.__TAURI_INTERNALS__?.invoke === 'function')
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const navigate = async (name) => {
    await page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
    await page.getByRole('heading', { name, exact: true }).waitFor()
  }
  const showVersion = async (version) => {
    await navigate('About')
    await page
      .getByText('Version ' + version, { exact: true })
      .first()
      .waitFor()
    await button('Check for updates').waitFor()
  }
  const verifyData = async () => {
    await navigate('Settings')
    assert.match(
      await page.getByRole('combobox', { name: 'Theme', exact: true }).innerText(),
      /Dark/,
    )
    await navigate('Profiles')
    await page.getByText(profile, { exact: true }).first().waitFor()
    await navigate('History')
    await page.getByText(filename, { exact: true }).first().waitFor()
    assert.equal(await fs.readFile(path.join(destination, filename), 'utf8'), contents)
  }

  try {
    await installSetup('baseline.exe')
    await launch()
    await showVersion(baseline)
    mark('Installed exact public ' + baseline + ' and verified the app version')
    await navigate('Settings')
    await page.getByRole('combobox', { name: 'Theme', exact: true }).click()
    await page.getByRole('option', { name: 'Dark', exact: true }).click()
    await navigate('Profiles')
    await button('Add profile').click()
    const editor = page.getByRole('dialog', { name: 'Create profile', exact: true })
    for (const [field, value] of Object.entries({ name: profile, source, destination })) {
      await editor.locator('[data-profile-validation-field="' + field + '"] input').fill(value)
    }
    await editor.getByRole('button', { name: 'Save profile', exact: true }).click()
    await editor.waitFor({ state: 'hidden' })
    await button('Run sync for ' + profile).click()
    await until(
      async () =>
        (await fs.readFile(path.join(destination, filename), 'utf8').catch(() => null)) ===
        contents,
      'sample sync',
    )
    await verifyData()
    mark('Created a real profile, theme preference and History row')
    await navigate('Profiles')
    await button('Pause all').click()
    await until(
      () =>
        page.evaluate(async () => {
          const active = await globalThis.__TAURI_INTERNALS__.invoke('get_sync_status')
          return Array.isArray(active) && active.length === 0
        }),
      'the fixture sync watcher to stop',
    )
    mark('Stopped the fixture watcher before changing the installation')
    if (mode === 'draft') {
      await stop()
      await installSetup('candidate.exe')
      mark('Installed the exact draft Setup over the baseline without using a public feed')
    } else if (mode === 'public') {
      await showVersion(baseline)
      await button('Check for updates').click()
      await button('Install update').click()
      const confirm = page.getByRole('alertdialog', { name: 'Install version ' + target + '?' })
      await confirm.waitFor()
      await confirm.screenshot({ path: path.join(evidence, 'update-confirmation.png') })
      const initialPid = child.pid
      const click = confirm.getByRole('button', {
        name: /^(Download and install|Install and restart)$/,
      })
      await click.click({ noWaitAfter: true }).catch((error) => {
        if (!page.isClosed()) throw error
      })
      await until(
        async () => {
          const pid = await runningPid()
          return pid && pid !== initialPid
        },
        'automatic relaunch into the updated installed app',
        180_000,
      )
      mark('Accepted the real public GitHub update; the installed app automatically relaunched')
    }
    await launch()
    await showVersion(target)
    await verifyData()
    if (mode === 'draft') {
      const portable = path.join(assets, 'portable', 'OneSync.exe')
      await fs.access(portable)
      await fs.access(path.join(path.dirname(portable), 'OneSyncPortable.flag'))
      await verifyAutostartIsolation({
        binary,
        portable,
        target,
        launch,
        readRunValues,
        invoke: (command, args) =>
          page.evaluate(
            ([name, payload]) => globalThis.__TAURI_INTERNALS__.invoke(name, payload),
            [command, args],
          ),
      })
      await verifyData()
      mark('Portable startup and preference changes preserved Setup autostart and data')
    }
    if (mode === 'public') {
      await showVersion(target)
      await button('Check for updates').click()
      await page.getByText('You have the latest version.', { exact: true }).waitFor()
      mark('The app now reports there is no newer version')
    }
    await page.screenshot({ path: path.join(evidence, 'verified-app.png') })
    mark('Verified installed version, saved profile, theme, real History and file contents')
    if (uninstall !== 'none') {
      await stop()
      const { stdout } = await exec('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "[Environment]::GetFolderPath('ApplicationData')",
      ])
      const roaming = stdout.trim()
      assert.ok(path.isAbsolute(roaming), 'Missing current user AppData path')
      const data = path.join(roaming, 'OneSync')
      const state = await fs.lstat(data)
      assert.ok(
        state.isDirectory() && !state.isSymbolicLink(),
        'Expected real OneSync data directory',
      )
      const marker = path.join(data, 'hosted-uninstall-probe.txt')
      await fs.writeFile(marker, contents, { flag: 'wx' })
      const result = await exec(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          path.join(__dirname, 'test-hosted-uninstall-dialog.ps1'),
          '-InstallDirectory',
          install,
          '-Choice',
          uninstall,
        ],
        { timeout: 155_000 },
      )
      if (result.stdout.trim()) mark(result.stdout.trim())
      assert.equal(await exists(binary), false, 'The main executable must be removed')
      assert.equal(
        await exists(path.join(install, 'uninstall.exe')),
        false,
        'The installed uninstaller must be removed',
      )
      assert.equal(await fs.readFile(path.join(source, filename), 'utf8'), contents)
      assert.equal(await fs.readFile(path.join(destination, filename), 'utf8'), contents)
      if (uninstall === 'delete') {
        assert.equal(await exists(data), false, 'The product data directory must be removed')
      } else {
        assert.equal(
          await fs.readFile(marker, 'utf8'),
          contents,
          'The unchecked choice must retain data',
        )
        await installSetup(mode === 'draft' ? 'candidate.exe' : 'baseline.exe')
        await launch()
        await showVersion(target)
        await verifyData()
      }
      mark('Uninstall verified: ' + uninstall + '; both user fixture files stayed intact')
    }
  } catch (error) {
    if (page && !page.isClosed())
      await page
        .screenshot({ path: path.join(evidence, 'failure.png'), timeout: 5000 })
        .catch(() => {})
    throw error
  } finally {
    await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify(report, null, 2))
    await stop()
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
module.exports = { hostedRunner, setupTarget, uninstallChoice, verifyAutostartIsolation }
