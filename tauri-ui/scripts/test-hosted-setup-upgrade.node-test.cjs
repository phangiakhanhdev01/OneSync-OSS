const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  setupTarget,
  setupBaseline,
  hostedRunner,
  uninstallChoice,
  verifyAutostartIsolation,
  defaultWebviewEnv,
  ownedWebview,
  verifyBothOrders,
  verifyAutoRelaunch,
} = require('./test-hosted-setup-upgrade.cjs')

test('runner guard rejects a local session or an unsupported runner', () => {
  for (const env of [
    {},
    { GITHUB_ACTIONS: 'true' },
    { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' },
  ]) {
    assert.equal(hostedRunner(env, 'win32'), false)
  }
  const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }
  assert.equal(hostedRunner(env, 'linux'), false)
  assert.equal(hostedRunner(env, 'win32'), true)
})

test('baseline choices use only the released digest pins', () => {
  assert.deepEqual(setupBaseline(), {
    version: '1.0.8',
    sha256: 'be5139b9af7d45f5a512db6fd72af0f921f422f590722d20c246f64e73ca94e7',
  })
  assert.deepEqual(setupBaseline('previous'), {
    version: '1.0.7',
    sha256: '220dd25971bc9f1ba680901f03cbc6b2a201c093dce10a31ccb07bcca5b71da4',
  })
  assert.throws(() => setupBaseline('other'))
})

test('target validation refuses same or older builds, prereleases and non-version input', () => {
  for (const bad of ['', '1.0.6', '1.0.7', '1.0.8', '1.0.9-beta.1', '1.0.09', '1.0.9/../x']) {
    assert.throws(() => setupTarget('public', bad))
  }
  assert.equal(setupTarget('draft', '1.0.9'), '1.0.9')
  assert.equal(setupTarget('public', '1.1.0'), '1.1.0')
  assert.equal(setupTarget('baseline', ''), '1.0.8')
  assert.equal(setupTarget('public', '1.0.8', '1.0.7'), '1.0.8')
  assert.throws(() => setupTarget('baseline', '1.0.8'))
  assert.throws(() => setupTarget('unknown', '1.0.8'))
})

test('only supported hosted run modes can request an uninstall', () => {
  assert.equal(uninstallChoice('baseline', 'keep'), 'keep')
  assert.equal(uninstallChoice('draft', 'delete'), 'delete')
  assert.equal(uninstallChoice('public', 'none'), 'none')
  assert.throws(() => uninstallChoice('public', 'delete'))
  assert.throws(() => uninstallChoice('draft', 'anything'))
})

// Model the two independent preference files and the shared Windows Run keys.
// Never launch an EXE or inspect the local machine's registry in the unit suite.
function sharedMachine(hive, fault) {
  const binary = 'C:\\Hosted VM\\app\\OneSync.exe'
  const portable = 'C:\\Hosted VM\\portable\\OneSync.exe'
  const target = '1.0.8'
  const run = { HKLM: null, HKCU: null }
  const setup = { launchAtLogin: false, startInTray: false }
  const sidecar = { launchAtLogin: false, startInTray: false }
  let current = setup
  const syncRegistration = () => {
    const exe = fault === 'wrong target' ? portable : binary
    run[hive] = setup.launchAtLogin ? '"' + exe + '" --hidden' : null
  }
  return {
    setup,
    sidecar,
    run,
    probe: {
      binary,
      portable,
      target,
      readRunValues: async () => ({ ...run }),
      async launch(exe) {
        assert.ok([binary, portable].includes(exe))
        current = exe === portable ? sidecar : setup
        // Setup repairs its own entry on launch: checking only after relaunch
        // would hide both regressions.
        if (current === setup) syncRegistration()
        else if (fault === 'startup') run[hive] = null
      },
      async invoke(command, args) {
        assert.ok(current)
        switch (command) {
          case 'get_app_info':
            return { name: 'OneSync', version: target, portable: current === sidecar }
          case 'list_profiles':
            return current === sidecar ? [] : [{ id: 'fixture' }]
          case 'get_settings':
            return { ...current }
          case 'update_application_preferences':
            current.startInTray = args.startInTray
            current.launchAtLogin = current === setup && args.launchAtLogin
            if (current === setup) syncRegistration()
            else if (fault === 'preferences') run[hive] = null
            else if (fault === 'settings leak') setup.startInTray = args.startInTray
            return { ...current }
          default:
            throw new Error('Unexpected IPC command: ' + command)
        }
      },
    },
  }
}

for (const hive of ['HKLM', 'HKCU']) {
  test(
    'Portable keeps the Setup ' + hive + ' registration and uses its own preferences',
    async () => {
      const machine = sharedMachine(hive)
      await verifyAutostartIsolation(machine.probe)
      assert.deepEqual(machine.sidecar, { launchAtLogin: false, startInTray: true })
      assert.deepEqual(machine.setup, { launchAtLogin: false, startInTray: false })
      assert.deepEqual(machine.run, { HKLM: null, HKCU: null })
    },
  )
}

