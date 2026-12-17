const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const net = require('node:net')
const path = require('node:path')
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const { isOneSyncPageUrl } = require('./native-ui-page-url.cjs')

const exec = promisify(execFile)
const pins = require('../../config/setup-upgrade-baseline.json')
const {
  fixtureId,
  withFixtureWatcher,
  notificationSmoke,
} = require('./test-package-notification-smoke.cjs')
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

function setupBaseline(choice = 'current') {
  assert.ok(['current', 'previous'].includes(choice), 'Invalid Setup baseline')
  return pins[choice]
}

function setupTarget(mode, version = '', baseline = setupBaseline().version) {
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

function defaultWebviewEnv(env, debug) {
  const result = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !['WEBVIEW2_USER_DATA_FOLDER', 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'].includes(
          key.toUpperCase(),
        ),
    ),
  )
  return { ...result, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + debug }
}

// Read only WebView2 children of this exact fixture PID. Never attach to a port
// based on its name or a matching application title alone.
function ownedWebview(rows, pid, debug, listeners) {
  const profiles = rows.flatMap(({ ParentProcessId, ProcessId, CommandLine }) => {
    if (!Number.isSafeInteger(ProcessId) || ProcessId <= 0) return []
    if (ParentProcessId !== pid || !CommandLine || /(?:^|\s)--type=/.test(CommandLine)) return []
    if (!new RegExp('(?:^|\\s)--remote-debugging-port=' + debug + '(?:\\s|$)').test(CommandLine))
      return []
    const profile = CommandLine.match(
      /(?:^|\s)(?:"--user-data-dir=([^"]+)"|--user-data-dir=(?:"([^"]+)"|([^"\s]+)))(?=\s|$)/i,
    )
    const dir = profile && (profile[1] || profile[2] || profile[3])
    return dir && path.win32.isAbsolute(dir)
      ? [{ browserPid: ProcessId, userData: path.win32.normalize(dir).toLowerCase() }]
      : []
  })
  const owners = listeners.filter(
    ({ LocalAddress, LocalPort }) => LocalAddress === '127.0.0.1' && LocalPort === debug,
  )
  return profiles.length === 1 &&
    owners.length === 1 &&
    owners[0].OwningProcess === profiles[0].browserPid
    ? profiles[0]
    : null
}

async function verifyBothOrders({ setup, portable, start, verify, stop }) {
  for (const [first, second] of [
    [setup, portable],
    [portable, setup],
  ]) {
    const one = await start(first)
    let two
    let stoppedFirst = false
    try {
      two = await start(second)
      assert.notEqual(one.pid, two.pid, 'Expected two simultaneous application PIDs')
      assert.ok(one.userData && two.userData, 'Missing WebView2 profile evidence')
      assert.notEqual(one.userData, two.userData, 'Expected distinct default WebView2 profiles')
      await verify(one)
      await verify(two)
      await stop(one)
      stoppedFirst = true
      await verify(two)
    } finally {
      try {
        if (two) await stop(two)
      } finally {
        if (!stoppedFirst) await stop(one)
      }
    }
  }
}

async function verifyAutoRelaunch({ oldPid, newPid, attach, verify, currentPid }) {
  assert.ok(
    Number.isSafeInteger(newPid) && newPid > 0 && newPid !== oldPid,
    'Expected a new application PID',
  )
  const session = await attach(newPid)
  assert.equal(session.pid, newPid, 'Attached to wrong PID')
  await verify(session)
  assert.equal(
    await currentPid(),
    newPid,
    'Auto-started PID changed while checking its UI and data',
  )
  return session
}

async function main() {
  assert.ok(
    hostedRunner(process.env, process.platform),
    'Use a disposable GitHub-hosted Windows runner',
  )
  const mode = process.env.ONESYNC_UPGRADE_MODE
  const { version: baseline } = setupBaseline(process.env.ONESYNC_UPGRADE_BASELINE)
  const target = setupTarget(mode, process.env.ONESYNC_UPGRADE_VERSION, baseline)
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
  let activeSession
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
  async function runningPid(executable = activeBinary) {
    const { stdout } = await exec(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_Process -Filter "Name=\'OneSync.exe\'" | Where-Object { $_.ExecutablePath -eq $env:ONESYNC_EXPECTED_EXE } | Select-Object -First 1 -ExpandProperty ProcessId',
      ],
      { env: { ...process.env, ONESYNC_EXPECTED_EXE: executable }, timeout: 15_000 },
    )
    return Number(stdout.trim()) || 0
  }
  async function binding(pid, debug) {
    const { stdout } = await exec(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        [
          "$ErrorActionPreference = 'Stop'",
          `$children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$env:ONESYNC_TEST_PID AND Name='msedgewebview2.exe'" | Select-Object ParentProcessId, ProcessId, CommandLine)`,
          `$listeners = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -eq '127.0.0.1' -and $_.LocalPort -eq [int]$env:ONESYNC_TEST_DEBUG } | Select-Object LocalAddress, LocalPort, OwningProcess)`,
          '@{ children = $children; listeners = $listeners } | ConvertTo-Json -Depth 3 -Compress',
        ].join('\n'),
      ],
      {
        env: { ...process.env, ONESYNC_TEST_PID: String(pid), ONESYNC_TEST_DEBUG: String(debug) },
        timeout: 15_000,
      },
    )
    const { children, listeners } = JSON.parse(stdout)
    return ownedWebview(children, pid, debug, listeners)
  }
  async function assertBinding(session) {
    assert.equal(await runningPid(session.exe), session.pid, 'Expected the same fixture PID')
    assert.deepEqual(
      await binding(session.pid, session.debug),
      session.owner,
      'Loopback debugger or WebView2 profile ownership changed',
    )
  }
  async function killFixture(executable, pid) {
    if ((await runningPid(executable)) !== pid || !pid) return
    await exec('taskkill.exe', ['/PID', String(pid), '/T', '/F']).catch(async (error) => {
      if ((await runningPid(executable)) === pid) throw error
    })
    await until(async () => (await runningPid(executable)) !== pid, 'fixture PID to exit')
  }
  async function closeSession(session) {
    try {
      await killFixture(session.exe, session.pid)
    } finally {
      await session.browser.close().catch(() => {})
    }
  }
  async function stop() {
    if (activeSession) await closeSession(activeSession)
    activeSession = null
    page = null
    // Covers an installer-spawned process, including after a failed attach.
    const running = await runningPid()
    if (running) await killFixture(activeBinary, running)
  }
  async function attachSession(exe, pid, debug) {
    const endpoint = 'http://127.0.0.1:' + debug
    const owner = await until(async () => {
      assert.equal(await runningPid(exe), pid, 'Expected the same fixture PID during attach')
      const match = await binding(pid, debug)
      return match && (await fetch(endpoint + '/json/version').catch(() => null))?.ok && match
    }, 'WebView2 debugger listener owned by the expected fixture PID')
    const identity = { exe, pid, debug, owner }
    const connection = await chromium.connectOverCDP(endpoint)
    try {
      await assertBinding(identity)
      const window = await until(
        () =>
          connection
            .contexts()
            .flatMap((context) => context.pages())
            .find((candidate) => isOneSyncPageUrl(candidate.url(), false)),
        'OneSync window',
      )
      window.setDefaultTimeout(30_000)
      await window.waitForFunction(
        () => typeof globalThis.__TAURI_INTERNALS__?.invoke === 'function',
      )
      await assertBinding(identity)
      return {
        ...identity,
        userData: (await fs.realpath(owner.userData)).toLowerCase(),
        browser: connection,
        page: window,
      }
    } catch (error) {
      await connection.close().catch(() => {})
      throw error
    }
  }
  async function startSession(exe) {
    assert.equal(await runningPid(exe), 0, 'Expected fixture executable to be stopped')
    const debug = await port()
    const child = spawn(exe, [], {
      cwd: path.dirname(exe),
      windowsHide: true,
      env: defaultWebviewEnv(process.env, debug),
      stdio: 'ignore',
    })
    await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject))
    try {
      return await attachSession(exe, child.pid, debug)
    } catch (error) {
      await killFixture(exe, child.pid)
      throw error
    }
  }
  function select(session) {
    activeSession = session
    activeBinary = session.exe
    page = session.page
  }
  async function launch(executable = binary) {
    await stop()
    activeBinary = executable
    select(await startSession(executable))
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
    const profiles = await page.evaluate(() =>
      globalThis.__TAURI_INTERNALS__.invoke('list_profiles'),
    )
    const id = fixtureId(profiles, { name: profile, source, destination })
    await withFixtureWatcher(
      id,
      () => button('Run sync for ' + profile).click(),
      async () => {
        await until(
          async () =>
            (await fs.readFile(path.join(destination, filename), 'utf8').catch(() => null)) ===
            contents,
          'sample sync',
        )
        await verifyData()
        mark('Created a real profile, theme preference and History row')
        if (process.env.ONESYNC_NOTIFICATION_SMOKE === 'true') {
          await assertBinding(activeSession)
          report.notification = await notificationSmoke(page, id, source)
          mark('Verified a native notification request from the disposable fixture')
        }
      },
      async (profileId) => {
        await assertBinding(activeSession)
        await page.evaluate(
          (id) => globalThis.__TAURI_INTERNALS__.invoke('stop_sync_profile', { profileId: id }),
          profileId,
        )
      },
    )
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
      const { pid: initialPid, debug } = activeSession
      const click = confirm.getByRole('button', {
        name: /^(Download and install|Install and restart)$/,
      })
      await click.click({ noWaitAfter: true }).catch((error) => {
        if (!page.isClosed()) throw error
      })
      const newPid = await until(
        async () => {
          const pid = await runningPid(binary)
          return pid && pid !== initialPid ? pid : 0
        },
        'automatic relaunch into the updated installed app',
        180_000,
      )
      await verifyAutoRelaunch({
        oldPid: initialPid,
        newPid,
        attach: (pid) => attachSession(binary, pid, debug),
        verify: async (session) => {
          select(session)
          await showVersion(target)
          await verifyData()
          await assertBinding(session)
        },
        currentPid: () => runningPid(binary),
      })
      mark(
        'Verified version and preserved fixture data in the auto-started PID without relaunching it',
      )
    }
    if (mode !== 'public') {
      await launch()
      await showVersion(target)
      await verifyData()
    }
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
      await stop()
      await verifyBothOrders({
        setup: binary,
        portable,
        start: startSession,
        stop: closeSession,
        verify: async (session) => {
          await assertBinding(session)
          const { info, profiles } = await session.page.evaluate(async () => ({
            info: await globalThis.__TAURI_INTERNALS__.invoke('get_app_info'),
            profiles: await globalThis.__TAURI_INTERNALS__.invoke('list_profiles'),
          }))
          assert.equal(info.version, target)
          assert.equal(info.portable, session.exe === portable)
          if (info.portable) assert.deepEqual(profiles, [])
          else
            assert.ok(
              profiles.some((p) => p.name === profile),
              'Missing Setup fixture profile',
            )
        },
      })
      mark(
        'Both launch orders kept distinct native PIDs, default WebView2 profiles and app data; the survivor remained usable',
      )
      await launch()
      await verifyData()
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
module.exports = {
  hostedRunner,
  setupTarget,
  setupBaseline,
  uninstallChoice,
  verifyAutostartIsolation,
  defaultWebviewEnv,
  ownedWebview,
  verifyBothOrders,
  verifyAutoRelaunch,
}
