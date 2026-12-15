const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { performance } = require('node:perf_hooks')
const { chromium } = require('playwright')

const repositoryDirectory = path.resolve(__dirname, '../..')
const appDirectory = path.join(repositoryDirectory, 'tauri-ui')
const evidenceDirectory = path.join(
  repositoryDirectory,
  'dist',
  'test-results',
  'profile-list-benchmark',
)
const evidenceId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`
const evidencePath = path.join(evidenceDirectory, `${evidenceId}.json`)
const screenshotPath = path.join(evidenceDirectory, `${evidenceId}-1000-profiles.png`)
const profilePageSize = 50
const profileCounts = [50, 100, 500, 1000]

async function reserveDebugPort() {
  const server = require('node:net').createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  return port
}

async function waitForWebView2(port, process, logs) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error(`Tauri exited before WebView2 was ready.\n${logs.slice(-20).join('')}`)
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for Tauri WebView2.\n${logs.slice(-20).join('')}`)
}

async function waitForOverview(page, process, logs) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error(`Tauri exited before Overview rendered.\n${logs.slice(-20).join('')}`)
    }
    const heading = page.getByRole('heading', { name: 'Overview', exact: true })
    if (await heading.count()) {
      await heading.waitFor()
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for Overview.\n${logs.slice(-20).join('')}`)
}

async function waitForTauriPage(browser, process, logs, isPortable) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error(`Tauri exited before its UI loaded.\n${logs.slice(-20).join('')}`)
    }
    const page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) =>
        isPortable
          ? /^(?:https?:\/\/tauri\.localhost|tauri:\/\/localhost)(?:\/|$)/.test(candidate.url())
          : candidate.url().startsWith('http://localhost:5173/'),
      )
    if (page) return page
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for the Tauri UI page.\n${logs.slice(-20).join('')}`)
}

function makeSettings(profileCount, rootDirectory) {
  const syncs = Array.from({ length: profileCount }, (_, index) => {
    const id = `benchmark-profile-${String(index + 1).padStart(4, '0')}`
    const folder = `Profile ${String(index + 1).padStart(4, '0')}`
    const longSegment = 'Nested directory for representative profile paths'
    return {
      id,
      name: folder,
      source: path.join(rootDirectory, 'source', folder, longSegment),
      destination: path.join(rootDirectory, 'destination', folder, longSegment),
      mode: 'one-way',
      status: 'idle',
      includeSubfolders: true,
      exclusions: '*.tmp,.git',
      includePatterns: '',
      maxFileSizeMB: 0,
      includeHidden: false,
      conflictPolicy: 'newest',
      compareMode: 'fast',
      autoStart: false,
      maxConcurrentFiles: 4,
    }
  })
  return { theme: 'light', language: 'en', syncs }
}

function readProcessTreeMemory(rootProcessId) {
  const query = `
$allProcesses = Get-CimInstance -ClassName Win32_Process
$processIds = [System.Collections.Generic.List[int]]::new()
[void]$processIds.Add([int]${rootProcessId})
$previousCount = -1
while ($processIds.Count -ne $previousCount) {
  $previousCount = $processIds.Count
  foreach ($processInfo in $allProcesses) {
    if (($processIds -contains [int]$processInfo.ParentProcessId) -and -not ($processIds -contains [int]$processInfo.ProcessId)) {
      [void]$processIds.Add([int]$processInfo.ProcessId)
    }
  }
}
$processes = @(Get-Process -Id $processIds.ToArray() -ErrorAction SilentlyContinue)
[PSCustomObject]@{
  processCount = $processes.Count
  workingSetBytes = [long](($processes | Measure-Object -Property WorkingSet64 -Sum).Sum)
  privateBytes = [long](($processes | Measure-Object -Property PrivateMemorySize64 -Sum).Sum)
} | ConvertTo-Json -Compress
`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.status !== 0) {
    throw new Error(`Unable to measure the Tauri process tree: ${result.stderr || result.stdout}`)
  }
  return JSON.parse(result.stdout)
}