for (const fault of ['startup', 'preferences', 'wrong target']) {
  test('detects a bad Run value before Setup repairs it: ' + fault, async () => {
    const machine = sharedMachine('HKLM', fault)
    await assert.rejects(verifyAutostartIsolation(machine.probe), /Run/)
    assert.equal(machine.setup.launchAtLogin, false)
    assert.deepEqual(machine.run, { HKLM: null, HKCU: null })
  })
}

test('checks Setup preferences after relaunch before restoring them', async () => {
  const machine = sharedMachine('HKCU', 'settings leak')
  await assert.rejects(verifyAutostartIsolation(machine.probe), /Setup preferences/)
  assert.deepEqual(machine.setup, { launchAtLogin: false, startInTray: false })
})

test('launch uses browser defaults and only the per-process test debugger port', () => {
  const env = { PATH: 'safe', webview2_user_data_folder: 'inherited override' }
  assert.deepEqual(defaultWebviewEnv(env, 32105), {
    PATH: 'safe',
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=32105',
  })
  assert.equal(env.webview2_user_data_folder, 'inherited override')
})

test('ties the loopback listener to the unique WebView2 browser child and its profile', () => {
  const command =
    '"C:\\WebView\\msedgewebview2.exe" --user-data-dir="C:\\Data with spaces\\WebView" --remote-debugging-port=31111'
  const rows = [
    { ParentProcessId: 711, ProcessId: 811, CommandLine: command },
    { ParentProcessId: 712, ProcessId: 812, CommandLine: command },
  ]
  const address = { LocalAddress: '127.0.0.1', LocalPort: 31111 }
  const listeners = [{ ...address, OwningProcess: 811 }]
  assert.deepEqual(ownedWebview(rows, 711, 31111, listeners), {
    browserPid: 811,
    userData: 'c:\\data with spaces\\webview',
  })
  assert.equal(ownedWebview(rows, 711, 31112, listeners), null)
  assert.equal(ownedWebview(rows, 713, 31111, listeners), null)
  assert.equal(ownedWebview(rows, 711, 31111, []), null)
  assert.equal(ownedWebview(rows, 711, 31111, [{ ...address, OwningProcess: 812 }]), null)
  assert.equal(ownedWebview(rows, 711, 31111, [{ ...listeners[0], LocalAddress: '0.0.0.0' }]), null)
  assert.equal(
    ownedWebview(rows, 711, 31111, [...listeners, { ...address, OwningProcess: 812 }]),
    null,
  )
  assert.equal(ownedWebview([...rows, { ...rows[0], ProcessId: 831 }], 711, 31111, listeners), null)
  assert.equal(
    ownedWebview(
      [{ ...rows[0], CommandLine: command + ' --type=renderer' }],
      711,
      31111,
      listeners,
    ),
    null,
  )
})

function coexist(fault) {
  const live = new Map()
  const opens = []
  let pid = 100
  return {
    opens,
    live,
    options: {
      setup: 'setup',
      portable: 'portable',
      async start(exe) {
        opens.push(exe)
        const s = { exe, pid: ++pid, userData: fault === 'same UDF' ? 'same' : exe + '-webview' }
        live.set(exe, s)
        return s
      },
      async verify(s) {
        assert.equal(live.get(s.exe)?.pid, s.pid, 'original session must survive')
      },
      async stop(s) {
        live.delete(s.exe)
        if (fault === 'kills both') live.clear()
      },
    },
  }
}

test('both orders coexist and the first process can close without restarting the other', async () => {
  const m = coexist()
  await verifyBothOrders(m.options)
  assert.deepEqual(m.opens, ['setup', 'portable', 'portable', 'setup'])
  assert.equal(m.live.size, 0)
})

for (const fault of ['same UDF', 'kills both']) {
  test('coexistence fails closed on ' + fault, async () => {
    const m = coexist(fault)
    await assert.rejects(verifyBothOrders(m.options), fault === 'same UDF' ? /WebView2/ : /survive/)
    assert.equal(m.live.size, 0)
  })
}

test('public upgrade verifies the original auto-started PID throughout, never a replacement launch', async () => {
  const seen = []
  const verify = (pidNow) =>
    verifyAutoRelaunch({
      oldPid: 70,
      newPid: 71,
      attach: async (pid) => {
        seen.push(pid)
        return { pid }
      },
      verify: async (session) => seen.push(session.pid),
      currentPid: async () => pidNow,
    })
  assert.equal((await verify(71)).pid, 71)
  assert.deepEqual(seen, [71, 71])
  await assert.rejects(verify(72), /PID/)
  await assert.rejects(verifyAutoRelaunch({ oldPid: 70, newPid: 70 }), /PID/)
})