async function measureProfileList(page, count, screenshot) {
  await page.evaluate(() => {
    if (Array.isArray(window.__onesyncBenchmarkLongTasks))
      window.__onesyncBenchmarkLongTasks.length = 0
  })
  const startedAt = performance.now()
  await page.getByRole('button', { name: 'Profiles', exact: true }).click()
  const expectedRenderedCount = Math.min(count, profilePageSize)
  await page.waitForFunction(
    (expectedCount) =>
      document.querySelectorAll('.profiles-page .profile-card-grid > .profile-card').length ===
      expectedCount,
    expectedRenderedCount,
    { timeout: 60_000 },
  )
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  const routeRenderMs = Number((performance.now() - startedAt).toFixed(1))
  const layout = await page.evaluate(() => {
    const cards = Array.from(
      document.querySelectorAll('.profiles-page .profile-card-grid > .profile-card'),
    )
    const visibleCards = cards.filter((card) => {
      const bounds = card.getBoundingClientRect()
      return bounds.bottom > 0 && bounds.top < window.innerHeight
    }).length
    const longTasks = Array.isArray(window.__onesyncBenchmarkLongTasks)
      ? [...window.__onesyncBenchmarkLongTasks]
      : []
    return {
      profileCards: cards.length,
      paginationSummary:
        document.querySelector('.profiles-pagination__summary')?.textContent?.trim() ?? null,
      visibleProfileCards: visibleCards,
      appDomNodes: document.querySelectorAll('.app-frame *').length,
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      documentHeight: document.documentElement.scrollHeight,
      profileListHeight: Math.round(document.querySelector('.profiles-page')?.scrollHeight ?? 0),
      jsHeapBytes: performance.memory?.usedJSHeapSize ?? null,
      longTasksMs: longTasks.map((task) => Number(task.toFixed(1))),
    }
  })
  assert.equal(
    layout.profileCards,
    expectedRenderedCount,
    `only the current ${expectedRenderedCount}-profile page should render`,
  )
  if (count > profilePageSize) {
    assert.ok(layout.paginationSummary, `${count} profiles should expose pagination`)
  }
  assert.ok(
    layout.documentWidth <= layout.viewportWidth,
    `profile list should not create horizontal overflow: ${JSON.stringify(layout)}`,
  )
  if (screenshot) await page.screenshot({ path: screenshot, fullPage: false })
  return { profileCount: count, routeRenderMs, ...layout }
}

async function navigateOverview(page) {
  await page.getByRole('button', { name: 'Overview', exact: true }).click()
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
}

async function run() {
  if (process.platform !== 'win32') {
    throw new Error('The profile-list benchmark requires Windows WebView2.')
  }

  fs.mkdirSync(evidenceDirectory, { recursive: true })
  const appDataParent = fs.mkdtempSync(path.join(os.tmpdir(), 'onesync-profile-benchmark-'))
  const portableDirectory = path.join(appDataParent, 'portable')
  const oneSyncDataDirectory = path.join(portableDirectory, 'OneSyncData')
  const fixtureRoot = path.join(appDataParent, 'fixtures')
  const settingsPath = path.join(oneSyncDataDirectory, 'settings.json')
  fs.mkdirSync(oneSyncDataDirectory, { recursive: true })
  fs.mkdirSync(fixtureRoot, { recursive: true })

  const portableExecutable = process.env.ONESYNC_PORTABLE_EXE_PATH
  let tauriProcess
  let browser
  let cleanupError
  const logs = []
  const pageErrors = []
  const measurements = []
  const processMemory = {}

  try {
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(makeSettings(profileCounts[0], fixtureRoot), null, 2),
    )
    const debugPort = await reserveDebugPort()
    const env = { ...process.env }
    delete env.ONESYNC_PORTABLE_EXECUTABLE_DIR
    delete env.PORTABLE_EXECUTABLE_DIR
    delete env.ONESYNC_TEST_PORTABLE_EXECUTABLE_DIR
    env.WEBVIEW2_USER_DATA_FOLDER = path.join(appDataParent, 'webview-data')
    env.APPDATA = appDataParent
    env.LOCALAPPDATA = path.join(appDataParent, 'Local')
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${debugPort}`

    let launchCommand = process.execPath
    let launchArgs = []
    let launchDirectory = appDirectory
    if (portableExecutable) {
      launchCommand = path.join(portableDirectory, path.basename(portableExecutable))
      launchDirectory = portableDirectory
      fs.copyFileSync(portableExecutable, launchCommand)
      fs.copyFileSync(
        path.join(path.dirname(portableExecutable), 'OneSyncPortable.flag'),
        path.join(portableDirectory, 'OneSyncPortable.flag'),
      )
    } else {
      env.ONESYNC_TEST_PORTABLE_EXECUTABLE_DIR = portableDirectory
      const cliEntry = require.resolve('@tauri-apps/cli', { paths: [appDirectory] })
      const cliPath = path.join(path.dirname(cliEntry), 'tauri.js')
      launchArgs = [cliPath, 'dev']
    }
    tauriProcess = spawn(launchCommand, launchArgs, {
      cwd: launchDirectory,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    tauriProcess.stdout.on('data', (data) => logs.push(data.toString()))
    tauriProcess.stderr.on('data', (data) => logs.push(data.toString()))

    await waitForWebView2(debugPort, tauriProcess, logs)
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`)
    const page = await waitForTauriPage(browser, tauriProcess, logs, Boolean(portableExecutable))
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript(() => {
      window.__onesyncBenchmarkLongTasks = []
      if (typeof PerformanceObserver === 'undefined') return
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            window.__onesyncBenchmarkLongTasks.push(entry.duration)
          }
        })
        observer.observe({ type: 'longtask', buffered: true })
      } catch {}
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForOverview(page, tauriProcess, logs)
    const loadedProfiles = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('list_profiles'),
    )
    assert.equal(loadedProfiles.length, profileCounts[0])

    for (const count of profileCounts) {
      if (count !== profileCounts[0]) {
        fs.writeFileSync(settingsPath, JSON.stringify(makeSettings(count, fixtureRoot), null, 2))
        await page.reload({ waitUntil: 'domcontentloaded' })
        await waitForOverview(page, tauriProcess, logs)
        const loaded = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('list_profiles'))
        assert.equal(loaded.length, count)
      }

      const trials = []
      for (let trial = 0; trial < 5; trial += 1) {
        trials.push(
          await measureProfileList(
            page,
            count,
            count === 1000 && trial === 4 ? screenshotPath : null,
          ),
        )
        await navigateOverview(page)
      }
      let finalPageReachable = count <= profilePageSize
      let narrowPaginationLayout = null
      let narrowScrollSizing = null
      if (count > profilePageSize) {
        await page.getByRole('button', { name: 'Profiles', exact: true }).click()
        if (count === 1000) {
          await page.setViewportSize({ width: 390, height: 844 })
          narrowPaginationLayout = await page.evaluate(() => {
            const pagination = document.querySelector('.profiles-pagination')
            const controls = Array.from(document.querySelectorAll('.profiles-pagination button'))
            const paginationBounds = pagination?.getBoundingClientRect()
            const controlBounds = controls.map((control) => control.getBoundingClientRect())
            return {
              viewport: window.innerWidth,
              document: document.documentElement.scrollWidth,
              paginationLeft: Math.round(paginationBounds?.left ?? 0),
              paginationRight: Math.round(paginationBounds?.right ?? 0),
              controls: controlBounds.map((bounds) => ({
                left: Math.round(bounds.left),
                right: Math.round(bounds.right),
              })),
            }
          })
          assert.ok(
            narrowPaginationLayout.document <= narrowPaginationLayout.viewport &&
              narrowPaginationLayout.paginationLeft >= 0 &&
              narrowPaginationLayout.paginationRight <= narrowPaginationLayout.viewport &&
              narrowPaginationLayout.controls.every(
                (control) => control.left >= 0 && control.right <= narrowPaginationLayout.viewport,
              ),
            `pagination should fit a 390px window: ${JSON.stringify(narrowPaginationLayout)}`,
          )
          narrowScrollSizing = await page.evaluate(async () => {
            const scroller = document.querySelector('.page-content')
            const list = document.querySelector('.profiles-page')
            if (!scroller || !list) throw new Error('The narrow Profiles scroll region is missing.')
            const cards = list.querySelectorAll('.profile-card-grid > .profile-card')
            const step = Math.max(200, Math.floor(scroller.clientHeight / 2))
            const waitForPaint = () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            scroller.scrollTop = 0
            await waitForPaint()
            const initialHeight = list.scrollHeight
            let maxHeightShift = 0
            const sampleHeight = () => {
              maxHeightShift = Math.max(maxHeightShift, Math.abs(list.scrollHeight - initialHeight))
            }
            for (let scrollTop = 0; scrollTop < scroller.scrollHeight; scrollTop += step) {
              scroller.scrollTop = scrollTop
              await waitForPaint()
              sampleHeight()
            }
            scroller.scrollTop = scroller.scrollHeight
            await waitForPaint()
            sampleHeight()
            const finalHeight = list.scrollHeight
            scroller.scrollTop = 0
            await waitForPaint()
            return {
              initialHeight,
              finalHeight,
              maxHeightShift,
              changeRatio: maxHeightShift / Math.max(initialHeight, 1),
              cards: cards.length,
              cardContentVisibility: getComputedStyle(cards[0]).contentVisibility,
            }
          })
          assert.ok(
            narrowScrollSizing.changeRatio <= 0.05 && narrowScrollSizing.cards === profilePageSize,
            `content visibility should preserve the 50-card list geometry while scrolling at 390px: ${JSON.stringify(narrowScrollSizing)}`,
          )
          await page.setViewportSize({ width: 1440, height: 900 })
        }
        for (let pageIndex = 1; pageIndex < Math.ceil(count / profilePageSize); pageIndex += 1) {
          await page.getByRole('button', { name: 'Next', exact: true }).click()
          await page
            .getByText(`Profile ${String(pageIndex * profilePageSize + 1).padStart(4, '0')}`, {
              exact: true,
            })
            .waitFor()
        }
        await page.getByText(`Profile ${String(count).padStart(4, '0')}`, { exact: true }).waitFor()
        finalPageReachable = true
      }
      const sortedTimes = trials
        .map((trial) => trial.routeRenderMs)
        .sort((left, right) => left - right)
      const medianMs = sortedTimes[Math.floor(sortedTimes.length / 2)]
      const latest = trials[trials.length - 1]
      measurements.push({
        profileCount: count,
        maxRenderedPerPage: profilePageSize,
        finalPageReachable,
        narrowPaginationLayout,
        narrowScrollSizing,
        renderedProfileCards: latest.profileCards,
        paginationSummary: latest.paginationSummary,
        routeRenderTrialsMs: trials.map((trial) => trial.routeRenderMs),
        medianRouteRenderMs: medianMs,
        appDomNodes: latest.appDomNodes,
        visibleProfileCards: latest.visibleProfileCards,
        documentHeight: latest.documentHeight,
        profileListHeight: latest.profileListHeight,
        jsHeapBytes: latest.jsHeapBytes,
        longTasksMs: trials.flatMap((trial) => trial.longTasksMs),
      })
      processMemory[count] = readProcessTreeMemory(tauriProcess.pid)
      console.log(
        `[profile-benchmark] ${count} profiles, ${latest.profileCards} rendered: median ${medianMs}ms, ${latest.appDomNodes} app DOM nodes`,
      )
      await navigateOverview(page)
    }

    assert.deepEqual(pageErrors, [])
    const result = {
      result: 'passed',
      runtime: portableExecutable
        ? 'Tauri packaged Portable on Windows WebView2'
        : 'Tauri development runtime on Windows WebView2',
      packagedRuntimeTested: Boolean(portableExecutable),
      viewport: { width: 1440, height: 900 },
      browserVersion: browser.version(),
      measurements,
      processTreeMemory: processMemory,
      pageErrors: pageErrors.length,
      screenshot: screenshotPath,
    }
    fs.writeFileSync(evidencePath, `${JSON.stringify(result, null, 2)}\n`)
    console.log(JSON.stringify({ ...result, evidence: evidencePath }))
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (tauriProcess && tauriProcess.exitCode === null) {
      spawnSync('taskkill.exe', ['/PID', String(tauriProcess.pid), '/T', '/F'], {
        encoding: 'utf8',
        windowsHide: true,
      })
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    try {
      fs.rmSync(appDataParent, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
    } catch (error) {
      cleanupError = error
    }
  }

  if (cleanupError) throw cleanupError
}

run().catch((error) => {
  fs.mkdirSync(evidenceDirectory, { recursive: true })
  fs.writeFileSync(
    evidencePath,
    `${JSON.stringify(
      {
        result: 'failed',
        message: error.message,
      },
      null,
      2,
    )}\n`,
  )
  console.error(error.stack || error.message)
  console.error(`Profile-list benchmark evidence: ${evidencePath}`)
  process.exitCode = 1
})
