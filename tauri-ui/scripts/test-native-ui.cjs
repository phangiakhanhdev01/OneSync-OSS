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
} = require('./browser-input-regression.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { performance } = require('node:perf_hooks')
const { chromium } = require('playwright')
const { isOneSyncPageUrl } = require('./native-ui-page-url.cjs')
const {
  setSimulatedWebViewViewport,
  readNativeWindowGeometry,
  assertNativeWindowWithinWorkArea,
  assertSimulatedViewportWithoutNativeResize,
} = require('./native-ui-viewport-simulation.cjs')
const { assertTextContrast, primaryHoverContrast } = require('./theme-contrast.cjs')
const { verifyNavigationPalette } = require('./navigation-palette.cjs')

const repositoryDirectory = path.resolve(__dirname, '../..')
const appDirectory = path.join(repositoryDirectory, 'tauri-ui')
const expectedProductVersion = JSON.parse(
  fs.readFileSync(path.join(repositoryDirectory, 'package.json'), 'utf8'),
).version
const evidenceDirectory = path.join(repositoryDirectory, 'dist', 'test-results', 'tauri-native-ui')
const evidenceId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`
const evidencePath = path.join(evidenceDirectory, `${evidenceId}.json`)
async function assertProfileTabsGeometry(editor) {
  const geometry = await editor.getByRole('tablist').evaluate((list) => {
    const rect = list.getBoundingClientRect()
    const style = getComputedStyle(list)
    return {
      viewport: innerWidth,
      variant: list.dataset.variant,
      height: rect.height,
      padding: style.padding,
      borderBottom: style.borderBottomWidth,
      tabs: Array.from(list.querySelectorAll('[role="tab"]'), (tab) => {
        const box = tab.getBoundingClientRect()
        return {
          name: tab.textContent.trim(),
          height: box.height,
          insetTop: box.top - rect.top,
          insetBottom: rect.bottom - box.bottom,
        }
      }),
    }
  })
  const matchesRhea =
    geometry.variant === 'default' &&
    geometry.height === 32 &&
    geometry.padding === '3px' &&
    geometry.borderBottom === '0px' &&
    geometry.tabs.length === 2 &&
    geometry.tabs.every(
      (tab) =>
        Math.abs(tab.height - 25) <= 1 &&
        Math.min(tab.insetTop, tab.insetBottom) >= 2.5 &&
        Math.abs(tab.insetTop - tab.insetBottom) <= 1,
    )
  assert.ok(matchesRhea, 'Profile tabs must fit the Rhea track: ' + JSON.stringify(geometry))
  return geometry
}

const formControlHeightChecks = {}
let desktopLayoutEvidence = null
async function assertFormControlHeight(scope, expectedHeight, surfaceName) {
  const metrics = await scope.evaluate((element) =>
    Array.from(
      element.querySelectorAll(
        ':is([data-slot=input],[data-slot=input-group]), [data-slot=select-trigger], .onesync-search-box, [data-slot=select-trigger], [data-slot=input][type=number]',
      ),
    ).map((control) => ({
      boundsHeight: Math.round(control.getBoundingClientRect().height * 100) / 100,
      computedHeight: getComputedStyle(control).height,
    })),
  )
  assert.ok(metrics.length > 0, `${surfaceName} should contain form controls`)
  assert.ok(
    metrics.every(({ computedHeight }) => computedHeight === `${expectedHeight}px`),
    `${surfaceName} controls should use the ${expectedHeight}px height token: ${JSON.stringify(metrics)}`,
  )
  const renderedHeights = metrics.map(({ boundsHeight }) => boundsHeight)
  assert.ok(
    Math.max(...renderedHeights) - Math.min(...renderedHeights) <= 1,
    `${surfaceName} controls should render at a uniform height: ${JSON.stringify(metrics)}`,
  )
  return metrics
}
const screenshotPath = path.join(evidenceDirectory, `${evidenceId}-about.png`)
const darkScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-about-dark.png`)
const narrowScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-about-narrow.png`)
const settingsScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-settings.png`)
const settingsRemoteHelpScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-settings-remote-access-help.png`,
)
const settingsRemoteHelpDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-settings-remote-access-help-dark.png`,
)
const settingsDarkScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-settings-dark.png`)
const themePreferenceScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-settings-theme-preference.png`,
)
const forcedColorsScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-forced-colors.png`)
const overviewScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-overview-wide.png`)
const recentActivityPathPopoverScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-recent-activity-path-popover.png`,
)
const overviewEmptyScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-overview-empty.png`)
const overview320ScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-overview-320.png`)
const overviewMinimumScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-overview-minimum.png`,
)
const overviewNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-overview-narrow.png`,
)
const overviewDarkScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-overview-dark.png`)
const overviewIdleScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-overview-idle.png`)
const scrollChromeMobileScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-scroll-chrome-mobile-light.png`,
)
const scrollChromeMobileRevealScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-scroll-chrome-mobile-revealed-light.png`,
)
const scrollChromeMobileDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-scroll-chrome-mobile-dark.png`,
)
const scrollChromeTabletScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-scroll-chrome-tablet.png`,
)
const overviewUltrawideScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-overview-ultrawide.png`,
)
const overviewVietnameseScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-overview-vi-large.png`,
)
const profilesVietnameseScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profiles-vi-large.png`,
)
const profilesVietnameseNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profiles-vi-narrow.png`,
)
const profileEditorVietnameseScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-vi-large.png`,
)
const historyVietnameseScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-vi-large.png`,
)
const aboutHelpPopoverScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-about-help-popover.png`,
)
const historyTimeHeaderScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-time-header.png`,
)
const historyResizedScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-resized-columns.png`,
)
const settingsVietnameseScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-settings-vi-large.png`,
)
const settingsVietnameseUltrawideScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-settings-vi-ultrawide.png`,
)
const aboutVietnameseScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-about-vi-large.png`,
)
const aboutHelpScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-about-sync-guide.png`)
const aboutHelpVietnameseScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-about-sync-guide-vi.png`,
)
const aboutHelpNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-about-sync-guide-narrow.png`,
)
const settingsLargeScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-settings-large.png`)
const collapsedNavigationScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-navigation-collapsed.png`,
)
const historyNarrowScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-history-narrow.png`)
const historyMediumScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-history-medium.png`)
const historyEmptyScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-history-empty.png`)
const historyPopulatedNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-populated-narrow.png`,
)
const historyPopulated320ScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-populated-320.png`,
)
const historyDetailsTouchScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-details-touch-mobile.png`,
)
const historyDetailsTouchDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-details-touch-mobile-dark.png`,
)
const historyActivityFilterScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-activity-filter.png`,
)
const historyFilterPopoverScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-filter-popover.png`,
)
const historySortPopoverScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-sort-popover.png`,
)
const historyFilterPopoverDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-filter-popover-dark.png`,
)
const historySortPopoverDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-sort-popover-dark.png`,
)
const historySortDialogNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-sort-dialog-narrow.png`,
)
const historyVietnameseMediumScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-vi-medium.png`,
)
const historyFilterDialogNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-filter-dialog-narrow.png`,
)
const historySpaciousScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-spacious.png`,
)
const historySpaciousNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-spacious-narrow.png`,
)
const historyMaxWindowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-max-window.png`,
)
const historyDarkScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-history-dark.png`)
const historyDeletionScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-delete-dialog.png`,
)
const historyDeletionNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-history-delete-narrow.png`,
)
const profilesDeleteDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-delete-dark.png`,
)
const offlineAlertScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-offline-alert.png`)
const emptyProfilesScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profiles-empty-light.png`,
)
const emptyProfilesDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profiles-empty-dark.png`,
)
const emptyProfilesNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profiles-empty-narrow.png`,
)
const profileEditorScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-profile-editor.png`)
const profileEditorPopulatedScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-populated.png`,
)
const profileEditorDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-dark.png`,
)
const profileEditorTwoWayScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-two-way.png`,
)
const profileEditorAdvancedScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-advanced.png`,
)
const profileEditorAdvancedNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-advanced-narrow.png`,
)
const profileEditorAdvancedDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-advanced-dark.png`,
)
const profileEditorAdvancedBottomScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-advanced-bottom.png`,
)
const profileEditorValidationScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-validation.png`,
)
const profileEditorNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-editor-narrow.png`,
)
const profilesDeleteScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-delete-dialog.png`,
)
const profilesDeleteNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profile-delete-dialog-narrow.png`,
)
const profilesSearchScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profiles-large-search.png`,
)
const profilesSearchNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profiles-large-search-narrow.png`,
)
const profilesSearch320ScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profiles-large-search-320.png`,
)
const profilesWatchingScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-profiles-watching.png`,
)
const profilesDarkScreenshotPath = path.join(evidenceDirectory, `${evidenceId}-profiles-dark.png`)
const settingsNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-settings-narrow.png`,
)
const settingsRemoteHelpNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-settings-remote-access-help-narrow.png`,
)
const remoteAdminUnconfiguredScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-remote-admin-unconfigured.png`,
)
const remoteAdminCreateDialogDarkScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-remote-admin-create-dialog-dark.png`,
)
const remoteAdminCreateDialogPopulatedScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-remote-admin-create-dialog-populated.png`,
)
const remoteAdminConfiguredScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-remote-admin-configured.png`,
)
const remoteAdminResetDialogNarrowScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-remote-admin-reset-dialog-narrow.png`,
)
const settingsRecoveryScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-settings-recovery-warning.png`,
)
const issueSummaryScreenshotPath = path.join(
  evidenceDirectory,
  `${evidenceId}-issue-summary-dialog.png`,
)
let appDataParent
let portableDirectory
let recentActivityPathPopoverMetrics = null
let legacyDirectory
const destructiveContrastChecks = {}
let legacySettingsPath
let legacyHistoryPath
let unrecordedFilePath
let legacySourceDirectory
let legacyDestinationDirectory
let legacySettingsBytes
let skipLegacyLayoutProfileId
const legacyHistoryBytes = Buffer.from(
  JSON.stringify(
    Array.from({ length: 200 }, (_, index) => ({
      eventId: `native-smoke-history-${String(index + 1).padStart(3, '0')}`,
      time: new Date(Date.now() - index * 1_000).toISOString(),
      level: 'info',
      operation: index === 0 ? 'copy' : 'sync',
      messageKey: index === 0 ? 'copiedFile' : 'legacyNotice',
      message: index === 0 ? 'Copied file' : `Native migration smoke fixture ${index + 1}`,
      detail: 'An imported event with a long path for testing wrapped History rows.',
      filePath: `C:/OneSync archive/Quarterly reports/Long project folder name/Very long filename ${index + 1} for comfortable and spacious table views.txt`,
    })),
  ),
)
const skipLegacyImport = process.env.ONESYNC_NATIVE_UI_SKIP_LEGACY_IMPORT === '1'
const watcherStressCount = Number(process.env.ONESYNC_WATCHER_STRESS_COUNT) || 1
const watcherStressProfileCount = Number(process.env.ONESYNC_WATCHER_STRESS_PROFILES) || 2
const watcherStressChurn = process.env.ONESYNC_WATCHER_STRESS_CHURN === '1'
const watcherStressChurnCycles = Number(process.env.ONESYNC_WATCHER_STRESS_CHURN_CYCLES) || 1
assert.ok(
  Number.isInteger(watcherStressCount) && watcherStressCount > 0 && watcherStressCount <= 10_000,
)
assert.ok(
  Number.isInteger(watcherStressProfileCount) &&
    watcherStressProfileCount >= 2 &&
    watcherStressProfileCount <= 12,
)
assert.ok(
  !watcherStressChurn ||
    (Number.isInteger(watcherStressChurnCycles) &&
      watcherStressChurnCycles >= 1 &&
      watcherStressChurnCycles <= 4 &&
      watcherStressCount >= watcherStressChurnCycles + 1),
)

function queryAutostartValue() {
  const result = spawnSync(
    'reg.exe',
    ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'OneSync'],
    { encoding: 'utf8', windowsHide: true },
  )
  if (result.error) {
    throw new Error(`Unable to query OneSync autostart state: ${result.error.message}`)
  }
  if (result.status === 0) {
    const entry = result.stdout.split(/\r?\n/).find((line) => /^\s*OneSync\s+REG_\w+/i.test(line))
    if (!entry) throw new Error('The OneSync autostart query returned an unrecognized result.')
    return entry.trim()
  }
  const output = `${result.stdout || ''}\n${result.stderr || ''}`
  if (
    result.status === 1 &&
    /ERROR:\s*The system was unable to find the specified registry key or value\./i.test(output)
  ) {
    return null
  }
  throw new Error(
    `Unable to determine OneSync autostart state: ${output.trim() || `reg.exe exited with ${result.status}`}`,
  )
}

function assertNoExistingAutostart() {
  if (queryAutostartValue() !== null) {
    throw new Error('Native UI smoke refused to run while a OneSync autostart entry exists.')
  }
  return null
}

function assertAutostartUnchanged(previousValue) {
  const currentValue = queryAutostartValue()
  if (currentValue !== previousValue) {
    throw new Error('Native UI smoke changed the OneSync autostart registry value.')
  }
}

async function readContrastRatio(locator) {
  return locator.evaluate((element) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const paint = (color) => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
    }
    const luminance = () => {
      const channels = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((channel) => {
        const value = channel / 255
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
      })
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
    }
    const style = getComputedStyle(element)
    const backgrounds = []
    for (let node = element; node; node = node.parentElement) {
      backgrounds.unshift(getComputedStyle(node).backgroundColor)
    }
    paint('#fff')
    for (const color of backgrounds) paint(color)
    const background = luminance()
    paint(style.color)
    const foreground = luminance()
    const matchedRules = Array.from(document.styleSheets)
      .flatMap((sheet) => {
        try {
          return Array.from(sheet.cssRules)
        } catch {
          return []
        }
      })
      .filter((rule) => {
        if (!('selectorText' in rule) || !('style' in rule)) return false
        try {
          return element.matches(rule.selectorText) && /color|background/i.test(rule.style.cssText)
        } catch {
          return false
        }
      })
      .map((rule) => ({ selector: rule.selectorText, declarations: rule.style.cssText }))
      .slice(-10)
    return {
      color: style.color,
      background: style.backgroundColor,
      disabled: element.disabled,
      matchesDisabled: element.matches(':disabled'),
      ariaDisabled: element.getAttribute('aria-disabled'),
      className: element.className,
      tagName: element.tagName,
      hover: element.matches(':hover'),
      matchedRules,
      destructiveToken: style.getPropertyValue('--destructive').trim(),
      theme: document.querySelector('.app-frame')?.getAttribute('data-theme'),
      ratio: (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05),
    }
  })
}

function attachPageDiagnostics(page, pageErrors, consoleErrors) {
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
}

async function assertAccessibleNames(page, surface, checks) {
  const session = await page.context().newCDPSession(page)
  try {
    const { nodes } = await session.send('Accessibility.getFullAXTree')
    const interactiveRoles = new Set([
      'button',
      'switch',
      'textbox',
      'searchbox',
      'combobox',
      'checkbox',
      'radio',
      'link',
      'menuitem',
      'menuitemradio',
      'tab',
      'option',
      'spinbutton',
      'slider',
    ])
    const interactiveNodes = nodes.filter(
      (node) => !node.ignored && interactiveRoles.has(node.role?.value),
    )
    const unnamedNodes = interactiveNodes
      .filter((node) => !node.name?.value?.trim())
      .map((node) => ({ role: node.role?.value, backendDOMNodeId: node.backendDOMNodeId }))
    assert.deepEqual(
      unnamedNodes,
      [],
      `${surface} has interactive accessibility nodes without names`,
    )
    const check = { surface, interactiveNodeCount: interactiveNodes.length, unnamedNodeCount: 0 }
    checks.push(check)
    return check
  } finally {
    await session.detach()
  }
}

async function waitForCdp(port, process, logs) {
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

async function reserveDebugPort() {
  const portServer = require('node:net').createServer()
  await new Promise((resolve, reject) => {
    portServer.once('error', reject)
    portServer.listen(0, '127.0.0.1', resolve)
  })
  const port = portServer.address().port
  await new Promise((resolve, reject) =>
    portServer.close((error) => (error ? reject(error) : resolve())),
  )
  return port
}

async function waitForTauriPage(browser, process, logs, isDevMode) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error(`Tauri exited before its UI loaded.\n${logs.slice(-20).join('')}`)
    }
    const page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => isOneSyncPageUrl(candidate.url(), isDevMode))
    if (page) return page
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for the Tauri UI page.\n${logs.slice(-20).join('')}`)
}

async function waitForExit(process, timeoutMs = 10_000) {
  if (process.exitCode !== null || process.signalCode !== null) return true
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), timeoutMs)
    process.once('exit', () => {
      clearTimeout(timeout)
      resolve(true)
    })
  })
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
  peakWorkingSetBytes = [long](($processes | Measure-Object -Property PeakWorkingSet64 -Sum).Sum)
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

async function waitForCopies(destinationDirectory, expectedCount) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    if (
      fs.existsSync(destinationDirectory) &&
      fs.readdirSync(destinationDirectory).length >= expectedCount
    )
      return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(
    `Only ${fs.existsSync(destinationDirectory) ? fs.readdirSync(destinationDirectory).length : 0} of ${expectedCount} isolated sync files were copied before the timeout.`,
  )
}

async function openHistoryDeletion(page) {
  await page.getByRole('button', { name: 'History actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Clear history', exact: true }).click()
}

async function setAppTheme(page, preference) {
  const navItems = page.locator('.primary-nav .onesync-nav-item')
  const currentPageTitle = (await page.locator('.topbar h1').innerText()).trim()
  const currentIndex = await navItems.evaluateAll(
    (items, title) => items.findIndex((item) => item.textContent?.trim() === title),
    currentPageTitle,
  )
  await navItems.nth(3).click()
  const themeDropdown = page.locator('.settings-page [data-slot=select-trigger]').first()
  await themeDropdown.click()
  await page
    .getByRole('option')
    .nth(preference === 'dark' ? 2 : 1)
    .click()
  await page.locator(`.app-frame[data-theme="${preference}"]`).waitFor()
  if (currentIndex >= 0 && currentIndex !== 3) await navItems.nth(currentIndex).click()
}

async function adjustAppPageScroll(page, delta) {
  return page.locator('.page-content').evaluate((scroller, scrollDelta) => {
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    scroller.scrollTop = Math.max(0, Math.min(maxScroll, scroller.scrollTop + scrollDelta))
    scroller.dispatchEvent(new Event('scroll'))
    return {
      scrollTop: Math.round(scroller.scrollTop),
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      maxScroll,
    }
  }, delta)
}

async function run() {
  if (process.platform !== 'win32') {
    throw new Error('The native Tauri UI smoke requires Windows WebView2.')
  }
  const autostartBaseline = assertNoExistingAutostart()
  fs.mkdirSync(evidenceDirectory, { recursive: true })
  appDataParent = fs.mkdtempSync(path.join(os.tmpdir(), 'onesync-native-ui-'))
  portableDirectory = path.join(appDataParent, 'portable')
  legacyDirectory = path.join(appDataParent, 'onesync')
  legacySettingsPath = path.join(legacyDirectory, 'settings.json')
  legacyHistoryPath = path.join(legacyDirectory, 'history.json')
  unrecordedFilePath = path.join(appDataParent, 'unrecorded.txt')
  legacySourceDirectory = path.join(appDataParent, 'legacy-source')
  legacyDestinationDirectory = path.join(appDataParent, 'legacy-destination')

  let activeTauriProcess
  let secondInstanceProcess
  let browser
  let cleanupError
  let launchToOverviewMs
  let aboutNavigationMs
  let settingsNavigationMs
  let historyNavigationMs
  let historyMaxRowRenderMs = null
  let historyMaxRowDomNodes = null
  let historySpaciousTextMetrics = null
  let historyScrollSizing = null
  let historyStatusBadgeFontSize = null
  let historyKeyboardSortPassed = false
  let historyMediumLayoutPassed = false
  let watcherStopStartChurnPassed = false
  let collapsedNavigationLayout
  let idleProcessTreeMemory
  let postSyncProcessTreeMemory = null
  let firstProcessClosedCleanly
  const accessibilityTreeChecks = []
  let portableExecutable = null
  let isDevMode
  const runScenario = async () => {
    fs.mkdirSync(evidenceDirectory, { recursive: true })
    fs.mkdirSync(legacyDirectory, { recursive: true })
    fs.mkdirSync(legacySourceDirectory, { recursive: true })
    fs.mkdirSync(legacyDestinationDirectory, { recursive: true })
    fs.mkdirSync(path.join(appDataParent, 'Local'), { recursive: true })
    legacySettingsBytes = Buffer.from(
      JSON.stringify({
        theme: 'light',
        language: 'en',
        syncs: [
          {
            id: 'legacy-profile-1',
            name: 'Migrated profile',
            source: legacySourceDirectory,
            destination: legacyDestinationDirectory,
            mode: 'one-way',
            includeSubfolders: true,
            exclusions: '',
            includePatterns: '',
            maxFileSizeMB: 0,
            includeHidden: false,
            conflictPolicy: 'newest',
            compareMode: 'fast',
            autoStart: false,
            maxConcurrentFiles: 4,
          },
        ],
      }),
    )
    fs.writeFileSync(legacySettingsPath, legacySettingsBytes)
    fs.writeFileSync(legacyHistoryPath, legacyHistoryBytes)
    fs.writeFileSync(unrecordedFilePath, 'not a recorded sync result')
    console.log('[native-ui] isolated fixtures ready')

    const configuredPortableExecutable = process.env.ONESYNC_PORTABLE_EXE_PATH
    isDevMode = !configuredPortableExecutable
    if (configuredPortableExecutable) {
      fs.mkdirSync(portableDirectory, { recursive: true })
      portableExecutable = path.join(portableDirectory, path.basename(configuredPortableExecutable))
      fs.copyFileSync(configuredPortableExecutable, portableExecutable)
      fs.copyFileSync(
        path.join(path.dirname(configuredPortableExecutable), 'OneSyncPortable.flag'),
        path.join(portableDirectory, 'OneSyncPortable.flag'),
      )
    }

    const debugPort = await reserveDebugPort()
    console.log(`[native-ui] reserved WebView2 debug port ${debugPort}`)

    const env = { ...process.env }
    delete env.ONESYNC_PORTABLE_EXECUTABLE_DIR
    delete env.PORTABLE_EXECUTABLE_DIR
    if (isDevMode) env.ONESYNC_TEST_PORTABLE_EXECUTABLE_DIR = portableDirectory
    else delete env.ONESYNC_TEST_PORTABLE_EXECUTABLE_DIR
    env.APPDATA = appDataParent
    env.LOCALAPPDATA = path.join(appDataParent, 'Local')
    // WebView2 can use a Known Folder profile instead of the LOCALAPPDATA environment
    // variable. Give both test launch modes an explicit per-fixture browser profile.
    const isolatedWebViewDataDirectory = path.join(appDataParent, 'webview-data')
    env.WEBVIEW2_USER_DATA_FOLDER = isolatedWebViewDataDirectory
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${debugPort}`

    const cliEntry = isDevMode
      ? require.resolve('@tauri-apps/cli', { paths: [appDirectory] })
      : null
    const cliPath = cliEntry ? path.join(path.dirname(cliEntry), 'tauri.js') : null
    const launchCommand = portableExecutable || process.execPath
    let launchArgs = []
    if (isDevMode) {
      const tauriTestConfigPath = path.join(appDataParent, 'tauri-test-config.json')
      fs.writeFileSync(
        tauriTestConfigPath,
        JSON.stringify(
          {
            ...(process.argv.includes('--prebuilt-remote') && {
              build: { beforeDevCommand: 'npm run dev' },
            }),
            app: {
              appDirectoriesOverride: {
                localData: isolatedWebViewDataDirectory,
              },
            },
          },
          null,
          2,
        ),
      )
      console.log(`[native-ui] isolated WebView2 data directory: ${isolatedWebViewDataDirectory}`)
      launchArgs = [cliPath, 'dev', '--config', tauriTestConfigPath]
      if (process.argv.includes('--prebuilt-remote')) launchArgs.push('--no-watch')
    }
    const launchStartedAt = performance.now()
    const tauriProcess = spawn(launchCommand, launchArgs, {
      cwd: portableExecutable ? path.dirname(portableExecutable) : appDirectory,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    activeTauriProcess = tauriProcess
    console.log(`[native-ui] Tauri ${isDevMode ? 'dev' : 'portable'} process started`)
    const logs = []
    tauriProcess.stdout.on('data', (data) => logs.push(data.toString()))
    tauriProcess.stderr.on('data', (data) => logs.push(data.toString()))

    await waitForCdp(debugPort, tauriProcess, logs)
    console.log('[native-ui] WebView2 CDP connected')
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`)
    let page = await waitForTauriPage(browser, tauriProcess, logs, isDevMode)
    const pageErrors = []
    const pageConsoleErrors = []
    attachPageDiagnostics(page, pageErrors, pageConsoleErrors)
    console.log(JSON.stringify({ nativeUiPage: page.url(), title: await page.title() }))

    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    const nativeWindowBaseline = await readNativeWindowGeometry(page)
    if (process.argv.includes('--desktop-focus-smoke')) {
      const sharp = require(path.join(repositoryDirectory, 'node_modules/sharp'))
      const samples = []
      const captures = []
      const luminance = (rgb) =>
        rgb
          .map((value) => {
            const channel = value / 255
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
          })
          .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
      const contrast = (a, b) => {
        const ca = luminance(a)
        const cb = luminance(b)
        return (Math.max(ca, cb) + 0.05) / (Math.min(ca, cb) + 0.05)
      }
      const metrics = (control) =>
        control.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect()
          const style = getComputedStyle(node)
          const svg = node.querySelector('svg').getBoundingClientRect()
          return {
            x,
            y,
            width,
            height,
            icon: [svg.x, svg.y, svg.width, svg.height],
            backgroundClip: style.backgroundClip,
            outline: [style.outlineWidth, style.outlineStyle, style.outlineOffset],
            shadow: style.boxShadow,
            focus: node.matches(':focus-visible'),
            hover: node.matches(':hover'),
          }
        })
      const frame = async (name) => {
        const file = `${evidenceId}-desktop-focus-${name}.png`
        const screenshot = await page.screenshot({
          path: path.join(evidenceDirectory, file),
          animations: 'disabled',
          scale: 'css',
        })
        captures.push(file)
        const { data, info } = await sharp(screenshot).raw().toBuffer({ resolveWithObject: true })
        return (x, y) => {
          const start = (Math.round(y) * info.width + Math.round(x)) * info.channels
          return Array.from(data.subarray(start, start + 3))
        }
      }
      const focus = async (control) => {
        await page.keyboard.press('Tab')
        await control.focus()
        await control.evaluate((node) =>
          Promise.all(node.getAnimations().map((animation) => animation.finished.catch(() => {}))),
        )
        const shape = await metrics(control)
        assert.equal(shape.focus, true)
        assert.deepEqual(shape.outline, ['2px', 'solid', '-3px'])
        assert.equal(shape.shadow, 'none')
        return shape
      }
      const measuredFocus = async (name, control) => {
        const shape = await focus(control)
        const pixel = await frame(name)
        const { x, y, width, height } = shape
        // A single inset outline lies near each outer edge, with fill pixels
        // both inside the control edge and inward of the outline.
        const edges = [
          [x + 10, y, 0, 1],
          [x + 10, y + height - 1, 0, -1],
          [x, y + 11, 1, 0],
          [x + width - 1, y + 11, -1, 0],
        ]
        const contrastByEdge = edges.map(([px, py, dx, dy]) =>
          Math.max(
            ...[1, 2, 3, 4].map((step) =>
              contrast(pixel(px + 6 * dx, py + 6 * dy), pixel(px + step * dx, py + step * dy)),
            ),
          ),
        )
        assert.ok(
          contrastByEdge.every((value) => value >= 3),
          JSON.stringify({ name, shape, contrastByEdge }),
        )
        samples.push({ name, shape, contrastByEdge })
        return { shape, fill: pixel(x + 8, y + 8) }
      }
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme, forcedColors: 'none' })
        await page.locator(`.app-frame[data-theme=${theme}]`).waitFor()
        for (const [width, height] of [
          [1180, 780],
          [320, 360],
        ]) {
          await setSimulatedWebViewViewport(page, { width, height })
          for (const [index, controlName] of ['minimize', 'maximize', 'close'].entries()) {
            const control = page.locator('.window-control').nth(index)
            const idle = await metrics(control)
            assert.equal(Math.round(idle.width), width === 320 ? 40 : 44)
            assert.equal(idle.y, 0)
            assert.equal(Math.round(idle.height), 39)
            await control.hover()
            await control.evaluate((node) =>
              Promise.all(
                node.getAnimations().map((animation) => animation.finished.catch(() => {})),
              ),
            )
            const shape = await metrics(control)
            assert.equal(shape.backgroundClip, 'border-box')
            assert.deepEqual(shape.icon, idle.icon)
            const name = `${theme}-${width}-${controlName}-hover`
            const pixel = await frame(name)
            const { x, y, width: w, height: h } = shape
            const fill = pixel(x + 8, y + 8)
            const edges = [
              pixel(x + 8, y),
              pixel(x, y + 8),
              pixel(x + w - 1, y + 8),
              pixel(x + 8, y + h - 1),
            ]
            assert.ok(
              edges.every((edge) => edge.every((color, i) => color === fill[i])),
              JSON.stringify({ name, fill, edges }),
            )
            if (controlName !== 'maximize') assert.equal(shape.hover, true, name)
            if (shape.hover) assert.notDeepEqual(fill, pixel(x - 3, y + 8), name)
            assert.notDeepEqual(pixel(x + 8, y + h), fill, 'Titlebar separator must not be covered')
            samples.push({ name, shape, fill, edges })
            if (controlName === 'maximize') {
              await page.mouse.move(width / 2, 140)
              await control.evaluate((node) => node.classList.add('is-hovered'))
              const nativePaint = await frame(`${theme}-${width}-snap-hover-class`)
              assert.deepEqual(nativePaint(x + 8, y), nativePaint(x + 8, y + 8))
              assert.notDeepEqual(nativePaint(x + 8, y), nativePaint(x - 3, y))
              await control.evaluate((node) => node.classList.remove('is-hovered'))
            }
            // Close retains a visible focus cue on its red fill as well as when idle.
            if (controlName !== 'close') await page.mouse.move(width / 2, 140)
            const focused = await measuredFocus(`${theme}-${width}-${controlName}-focus`, control)
            if (controlName === 'close') {
              assert.equal(focused.shape.hover, true)
              assert.deepEqual(focused.fill, fill, 'Close should keep the hover fill while focused')
            }
            await control.evaluate((node) => node.blur())
            await page.mouse.move(width / 2, 140)
          }
        }
        const nav = page.locator('.primary-nav')
        const about = nav.getByRole('button', { name: 'About', exact: true })
        const scrollable = await nav.evaluate((node) => node.scrollWidth > node.clientWidth)
        assert.equal(scrollable, true)
        await measuredFocus(`${theme}-320-sidebar-focus`, about)
        await about.evaluate((node) => node.blur())
      }
      await page.emulateMedia({ forcedColors: 'active' })
      assert.equal(await page.evaluate(() => matchMedia('(forced-colors: active)').matches), true)
      await measuredFocus('forced-320-close-focus', page.locator('.window-control--close'))
      await measuredFocus(
        'forced-320-sidebar-focus',
        page.locator('.primary-nav button[value="about"]'),
      )
      const readFocus = (control) =>
        control.evaluate((node) => {
          const css = getComputedStyle(node)
          return [node.matches(':focus-visible'), css.outlineStyle, css.outlineWidth]
        })
      for (const forcedColors of ['none', 'active']) {
        await page.emulateMedia({ forcedColors })
        await page.locator('.primary-nav button[value=profiles]').press('Enter')
        await page.getByRole('button', { name: 'Add profile', exact: true }).press('Enter')
        for (const name of ['Basics', 'Advanced']) {
          await page.getByRole('tab', { name, exact: true }).press('Enter')
          await page.keyboard.press('Tab')
          const pane = page.getByRole('tabpanel', { name, exact: true })
          assert.deepEqual(await readFocus(pane), [true, 'solid', '2px'], name + ' panel focus')
        }
        await page.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
      }
      await page.locator('.primary-nav button[value=settings]').press('Enter')
      const themeControl = page.getByRole('combobox', { name: 'Theme', exact: true })
      await themeControl.focus()
      assert.deepEqual(await readFocus(themeControl), [true, 'solid', '2px'])
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(pageConsoleErrors, [])
      const result = {
        result: 'passed',
        suite: 'desktop-focus-smoke',
        isDevMode,
        samples,
        captures,
      }
      fs.writeFileSync(evidencePath, JSON.stringify(result, null, 2) + '\n')
      console.log(
        JSON.stringify({
          result: result.result,
          samples: samples.length,
          captures,
          evidence: evidencePath,
        }),
      )
      await Promise.allSettled([
        page.waitForEvent('close', { timeout: 5_000 }),
        page.evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }),
        ),
      ])
      return
    }
    if (
      process.argv.includes('--desktop-workspace-layout') ||
      process.argv.includes('--desktop-page-continuity')
    ) {
      const baseline = process.argv.includes('--layout-baseline')
      const { readWindowsWorkAreas, setCenteredViewport } = require('../wdio/viewport.cjs')
      const matrix = [
        [320, 360],
        [958, 780],
        [1180, 780],
      ]
      const measurements = []
      const captures = []
      await page.emulateMedia({ colorScheme: 'light' })
      await page.evaluate(
        (sourcePath) => window.__TAURI_INTERNALS__.invoke('import_legacy_settings', { sourcePath }),
        legacySettingsPath,
      )
      await page.reload()
      const nav = page.locator('.primary-nav')
      await nav.getByRole('button', { name: 'History', exact: true }).click()
      const table = page.locator('.history-table-scroll')
      await table.locator('tbody tr').first().waitFor()
      const measure = () =>
        page.evaluate(() => {
          const box = (element) => element?.getBoundingClientRect()
          const heading = box(document.querySelector('h1'))
          const search = box(document.querySelector('.history-toolbar__search'))
          const table = document.querySelector('.history-table-scroll')
          const viewport = box(table)
          const tableHeading = box(table.querySelector('thead'))
          const rows = [...table.querySelectorAll('tbody tr')].map(box)
          const sidebar = box(document.querySelector('.app-sidebar'))
          return {
            width: innerWidth,
            height: innerHeight,
            heading: heading?.toJSON(),
            search: search?.toJSON(),
            tableTop: viewport.top,
            tableHeight: table.clientHeight,
            headerHeight: tableHeading.height,
            firstRowHeight: rows[0]?.height ?? null,
            tableWidth: table.clientWidth,
            tableScrollWidth: table.scrollWidth,
            visibleRows: rows.filter(
              (row) =>
                row.top >= tableHeading.bottom - 1 &&
                row.bottom <= viewport.top + table.clientHeight + 1,
            ).length,
            fileWidth: box(table.querySelector('th[data-history-column="file"]')).width,
            sidebarWidth: sidebar.width,
            captionHeight: box(document.querySelector('.app-titlebar')).height,
            rootOverflow: document.documentElement.scrollWidth - innerWidth,
          }
        })
      const capture = async (name) => {
        const file = evidenceId + '-workspace-' + name + '.png'
        await page.screenshot({ path: path.join(evidenceDirectory, file), animations: 'disabled' })
        captures.push(file)
      }
      const resize = async (width, height) => {
        if (portableExecutable) {
          const runNative = (operation, target) => {
            const result = spawnSync(
              'powershell.exe',
              [
                '-NoProfile',
                '-NonInteractive',
                '-File',
                path.join(appDirectory, 'wdio', 'viewport-win32.ps1'),
              ],
              {
                env: {
                  ...process.env,
                  ONESYNC_WDIO_NATIVE_EXE: portableExecutable,
                  ONESYNC_WDIO_NATIVE_RECT_OP: operation,
                  ONESYNC_WDIO_NATIVE_RECT: JSON.stringify(target ?? null),
                },
                encoding: 'utf8',
                timeout: 10000,
                windowsHide: true,
              },
            )
            assert.equal(result.status, 0, result.stderr)
            return JSON.parse(result.stdout)
          }
          const driver = {
            execute: (fn) => page.evaluate(fn),
            waitUntil: async (fn, { timeout, interval }) => {
              const deadline = Date.now() + timeout
              while (Date.now() < deadline) {
                if (await fn()) return
                await new Promise((resolve) => setTimeout(resolve, interval))
              }
              throw new Error('Native viewport did not settle')
            },
          }
          assert.equal(
            await setCenteredViewport(driver, readWindowsWorkAreas(), width, height, {
              native: { get: () => runNative('get'), move: (target) => runNative('move', target) },
            }),
            true,
          )
        } else {
          await setSimulatedWebViewViewport(page, { width, height })
        }
      }
      if (process.argv.includes('--desktop-page-continuity')) {
        const settings = page.locator('.settings-page')
        const measurements = []
        const navigate = async (route) => {
          await adjustAppPageScroll(page, -100000)
          await nav.getByRole('button', { name: route, exact: true }).click()
          await page.getByRole('heading', { level: 1, name: route, exact: true }).waitFor()
        }
        for (const [width, height] of matrix) {
          await resize(width, height)
          for (const theme of ['light', 'dark']) {
            await navigate('Settings')
            const themeSelect = settings.getByRole('combobox', { name: 'Theme', exact: true })
            await themeSelect.click()
            await page
              .getByRole('option')
              .nth(theme === 'dark' ? 2 : 1)
              .click()
            await page.locator('.app-frame[data-theme="' + theme + '"]').waitFor()
            for (const route of ['Overview', 'Profiles', 'History', 'Settings', 'About']) {
              await navigate(route)
              const headerSurface = await require('./page-header-contract.cjs').verifyPageHeader(
                page.locator('.topbar').first(),
                '.app-frame',
              )
              const borders = {
                Profiles: [['.profiles-pagination', 'bottom', '0px']],
                Settings: [
                  ['.settings-section:first-of-type', 'top', '0px'],
                  ['.settings-section ~ .settings-section', 'top', '0px'],
                  ['.settings-section + .settings-section', 'top', '1px', '::before'],
                ],
                About: [
                  ['.about-details', 'top', '0px'],
                  ['.about-details', 'bottom', '1px'],
                  ['.about-release-notes h3', 'bottom', '0px'],
                  ['.about-release-notes > ol > li + li', 'top', '1px'],
                ],
              }[route]
              const pageBorders = borders
                ? await require('./page-header-contract.cjs').verifyBorders(page, borders)
                : {}
              if (route === 'Settings') {
                const appearance = settings.getByRole('region', { name: 'Appearance' })
                assert.equal(
                  await appearance.getByRole('combobox').count(),
                  3,
                  'Theme, language and formatting share one section',
                )
                const themeControl = appearance.getByRole('combobox', {
                  name: 'Theme',
                  exact: true,
                })
                assert.equal(
                  Math.round((await themeControl.boundingBox()).height),
                  width <= 760 ? 40 : 32,
                )
              }
              if (route === 'Profiles' && width === 320) {
                const actions = await page
                  .locator('.profile-page-actions button')
                  .evaluateAll((buttons) =>
                    buttons.map((button) => {
                      const { top, height } = button.getBoundingClientRect()
                      return { top, height }
                    }),
                  )
                assert.equal(actions.length, 3)
                assert.ok(
                  Math.abs(actions[0].top - actions[1].top) < 1,
                  'Start and Pause share a row at 320px',
                )
                assert.ok(
                  actions.every(({ height }) => height >= 40),
                  'Action targets keep their height',
                )
              }
              if (route === 'About') {
                assert.equal(
                  await page
                    .locator('.about-identity')
                    .getByRole('button', { name: /sync guide/i })
                    .count(),
                  1,
                )
                const releaseHeadingGaps = await page
                  .locator('.about-release-meta')
                  .evaluateAll((rows) =>
                    rows.map(
                      (row) =>
                        row.nextElementSibling.getBoundingClientRect().top -
                        row.getBoundingClientRect().bottom,
                    ),
                  )
                assert.ok(releaseHeadingGaps.length > 0)
                assert.ok(
                  releaseHeadingGaps.every((gap) => gap >= 0 && gap <= 8),
                  'Long notes do not separate the heading from its version',
                )
              }
              const bounds = await page.locator('main').evaluate((p) => ({
                contentWidth: p.clientWidth,
                scrollWidth: p.scrollWidth,
                documentWidth: document.documentElement.scrollWidth,
                viewportWidth: innerWidth,
              }))
              assert.ok(
                bounds.scrollWidth <= bounds.contentWidth + 1,
                JSON.stringify({ route, ...bounds }),
              )
              assert.equal(bounds.documentWidth, bounds.viewportWidth)
              measurements.push({
                width,
                height,
                theme,
                route,
                ...bounds,
                headerSurface,
                pageBorders,
              })
              if (width !== 958)
                await capture('continuity-' + route.toLowerCase() + '-' + width + '-' + theme)
              if (route === 'About' && width === 320 && theme === 'dark') {
                const help = page.locator('.about-brand .onesync-help-button')
                await help.press('Enter')
                const surface = page.locator('.onesync-help-popover')
                await surface.waitFor()
                await surface.evaluate(async (node) => {
                  await Promise.allSettled(
                    node.getAnimations().map((animation) => animation.finished),
                  )
                })
                const styles = await surface.evaluate((node) => ({
                  surfaceOverflow: getComputedStyle(node).overflow,
                  innerOverflow: getComputedStyle(node.querySelector('.onesync-help-scroll'))
                    .overflowY,
                  arrowWidth: node.querySelector('[data-onesync-arrow]').getBoundingClientRect()
                    .width,
                }))
                assert.deepEqual(styles, {
                  surfaceOverflow: 'visible',
                  innerOverflow: 'auto',
                  arrowWidth: 10,
                })
                await capture('continuity-help-arrow-320-dark')
                await page.keyboard.press('Escape')
                await surface.waitFor({ state: 'hidden' })
                await page.waitForFunction(() =>
                  document.activeElement?.matches('.about-brand .onesync-help-button'),
                )
              }
            }
          }
        }
        await resize(320, 360)
        await navigate('Profiles')
        const profileSearch = page.locator('.profile-list-controls input')
        await profileSearch.fill('zz-no-continuity-profile-zz')
        await page.locator('.profiles-page .profile-search-empty').waitFor()
        await capture('continuity-profiles-filtered-320-dark')
        await navigate('About')
        const guideTrigger = page
          .locator('.about-identity')
          .getByRole('button', { name: /sync guide/i })
        await guideTrigger.click()
        const guide = page.locator('.about-guide-dialog')
        await guide.waitFor()
        assert.ok((await guide.getByRole('button').count()) > 0)
        await capture('continuity-guide-320-dark')
        await page.keyboard.press('Escape')
        await guide.waitFor({ state: 'hidden' })
        await navigate('Settings')
        await settings.getByRole('combobox', { name: 'Language', exact: true }).click()
        await page.getByRole('option', { name: 'Tiếng Việt', exact: true }).click()
        await page.getByRole('heading', { name: 'Cài đặt', exact: true }).waitFor()
        await page.getByRole('heading', { name: 'Khởi động và thông báo', exact: true }).waitFor()
        await adjustAppPageScroll(page, -100000)
        await capture('continuity-settings-320-vi-dark')
        const vnTab = page.locator('.primary-nav .onesync-nav-item[value="history"]')
        await adjustAppPageScroll(page, -100000)
        await vnTab.click()
        const filterTrigger = page
          .locator('.history-toolbar .onesync-table-action-panel__trigger')
          .first()
        await filterTrigger.press('Enter')
        const filterX = page.locator(
          '.onesync-table-action-panel__dialog .onesync-dialog-close-button',
        )
        await filterX.waitFor()
        await filterX.evaluate(async (node) => {
          const dialog = node.closest('[role="dialog"]')
          await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished))
        })
        await page.keyboard.press('Tab')
        await filterX.focus()
        const closeShape = await filterX.boundingBox()
        assert.equal(Math.round(closeShape.width), 40)
        assert.equal(Math.round(closeShape.height), 40)
        await capture('continuity-filter-close-320-vi-dark')
        await filterX.press('Enter')
        await filterX.waitFor({ state: 'hidden' })
        await page.waitForFunction(() =>
          document.activeElement?.matches('.history-toolbar .onesync-table-action-panel__trigger'),
        )
        await capture('continuity-filter-focus-return-320-vi-dark')
        const result = {
          suite: 'desktop-page-continuity',
          resizeMode: portableExecutable ? 'win32' : 'simulated-webview',
          measurements,
          captures,
        }
        fs.writeFileSync(evidencePath, JSON.stringify(result, null, 2) + '\n')
        console.log(JSON.stringify({ ...result, evidence: evidencePath }))
        return
      }
      for (const [width, height] of matrix) {
        await resize(width, height)
        await page.waitForFunction(() => {
          const frame = document.querySelector('.app-frame')
          const history = document.querySelector('.history-page')
          const compact = history.getBoundingClientRect().width < 760
          return !frame.getAnimations().length && history.dataset.historyCompact === String(compact)
        })
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        const metric = await measure()
        measurements.push(metric)
        await capture(width + '-light')
      }
      const result = {
        suite: 'desktop-workspace-layout',
        resizeMode: portableExecutable ? 'win32' : 'simulated-webview',
        baseline,
        measurements,
        captures,
      }
      fs.writeFileSync(evidencePath, JSON.stringify(result, null, 2) + '\n')
      console.log(JSON.stringify({ ...result, evidence: evidencePath }))
      if (!baseline) {
        for (const metric of measurements) {
          assert.ok(metric.visibleRows > 0, 'At least one entire result row at ' + metric.width)
          assert.ok(
            Math.abs(
              (metric.heading.top + metric.heading.bottom) / 2 -
                (metric.search.top + metric.search.bottom) / 2,
            ) < 3,
            'Heading and search share a row at ' + metric.width,
          )
          assert.equal(metric.rootOverflow, 0)
          assert.equal(metric.captionHeight, 40)
          assert.equal(metric.search.height, metric.width <= 760 ? 40 : 32)
        }
        assert.ok(measurements[1].sidebarWidth <= 72, 'A mid-width window gets an icon rail')
        await resize(320, 360)
        await page.getByRole('button', { name: 'Filter', exact: true }).press('Enter')
        const filter = page.getByRole('dialog', { name: 'Filter' })
        await filter.waitFor()
        await capture('filter-320')
        await filter.getByRole('button', { name: 'Close', exact: true }).click()
        await filter.waitFor({ state: 'hidden' })
        await table.evaluate((pane) => {
          pane.scrollTop = 140
          pane.dispatchEvent(new Event('scroll', { bubbles: true }))
        })
        assert.equal(await page.locator('.app-frame').getAttribute('data-scroll-hidden'), 'false')
        assert.equal(await nav.isVisible(), true)
        await resize(1180, 780)
        await page.getByRole('button', { name: 'History actions', exact: true }).press('Enter')
        await page.getByRole('menuitemradio', { name: 'Spacious' }).waitFor()
        await page.getByRole('menuitem', { name: 'Clear history', exact: true }).press('Enter')
        const confirmation = page.locator('.history-delete-surface')
        await confirmation.waitFor()
        await capture('delete-confirmation')
        await page.keyboard.press('Escape')
        await confirmation.waitFor({ state: 'hidden' })
        await page.waitForFunction(
          () => document.activeElement?.getAttribute('aria-label') === 'History actions',
        )
        await setAppTheme(page, 'dark')
        await page.locator('.history-table-scroll tbody tr').first().waitFor()
        await capture('wide-dark')
        const search = page.getByRole('searchbox', { name: 'Search history', exact: true })
        await search.fill('zz-no-workspace-layout-match-zz')
        await page.locator('.history-page [data-slot="empty"]').waitFor()
        await capture('empty-dark')
        await resize(320, 360)
        await capture('empty-320-dark')
        await search.fill('')
        await table.locator('tbody tr').first().waitFor()
        await capture('320-dark')
        await resize(1180, 780)
        await nav.getByRole('button', { name: 'Profiles', exact: true }).click()
        await page.locator('.profile-page-heading h1').waitFor()
        await page.getByText('Migrated profile', { exact: true }).first().waitFor()
        assert.equal(
          await page
            .locator('.profile-page-heading')
            .getByRole('button', { name: 'Add profile' })
            .count(),
          1,
        )
        const profileHeader = await page.locator('.profile-page-heading').evaluate((header) => {
          const title = header.querySelector('h1').getBoundingClientRect()
          const add = [...header.querySelectorAll('button')]
            .find((button) => button.textContent.trim() === 'Add profile')
            .getBoundingClientRect()
          return Math.abs((title.top + title.bottom - add.top - add.bottom) / 2)
        })
        assert.ok(profileHeader <= 2, 'Profiles title and Add profile should share a wide row')
        await capture('profiles-wide-dark')
        await resize(320, 360)
        await capture('profiles-320-dark')
        await resize(1180, 780)
        await nav.getByRole('button', { name: 'Overview', exact: true }).click()
        await page.locator('.dashboard-metrics').waitFor()
        const metrics = await page.locator('.dashboard-metrics').evaluate((element) => ({
          count: element.querySelectorAll('dt').length,
          height: element.getBoundingClientRect().height,
          rule: getComputedStyle(element).borderTopWidth,
        }))
        assert.equal(metrics.count, 4)
        assert.equal(metrics.rule, '1px')
        assert.ok(
          metrics.height < 100,
          'Overview metrics should be shorter than the previous 100 px cards',
        )
        await capture('overview-wide-dark')
        await setAppTheme(page, 'light')
        await capture('overview-wide-light')
        await nav.getByRole('button', { name: 'Settings', exact: true }).click()
        await page.getByRole('combobox', { name: 'Language', exact: true }).click()
        await page.getByRole('option', { name: 'Tiếng Việt', exact: true }).click()
        await nav.getByRole('button', { name: 'Lịch sử', exact: true }).click()
        await page.getByRole('heading', { name: 'Lịch sử', exact: true }).waitFor()
        await table.locator('tbody tr').first().waitFor()
        await resize(320, 360)
        await page.getByRole('button', { name: 'Thao tác lịch sử', exact: true }).waitFor()
        await page.waitForFunction(() => {
          const frame = document.querySelector('.app-frame')
          return (
            !frame.getAnimations().length &&
            document.querySelector('.history-page').dataset.historyCompact === 'true'
          )
        })
        await capture('320-vi-light')
        const vietnamese = await measure()
        assert.equal(vietnamese.rootOverflow, 0)
        assert.ok(vietnamese.visibleRows > 0, JSON.stringify(vietnamese))
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(pageConsoleErrors, [])
        fs.writeFileSync(evidencePath, JSON.stringify({ ...result, passed: true }, null, 2) + '\n')
      }
      await Promise.allSettled([
        page.waitForEvent('close', { timeout: 5000 }),
        page.evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }),
        ),
      ])
      return
    }
    if (process.argv.includes('--desktop-resize-smoke')) {
      assert.ok(
        fs.existsSync(isolatedWebViewDataDirectory) &&
          fs.readdirSync(isolatedWebViewDataDirectory).length > 0,
        'WebView2 must actually open its isolated temporary profile',
      )
      const desktopResize = {}
      const captures = []
      const navigate = async (name) => {
        await page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
        await page.getByRole('heading', { name, exact: true }).waitFor()
      }
      const { readWindowsWorkAreas, setCenteredViewport } = require('../wdio/viewport.cjs')
      const nativeResize = Boolean(portableExecutable)
      const workAreas = nativeResize ? readWindowsWorkAreas() : []
      const nativeCall = (operation, target) => {
        const invocation = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-File',
            path.join(appDirectory, 'wdio', 'viewport-win32.ps1'),
          ],
          {
            env: {
              ...process.env,
              ONESYNC_WDIO_NATIVE_EXE: portableExecutable,
              ONESYNC_WDIO_NATIVE_RECT_OP: operation,
              ONESYNC_WDIO_NATIVE_RECT: JSON.stringify(target ?? null),
            },
            encoding: 'utf8',
            timeout: 10_000,
            windowsHide: true,
          },
        )
        if (invocation.error) throw invocation.error
        assert.equal(invocation.status, 0, invocation.stderr)
        return JSON.parse(invocation.stdout)
      }
      const native = { get: () => nativeCall('get'), move: (target) => nativeCall('move', target) }
      const driver = {
        execute: (fn) => page.evaluate(fn),
        waitUntil: async (fn, { timeout, interval }) => {
          const deadline = Date.now() + timeout
          while (Date.now() < deadline) {
            if (await fn()) return
            await new Promise((resolve) => setTimeout(resolve, interval))
          }
          throw new Error('The native Desktop viewport did not settle')
        },
      }
      const resize = async (width, height) => {
        if (nativeResize) {
          assert.equal(
            await setCenteredViewport(driver, workAreas, width, height, { native }),
            true,
          )
        } else {
          await setSimulatedWebViewViewport(page, { width, height })
        }
      }
      const capture = async (name) => {
        const file = `${evidenceId}-desktop-resize-${name}.png`
        await page.screenshot({ path: path.join(evidenceDirectory, file), animations: 'disabled' })
        captures.push(file)
      }
      const overflow = (locator) =>
        locator.evaluate((node) => {
          const left = node.scrollLeft
          node.scrollLeft = 4000
          const maxLeft = node.scrollLeft
          node.scrollLeft = left
          return { clientWidth: node.clientWidth, scrollWidth: node.scrollWidth, maxLeft }
        })
      const track = (locator) =>
        locator.evaluate((node) => {
          const r = node.getBoundingClientRect()
          const root = node.closest('label')
          const x = r.left + r.width / 2
          const y = r.top + r.height / 2
          const hit = (dx, dy) => {
            const target = document.elementFromPoint(x + dx, y + dy)
            return node.contains(target)
          }
          return {
            width: Math.round(r.width),
            height: Math.round(r.height),
            labelHeight: root?.getBoundingClientRect().height ?? null,
            hit44: [
              [21, 0],
              [-21, 0],
              [0, 21],
              [0, -21],
            ].every(([dx, dy]) => hit(dx, dy)),
          }
        })
      const layoutAssert = (correct, message, actual) =>
        assert.ok(correct, `${message}: ${JSON.stringify(actual)}`)
      await page.emulateMedia({ colorScheme: 'light' })
      await page.locator('.app-frame[data-theme="light"]').waitFor()
      await resize(1180, 780)
      await page.evaluate(
        (sourcePath) => window.__TAURI_INTERNALS__.invoke('import_legacy_settings', { sourcePath }),
        legacySettingsPath,
      )
      await page.reload()
      await page.locator('.app-frame').waitFor()
      await navigate('Profiles')
      await page.getByText('Migrated profile', { exact: true }).first().waitFor()
      for (const width of [320, 321]) {
        await resize(width, 360)
        const geometry = await page.evaluate(() => {
          const root = document.scrollingElement
          const page = document.querySelector('.page-content')
          root.scrollLeft = 4000
          root.scrollTop = 4000
          page.scrollTop = 4000
          const snapshot = {
            width: innerWidth,
            height: innerHeight,
            rootClient: root.clientWidth,
            rootContent: root.scrollWidth,
            rootHeight: root.scrollHeight,
            rootLeft: root.scrollLeft,
            rootTop: root.scrollTop,
            paneScrollTop: page.scrollTop,
          }
          root.scrollTo(0, 0)
          page.scrollTo(0, 0)
          return snapshot
        })
        desktopResize[`profiles-${width}`] = geometry
        layoutAssert(
          geometry.width === width &&
            geometry.height === 360 &&
            geometry.rootLeft === 0 &&
            geometry.rootTop === 0 &&
            geometry.rootClient === geometry.rootContent &&
            geometry.paneScrollTop > 0,
          'Profiles should scroll only within its app pane',
          geometry,
        )
        await capture(`profiles-${width}x360`)
      }

      await resize(760, 650)
      await navigate('Settings')
      const setting = page.getByRole('switch', { name: 'Copy notifications', exact: true })
      await setting.scrollIntoViewIfNeeded()
      const settingTrack = (desktopResize.settingSwitch = await track(setting))
      layoutAssert(
        settingTrack.width === 32 && settingTrack.height === 20 && settingTrack.hit44,
        'A Settings Switch must retain its 32×20 track and 44px hit lane',
        settingTrack,
      )
      await capture('settings-switch-760')
      await page.locator('.page-content').evaluate((node) => node.scrollTo(0, 0))
      await resize(1180, 780)
      await navigate('Profiles')
      await page.getByRole('button', { name: 'Add profile', exact: true }).click()
      const profile = page.getByRole('dialog', { name: 'Create profile' })
      await profile.getByRole('tab', { name: 'Advanced', exact: true }).click()
      await resize(760, 650)
      const editorSwitch = profile.getByRole('switch', { name: 'Start automatically', exact: true })
      await editorSwitch.scrollIntoViewIfNeeded()
      const editorTrack = (desktopResize.editorSwitch = await track(editorSwitch))
      layoutAssert(
        editorTrack.width === 32 && editorTrack.height === 20 && editorTrack.labelHeight >= 44,
        'An editor Switch must retain its track and hit label',
        editorTrack,
      )
      const editorBefore = await editorSwitch.getAttribute('aria-checked')
      await profile
        .locator('label.onesync-check-label')
        .filter({ hasText: 'Start automatically' })
        .click()
      assert.notEqual(await editorSwitch.getAttribute('aria-checked'), editorBefore)
      await capture('profile-switch-760')
      await page.keyboard.press('Escape')
      await profile.waitFor({ state: 'detached' })

      await resize(1180, 780)
      await navigate('History')
      const history = page.locator(
        '.history-page[data-history-compact="false"] .history-table-scroll',
      )
      await history.locator('tbody tr').first().waitFor()
      const inheritedColumnWidths = await page.evaluate(() =>
        localStorage.getItem('onesync.ui.historyColumnWidths'),
      )
      assert.equal(
        inheritedColumnWidths,
        null,
        'The isolated WebView2 fixture must not inherit saved columns',
      )
      const file = history.locator('th[data-history-column="file"]')
      const inspectActivityInk = () =>
        history.evaluate((tableRoot) => {
          const cells = Array.from(
            tableRoot.querySelectorAll('tbody [data-history-column="activity"]'),
          )
          const cell = cells.reduce(
            (largest, candidate) =>
              (candidate.textContent?.length ?? 0) > (largest?.textContent?.length ?? 0)
                ? candidate
                : largest,
            null,
          )
          if (!cell || !cell.nextElementSibling) return null
          const range = document.createRange()
          range.selectNodeContents(cell)
          const bounds = cell.getBoundingClientRect()
          const nextLeft = cell.nextElementSibling.getBoundingClientRect().left
          const rightmostVisibleInk = Math.max(
            ...Array.from(range.getClientRects(), (fragment) => fragment.right),
          )
          return {
            length: cell.textContent.length,
            lines: range.getClientRects().length,
            rightmostVisibleInk,
            cellTextEnd: bounds.right - Number.parseFloat(getComputedStyle(cell).paddingRight),
            nextLeft,
          }
        })
      const checkActivityInk = async (name) => {
        const activity = (desktopResize[name] = await inspectActivityInk())
        layoutAssert(
          activity?.length >= 25 &&
            activity.lines > 1 &&
            activity.rightmostVisibleInk <= activity.cellTextEnd + 1 &&
            activity.rightmostVisibleInk < activity.nextLeft,
          'Actual rendered Activity text must wrap inside its own cell without painting into Size',
          activity,
        )
      }
      const wide = (desktopResize.historyWide = await history.evaluate((node) => {
        const tableContainer = node.querySelector('[data-slot="table-container"]')
        const table = node.querySelector('table')
        const sample = table.querySelector(
          'tbody [data-history-column="file"] .history-file-path-label',
        )
        const before = node.scrollLeft
        const innerBefore = tableContainer.scrollLeft
        node.scrollLeft = tableContainer.scrollLeft = 4000
        const pan = Math.max(node.scrollLeft, tableContainer.scrollLeft)
        node.scrollLeft = before
        tableContainer.scrollLeft = innerBefore
        return {
          clientWidth: node.clientWidth,
          tableWidth: table.getBoundingClientRect().width,
          pan,
          sampleLength: sample?.textContent?.length ?? 0,
          columns: table.querySelectorAll('thead th').length,
        }
      }))
      layoutAssert(
        wide.sampleLength >= 40 &&
          wide.columns === 6 &&
          wide.tableWidth >= 840 &&
          wide.tableWidth <= Math.max(wide.clientWidth, 840) + 2 &&
          (wide.tableWidth <= wide.clientWidth + 1 ? wide.pan === 0 : wide.pan > 0),
        'A long filename must not widen History; pan is needed only when the table overflows',
        wide,
      )
      await checkActivityInk('historyDefaultActivityInk')
      await capture('history-wide-long-name')
      const beforeResize = await file.evaluate((node) => node.getBoundingClientRect().width)
      await history
        .getByRole('separator', { name: 'Resize the File column', exact: true })
        .press('ArrowRight')
      const afterResize = await file.evaluate((node) => node.getBoundingClientRect().width)
      await page.reload()
      await page.locator('.app-frame').waitFor()
      await navigate('History')
      await file.waitFor()
      const restoredWidth = await file.evaluate((node) => node.getBoundingClientRect().width)
      await checkActivityInk('historyResizedActivityInk')
      desktopResize.historyResize = { beforeResize, afterResize, restoredWidth }
      layoutAssert(
        afterResize >= beforeResize + 12 && Math.abs(restoredWidth - afterResize) <= 1,
        'Keyboard resize should persist across reload',
        desktopResize.historyResize,
      )
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await resize(761, 650)
      const form = page.locator(
        '.onesync-table-action-panel__dialog .onesync-table-action-panel__content',
      )
      await page.locator('.history-page[data-history-compact="true"]').waitFor()
      if (!(await form.isVisible()))
        await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await form.waitFor()
      const filter = page.getByRole('dialog', { name: 'Filter' })
      await expandAdvancedHistoryFilters(filter)
      const search = filter.getByRole('searchbox', { name: 'Filter file path' })
      await search.fill('long filename')
      assert.equal(await search.evaluate((node) => document.activeElement === node), true)
      const filterWidth = (desktopResize.filter761 = await overflow(form))
      layoutAssert(
        filterWidth.clientWidth === filterWidth.scrollWidth && filterWidth.maxLeft === 0,
        'The 761px History filter must not pan horizontally',
        filterWidth,
      )
      await capture('history-filter-761')
      await page.keyboard.press('Escape')
      await filter.waitFor({ state: 'detached' })

      await openHistoryDeletion(page)
      const deletion = page.locator('.history-delete-surface')
      await resize(760, 650)
      const check = deletion.getByRole('checkbox', { name: 'Info', exact: true })
      await check.scrollIntoViewIfNeeded()
      const checkTrack = (desktopResize.historyDeleteCheckbox = await track(check))
      layoutAssert(
        checkTrack.width === 16 && checkTrack.height === 16 && checkTrack.labelHeight >= 44,
        'A History Checkbox must retain its 16×16 mark and hit label',
        checkTrack,
      )
      const checkBefore = await check.getAttribute('aria-checked')
      await deletion
        .locator('label.onesync-check-label')
        .filter({ hasText: /^Info$/ })
        .click()
      assert.notEqual(await check.getAttribute('aria-checked'), checkBefore)
      await capture('history-delete-checkbox-760')
      await page.keyboard.press('Escape')

      assert.deepEqual(pageErrors, [])
      assert.deepEqual(pageConsoleErrors, [])
      const result = {
        result: 'passed',
        suite: 'desktop-resize-smoke',
        isDevMode,
        resizeMode: nativeResize ? 'win32' : 'simulated-webview',
        isolatedWebViewProfile: true,
        desktopResize,
        captures,
      }
      fs.writeFileSync(evidencePath, JSON.stringify(result, null, 2) + '\n')
      console.log(JSON.stringify({ ...result, evidence: evidencePath }))
      await Promise.allSettled([
        page.waitForEvent('close', { timeout: 5_000 }),
        page.evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }),
        ),
      ])
      return
    }
    if (process.argv.includes('--desktop-layout-smoke')) {
      const desktopLayout = {}
      const regressions = []
      const captures = []
      const wide = { width: 1180, height: 780 }
      const short = { width: 320, height: 360 }
      const resize = async (viewport) => {
        await setSimulatedWebViewViewport(page, viewport)
        await page.waitForFunction(
          ({ width, height }) => innerWidth === width && innerHeight === height,
          viewport,
        )
      }
      const navigate = async (name) => {
        await page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
        await page.getByRole('heading', { name, exact: true }).waitFor()
      }
      const capture = async (name) => {
        const filename = `${evidenceId}-desktop-layout-${name}.png`
        await page.screenshot({
          path: path.join(evidenceDirectory, filename),
          animations: 'disabled',
        })
        captures.push(filename)
      }
      const check = (valid, message) => {
        if (!valid) regressions.push(message)
      }
      const inspectDialog = async (dialog) => {
        return dialog.evaluate((surface) => {
          const surfaceBounds = surface.getBoundingClientRect()
          const elements = [surface, ...surface.querySelectorAll('*')].filter(
            (node) => node.getClientRects().length > 0,
          )
          const regions = elements.flatMap((node) => {
            const style = getComputedStyle(node)
            if (!/auto|scroll/.test(style.overflowX + style.overflowY)) return []
            const bounds = node.getBoundingClientRect()
            const inlineEnd = bounds.left + node.clientLeft + node.clientWidth
            return [
              {
                name: node.getAttribute('data-slot') ?? String(node.className),
                client: [node.clientWidth, node.clientHeight],
                scroll: [node.scrollWidth, node.scrollHeight],
                horizontal:
                  /auto|scroll/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1,
                vertical:
                  /auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1,
                inlineOffenders: Array.from(node.querySelectorAll('*'))
                  .filter((child) => child.getBoundingClientRect().right > inlineEnd + 1)
                  .slice(0, 8)
                  .map((child) => child.getAttribute('data-slot') ?? String(child.className)),
              },
            ]
          })
          const buttons = [...surface.querySelectorAll('[data-slot="dialog-footer"] button')].map(
            (button) => {
              const bounds = button.getBoundingClientRect()
              const element = document.elementFromPoint(
                bounds.x + bounds.width / 2,
                bounds.y + bounds.height / 2,
              )
              return {
                name: button.textContent?.trim(),
                hit: button.contains(element),
                contained:
                  bounds.top >= surfaceBounds.top - 1 &&
                  bounds.bottom <= Math.min(surfaceBounds.bottom, innerHeight) + 1,
              }
            },
          )
          return { viewport: { width: innerWidth, height: innerHeight }, regions, buttons }
        })
      }
      const assertOverlay = async (name, dialog, { oneVertical = false } = {}) => {
        await dialog.waitFor()
        await dialog.evaluate((surface) =>
          Promise.all(
            surface.getAnimations().map((animation) => animation.finished.catch(() => {})),
          ),
        )
        const layout = (desktopLayout[name] = await inspectDialog(dialog))
        check(
          !layout.regions.some((region) => region.horizontal),
          `${name}: unexpected horizontal scrolling`,
        )
        check(
          layout.buttons.length > 0 &&
            layout.buttons.every((button) => button.hit && button.contained),
          `${name}: action clipped or cannot receive a pointer`,
        )
        if (oneVertical)
          check(
            layout.regions.filter((region) => region.vertical).length === 1,
            `${name}: expected a single vertical scroll region`,
          )
        await capture(name)
        return layout
      }
      const closeDialog = async (dialog) => {
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'detached' })
      }

      await page.emulateMedia({ colorScheme: 'light' })
      await page.locator('.app-frame[data-theme="light"]').waitFor()
      await resize(wide)
      await page.getByRole('button', { name: 'Add profile', exact: true }).click()
      const editor = page.getByRole('dialog', { name: 'Create profile' })
      await editor.getByRole('tab', { name: 'Advanced' }).click()
      await resize(short)
      const editorLayout = await assertOverlay('profile-advanced-short', editor, {
        oneVertical: true,
      })
      const cancelProfile = editor.getByRole('button', { name: 'Cancel', exact: true })
      const saveProfile = editor.getByRole('button', { name: 'Save profile', exact: true })
      await cancelProfile.focus()
      await page.keyboard.press('Tab')
      check(
        await saveProfile.evaluate((button) => button === document.activeElement),
        'Profile editor: Tab did not reach Save from Cancel',
      )
      if (editorLayout.buttons.every((button) => button.hit && button.contained)) {
        await cancelProfile.click()
        await editor.waitFor({ state: 'detached' })
      } else {
        await closeDialog(editor)
      }
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.locator('.app-frame[data-theme="dark"]').waitFor()
      await page.getByRole('button', { name: 'Add profile', exact: true }).click()
      await editor.getByRole('tab', { name: 'Advanced' }).click()
      await assertOverlay('profile-advanced-short-dark', editor, { oneVertical: true })
      await closeDialog(editor)
      await page.emulateMedia({ colorScheme: 'light' })
      await page.locator('.app-frame[data-theme="light"]').waitFor()

      await resize(wide)
      await navigate('Settings')
      const create = page.getByRole('button', { name: 'Create Administrator', exact: true })
      await create.click()
      const administrator = page.locator('#remote-admin-dialog')
      const wideAdmin = await assertOverlay('admin-create-wide', administrator)
      check(
        !wideAdmin.regions.some((region) => region.vertical),
        'admin-create-wide: unexpected vertical scrolling',
      )
      await resize(short)
      await assertOverlay('admin-create-short', administrator, { oneVertical: true })
      await resize(wide)
      await administrator
        .getByRole('textbox', { name: 'Administrator username', exact: true })
        .fill('layout.admin')
      await administrator.getByLabel('Password', { exact: true }).fill('LayoutFixturePassword987!')
      await administrator
        .getByLabel('Confirm password', { exact: true })
        .fill('LayoutFixturePassword987!')
      await administrator.getByRole('button', { name: 'Create Administrator', exact: true }).click()
      await administrator.waitFor({ state: 'detached' })
      await page.getByRole('button', { name: 'Reset password', exact: true }).click()
      await resize(short)
      await assertOverlay('admin-reset-short', administrator)
      await closeDialog(administrator)

      await resize(wide)
      await navigate('History')
      await resize(short)
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      const historyFilter = page.getByRole('dialog', { name: 'Filter' })
      await expandAdvancedHistoryFilters(historyFilter)
      await historyFilter
        .getByRole('searchbox', { name: 'Filter file path' })
        .fill('layout-fixture')
      await assertOverlay('history-filter-short', historyFilter, { oneVertical: true })
      await closeDialog(historyFilter)

      await resize(wide)
      await page.evaluate(
        (sourcePath) => window.__TAURI_INTERNALS__.invoke('import_legacy_settings', { sourcePath }),
        legacySettingsPath,
      )
      await navigate('Overview')
      await navigate('History')
      const wideTable = page.locator(
        '.history-page[data-history-compact="false"] .history-table-scroll',
      )
      await wideTable.locator('th[data-history-column="size"]').waitFor()
      const wideHistory = (desktopLayout['history-wide'] = {
        viewport: wide,
        columns: await wideTable.getByRole('columnheader').count(),
      })
      check(wideHistory.columns === 6, 'Wide History should retain its six separate columns')
      await capture('history-table-wide-light')
      for (const [width, colorScheme] of [
        [390, 'light'],
        [320, 'dark'],
      ]) {
        await page.emulateMedia({ colorScheme })
        await page.locator(`.app-frame[data-theme="${colorScheme}"]`).waitFor()
        await resize({ width, height: 844 })
        const compactTable = page.locator(
          '.history-page[data-history-compact="true"] .history-table-scroll',
        )
        await compactTable.getByRole('columnheader', { name: 'Details' }).waitFor()
        const dimensions = (desktopLayout[`history-${width}`] = await compactTable.evaluate(
          (scroll) => {
            const tableContainer = scroll.querySelector('[data-slot="table-container"]')
            const row = tableContainer.querySelector('tbody tr')
            const details = row.querySelector('[data-history-column="details"]')
            const detailsBounds = details.getBoundingClientRect()
            const scrollBounds = scroll.getBoundingClientRect()
            const button = details.querySelector('button')
            const buttonBounds = button.getBoundingClientRect()
            return {
              viewport: { width: innerWidth, height: innerHeight },
              clientWidth: scroll.clientWidth,
              scrollWidth: scroll.scrollWidth,
              tableClientWidth: tableContainer.clientWidth,
              tableScrollWidth: tableContainer.scrollWidth,
              tableWidth: Math.round(
                tableContainer.querySelector('table').getBoundingClientRect().width,
              ),
              detailsVisible:
                detailsBounds.right <=
                scrollBounds.left + scroll.clientLeft + scroll.clientWidth + 1,
              actionVisible:
                buttonBounds.left >= detailsBounds.left &&
                buttonBounds.right <= detailsBounds.right + 1,
            }
          },
        ))
        check(
          dimensions.clientWidth >= dimensions.scrollWidth - 1 &&
            dimensions.tableClientWidth >= dimensions.tableScrollWidth - 1 &&
            dimensions.detailsVisible &&
            dimensions.actionVisible,
          `History ${width}: details or action exceeded the compact table’s content width`,
        )
        await capture(`history-table-${width}-${colorScheme}`)
      }

      const result = {
        result: regressions.length ? 'failed' : 'passed',
        suite: 'desktop-layout-smoke',
        isDevMode,
        desktopLayout,
        captures,
        regressions,
        pageErrors,
        pageConsoleErrors,
      }
      desktopLayoutEvidence = result
      fs.writeFileSync(evidencePath, JSON.stringify(result, null, 2) + '\n')
      console.log(JSON.stringify({ ...result, evidence: evidencePath }))
      await Promise.allSettled([
        page.waitForEvent('close', { timeout: 5_000 }),
        page.evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }),
        ),
      ])
      assert.deepEqual(regressions, [])
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(pageConsoleErrors, [])
      return
    }
    if (process.argv.includes('--viewport-simulation-smoke')) {
      assertNativeWindowWithinWorkArea(nativeWindowBaseline)
      const observations = []
      for (const [width, height] of [
        [390, 844],
        [1180, 780],
        [1440, 1200],
        [1920, 780],
        [3840, 2160],
      ]) {
        await setSimulatedWebViewViewport(page, { width, height })
        const simulated = await readNativeWindowGeometry(page)
        assertSimulatedViewportWithoutNativeResize(nativeWindowBaseline, simulated, width, height)
        const navigation = page.getByRole('navigation')
        await navigation.getByRole('button', { name: 'About', exact: true }).click()
        await page.getByRole('heading', { name: 'About', exact: true }).waitFor()
        const filename = evidenceId + '-viewport-simulation-' + width + 'x' + height + '.png'
        const png = await page.screenshot({
          path: path.join(evidenceDirectory, filename),
          animations: 'disabled',
        })
        assert.equal(png.readUInt32BE(16), width, 'Screenshot width should match the renderer')
        assert.equal(png.readUInt32BE(20), height, 'Screenshot height should match the renderer')
        const pages = []
        for (const route of ['Overview', 'Profiles', 'History', 'Settings', 'About']) {
          await navigation.getByRole('button', { name: route, exact: true }).click()
          await page.getByRole('heading', { level: 1, name: route, exact: true }).waitFor()
          const widthCheck = await page.evaluate(() => ({
            viewport: innerWidth,
            document: document.documentElement.scrollWidth,
          }))
          assert.ok(
            widthCheck.document <= widthCheck.viewport + 1,
            JSON.stringify({ route, widthCheck }),
          )
          pages.push({ route, ...widthCheck })
        }
        observations.push({ ...simulated, screenshot: filename, pages })
      }
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(pageConsoleErrors, [])
      const result = {
        result: 'passed',
        suite: 'viewport-simulation-smoke',
        isDevMode,
        nativeWindowBaseline,
        simulatedViewports: observations,
      }
      desktopLayoutEvidence = result
      fs.writeFileSync(evidencePath, JSON.stringify(result, null, 2) + '\n')
      console.log(JSON.stringify({ ...result, evidence: evidencePath }))
      await Promise.allSettled([
        page.waitForEvent('close', { timeout: 5_000 }),
        page.evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }),
        ),
      ])
      return
    }
    if (process.argv.includes('--shadcn-smoke')) {
      const captures = []
      const desktopReview = {}
      const desktopSize = { width: 1180, height: 780 }
      const narrowSize = { width: 390, height: 844 }
      const capture = async (name) => {
        const file = `${evidenceId}-${name}.png`
        await page.screenshot({ path: path.join(evidenceDirectory, file), animations: 'disabled' })
        captures.push(file)
      }
      const navigate = async (name) => {
        await page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
        await page.getByRole('heading', { name, exact: true }).waitFor()
      }
      await setSimulatedWebViewViewport(page, { width: 1180, height: 780 })
      const desktopViewportGeometry = await readNativeWindowGeometry(page)
      assertSimulatedViewportWithoutNativeResize(
        nativeWindowBaseline,
        desktopViewportGeometry,
        1180,
        780,
      )
      await setSimulatedWebViewViewport(page, narrowSize)
      const mobileViewportGeometry = await readNativeWindowGeometry(page)
      assertSimulatedViewportWithoutNativeResize(
        nativeWindowBaseline,
        mobileViewportGeometry,
        narrowSize.width,
        narrowSize.height,
      )
      await setSimulatedWebViewViewport(page, desktopSize)
      await page.emulateMedia({ colorScheme: 'light' })
      await page.locator('.app-frame[data-theme="light"]').waitFor()
      await page.locator('.activity-section [data-slot="empty"]').waitFor()
      await capture('shadcn-overview-empty')
      const sidebarToggle = page.getByRole('button', { name: 'Collapse navigation' })
      const measureDesktopSidebar = () =>
        page.evaluate(() => {
          const sidebar = document.querySelector('.app-sidebar')
          const titlebar = document.querySelector('.app-titlebar')
          const toggle = titlebar.querySelector('.sidebar-collapse-toggle').getBoundingClientRect()
          const identity = titlebar.querySelector('.app-titlebar__identity').getBoundingClientRect()
          const controls = titlebar.querySelector('.app-titlebar__controls').getBoundingClientRect()
          const { top, width } = sidebar.getBoundingClientRect()
          const [first, second] = sidebar.querySelectorAll('.onesync-nav-item')
          const row = first.getBoundingClientRect()
          return {
            width,
            topInset: row.top - top,
            toggleSize: [toggle.width, toggle.height],
            togglePosition: [toggle.left, toggle.top],
            identityGap: toggle.left - identity.right,
            beforeWindowControls: toggle.right < controls.left,
            rowHeight: row.height,
            rowGap: second.getBoundingClientRect().top - row.bottom,
          }
        })
      const { togglePosition, ...expandedSidebar } = await measureDesktopSidebar()
      assert.deepEqual(expandedSidebar, {
        width: 200,
        topInset: 12,
        toggleSize: [32, 32],
        identityGap: 8,
        beforeWindowControls: true,
        rowHeight: 44,
        rowGap: 4,
      })
      desktopReview.sidebarExpanded = { ...expandedSidebar, togglePosition }
      await sidebarToggle.click()
      const expandSidebar = page.getByRole('button', { name: 'Expand navigation' })
      await expandSidebar.waitFor()
      desktopReview.sidebarCollapsed = await measureDesktopSidebar()
      assert.deepEqual(desktopReview.sidebarCollapsed, {
        ...expandedSidebar,
        width: 64,
        togglePosition,
      })
      await page.keyboard.press('Tab')
      await page.keyboard.press('Shift+Tab')
      assert.equal(await expandSidebar.evaluate((button) => button.matches(':focus-visible')), true)
      await page.keyboard.press('Enter')
      await sidebarToggle.waitFor()
      await setSimulatedWebViewViewport(page, { width: 390, height: 640 })
      assert.equal(await sidebarToggle.isVisible(), false)
      await navigate('Settings')
      desktopReview.wheelRoundTrips = await assertWheelRoundTrips(page, {
        scrollport: '.page-content',
        shell: '.app-frame',
        cycles: process.argv.includes('--native-wheel-chrome-audit') ? 10 : 3,
      })
      await setSimulatedWebViewViewport(page, desktopSize)
      await navigate('History')
      await capture('shadcn-history-empty')
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      const historyDate = page.getByLabel('From', { exact: true })
      const dateTemplate = await historyDate.getAttribute('placeholder')
      assert.ok(dateTemplate, 'History date input should expose its active date format')
      const expectedDate = dateTemplate
        .replace(/yyyy/i, '2024')
        .replace(/mm/i, '02')
        .replace(/dd/i, '29')
      desktopReview.historyKeyboardOrder = await assertMaskedDateThroughKeys(page, {
        from: historyDate,
        to: page.getByLabel('To', { exact: true }),
        digits: expectedDate.replace(/[^0-9]/g, ''),
        printed: expectedDate,
      })
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Backspace')
      const selectedDate = await selectLeapDayFromHistoryCalendar(page, historyDate)
      assert.match(selectedDate, /2024/)
      assert.match(selectedDate, /29/)
      const printedDate = await historyDate.inputValue()
      assert.notEqual(printedDate, '2024-02-29')
      assert.match(printedDate, /2024/)
      await capture('masked-history-date')
      await page.keyboard.press('Escape')
      await navigate('Profiles')
      await page.locator('.profile-empty-state[data-slot="empty"]').waitFor()
      await setSimulatedWebViewViewport(page, narrowSize)
      await capture('shadcn-profiles-empty-narrow')
      await setSimulatedWebViewViewport(page, desktopSize)
      const addProfile = page.getByRole('button', { name: 'Add profile', exact: true })
      desktopReview.primaryContrastLight = await primaryHoverContrast(addProfile)
      assertTextContrast(desktopReview.primaryContrastLight.normal, 'Desktop Add profile (light)')
      assertTextContrast(
        desktopReview.primaryContrastLight.hover,
        'Desktop Add profile hover (light)',
      )
      await capture('shadcn-profiles-primary-hover-light')
      await addProfile.click()
      const editor = page.getByRole('dialog', { name: 'Create profile' })
      await editor.waitFor()
      await assertAccessibleNames(page, 'shadcn Profile editor', accessibilityTreeChecks)
      const basic = editor.locator('#profile-editor-panel-basic')
      await assertFormControlHeight(basic, 32, 'shadcn Profile editor (wide)')
      const profileInput = basic.locator('[data-slot="input"]').first()
      const readTypography = (control) =>
        control.evaluate((node) => {
          const style = getComputedStyle(node)
          return [style.fontSize, style.lineHeight, style.fontWeight]
        })
      assert.deepEqual(await readTypography(profileInput), ['14px', '20px', '400'])
      assert.deepEqual(
        await readTypography(editor.getByRole('button', { name: 'Save profile', exact: true })),
        ['14px', '20px', '500'],
      )
      desktopReview.fieldLabelGap = await basic
        .locator('[data-slot="field-label"]')
        .first()
        .evaluate((label) => getComputedStyle(label).columnGap)
      assert.equal(desktopReview.fieldLabelGap, '8px', 'FieldLabel uses the Rhea gap')
      const basicTab = editor.getByRole('tab', { name: 'Basics' })
      const advancedTab = editor.getByRole('tab', { name: 'Advanced' })
      const selectedBasic = editor.getByRole('tabpanel', { name: 'Basics' })
      assert.equal(
        await basicTab.getAttribute('aria-controls'),
        await selectedBasic.getAttribute('id'),
      )
      assert.equal(await selectedBasic.getAttribute('data-slot'), 'tabs-content')
      await basicTab.focus()
      await page.keyboard.press('ArrowRight')
      const selectedAdvanced = editor.getByRole('tabpanel', { name: 'Advanced' })
      await selectedAdvanced.waitFor()
      assert.equal(
        await advancedTab.getAttribute('aria-controls'),
        await selectedAdvanced.getAttribute('id'),
      )
      desktopReview.profileTabsWide = await assertProfileTabsGeometry(editor)
      await capture('shadcn-profile-editor-advanced-wide')
      await basicTab.click()
      await setSimulatedWebViewViewport(page, narrowSize)
      await assertFormControlHeight(basic, 40, 'shadcn Profile editor (narrow)')
      const browseButtons = await basic
        .locator('.profile-folder-field [data-slot="input-group-addon"] button')
        .evaluateAll((buttons) =>
          buttons.map((button) => ({
            width: Math.round(button.getBoundingClientRect().width),
            height: Math.round(button.getBoundingClientRect().height),
          })),
        )
      assert.equal(browseButtons.length, 2)
      assert.ok(
        browseButtons.every(({ width, height }) => width >= 44 && height === 40),
        JSON.stringify(browseButtons),
      )
      desktopReview.browseButtonsNarrow = browseButtons
      desktopReview.narrowEditorOverflow = await editor
        .locator('.onesync-dialog-body')
        .evaluate((body) => body.scrollWidth - body.clientWidth)
      assert.ok(
        desktopReview.narrowEditorOverflow <= 1,
        `Profile editor overflows horizontally: ${desktopReview.narrowEditorOverflow}px`,
      )
      desktopReview.profileTabsNarrow = await assertProfileTabsGeometry(editor)
      await capture('shadcn-profile-editor-narrow')
      await setSimulatedWebViewViewport(page, desktopSize)
      await editor
        .locator('[data-profile-validation-field="name"] input')
        .fill('shadcn smoke profile')
      await editor
        .locator('[data-profile-validation-field="source"] input')
        .fill(legacySourceDirectory)
      await editor
        .locator('[data-profile-validation-field="destination"] input')
        .fill(legacyDestinationDirectory)
      await advancedTab.click()
      const sizeField = editor.getByRole('textbox', { name: 'Maximum file size (MB)' })
      await sizeField.fill('-5')
      await editor.getByRole('button', { name: 'Save profile', exact: true }).click()
      await editor.getByText('Enter a finite, non-negative maximum file size.').waitFor()
      assert.equal(
        await sizeField.inputValue(),
        '-5',
        'invalid size remains visible instead of clearing',
      )
      await capture('masked-profile-invalid-size')
      await sizeField.fill('1.5')
      await editor.getByRole('button', { name: 'Save profile', exact: true }).click()
      await editor.waitFor({ state: 'hidden' })
      await page.getByText('shadcn smoke profile', { exact: true }).waitFor()
      await page.locator('.profile-card[data-slot="card"]').waitFor()
      desktopReview.profileCardSpacing = await page
        .locator('.profile-card')
        .first()
        .evaluate((card) => {
          const header = card.querySelector('[data-slot="card-header"]')
          const content = card.querySelector('[data-slot="card-content"]')
          return {
            bodyGap: getComputedStyle(card).rowGap,
            headerPadding: getComputedStyle(header).paddingInlineStart,
            contentPadding: getComputedStyle(content).paddingInlineStart,
          }
        })
      assert.deepEqual(desktopReview.profileCardSpacing, {
        bodyGap: '12px',
        headerPadding: '20px',
        contentPadding: '20px',
      })
      await capture('shadcn-profiles-populated')
      const openProfileDelete = async () => {
        const trigger = page.getByRole('button', { name: 'Delete shadcn smoke profile' })
        await trigger.click()
        const alert = page.getByRole('alertdialog', { name: 'Delete profile' })
        await alert.waitFor()
        await alert.getByRole('button', { name: 'Cancel' }).waitFor()
        assert.ok(
          await alert.evaluate((element) => {
            const description = document.getElementById(element.getAttribute('aria-describedby'))
            return description?.textContent.includes('Sync history will be kept.')
          }),
        )
        await page.waitForFunction(() =>
          document.activeElement?.matches('[data-slot="alert-dialog-cancel"]'),
        )
        return { alert, trigger }
      }
      await setSimulatedWebViewViewport(page, narrowSize)
      const lightDelete = await openProfileDelete()
      desktopReview.narrowProfileDelete = await lightDelete.alert.evaluate((dialog) => {
        const bounds = dialog.getBoundingClientRect()
        const description = dialog
          .querySelector('[data-slot="alert-dialog-description"]')
          .getBoundingClientRect()
        return {
          viewport: document.documentElement.clientWidth,
          left: Math.round(bounds.left),
          right: Math.round(bounds.right),
          width: Math.round(bounds.width),
          descriptionWidth: Math.round(description.width),
        }
      })
      const { viewport, left, right, width, descriptionWidth } = desktopReview.narrowProfileDelete
      assert.ok(
        left >= 0 && right <= viewport && descriptionWidth / width >= 0.8,
        JSON.stringify(desktopReview.narrowProfileDelete),
      )
      desktopReview.lightProfileDelete = await readContrastRatio(
        lightDelete.alert.getByRole('button', { name: 'Delete profile' }),
      )
      assert.ok(
        desktopReview.lightProfileDelete.ratio >= 4.5,
        JSON.stringify(desktopReview.lightProfileDelete),
      )
      await capture('shadcn-delete-profile-narrow-light')
      await page.keyboard.press('Escape')
      await lightDelete.alert.waitFor({ state: 'hidden' })
      await page.waitForFunction(
        (button) => document.activeElement === button,
        await lightDelete.trigger.elementHandle(),
      )
      await setSimulatedWebViewViewport(page, desktopSize)
      fs.writeFileSync(
        path.join(legacySourceDirectory, 'shadcn-smoke.txt'),
        'isolated OneSync shadcn proof',
      )
      await page.getByRole('button', { name: 'Start all', exact: true }).click()
      await waitForCopies(legacyDestinationDirectory, 1)
      assert.equal(
        fs.readFileSync(path.join(legacyDestinationDirectory, 'shadcn-smoke.txt'), 'utf8'),
        'isolated OneSync shadcn proof',
      )
      await navigate('History')
      await page.getByText('shadcn-smoke.txt', { exact: true }).first().waitFor()

      await openHistoryDeletion(page)
      const deleteHistory = page.getByRole('dialog', { name: 'Delete history', exact: true })
      const deleteBody = deleteHistory.locator('.onesync-dialog-body-slot')
      for (const [period, labels] of [
        ['Custom range', ['Start date', 'End date']],
        ['Before a date', ['Delete before']],
      ]) {
        await deleteHistory.getByRole('combobox', { name: 'History deletion period' }).click()
        await page.getByRole('option', { name: period, exact: true }).click()
        await assertNoHorizontalOverflow(deleteBody)
        for (const label of labels) {
          await assertCalendarKeyboardAndFit(page, deleteHistory.getByLabel(label, { exact: true }))
          await assertNoHorizontalOverflow(deleteBody)
        }
      }
      await setSimulatedWebViewViewport(page, { width: 390, height: 470 })
      await assertCalendarKeyboardAndFit(
        page,
        deleteHistory.getByLabel('Delete before', { exact: true }),
      )
      await setSimulatedWebViewViewport(page, desktopSize)
      await page.keyboard.press('Escape')
      await deleteHistory.waitFor({ state: 'hidden' })

      await capture('shadcn-history-populated')
      await navigate('Overview')
      await page.getByText('shadcn smoke profile', { exact: true }).first().waitFor()
      await capture('shadcn-overview-populated')
      await navigate('Settings')
      await page.getByRole('combobox', { name: 'Theme', exact: true }).click()
      await page.getByRole('option', { name: 'Dark', exact: true }).click()
      await page.locator('.app-frame[data-theme="dark"]').waitFor()
      await capture('shadcn-settings-dark')
      await navigate('Overview')
      await capture('shadcn-overview-populated-dark')
      await navigate('Profiles')
      await page.getByRole('button', { name: 'Pause all', exact: true }).click()
      await page.getByRole('button', { name: 'Delete shadcn smoke profile' }).waitFor()
      await capture('shadcn-profiles-populated-dark')
      const darkDelete = await openProfileDelete()
      const confirm = darkDelete.alert.getByRole('button', { name: 'Delete profile' })
      desktopReview.darkProfileDelete = await readContrastRatio(confirm)
      assert.ok(
        desktopReview.darkProfileDelete.ratio >= 4.5,
        JSON.stringify(desktopReview.darkProfileDelete),
      )
      await capture('shadcn-delete-profile-wide-dark')
      await confirm.click()
      await darkDelete.alert.waitFor({ state: 'hidden' })
      await page.locator('.profile-empty-state[data-slot="empty"]').waitFor()
      await page.waitForFunction(
        () => document.activeElement?.closest('[data-slot="empty-content"]') !== null,
      )
      assert.equal(
        fs.readFileSync(path.join(legacyDestinationDirectory, 'shadcn-smoke.txt'), 'utf8'),
        'isolated OneSync shadcn proof',
      )
      await capture('shadcn-profiles-empty-dark')
      desktopReview.primaryContrastDark = await primaryHoverContrast(
        page.getByRole('button', { name: 'Add profile', exact: true }),
      )
      assertTextContrast(desktopReview.primaryContrastDark.normal, 'Desktop Add profile (dark)')
      assertTextContrast(
        desktopReview.primaryContrastDark.hover,
        'Desktop Add profile hover (dark)',
      )
      await capture('shadcn-profiles-primary-hover-dark')
      await navigate('About')
      await capture('shadcn-about-dark')
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(pageConsoleErrors, [])
      const result = {
        result: 'passed',
        suite: 'shadcn-smoke',
        nativeWindowGeometry: {
          baseline: nativeWindowBaseline,
          simulatedDesktop: desktopViewportGeometry,
          simulatedMobile: mobileViewportGeometry,
        },
        isDevMode,
        copiedFixture: true,
        captures,
        accessibilityTreeChecks,
        desktopReview,
      }
      fs.writeFileSync(evidencePath, JSON.stringify(result, null, 2) + '\n')
      console.log(JSON.stringify({ ...result, evidence: evidencePath }))
      // Ask the app to close its WebView2 profile before forcing the dev process tree down.
      await Promise.allSettled([
        page.waitForEvent('close', { timeout: 5_000 }),
        page.evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }),
        ),
      ])
      return
    }
    await assertAccessibleNames(page, 'Overview', accessibilityTreeChecks)
    launchToOverviewMs = Number((performance.now() - launchStartedAt).toFixed(1))
    await page.getByText('OneSync', { exact: true }).waitFor()
    assert.equal(
      await page.locator('.app-sidebar .brand-mark, .app-sidebar .brand-name').count(),
      0,
    )
    assert.equal(await page.locator('.app-titlebar .sidebar-collapse-toggle').count(), 1)
    assert.equal(await page.locator('.app-sidebar .sidebar-collapse-toggle').count(), 0)
    assert.equal(await page.locator('.app-titlebar__identity img').count(), 1)
    const appTitleIdentity = await page.locator('.app-titlebar__identity').evaluate((identity) => ({
      logoWidth: Math.round(identity.querySelector('img')?.getBoundingClientRect().width ?? 0),
      nameSize: Number.parseFloat(
        getComputedStyle(identity.querySelector('.app-titlebar__name')).fontSize,
      ),
    }))
    assert.ok(
      appTitleIdentity.logoWidth >= 32 && appTitleIdentity.nameSize >= 18,
      `The titlebar should display a readable OneSync logo and name: ${JSON.stringify(appTitleIdentity)}`,
    )
    const navSelection = await page
      .locator('.primary-nav .onesync-nav-item[aria-current="page"]')
      .evaluate((item) => {
        const marker = getComputedStyle(item, '::after')
        return {
          markerContent: marker.content,
          markerWidth: Number.parseFloat(marker.width),
          duplicateBoxShadow: getComputedStyle(item).boxShadow,
        }
      })
    assert.ok(
      navSelection.markerContent !== 'none' &&
        navSelection.markerWidth >= 3 &&
        navSelection.duplicateBoxShadow === 'none',
      `Selected navigation should use the single selection marker: ${JSON.stringify(navSelection)}`,
    )
    await page.getByRole('group', { name: 'Window controls' }).waitFor()
    await page.getByRole('button', { name: 'Maximize window' }).click()
    await page.getByRole('button', { name: 'Restore window' }).waitFor()
    await page.getByRole('button', { name: 'Restore window' }).click()
    await page.getByRole('button', { name: 'Maximize window' }).waitFor()
    const restoredNativeWindowGeometry = await readNativeWindowGeometry(page)
    const firstRunOverviewCard = page.locator('.overview-sync-card--first-run')
    await firstRunOverviewCard.getByRole('button', { name: 'Add profile', exact: true }).waitFor()
    assert.equal(
      await page.locator('.overview-sync-card__preview, .overview-sync-card__banner').count(),
      0,
      'First-run Overview should offer an add-profile action without rendering the status banner.',
    )
    await firstRunOverviewCard.hover()
    const navigationStyle = await page
      .locator('.primary-nav .onesync-nav-item[aria-current="page"]')
      .evaluate((item) => {
        const style = getComputedStyle(item)
        const sidebar = getComputedStyle(item.closest('.app-sidebar'))
        // The Vite bundle may minify OKLCH lightness to a percentage.
        const color = document.createElement('canvas').getContext('2d')
        const normalize = (value) => {
          color.fillStyle = value.trim()
          return color.fillStyle
        }
        const toggle = document.querySelector('.sidebar-collapse-toggle')
        const toggleStyle = getComputedStyle(toggle)
        const { width, height } = toggle.getBoundingClientRect()
        const radius = Number.parseFloat(toggleStyle.borderTopLeftRadius)
        return {
          wide: matchMedia('(width > 1024px)').matches,
          item: style.borderRadius,
          labelSize: style.fontSize,
          iconWidth: item.querySelector('svg').getBoundingClientRect().width,
          surface:
            normalize(sidebar.backgroundColor) === normalize(sidebar.getPropertyValue('--sidebar')),
          selection:
            normalize(style.backgroundColor) === normalize(style.getPropertyValue('--primary')),
          roundToggle: width === 32 && height === 32 && radius >= 16,
        }
      })
    const { wide, surface, selection, ...navigationAppearance } = navigationStyle
    if (wide) {
      assert.equal(surface, true, 'Wide Sidebar uses the Rhea surface token')
      assert.equal(selection, true, 'Wide Sidebar uses the primary selection token')
    }
    assert.deepEqual(
      navigationAppearance,
      wide
        ? {
            item: '8px',
            labelSize: '14px',
            iconWidth: 16,
            roundToggle: true,
          }
        : {
            item: '8px',
            labelSize: '14px',
            iconWidth: 22,
            roundToggle: true,
          },
    )
    await verifyNavigationPalette(page, {
      surface: '.app-sidebar',
      nav: '.primary-nav',
      label: 'Desktop native navigation',
    })
    console.log('[native-ui] Overview rendered')
    const windowControlsLayout = await page
      .locator('.window-control--close')
      .evaluate((closeButton) => {
        const titlebar = closeButton.closest('.app-titlebar')
        if (!titlebar) throw new Error('The close control is not inside the app title bar.')
        const controls = closeButton.closest('.app-titlebar__controls')
        const tooltipWrapper = closeButton.parentElement
        const titlebarBounds = titlebar.getBoundingClientRect()
        const controlsBounds = controls?.getBoundingClientRect()
        const wrapperBounds = tooltipWrapper?.getBoundingClientRect()
        const closeBounds = closeButton.getBoundingClientRect()
        return {
          titlebarTop: titlebarBounds.top,
          titlebarBottom: titlebarBounds.bottom,
          titlebarHeight: titlebarBounds.height,
          titlebarBorderBottom: getComputedStyle(titlebar).borderBottomWidth,
          controlsTop: controlsBounds?.top ?? null,
          controlsBottom: controlsBounds?.bottom ?? null,
          tooltipWrapperTop: wrapperBounds?.top ?? null,
          tooltipWrapperBottom: wrapperBounds?.bottom ?? null,
          closeButtonTop: closeBounds.top,
          closeButtonBottom: closeBounds.bottom,
          closeButtonHeight: closeBounds.height,
          closeButtonRight: closeBounds.right,
          titlebarRight: titlebarBounds.right,
          topGap: closeBounds.top - titlebarBounds.top,
          bottomGap: titlebarBounds.bottom - closeBounds.bottom,
        }
      })
    assert.ok(
      Math.abs(windowControlsLayout.titlebarRight - windowControlsLayout.closeButtonRight) <= 1,
      `The close control should meet the title bar's right edge: ${JSON.stringify(windowControlsLayout)}`,
    )
    assert.ok(
      windowControlsLayout.topGap <= 0.5 &&
        windowControlsLayout.bottomGap <= 1 &&
        Math.abs(windowControlsLayout.topGap - windowControlsLayout.bottomGap) <= 1,
      `Window controls should fill the title bar evenly above its bottom divider: ${JSON.stringify(windowControlsLayout)}`,
    )
    const navigationStartsCollapsed = await page
      .locator('.app-frame')
      .evaluate((frame) => frame.classList.contains('app-frame--sidebar-collapsed'))
    if (!navigationStartsCollapsed) {
      await page.getByRole('button', { name: 'Collapse navigation' }).click()
      await page.locator('.app-frame--sidebar-collapsed').waitFor()
    }
    await page.getByRole('button', { name: 'Profiles', exact: true }).hover()
    collapsedNavigationLayout = await page.evaluate(() => {
      const selected = document.querySelector('.primary-nav .onesync-nav-item[aria-current="page"]')
      const selectedIcon = selected?.querySelector('.onesync-nav-icon svg')
      const hovered = document.querySelector(
        '.primary-nav .onesync-nav-item:hover:not([aria-current="page"])',
      )
      const hoveredIcon = hovered?.querySelector('.onesync-nav-icon svg')
      const marker = selected ? getComputedStyle(selected, '::after') : null
      const selectedBounds = selected?.getBoundingClientRect()
      const selectedIconBounds = selectedIcon?.getBoundingClientRect()
      const markerInsetPixels = Number.parseFloat(marker?.insetInlineStart ?? '')
      const markerWidthPixels = Number.parseFloat(marker?.width ?? '')
      const insetDelta = (item, itemIcon) => {
        if (!item || !itemIcon) return null
        const itemBounds = item.getBoundingClientRect()
        const iconBounds = itemIcon.getBoundingClientRect()
        return Math.round(
          Math.abs(iconBounds.top - itemBounds.top - (itemBounds.bottom - iconBounds.bottom)),
        )
      }
      return {
        selectedIconVerticalInsetDelta: insetDelta(selected, selectedIcon),
        hoverIconVerticalInsetDelta: insetDelta(hovered, hoveredIcon),
        selectedBorderRadius: selected ? getComputedStyle(selected).borderTopLeftRadius : null,
        hoverBorderRadius: hovered ? getComputedStyle(hovered).borderTopLeftRadius : null,
        expectedItemBorderRadius: '8px',
        expectedMarkerInset: '4px',
        markerInset: marker?.insetInlineStart ?? null,
        markerToIconGap:
          selectedBounds &&
          selectedIconBounds &&
          Number.isFinite(markerInsetPixels) &&
          Number.isFinite(markerWidthPixels)
            ? Math.round(
                selectedIconBounds.left -
                  selectedBounds.left -
                  markerInsetPixels -
                  markerWidthPixels,
              )
            : null,
      }
    })
    assert.ok(
      collapsedNavigationLayout.selectedIconVerticalInsetDelta !== null &&
        collapsedNavigationLayout.selectedIconVerticalInsetDelta <= 1 &&
        collapsedNavigationLayout.hoverIconVerticalInsetDelta !== null &&
        collapsedNavigationLayout.hoverIconVerticalInsetDelta <= 1 &&
        collapsedNavigationLayout.selectedBorderRadius ===
          collapsedNavigationLayout.expectedItemBorderRadius &&
        collapsedNavigationLayout.hoverBorderRadius ===
          collapsedNavigationLayout.expectedItemBorderRadius &&
        collapsedNavigationLayout.markerInset === collapsedNavigationLayout.expectedMarkerInset &&
        collapsedNavigationLayout.markerToIconGap !== null &&
        collapsedNavigationLayout.markerToIconGap >= 12,
      `Collapsed navigation spacing, hover alignment, and marker should match: ${JSON.stringify(collapsedNavigationLayout)}`,
    )
    await page
      .locator('.app-sidebar')
      .screenshot({ path: collapsedNavigationScreenshotPath, animations: 'disabled' })
    await page.getByRole('button', { name: 'Overview', exact: true }).waitFor()
    if (!navigationStartsCollapsed) {
      await page.getByRole('button', { name: 'Expand navigation' }).click()
      await page.locator('.app-frame--sidebar-collapsed').waitFor({ state: 'detached' })
    }
    await page.getByRole('button', { name: 'View history', exact: true }).click()
    await page.getByRole('heading', { name: 'History', exact: true }).waitFor()
    const overviewNavigationButton = page.locator('.primary-nav button[aria-label="Overview"]')
    assert.equal(await overviewNavigationButton.count(), 1)
    await overviewNavigationButton.click()
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await page.screenshot({
      path: overviewEmptyScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })

    await setSimulatedWebViewViewport(page, { width: 390, height: 640 })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
    await adjustAppPageScroll(page, -10000)
    const mobileChromeScroll = await adjustAppPageScroll(page, 36)
    assert.ok(
      mobileChromeScroll.scrollTop > 0,
      `Settings should scroll at the narrow viewport: ${JSON.stringify(mobileChromeScroll)}`,
    )
    await page.waitForFunction(
      () => document.querySelector('.app-frame')?.getAttribute('data-scroll-hidden') === 'true',
    )
    await page.waitForFunction(() => {
      const header = document.querySelector('.topbar')?.getBoundingClientRect()
      const navigation = document.querySelector('.app-sidebar')?.getBoundingClientRect()
      return Boolean(header && navigation && header.height < 1 && navigation.height < 1)
    })
    const mobileChromeHidden = await page.evaluate(() => ({
      headerHeight: document.querySelector('.topbar')?.getBoundingClientRect().height ?? null,
      navigationHeight:
        document.querySelector('.app-sidebar')?.getBoundingClientRect().height ?? null,
    }))
    assert.ok(
      mobileChromeHidden.headerHeight !== null &&
        mobileChromeHidden.headerHeight < 1 &&
        mobileChromeHidden.navigationHeight !== null &&
        mobileChromeHidden.navigationHeight < 1,
      JSON.stringify(mobileChromeHidden),
    )
    await page.screenshot({ path: scrollChromeMobileScreenshotPath, animations: 'disabled' })
    await adjustAppPageScroll(page, -20)
    await page.waitForFunction(
      () => document.querySelector('.app-frame')?.getAttribute('data-scroll-hidden') === 'false',
    )
    await page.screenshot({ path: scrollChromeMobileRevealScreenshotPath, animations: 'disabled' })

    await page.emulateMedia({ colorScheme: 'dark' })
    await page.locator('.app-frame[data-theme="dark"]').waitFor()
    await adjustAppPageScroll(page, -10000)
    await adjustAppPageScroll(page, 36)
    await page.waitForFunction(
      () => document.querySelector('.app-frame')?.getAttribute('data-scroll-hidden') === 'true',
    )
    await page.screenshot({ path: scrollChromeMobileDarkScreenshotPath, animations: 'disabled' })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.locator('.app-frame[data-theme="light"]').waitFor()

    await setSimulatedWebViewViewport(page, { width: 900, height: 640 })
    await adjustAppPageScroll(page, -10000)
    const tabletChromeScroll = await adjustAppPageScroll(page, 36)
    assert.ok(
      tabletChromeScroll.scrollTop > 0,
      `Settings should scroll at the tablet viewport: ${JSON.stringify(tabletChromeScroll)}`,
    )
    await page.waitForFunction(
      () => document.querySelector('.app-frame')?.getAttribute('data-scroll-hidden') === 'true',
    )
    await page.waitForFunction(() => {
      const header = document.querySelector('.topbar')?.getBoundingClientRect()
      const navigation = document.querySelector('.app-sidebar')?.getBoundingClientRect()
      return Boolean(header && navigation && header.height < 1 && navigation.width < 1)
    })
    const tabletChromeHidden = await page.evaluate(() => ({
      headerHeight: document.querySelector('.topbar')?.getBoundingClientRect().height ?? null,
      navigationWidth:
        document.querySelector('.app-sidebar')?.getBoundingClientRect().width ?? null,
    }))
    assert.ok(
      tabletChromeHidden.headerHeight !== null &&
        tabletChromeHidden.headerHeight < 1 &&
        tabletChromeHidden.navigationWidth !== null &&
        tabletChromeHidden.navigationWidth < 1,
      JSON.stringify(tabletChromeHidden),
    )
    await page.screenshot({ path: scrollChromeTabletScreenshotPath, animations: 'disabled' })
    await adjustAppPageScroll(page, -20)
    await page.waitForFunction(
      () => document.querySelector('.app-frame')?.getAttribute('data-scroll-hidden') === 'false',
    )
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()

    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    const offlineAlert = page.getByRole('group', { name: 'Internet connection unavailable' })
    await offlineAlert.waitFor()
    await assertAccessibleNames(page, 'Overview offline alert', accessibilityTreeChecks)
    await page.screenshot({
      path: offlineAlertScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await offlineAlert.waitFor({ state: 'detached' })
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    await page.getByRole('button', { name: 'Profiles', exact: true }).click()
    await page.getByRole('heading', { name: 'No profiles configured', exact: true }).waitFor()
    await assertAccessibleNames(page, 'Profiles empty state', accessibilityTreeChecks)
    const emptyProfilesAction = page.getByRole('button', { name: 'Add profile', exact: true })
    await emptyProfilesAction.waitFor()
    const emptyProfilesActionStyle = await emptyProfilesAction.evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        disabled: element.disabled,
        background: style.backgroundColor,
        color: style.color,
      }
    })
    assert.equal(
      emptyProfilesActionStyle.disabled,
      false,
      'the native empty-state action should stay enabled',
    )
    console.log(
      `[native-ui] empty-state action styles: ${JSON.stringify(emptyProfilesActionStyle)}`,
    )
    await page.screenshot({
      path: emptyProfilesScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    const firstRunSettings = await page.evaluate(async () =>
      window.__TAURI_INTERNALS__.invoke('get_settings'),
    )
    assert.equal(firstRunSettings.theme, 'system')
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.locator('.app-frame[data-theme="dark"]').waitFor()
    await page.screenshot({
      path: emptyProfilesDarkScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.locator('.app-frame[data-theme="light"]').waitFor()
    await emptyProfilesAction.click()
    await page.getByRole('dialog').waitFor()
    await assertAccessibleNames(page, 'Profile editor dialog', accessibilityTreeChecks)
    formControlHeightChecks.profileBasicWide = await assertFormControlHeight(
      page.locator('#profile-editor-panel-basic'),
      32,
      'Wide Profile Basics dialog',
    )
    await page.screenshot({
      path: profileEditorScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('[data-profile-validation-field="name"] input').fill('Quarterly backup')
    await page.locator('[data-profile-validation-field="source"] input').fill(legacySourceDirectory)
    await page
      .locator('[data-profile-validation-field="destination"] input')
      .fill(legacyDestinationDirectory)
    await page.screenshot({
      path: profileEditorPopulatedScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('[data-profile-validation-field="name"] input').fill('')
    await page.locator('[data-profile-validation-field="source"] input').fill('')
    await page.locator('[data-profile-validation-field="destination"] input').fill('')
    await page.getByRole('combobox', { name: 'Synchronization mode', exact: true }).click()
    await page.getByRole('option', { name: 'Two-way', exact: true }).click()
    await page.getByRole('combobox', { name: 'Conflict policy', exact: true }).waitFor()
    await page.screenshot({
      path: profileEditorTwoWayScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('tab', { name: 'Advanced', exact: true }).click()
    await page.locator('.profile-editor-advanced-fields').waitFor()
    formControlHeightChecks.profileAdvancedWide = await assertFormControlHeight(
      page.locator('#profile-editor-panel-advanced'),
      32,
      'Wide Profile Advanced dialog',
    )
    await page.screenshot({
      path: profileEditorAdvancedScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    formControlHeightChecks.profileAdvancedNarrow = await assertFormControlHeight(
      page.locator('#profile-editor-panel-advanced'),
      40,
      'Narrow Profile Advanced dialog',
    )
    await page.screenshot({
      path: profileEditorAdvancedNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    await page.locator('.profile-editor-surface').evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    await page.screenshot({
      path: profileEditorAdvancedBottomScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('.profile-editor-surface').evaluate((element) => {
      element.scrollTop = 0
    })
    await page.getByRole('button', { name: 'Save profile', exact: true }).click()
    await page.locator('[data-profile-validation-field="name"] [data-slot=field-error]').waitFor()
    await page.screenshot({
      path: profileEditorValidationScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.locator('.app-frame[data-theme="dark"]').waitFor()
    await page.getByRole('button', { name: 'Add profile', exact: true }).click()
    await page.getByRole('dialog').waitFor()
    await page.screenshot({
      path: profileEditorDarkScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('tab', { name: 'Advanced', exact: true }).click()
    await page.locator('.profile-editor-advanced-fields').waitFor()
    formControlHeightChecks.profileAdvancedDark = await assertFormControlHeight(
      page.locator('#profile-editor-panel-advanced'),
      32,
      'Dark Profile Advanced dialog',
    )
    await page.screenshot({
      path: profileEditorAdvancedDarkScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.locator('.app-frame[data-theme="light"]').waitFor()
    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    const narrowEmptyProfilesLayout = await page.evaluate(() => {
      const viewport = window.innerWidth
      const action = document.querySelector(
        '.profile-empty-state [data-slot="empty-content"] [data-slot="button"]',
      )
      if (!action) throw new Error('The empty Profiles action is missing.')
      const bounds = action.getBoundingClientRect()
      return {
        viewport,
        document: document.documentElement.scrollWidth,
        actionLeft: Math.round(bounds.left),
        actionRight: Math.round(bounds.right),
      }
    })
    assert.ok(
      narrowEmptyProfilesLayout.document <= narrowEmptyProfilesLayout.viewport &&
        narrowEmptyProfilesLayout.actionLeft >= 0 &&
        narrowEmptyProfilesLayout.actionRight <= narrowEmptyProfilesLayout.viewport,
      `The empty Profiles action should fit at 390px: ${JSON.stringify(narrowEmptyProfilesLayout)}`,
    )
    await page.screenshot({
      path: emptyProfilesNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await emptyProfilesAction.click()
    await page.getByRole('dialog').waitFor()
    formControlHeightChecks.profileBasicNarrow = await assertFormControlHeight(
      page.locator('#profile-editor-panel-basic'),
      40,
      'Narrow Profile Basics dialog',
    )
    await page.screenshot({
      path: profileEditorNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    if (navigationStartsCollapsed) {
      await page.getByRole('button', { name: 'Expand navigation' }).click()
      await page.locator('.app-frame--sidebar-collapsed').waitFor({ state: 'detached' })
    }
    await setSimulatedWebViewViewport(page, { width: 900, height: 780 })
    const minimumOverviewLayout = await page.evaluate(() => {
      const metrics = document.querySelector('.dashboard-metrics')
      if (!metrics) throw new Error('The Overview metrics grid is missing.')
      return {
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
        metricColumns: getComputedStyle(metrics).gridTemplateColumns.trim().split(/\s+/).length,
      }
    })
    assert.ok(
      minimumOverviewLayout.document <= minimumOverviewLayout.viewport &&
        minimumOverviewLayout.metricColumns === 2,
      `Overview should reflow within the 900px native minimum: ${JSON.stringify(minimumOverviewLayout)}`,
    )
    await page.screenshot({
      path: overviewMinimumScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    if (navigationStartsCollapsed) {
      await page.getByRole('button', { name: 'Collapse navigation' }).click()
      await page.locator('.app-frame--sidebar-collapsed').waitFor()
    }
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    let singleInstanceSecondLaunchForwarded = false
    if (portableExecutable) {
      const secondInstanceEnv = { ...env }
      delete secondInstanceEnv.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
      secondInstanceProcess = spawn(portableExecutable, [], {
        cwd: path.dirname(portableExecutable),
        env: secondInstanceEnv,
        stdio: 'ignore',
        windowsHide: true,
      })
      if (!(await waitForExit(secondInstanceProcess, 5_000))) {
        spawnSync('taskkill.exe', ['/PID', String(secondInstanceProcess.pid), '/T', '/F'], {
          encoding: 'utf8',
          windowsHide: true,
        })
        throw new Error('Second packaged launch did not exit through the single-instance plugin.')
      }
      assert.equal(secondInstanceProcess.exitCode, 0)
      secondInstanceProcess = undefined
      await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
      singleInstanceSecondLaunchForwarded = true
      console.log('[native-ui] second packaged launch forwarded to the existing instance')
    }
    const appInfo = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_app_info'))
    assert.equal(appInfo.portable, true)
    assert.equal(appInfo.version, expectedProductVersion)
    assert.equal(appInfo.developer, 'OneSync')
    assert.equal(appInfo.releaseNotes[0].version, expectedProductVersion)
    await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('log_diagnostic', {
        context: 'native-ui-smoke',
        detail: 'isolated diagnostic log verification',
      }),
    )
    const logDirectory = path.join(portableDirectory, 'OneSyncData', 'logs')
    const diagnosticDeadline = Date.now() + 5_000
    let diagnosticLogWritten = false
    while (Date.now() < diagnosticDeadline && !diagnosticLogWritten) {
      if (fs.existsSync(logDirectory)) {
        const logFiles = fs.readdirSync(logDirectory).filter((file) => file.startsWith('onesync'))
        diagnosticLogWritten = logFiles.some((file) =>
          fs
            .readFileSync(path.join(logDirectory, file), 'utf8')
            .includes('renderer:native-ui-smoke: isolated diagnostic log verification'),
        )
      }
      if (!diagnosticLogWritten) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.ok(
      diagnosticLogWritten,
      'the packaged runtime should persist renderer diagnostics beside Portable data',
    )
    const detectedLegacySettingsPath = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('get_legacy_settings_path'),
    )
    assert.equal(detectedLegacySettingsPath, null)
    const aboutNavigationStartedAt = performance.now()
    await page.getByRole('button', { name: 'About' }).click()
    await page.locator('.about-page').waitFor()
    await assertAccessibleNames(page, 'About', accessibilityTreeChecks)
    aboutNavigationMs = Number((performance.now() - aboutNavigationStartedAt).toFixed(1))
    idleProcessTreeMemory = readProcessTreeMemory(tauriProcess.pid)
    const aboutText = await page.locator('.about-page').innerText()
    if (!aboutText.includes(appInfo.releaseNotes[0].title.en)) {
      const initialCommandFailures = await page.evaluate(async () => {
        const invoke = window.__TAURI_INTERNALS__.invoke
        const commands = [
          ['get_app_info', undefined],
          ['list_profiles', undefined],
          ['get_runtime_status', undefined],
          ['get_settings', undefined],
          ['get_legacy_settings_path', undefined],
          ['get_dashboard_stats', undefined],
          ['get_sync_status', undefined],
        ]
        const results = await Promise.all(
          commands.map(async ([name, args]) => {
            try {
              await invoke(name, args)
              return { name, ok: true }
            } catch {
              return { name, ok: false }
            }
          }),
        )
        return results.filter((result) => !result.ok).map((result) => result.name)
      })
      throw new Error(
        `About release title missing; desktop command failures: ${initialCommandFailures.join(', ') || 'none'}; visible text: ${JSON.stringify(aboutText)}`,
      )
    }
    await page.waitForTimeout(300)
    await page.screenshot({ path: screenshotPath, fullPage: true, animations: 'disabled' })
    await page.getByRole('button', { name: 'Help for OneSync', exact: true }).click()
    const aboutSummaryPopover = page.locator('.onesync-help-popover').last()
    await aboutSummaryPopover.waitFor({ state: 'visible' })
    const aboutSummaryPopoverMetrics = await aboutSummaryPopover.evaluate((surface) => {
      const pane = surface.querySelector('.onesync-help-scroll')
      const style = getComputedStyle(pane)
      const rect = surface.getBoundingClientRect()
      const anchor = document.activeElement?.closest('button')
      const anchorRect = anchor?.getBoundingClientRect()
      return {
        scrollHeight: pane.scrollHeight,
        clientHeight: pane.clientHeight,
        maxHeight: style.maxHeight,
        height: style.height,
        minHeight: style.minHeight,
        overflowY: style.overflowY,
        padding: { top: style.paddingTop, bottom: style.paddingBottom },
        bounds: { top: rect.top, bottom: rect.bottom, height: rect.height },
        viewport: { width: innerWidth, height: innerHeight },
        positionerHeight: style.getPropertyValue('--radix-popover-content-available-height'),
        arrow: Boolean(
          surface.querySelector('[data-onesync-arrow]')?.getBoundingClientRect().width,
        ),
        children: Array.from(surface.children).map((child) => ({
          tag: child.tagName,
          className: child.className,
          height: child.getBoundingClientRect().height,
          scrollHeight: child.scrollHeight,
          clientHeight: child.clientHeight,
        })),
        anchor: anchorRect ? { top: anchorRect.top, bottom: anchorRect.bottom } : null,
        styleAttribute: surface.getAttribute('style'),
      }
    })
    await page.screenshot({
      path: aboutHelpPopoverScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    assert.ok(aboutSummaryPopoverMetrics.arrow, JSON.stringify(aboutSummaryPopoverMetrics))
    assert.ok(
      aboutSummaryPopoverMetrics.scrollHeight <= aboutSummaryPopoverMetrics.clientHeight + 1,
      `Short About help should not scroll: ${JSON.stringify(aboutSummaryPopoverMetrics)}`,
    )
    assert.ok(
      aboutSummaryPopoverMetrics.bounds.top >= 0 &&
        aboutSummaryPopoverMetrics.bounds.bottom <= aboutSummaryPopoverMetrics.viewport.height,
      `About help should stay in the viewport: ${JSON.stringify(aboutSummaryPopoverMetrics)}`,
    )
    assert.ok(
      aboutSummaryPopoverMetrics.bounds.bottom <= aboutSummaryPopoverMetrics.anchor.top ||
        aboutSummaryPopoverMetrics.bounds.top >= aboutSummaryPopoverMetrics.anchor.bottom - 12,
      `About help should not cover its trigger: ${JSON.stringify(aboutSummaryPopoverMetrics)}`,
    )
    assert.ok(
      parseFloat(aboutSummaryPopoverMetrics.maxHeight) >= 600,
      `Popover should use the available window space: ${JSON.stringify(aboutSummaryPopoverMetrics)}`,
    )
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Sync guide', exact: true }).click()
    await page.getByRole('heading', { name: 'Quick guide to OneSync', exact: true }).waitFor()
    await assertAccessibleNames(page, 'About sync guide', accessibilityTreeChecks)
    await page.screenshot({ path: aboutHelpScreenshotPath, fullPage: true, animations: 'disabled' })
    await page.getByRole('button', { name: 'Hide sync guide', exact: true }).click()
    await page.getByRole('button', { name: 'Settings', exact: true }).waitFor()
    await page.getByRole('heading', { name: 'OneSync', exact: true }).waitFor()
    const settingsNavigationStartedAt = performance.now()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('switch', { name: 'Copy notifications' }).waitFor()
    await page.getByRole('combobox', { name: 'Date and number format' }).waitFor()
    await assertAccessibleNames(page, 'Settings', accessibilityTreeChecks)
    settingsNavigationMs = Number((performance.now() - settingsNavigationStartedAt).toFixed(1))
    await page.screenshot({ path: settingsScreenshotPath, fullPage: true, animations: 'disabled' })
    const remoteAccessHelpButton = page.getByRole('button', {
      name: 'Help for Remote access',
      exact: true,
    })
    await remoteAccessHelpButton.scrollIntoViewIfNeeded()
    await remoteAccessHelpButton.click()
    const remoteAccessHelp = page.locator('.onesync-help-popover').last()
    await remoteAccessHelp.waitFor({ state: 'visible' })
    const remoteAccessHelpMetrics = await remoteAccessHelp.evaluate((surface) => ({
      scrollHeight: surface.querySelector('.onesync-help-scroll').scrollHeight,
      clientHeight: surface.querySelector('.onesync-help-scroll').clientHeight,
      maxHeight: getComputedStyle(surface.querySelector('.onesync-help-scroll')).maxHeight,
      arrow: Boolean(surface.querySelector('[data-onesync-arrow]')?.getBoundingClientRect().width),
    }))
    assert.ok(remoteAccessHelpMetrics.arrow, JSON.stringify(remoteAccessHelpMetrics))
    assert.ok(
      remoteAccessHelpMetrics.scrollHeight <= remoteAccessHelpMetrics.clientHeight + 1,
      `Settings help should not scroll while it fits: ${JSON.stringify(remoteAccessHelpMetrics)}`,
    )
    await page.screenshot({
      path: settingsRemoteHelpScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    assert.equal(
      await page.locator('.topbar [data-slot=switch]').count(),
      0,
      'The app header must not expose a theme switch.',
    )
    await page.getByRole('combobox', { name: 'Theme', exact: true }).waitFor()
    await page.screenshot({
      path: themePreferenceScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.emulateMedia({ forcedColors: 'active' })
    const forcedColorsActive = await page.evaluate(
      () => matchMedia('(forced-colors: active)').matches,
    )
    assert.equal(forcedColorsActive, true, 'WebView2 should expose the forced-colors test mode.')
    await page.screenshot({
      path: forcedColorsScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.emulateMedia({ forcedColors: 'none' })
    assert.equal(await page.evaluate(() => matchMedia('(forced-colors: active)').matches), false)

    const captureLargeLayout = async (name, screenshot) => {
      const layout = await page.evaluate(() => {
        const content = document.querySelector('.page-content')
        const pageSurface = content?.firstElementChild
        return {
          viewport: window.innerWidth,
          document: document.documentElement.scrollWidth,
          contentWidth: Math.round(content?.getBoundingClientRect().width ?? 0),
          pageWidth: Math.round(pageSurface?.getBoundingClientRect().width ?? 0),
        }
      })
      assert.ok(
        layout.document <= layout.viewport,
        `${name} should not create window-level horizontal overflow: ${JSON.stringify(layout)}`,
      )
      assert.ok(
        layout.contentWidth >= 1800,
        `${name} should use the available width on a 2560px display: ${JSON.stringify(layout)}`,
      )
      if (screenshot)
        await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' })
      return layout
    }

    await setSimulatedWebViewViewport(page, { width: 2560, height: 1440 })
    const settingsLargeLayout = await captureLargeLayout('Settings', settingsLargeScreenshotPath)
    assert.ok(
      settingsLargeLayout.pageWidth >= 900,
      `Settings should remain readable on a large display: ${JSON.stringify(settingsLargeLayout)}`,
    )
    await page.getByRole('button', { name: 'Overview' }).click()
    let importedEvents = null
    let historyEventsToDelete = null
    let deletedEvents = null
    let concurrentSettingsWritesPreserved = false
    let localizedHistorySearchPassed
    let profileSearchSortE2ePassed
    if (skipLegacyImport) {
      for (let round = 0; round < 12; round += 1) {
        await page.evaluate(async () => {
          const invoke = window.__TAURI_INTERNALS__.invoke
          await Promise.all([
            invoke('update_theme', { theme: 'dark' }),
            invoke('update_language', { language: 'vi' }),
          ])
          const saved = await invoke('get_settings')
          if (saved.theme !== 'dark' || saved.language !== 'vi') {
            throw new Error('Concurrent settings update lost a preference.')
          }
          await Promise.all([
            invoke('update_theme', { theme: 'system' }),
            invoke('update_language', { language: 'en' }),
          ])
          const restored = await invoke('get_settings')
          if (restored.theme !== 'system' || restored.language !== 'en') {
            throw new Error(
              'The concurrent settings probe did not restore the initial system theme and language.',
            )
          }
        })
      }
      concurrentSettingsWritesPreserved = true
      console.log('[native-ui] concurrent packaged settings writes preserved both preferences')
      const layoutProfile = await page.evaluate(
        async ({ source, destination }) =>
          window.__TAURI_INTERNALS__.invoke('create_profile', {
            profile: {
              name: 'Native smoke baseline profile',
              source,
              destination,
              mode: 'one-way',
              includeSubfolders: true,
              exclusions: '',
              includePatterns: '',
              maxFileSizeMB: 0,
              includeHidden: false,
              conflictPolicy: 'newest',
              compareMode: 'fast',
              autoStart: false,
              maxConcurrentFiles: 4,
            },
          }),
        { source: legacySourceDirectory, destination: legacyDestinationDirectory },
      )
      skipLegacyLayoutProfileId = layoutProfile.id
      assert.ok(
        skipLegacyLayoutProfileId,
        'The import-skipped smoke needs a fixture profile for profile-page checks.',
      )
      const historyNavigationStartedAt = performance.now()
      await page.getByRole('button', { name: 'History', exact: true }).click()
      await page.locator('.history-page').waitFor()
      historyNavigationMs = Number((performance.now() - historyNavigationStartedAt).toFixed(1))
      await page.getByRole('button', { name: 'Overview' }).click()
    } else {
      const importSummary = await page.evaluate(
        (sourcePath) => window.__TAURI_INTERNALS__.invoke('import_legacy_settings', { sourcePath }),
        legacySettingsPath,
      )
      assert.equal(importSummary.historyEventsImported, 200)
      const importedProfiles = await page.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke('list_profiles'),
      )
      assert.equal(importedProfiles.length, 1)
      assert.equal(importedProfiles[0].id, 'legacy-profile-1')
      assert.equal(importedProfiles[0].source, legacySourceDirectory)
      assert.equal(importedProfiles[0].destination, legacyDestinationDirectory)
      assert.equal(importedProfiles[0].autoStart, false)
      assert.deepEqual(fs.readFileSync(legacySettingsPath), legacySettingsBytes)
      // The fixture imports through IPC, bypassing the UI's post-import profile refresh.
      await page.reload()
      await page.getByRole('button', { name: 'Profiles', exact: true }).click()
      await page.getByText('Migrated profile', { exact: true }).waitFor()
      console.log('[native-ui] legacy fixture imported and loaded in the renderer')

      const imported = await page.evaluate(async () =>
        window.__TAURI_INTERNALS__.invoke('query_history', {
          filters: { level: null, syncId: null, query: '', from: null, to: null },
          options: {
            page: 1,
            limit: 25,
            sortKey: 'time',
            sortDirection: 'desc',
            includeUnassigned: false,
          },
        }),
      )
      assert.equal(imported.summary.events, 200)
      importedEvents = imported.summary.events

      const spaciousHistoryFileName =
        'Long native sync filename for spacious History wrapping verification.txt'
      const spaciousHistorySourcePath = path.join(legacySourceDirectory, spaciousHistoryFileName)
      const spaciousHistoryDestinationPath = path.join(
        legacyDestinationDirectory,
        spaciousHistoryFileName,
      )
      fs.writeFileSync(spaciousHistorySourcePath, 'isolated native History layout fixture')
      await page.evaluate((profileId) => {
        window.__nativeUiLayoutSyncResult = window.__TAURI_INTERNALS__
          .invoke('run_sync_profile', { profileId })
          .then(
            (summary) => ({ summary }),
            (error) => ({ error: String(error) }),
          )
      }, importedProfiles[0].id)
      let spaciousHistorySync
      try {
        await page.waitForFunction(
          async (filePath) => {
            const result = await window.__TAURI_INTERNALS__.invoke('query_history', {
              filters: { level: null, syncId: null, query: '', from: null, to: null },
              options: {
                page: 1,
                limit: 25,
                sortKey: 'time',
                sortDirection: 'desc',
                includeUnassigned: false,
              },
            })
            return result.items.some(
              (item) =>
                item.filePath === filePath &&
                item.level === 'success' &&
                item.operation === 'copy' &&
                item.isImported !== true,
            )
          },
          spaciousHistoryDestinationPath,
          { timeout: 15_000, polling: 100 },
        )
      } finally {
        spaciousHistorySync = await page.evaluate(async (profileId) => {
          const stopped = await window.__TAURI_INTERNALS__.invoke('stop_sync_profile', {
            profileId,
          })
          const result = await window.__nativeUiLayoutSyncResult
          delete window.__nativeUiLayoutSyncResult
          return { stopped, ...result }
        }, importedProfiles[0].id)
      }
      assert.equal(
        spaciousHistorySync.stopped,
        true,
        'The native History layout fixture watcher should stop cleanly.',
      )
      assert.equal(spaciousHistorySync.error, undefined, spaciousHistorySync.error)
      assert.equal(
        spaciousHistorySync.summary.copied,
        1,
        'The native History layout fixture should produce one successful copy.',
      )
      const historyWithLayoutCopy = await page.evaluate(async () =>
        window.__TAURI_INTERNALS__.invoke('query_history', {
          filters: { level: null, syncId: null, query: '', from: null, to: null },
          options: {
            page: 1,
            limit: 25,
            sortKey: 'time',
            sortDirection: 'desc',
            includeUnassigned: false,
          },
        }),
      )
      historyEventsToDelete = historyWithLayoutCopy.summary.events
      assert.equal(
        historyEventsToDelete,
        importedEvents + 2,
        'The successful file copy and its sync summary should each add a History event.',
      )
      const layoutCopyEvent = historyWithLayoutCopy.items.find(
        (item) => item.filePath === spaciousHistoryDestinationPath,
      )
      assert.ok(
        layoutCopyEvent &&
          layoutCopyEvent.level === 'success' &&
          layoutCopyEvent.operation === 'copy' &&
          layoutCopyEvent.isImported !== true,
        'The spacious layout fixture must be a successful, native History copy.',
      )
      console.log('[native-ui] successful copy fixture prepared for openable History layout')

      const historyNavigationStartedAt = performance.now()
      await page.getByRole('button', { name: 'History', exact: true }).click()
      await page.locator('.history-page').waitFor()
      historyNavigationMs = Number((performance.now() - historyNavigationStartedAt).toFixed(1))
      await page.locator('.history-table-scroll tbody tr').first().waitFor()
      await page.locator('.history-pagination .history-item-range').waitFor()
      await assertAccessibleNames(page, 'History table', accessibilityTreeChecks)
      const historyTableAlignment = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.history-table-scroll [data-history-column]')).map(
          (cell) => getComputedStyle(cell).textAlign,
        ),
      )
      assert.ok(
        historyTableAlignment.length > 0 &&
          historyTableAlignment.every((alignment) => alignment === 'left'),
        'History table columns should share a left edge.',
      )
      const historyTableBeforeResize = await page
        .locator('.history-table-scroll [data-slot=table]')
        .evaluate((table) => {
          const rect = table.getBoundingClientRect()
          const columns = Object.fromEntries(
            Array.from(table.querySelectorAll('th[data-history-column]')).map((header) => [
              header.getAttribute('data-history-column'),
              Math.round(header.getBoundingClientRect().width),
            ]),
          )
          return { left: rect.left, width: rect.width, columns }
        })
      const fileColumnBeforeResize = await page
        .locator('.history-table-scroll th[data-history-column="file"]')
        .evaluate((header) => header.getBoundingClientRect().width)
      const fileColumnResizer = page.getByRole('separator', { name: 'Resize the File column' })
      await fileColumnResizer.focus()
      const fileColumnResizerFocused = await fileColumnResizer.evaluate(
        (element) => document.activeElement === element,
      )
      await page.keyboard.press('ArrowRight')
      const fileColumnWidthSaved = await page.evaluate(
        () => JSON.parse(localStorage.getItem('onesync.ui.historyColumnWidths') || '{}').file,
      )
      assert.ok(
        fileColumnWidthSaved > fileColumnBeforeResize,
        `History column widths should be adjustable with the keyboard and persist in the app (before=${fileColumnBeforeResize}, saved=${fileColumnWidthSaved}, focused=${fileColumnResizerFocused}).`,
      )
      const historyTableAfterResize = await page
        .locator('.history-table-scroll [data-slot=table]')
        .evaluate((table) => {
          const rect = table.getBoundingClientRect()
          const columns = Object.fromEntries(
            Array.from(table.querySelectorAll('th[data-history-column]')).map((header) => [
              header.getAttribute('data-history-column'),
              Math.round(header.getBoundingClientRect().width),
            ]),
          )
          return { left: rect.left, width: rect.width, columns }
        })
      assert.ok(
        Math.abs(historyTableAfterResize.left - historyTableBeforeResize.left) <= 1,
        JSON.stringify({ historyTableBeforeResize, historyTableAfterResize }),
      )
      for (const [column, width] of Object.entries(historyTableBeforeResize.columns)) {
        if (column === 'file') continue
        assert.ok(
          Math.abs(historyTableAfterResize.columns[column] - width) <= 1,
          `${column} changed during file resize: ${JSON.stringify({ historyTableBeforeResize, historyTableAfterResize })}`,
        )
      }
      assert.ok(
        Math.abs(
          historyTableAfterResize.width -
            historyTableBeforeResize.width -
            (historyTableAfterResize.columns.file - historyTableBeforeResize.columns.file),
        ) <= 3,
        JSON.stringify({ historyTableBeforeResize, historyTableAfterResize }),
      )
      const pointerResizeHandle = page.getByRole('separator', { name: 'Resize the File column' })
      const pointerResizeBox = await pointerResizeHandle.boundingBox()
      assert.ok(pointerResizeBox)
      const historyTableBeforePointerResize = await page
        .locator('.history-table-scroll [data-slot=table]')
        .evaluate((table) => {
          const rect = table.getBoundingClientRect()
          const columns = Object.fromEntries(
            Array.from(table.querySelectorAll('th[data-history-column]')).map((header) => [
              header.getAttribute('data-history-column'),
              Math.round(header.getBoundingClientRect().width),
            ]),
          )
          return { left: rect.left, width: rect.width, columns }
        })
      await page.mouse.move(
        pointerResizeBox.x + pointerResizeBox.width / 2,
        pointerResizeBox.y + pointerResizeBox.height / 2,
      )
      await page.mouse.down()
      await page.mouse.move(
        pointerResizeBox.x + pointerResizeBox.width / 2 + 32,
        pointerResizeBox.y + pointerResizeBox.height / 2,
        { steps: 4 },
      )
      await page.mouse.up()
      const historyTableAfterPointerResize = await page
        .locator('.history-table-scroll [data-slot=table]')
        .evaluate((table) => {
          const rect = table.getBoundingClientRect()
          const columns = Object.fromEntries(
            Array.from(table.querySelectorAll('th[data-history-column]')).map((header) => [
              header.getAttribute('data-history-column'),
              Math.round(header.getBoundingClientRect().width),
            ]),
          )
          return { left: rect.left, width: rect.width, columns }
        })
      assert.ok(
        Math.abs(historyTableAfterPointerResize.left - historyTableBeforePointerResize.left) <= 1,
        JSON.stringify({ historyTableBeforePointerResize, historyTableAfterPointerResize }),
      )
      for (const [column, width] of Object.entries(historyTableBeforePointerResize.columns)) {
        if (column === 'file') continue
        assert.ok(
          Math.abs(historyTableAfterPointerResize.columns[column] - width) <= 1,
          `${column} changed during pointer resize: ${JSON.stringify({ historyTableBeforePointerResize, historyTableAfterPointerResize })}`,
        )
      }
      assert.ok(
        Math.abs(
          historyTableAfterPointerResize.width -
            historyTableBeforePointerResize.width -
            (historyTableAfterPointerResize.columns.file -
              historyTableBeforePointerResize.columns.file),
        ) <= 3,
        JSON.stringify({ historyTableBeforePointerResize, historyTableAfterPointerResize }),
      )
      await page.screenshot({
        path: historyResizedScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      const historyColumnFilterPopover = page.locator('.onesync-table-action-panel__popover').last()
      await historyColumnFilterPopover.waitFor({ state: 'visible' })
      const historyColumnFilterPopoverMetrics = await historyColumnFilterPopover.evaluate(
        (surface) => ({
          scrollHeight: surface.scrollHeight,
          clientHeight: surface.clientHeight,
          contentBottom: Math.round(
            surface.querySelector('.onesync-table-action-panel__content').getBoundingClientRect()
              .bottom,
          ),
          actionsTop: Math.round(
            surface.querySelector('.onesync-table-action-panel__actions').getBoundingClientRect()
              .top,
          ),
          arrow: Boolean(
            surface.querySelector('[data-onesync-arrow]')?.getBoundingClientRect().width,
          ),
          bounds: (() => {
            const rect = surface.getBoundingClientRect()
            return { top: rect.top, bottom: rect.bottom, height: rect.height }
          })(),
          viewportHeight: innerHeight,
        }),
      )
      assert.ok(
        historyColumnFilterPopoverMetrics.arrow,
        JSON.stringify(historyColumnFilterPopoverMetrics),
      )
      assert.ok(
        historyColumnFilterPopoverMetrics.scrollHeight <=
          historyColumnFilterPopoverMetrics.clientHeight + 1,
        `Short History filter popover should not scroll: ${JSON.stringify(historyColumnFilterPopoverMetrics)}`,
      )
      assert.ok(
        historyColumnFilterPopoverMetrics.actionsTop >=
          historyColumnFilterPopoverMetrics.contentBottom,
        `History Filter actions must not cover fields: ${JSON.stringify(historyColumnFilterPopoverMetrics)}`,
      )
      assert.ok(
        historyColumnFilterPopoverMetrics.bounds.top >= 0 &&
          historyColumnFilterPopoverMetrics.bounds.bottom <=
            historyColumnFilterPopoverMetrics.viewportHeight,
        JSON.stringify(historyColumnFilterPopoverMetrics),
      )
      await page.screenshot({
        path: historyFilterPopoverScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      const unassignedSwitch = historyColumnFilterPopover.getByRole('switch', {
        name: 'Include activity without a profile',
        exact: true,
      })
      assert.equal(
        await unassignedSwitch.count(),
        0,
        'All profiles already include unassigned activity',
      )
      await historyColumnFilterPopover
        .getByRole('combobox', { name: 'History profile filter', exact: true })
        .click()
      await page.getByRole('option', { name: 'Migrated profile', exact: true }).click()
      await unassignedSwitch.waitFor({ state: 'visible' })
      await historyColumnFilterPopover
        .getByRole('button', { name: 'Help for Include activity without a profile', exact: true })
        .click()
      const unassignedHelp = page.getByText(
        'When a profile is selected, also show matching activity that has no profile assigned.',
        { exact: true },
      )
      await unassignedHelp.waitFor()
      await assertAccessibleNames(page, 'Unified History filter panel', accessibilityTreeChecks)
      await page.keyboard.press('Escape')
      await unassignedHelp.waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Apply filters' }).waitFor({ state: 'hidden' })
      const historyQuickSearch = page.getByRole('searchbox', { name: 'Search history' })
      assert.equal(await historyQuickSearch.count(), 1)
      assert.equal(await page.locator('.history-toolbar__search').count(), 1)
      assert.equal(
        await historyQuickSearch.evaluate((search) =>
          Boolean(search.closest('.onesync-table-action-panel')),
        ),
        false,
      )
      await page.getByRole('button', { name: 'Sort', exact: true }).click()
      const historySortPanel = page.locator('.onesync-table-action-panel__popover').last()
      await historySortPanel.waitFor({ state: 'visible' })
      const historySortArrow = await historySortPanel.evaluate((surface) =>
        Boolean(surface.querySelector('[data-onesync-arrow]')?.getBoundingClientRect().width),
      )
      assert.ok(historySortArrow, 'The consolidated Sort popover must retain its arrow.')
      await page.screenshot({
        path: historySortPopoverScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await page.keyboard.press('Escape')
      for (const width of [320, 390, 768, 1040]) {
        await setSimulatedWebViewViewport(page, { width, height: 844 })
        await page.waitForFunction(() => {
          const historyPage = document.querySelector('.history-page')
          if (!historyPage) return false
          const compact = historyPage.getBoundingClientRect().width < 760
          const columnCount = historyPage.querySelectorAll('.history-table-scroll thead th').length
          return (
            historyPage.getAttribute('data-history-compact') === String(compact) &&
            columnCount === (compact ? 3 : 6)
          )
        })
        const historyResponsiveState = await page.evaluate(() => {
          const historyPage = document.querySelector('.history-page')
          return {
            viewport: window.innerWidth,
            pageWidth: historyPage?.getBoundingClientRect().width ?? 0,
            compact: historyPage?.getAttribute('data-history-compact') === 'true',
            columns: historyPage?.querySelectorAll('.history-table-scroll thead th').length ?? 0,
          }
        })
        const expectedCompact = historyResponsiveState.pageWidth < 760
        console.log(
          `[native-ui] History responsive ${width}px: ${JSON.stringify(historyResponsiveState)}`,
        )
        assert.ok(
          historyResponsiveState.compact === expectedCompact &&
            historyResponsiveState.columns === (expectedCompact ? 3 : 6),
          `History should switch table layout at its measured container breakpoint: ${JSON.stringify({ expectedCompact, ...historyResponsiveState })}`,
        )
        const filterLayout = await page.evaluate(() => {
          const viewport = window.innerWidth
          const controls = Array.from(
            document.querySelectorAll(
              '.history-toolbar__table-actions .onesync-table-action-panel__trigger, .history-toolbar__more',
            ),
          )
            .map((element) => {
              const bounds = element.getBoundingClientRect()
              return {
                left: Math.round(bounds.left),
                right: Math.round(bounds.right),
                top: Math.round(bounds.top),
                bottom: Math.round(bounds.bottom),
              }
            })
            .filter((control) => control.right > control.left && control.bottom > control.top)
          const overlaps = []
          for (let leftIndex = 0; leftIndex < controls.length; leftIndex += 1) {
            for (let rightIndex = leftIndex + 1; rightIndex < controls.length; rightIndex += 1) {
              const left = controls[leftIndex]
              const right = controls[rightIndex]
              if (
                left.left < right.right &&
                right.left < left.right &&
                left.top < right.bottom &&
                right.top < left.bottom
              ) {
                overlaps.push([leftIndex, rightIndex])
              }
            }
          }
          return {
            viewport,
            controls,
            overlaps,
            clipped: controls.some((control) => control.left < 0 || control.right > viewport),
          }
        })
        assert.ok(
          !filterLayout.clipped && filterLayout.overlaps.length === 0,
          `History toolbar and column filters should fit without overlap at ${width}px: ${JSON.stringify(filterLayout)}`,
        )
        if (width === 320 || width === 390) {
          const fileColumn = await page
            .locator('.history-table-scroll thead th')
            .nth(1)
            .boundingBox()
          assert.ok(
            fileColumn && fileColumn.x >= 0 && fileColumn.x + fileColumn.width <= width,
            `The History file column should fit in the first ${width}px viewport: ${JSON.stringify(fileColumn)}`,
          )
          if (width === 390) {
            await page.screenshot({
              path: historyNarrowScreenshotPath,
              fullPage: true,
              animations: 'disabled',
            })
            const compactHistoryRow = page.locator('.history-row--touch').first()
            await compactHistoryRow.waitFor()
            await compactHistoryRow.click({ position: { x: 8, y: 8 } })
            const historyDetailsDialog = page.getByRole('dialog', { name: 'History event details' })
            await historyDetailsDialog.waitFor()
            await page.screenshot({
              path: historyDetailsTouchScreenshotPath,
              fullPage: true,
              animations: 'disabled',
            })
            await historyDetailsDialog.getByRole('button', { name: 'Close' }).last().click()
            await historyDetailsDialog.waitFor({ state: 'detached' })
            await setAppTheme(page, 'dark')
            await page.locator('.app-frame[data-theme="dark"]').waitFor()
            await page
              .locator('.history-row--touch')
              .first()
              .click({ position: { x: 8, y: 8 } })
            await page.getByRole('dialog', { name: 'History event details' }).waitFor()
            await page.screenshot({
              path: historyDetailsTouchDarkScreenshotPath,
              fullPage: true,
              animations: 'disabled',
            })
            await page
              .getByRole('dialog', { name: 'History event details' })
              .getByRole('button', { name: 'Close' })
              .last()
              .click()
            await page
              .getByRole('dialog', { name: 'History event details' })
              .waitFor({ state: 'detached' })
            await setAppTheme(page, 'light')
            await page.locator('.app-frame[data-theme="light"]').waitFor()
          }
        }
        if (width === 1040) {
          const historyMediumLayout = await page.evaluate(() => {
            const historyPage = document.querySelector('.history-page')
            const scroller = document.querySelector('.history-table-scroll')
            const table = scroller?.querySelector('[data-slot=table]')
            return {
              viewport: window.innerWidth,
              document: document.documentElement.scrollWidth,
              compact: historyPage?.getAttribute('data-history-compact') ?? null,
              pageWidth: Math.round(historyPage?.getBoundingClientRect().width ?? 0),
              columns: historyPage?.querySelectorAll('.history-table-scroll thead th').length ?? 0,
              clientWidth: scroller?.clientWidth ?? 0,
              scrollWidth: scroller?.scrollWidth ?? 0,
              tableWidth: table ? Math.round(table.getBoundingClientRect().width) : 0,
            }
          })
          assert.ok(
            historyMediumLayout.columns === (historyMediumLayout.pageWidth < 760 ? 3 : 6) &&
              historyMediumLayout.document <= historyMediumLayout.viewport &&
              (historyMediumLayout.compact !== 'true' ||
                historyMediumLayout.scrollWidth <= historyMediumLayout.clientWidth + 1),
            `History should match its measured container width without escaping the table viewport: ${JSON.stringify(historyMediumLayout)}`,
          )
          historyMediumLayoutPassed = true
          await page.screenshot({
            path: historyMediumScreenshotPath,
            fullPage: true,
            animations: 'disabled',
          })
        }
      }
      await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
      const historyToolbarWide = await page.evaluate(() => {
        const heading = document.querySelector('.history-toolbar h1')?.getBoundingClientRect()
        const tableActions = document
          .querySelector('.history-toolbar__table-actions')
          ?.getBoundingClientRect()
        const actions = document.querySelector('.history-toolbar__more')?.getBoundingClientRect()
        const firstAction = document
          .querySelector('.history-toolbar__table-actions .onesync-table-action-panel__trigger')
          ?.getBoundingClientRect()
        const search = document.querySelector('.history-toolbar__search')?.getBoundingClientRect()
        const pagination = document.querySelector('.history-pagination')?.getBoundingClientRect()
        const range = document.querySelector('.history-item-range')?.getBoundingClientRect()
        const controls = document
          .querySelector('.history-pagination__controls')
          ?.getBoundingClientRect()
        const pageSize = document
          .querySelector('.history-pagination [data-slot=select-trigger]')
          ?.getBoundingClientRect()
        const pageNavigation = document
          .querySelector('.history-pagination .page-navigation')
          ?.getBoundingClientRect()
        const tableScroll = document.querySelector('.history-table-scroll')
        const table = tableScroll?.querySelector('[data-slot=table]')
        const tableBounds = table?.getBoundingClientRect()
        const statusBar = document.querySelector('.app-status-bar')?.getBoundingClientRect()
        const paginationCenters = [range, pageSize, pageNavigation]
          .filter(Boolean)
          .map((rect) => (rect.top + rect.bottom) / 2)
        return {
          titleSearchOffset:
            heading && search
              ? Math.abs((heading.top + heading.bottom - search.top - search.bottom) / 2)
              : null,
          bottomGap: pagination && statusBar ? Math.round(statusBar.top - pagination.bottom) : null,
          tableActionsTop: tableActions ? Math.round(tableActions.top) : null,
          tableActionsRight: tableActions ? Math.round(tableActions.right) : null,
          actionsTop: actions ? Math.round(actions.top) : null,
          actionsRight: actions ? Math.round(actions.right) : null,
          actionsHeight: actions ? Math.round(actions.height) : null,
          firstActionWidth: firstAction ? Math.round(firstAction.width) : null,
          actionGroupGap:
            tableActions && search ? Math.round(tableActions.left - search.right) : null,
          rangeControlsGap: range && controls ? Math.round(controls.left - range.right) : null,
          controlsRight: controls ? Math.round(controls.right) : null,
          paginationRight: pagination ? Math.round(pagination.right) : null,
          rangeControlsOverlap: Boolean(
            range &&
            controls &&
            range.left < controls.right &&
            range.right > controls.left &&
            range.top < controls.bottom &&
            range.bottom > controls.top,
          ),
          paginationCenters,
          paginationSingleRow:
            paginationCenters.length === 3 &&
            Math.max(...paginationCenters) - Math.min(...paginationCenters) <= 2,
          tableWidth: tableBounds ? Math.round(tableBounds.width) : null,
          tableViewportWidth: tableScroll?.clientWidth ?? null,
          tableScrollWidth: tableScroll?.scrollWidth ?? null,
        }
      })
      assert.ok(
        historyToolbarWide.titleSearchOffset !== null &&
          historyToolbarWide.titleSearchOffset <= 2 &&
          historyToolbarWide.bottomGap !== null &&
          historyToolbarWide.bottomGap <= 16 &&
          historyToolbarWide.bottomGap >= 0 &&
          historyToolbarWide.tableActionsTop !== null &&
          historyToolbarWide.actionsTop !== null &&
          Math.abs(historyToolbarWide.tableActionsTop - historyToolbarWide.actionsTop) <= 4 &&
          historyToolbarWide.tableActionsRight === historyToolbarWide.actionsRight &&
          historyToolbarWide.actionGroupGap !== null &&
          historyToolbarWide.actionGroupGap >= 0 &&
          historyToolbarWide.firstActionWidth !== null &&
          historyToolbarWide.rangeControlsGap !== null &&
          historyToolbarWide.rangeControlsGap >= 0 &&
          historyToolbarWide.controlsRight !== null &&
          historyToolbarWide.paginationRight !== null &&
          historyToolbarWide.controlsRight <= historyToolbarWide.paginationRight + 1 &&
          !historyToolbarWide.rangeControlsOverlap &&
          historyToolbarWide.paginationSingleRow &&
          historyToolbarWide.tableWidth !== null &&
          historyToolbarWide.tableViewportWidth !== null &&
          historyToolbarWide.tableWidth >= historyToolbarWide.tableViewportWidth - 1 &&
          historyToolbarWide.actionsHeight <= 44,
        `History toolbar should align and keep pagination on one row at 1440px, and its table should fill available width before scrolling: ${JSON.stringify(historyToolbarWide)}`,
      )
      await setSimulatedWebViewViewport(page, { width: 900, height: 780 })
      const historyTimeHeader = await page.evaluate(() => {
        const cell = document.querySelector(
          '.history-table-scroll thead th[data-history-column="time"]',
        )
        const label = cell?.querySelector('.history-column-header__label')
        const bounds = cell?.getBoundingClientRect()
        const table = document.querySelector('.history-table-scroll [data-slot=table]')
        const tableScroller = document.querySelector('.history-table-scroll')
        return {
          viewportWidth: window.innerWidth,
          label: label?.textContent?.trim() ?? null,
          whiteSpace: label ? getComputedStyle(label).whiteSpace : null,
          headerButtons: cell?.querySelectorAll('button').length ?? 0,
          cellWidth: bounds ? Math.round(bounds.width) : null,
          cellStyle: cell
            ? {
                width: getComputedStyle(cell).width,
                minWidth: getComputedStyle(cell).minWidth,
                column: cell.getAttribute('data-history-column'),
              }
            : null,
          tableWidth: table ? Math.round(table.getBoundingClientRect().width) : null,
          columns: Array.from(document.querySelectorAll('.history-table-scroll thead th')).map(
            (header) => ({
              column: header.getAttribute('data-history-column'),
              width: Math.round(header.getBoundingClientRect().width),
              minWidth: getComputedStyle(header).minWidth,
            }),
          ),
          compact: document.querySelector('.history-page')?.getAttribute('data-history-compact'),
          columnWidthVar: tableScroller
            ? getComputedStyle(tableScroller).getPropertyValue('--history-width-time')
            : null,
          columnWidthStorage: localStorage.getItem('onesync.ui.historyColumnWidths'),
          tableStyle: table?.getAttribute('style') ?? null,
        }
      })
      assert.ok(
        historyTimeHeader.label === 'Time' &&
          historyTimeHeader.whiteSpace === 'nowrap' &&
          historyTimeHeader.headerButtons === 0 &&
          historyTimeHeader.cellWidth !== null &&
          historyTimeHeader.cellWidth >= 126,
        `History table headings should remain plain and readable at 900px: ${JSON.stringify(historyTimeHeader)}`,
      )
      const sortButton = page.getByRole('button', { name: 'Sort', exact: true })
      await sortButton.focus()
      await page.keyboard.press('Enter')
      await page.getByRole('combobox', { name: 'Sort by' }).waitFor()
      await page.getByRole('combobox', { name: 'Sort by' }).click()
      await page.getByRole('option', { name: 'File', exact: true }).click()
      await page.getByRole('combobox', { name: 'Order' }).click()
      await page.getByRole('option', { name: 'Ascending', exact: true }).click()
      await page.getByRole('button', { name: 'Apply sort' }).click()
      await page.waitForFunction(
        () =>
          document
            .querySelector('.history-table-scroll th[data-history-column="file"]')
            ?.getAttribute('aria-sort') === 'ascending',
      )
      await sortButton.click()
      await page.getByRole('combobox', { name: 'Order' }).click()
      await page.getByRole('option', { name: 'Descending', exact: true }).click()
      await page.getByRole('button', { name: 'Apply sort' }).click()
      await page.waitForFunction(
        () =>
          document
            .querySelector('.history-table-scroll th[data-history-column="file"]')
            ?.getAttribute('aria-sort') === 'descending',
      )
      historyKeyboardSortPassed = true
      await page.screenshot({
        path: historyTimeHeaderScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await page.locator('.primary-nav .onesync-nav-item').nth(3).click()
      await page.locator('.settings-page').waitFor()
      const historyTestLanguage = page.locator('.settings-page [role="combobox"]').nth(1)
      await historyTestLanguage.click()
      await page.getByRole('option').nth(1).click()
      await page.locator('.primary-nav .onesync-nav-item').nth(2).click()
      await page.locator('.history-page').waitFor()
      await setSimulatedWebViewViewport(page, { width: 1180, height: 780 })
      await page.waitForFunction(
        () => document.querySelectorAll('.history-table-scroll thead th').length === 6,
      )
      const historyVietnameseHeaders = await page.evaluate(() => {
        const labels = Array.from(
          document.querySelectorAll('.history-table-scroll thead .history-column-header__label'),
        )
        return {
          labels: labels.map((label) => ({
            label: label.textContent?.trim() ?? '',
            whiteSpace: getComputedStyle(label).whiteSpace,
          })),
          headerButtons: document.querySelectorAll('.history-table-scroll thead button').length,
        }
      })
      assert.ok(
        historyVietnameseHeaders.labels.length === 6 &&
          historyVietnameseHeaders.headerButtons === 0 &&
          historyVietnameseHeaders.labels.every((header) => header.whiteSpace === 'nowrap'),
        `Vietnamese History column headings should stay on one line at 1180px: ${JSON.stringify(historyVietnameseHeaders)}`,
      )
      await page.screenshot({
        path: historyVietnameseMediumScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await page.locator('.primary-nav .onesync-nav-item').nth(3).click()
      await page.locator('.settings-page').waitFor()
      const restoreHistoryTestLanguage = page.locator('.settings-page [role="combobox"]').nth(1)
      await restoreHistoryTestLanguage.click()
      await page.getByRole('option').nth(0).click()
      await page.locator('.primary-nav .onesync-nav-item').nth(2).click()
      await page.locator('.history-page').waitFor()
      await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await expandAdvancedHistoryFilters(page.getByRole('dialog', { name: 'Filter' }))
      const activityFilter = page.getByRole('searchbox', { name: 'Filter activity' })
      await activityFilter.fill('Native migration')
      await page.getByRole('button', { name: 'Apply filters' }).click()
      await page.screenshot({
        path: historyActivityFilterScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await activityFilter.fill('no matching activity')
      await page.getByRole('button', { name: 'Apply filters' }).click()
      await page.getByText('No history events match these filters.').waitFor()
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await page.getByRole('button', { name: 'Clear filters' }).click()
      await page.locator('.history-table-scroll tbody tr').first().waitFor()

      const historyPageSize = page.getByRole('combobox', { name: 'History page size' })
      const historyWindowStartedAt = performance.now()
      await historyPageSize.click()
      assert.deepEqual(await page.getByRole('option').allTextContents(), [
        '25 rows',
        '50 rows',
        '100 rows',
      ])
      await page.getByRole('option', { name: '100 rows' }).click()
      await page.waitForFunction(
        () => document.querySelectorAll('.history-table-scroll tbody tr').length === 100,
      )
      historyMaxRowRenderMs = Number((performance.now() - historyWindowStartedAt).toFixed(1))
      historyMaxRowDomNodes = await page.evaluate(
        () => document.querySelectorAll('.history-table-scroll table *').length,
      )
      historyScrollSizing = await page.evaluate(async () => {
        const scroller = document.querySelector('.history-table-scroll')
        if (!scroller) throw new Error('The History scroll region is missing.')
        const initialHeight = scroller.scrollHeight
        const step = Math.max(200, Math.floor(scroller.clientHeight / 2))
        const waitForPaint = () =>
          new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        for (let scrollTop = 0; scrollTop < scroller.scrollHeight; scrollTop += step) {
          scroller.scrollTop = scrollTop
          await waitForPaint()
        }
        scroller.scrollTop = scroller.scrollHeight
        await waitForPaint()
        const finalHeight = scroller.scrollHeight
        scroller.scrollTop = 0
        await waitForPaint()
        return {
          initialHeight,
          finalHeight,
          changeRatio: Math.abs(finalHeight - initialHeight) / Math.max(initialHeight, 1),
        }
      })
      assert.ok(
        historyScrollSizing.changeRatio <= 0.05,
        `History content visibility should preserve scroll geometry: ${JSON.stringify(historyScrollSizing)}`,
      )
      historyStatusBadgeFontSize = await page
        .locator('.history-table-scroll tbody [data-slot=badge]')
        .first()
        .evaluate((badge) => Number.parseFloat(getComputedStyle(badge).fontSize))
      assert.ok(
        historyStatusBadgeFontSize >= 11,
        `History status text should meet the 11px readability floor: ${historyStatusBadgeFontSize}px`,
      )
      await page.screenshot({
        path: historyMaxWindowScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await setAppTheme(page, 'dark')
      await page.screenshot({
        path: historyDarkScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await page
        .locator('.onesync-table-action-panel__popover')
        .last()
        .waitFor({ state: 'visible' })
      await page.screenshot({
        path: historyFilterPopoverDarkScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await page.getByRole('button', { name: 'Sort', exact: true }).click()
      await page
        .locator('.onesync-table-action-panel__popover')
        .last()
        .waitFor({ state: 'visible' })
      await page.screenshot({
        path: historySortPopoverDarkScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await page.getByRole('button', { name: 'Sort', exact: true }).click()
      await setAppTheme(page, 'light')
      await historyPageSize.click()
      await page.getByRole('option', { name: '50 rows' }).click()
      await page.waitForFunction(
        () => document.querySelectorAll('.history-table-scroll tbody tr').length === 50,
      )

      await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
      await page.waitForFunction(
        () => document.querySelectorAll('.history-table-scroll thead th').length === 3,
      )
      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      const historyFilterDialog = page.getByRole('dialog', { name: 'Filter' })
      await historyFilterDialog.waitFor()
      await expandAdvancedHistoryFilters(historyFilterDialog)
      await page.getByRole('searchbox', { name: 'Filter activity' }).waitFor()
      const historyFilterDialogLayout = await historyFilterDialog.evaluate((surface) => {
        const bounds = surface.getBoundingClientRect()
        const content = surface
          .querySelector('.onesync-table-action-panel__content')
          ?.getBoundingClientRect()
        const actions = surface.querySelector('[data-slot=dialog-footer]')?.getBoundingClientRect()
        return {
          left: Math.round(bounds.left),
          right: Math.round(bounds.right),
          bottom: Math.round(bounds.bottom),
          viewportWidth: innerWidth,
          viewportHeight: innerHeight,
          contentBottom: Math.round(content?.bottom ?? 0),
          actionsTop: Math.round(actions?.top ?? 0),
        }
      })
      assert.ok(
        historyFilterDialogLayout.left >= 0 &&
          historyFilterDialogLayout.right <= historyFilterDialogLayout.viewportWidth,
        JSON.stringify(historyFilterDialogLayout),
      )
      assert.ok(
        historyFilterDialogLayout.bottom <= historyFilterDialogLayout.viewportHeight,
        JSON.stringify(historyFilterDialogLayout),
      )
      assert.ok(
        historyFilterDialogLayout.actionsTop >= historyFilterDialogLayout.contentBottom,
        `Mobile History Filter actions must not cover fields: ${JSON.stringify(historyFilterDialogLayout)}`,
      )
      await page.screenshot({
        path: historyFilterDialogNarrowScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await historyFilterDialog.getByRole('button', { name: 'Close' }).click()
      await page.getByRole('button', { name: 'Sort', exact: true }).click()
      const historySortDialog = page.getByRole('dialog', { name: 'Sort' })
      await historySortDialog.waitFor()
      await page.screenshot({
        path: historySortDialogNarrowScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await historySortDialog.getByRole('button', { name: 'Close' }).click()

      await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
      await page.getByRole('button', { name: 'History actions' }).click()
      await page.getByRole('menuitemradio', { name: 'Spacious' }).click()
      await page.waitForFunction(
        () =>
          document.querySelector('.history-page')?.getAttribute('data-history-density') ===
          'spacious',
      )
      const historySpaciousColumnStyles = await page.evaluate(() => {
        const tableRoot = document.querySelector('.history-table-scroll')
        const table = tableRoot?.querySelector('table')
        return {
          tableLayout: table?.style.tableLayout ?? '',
          tableWidth: table?.style.width ?? '',
          tableMinWidth: table?.style.minWidth ?? '',
          fileColumns: Array.from(
            tableRoot?.querySelectorAll('[data-history-column="file"]') ?? [],
          ).map((column) => ({
            width: column.style.width,
            minWidth: column.style.minWidth,
            maxWidth: column.style.maxWidth,
          })),
        }
      })
      historySpaciousTextMetrics = await page.evaluate(() => {
        const tableRoot = document.querySelector('.history-table-scroll')
        const table = tableRoot?.querySelector('table')
        const fileColumns = Array.from(
          tableRoot?.querySelectorAll('[data-history-column="file"]') ?? [],
        )
        if (table) {
          table.style.tableLayout = 'fixed'
          table.style.width = '100%'
          fileColumns.forEach((column) => {
            column.style.width = '200px'
            column.style.minWidth = '200px'
            column.style.maxWidth = '200px'
          })
        }
        const button = tableRoot?.querySelector('.history-file-open--wrap')
        const label = button?.querySelector('.history-file-path-label--wrap')
        if (!button || !label) return null
        const buttonBounds = button.getBoundingClientRect()
        const labelBounds = label.getBoundingClientRect()
        const labelStyle = getComputedStyle(label)
        const computedLineHeight = Number.parseFloat(labelStyle.lineHeight)
        return {
          rowCount: tableRoot?.querySelectorAll('tbody tr').length ?? 0,
          activityWhiteSpace: getComputedStyle(tableRoot?.querySelector('tbody tr td:nth-child(5)'))
            .whiteSpace,
          fileLabelWhiteSpace: labelStyle.whiteSpace,
          fileLabelLineHeight: Number.isFinite(computedLineHeight)
            ? computedLineHeight
            : Number.parseFloat(labelStyle.fontSize) * 1.2,
          fileLabelHeight: Math.round(labelBounds.height),
          fileLabelScrollHeight: label.scrollHeight,
          fileButtonComputedHeight: Number.parseFloat(getComputedStyle(button).height),
          fileButtonHeight: Math.round(buttonBounds.height),
        }
      })
      assert.ok(
        historySpaciousTextMetrics,
        'Spacious History must render an openable file-name control.',
      )
      assert.equal(historySpaciousTextMetrics.activityWhiteSpace, 'normal')
      assert.equal(historySpaciousTextMetrics.fileLabelWhiteSpace, 'normal')
      assert.ok(
        historySpaciousTextMetrics.fileLabelHeight >=
          historySpaciousTextMetrics.fileLabelLineHeight * 2,
        `The narrow spacious file label should wrap onto multiple lines: ${JSON.stringify(historySpaciousTextMetrics)}`,
      )
      assert.ok(
        historySpaciousTextMetrics.fileButtonComputedHeight >=
          historySpaciousTextMetrics.fileLabelHeight,
        `Wrapped file names must not be clipped by a fixed-height button: ${JSON.stringify(historySpaciousTextMetrics)}`,
      )
      assert.ok(
        historySpaciousTextMetrics.fileButtonHeight >= historySpaciousTextMetrics.fileLabelHeight,
        `The file-name button must contain all wrapped text: ${JSON.stringify(historySpaciousTextMetrics)}`,
      )
      assert.ok(historySpaciousTextMetrics.rowCount > 0)
      await page.screenshot({
        path: historySpaciousScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await page.evaluate((previousStyles) => {
        const tableRoot = document.querySelector('.history-table-scroll')
        const table = tableRoot?.querySelector('table')
        if (table) {
          table.style.tableLayout = previousStyles.tableLayout
          table.style.width = previousStyles.tableWidth
          table.style.minWidth = previousStyles.tableMinWidth
        }
        Array.from(tableRoot?.querySelectorAll('[data-history-column="file"]') ?? []).forEach(
          (column, index) => {
            const style = previousStyles.fileColumns[index]
            if (!style) return
            column.style.width = style.width
            column.style.minWidth = style.minWidth
            column.style.maxWidth = style.maxWidth
          },
        )
      }, historySpaciousColumnStyles)
      await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
      await page.waitForFunction(
        () =>
          document.querySelector('.history-page')?.getAttribute('data-history-compact') === 'true',
      )
      const spaciousNarrowTextMetrics = await page.evaluate(() => {
        const label = document.querySelector('.history-file-path-label--wrap')
        const button = label?.closest('.history-file-open--wrap')
        if (!label || !button) return null
        const labelHeight = label.getBoundingClientRect().height
        return {
          density: document.querySelector('.history-page')?.getAttribute('data-history-density'),
          compact: document.querySelector('.history-page')?.getAttribute('data-history-compact'),
          labelHeight: Math.round(labelHeight),
          buttonHeight: Math.round(button.getBoundingClientRect().height),
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
        }
      })
      assert.ok(
        spaciousNarrowTextMetrics,
        'Spacious History must keep its file-name control available on narrow screens.',
      )
      assert.equal(spaciousNarrowTextMetrics.density, 'spacious')
      assert.equal(spaciousNarrowTextMetrics.compact, 'true')
      assert.ok(
        spaciousNarrowTextMetrics.buttonHeight >= spaciousNarrowTextMetrics.labelHeight,
        `Narrow spacious file names must remain fully visible: ${JSON.stringify(spaciousNarrowTextMetrics)}`,
      )
      assert.equal(
        spaciousNarrowTextMetrics.document,
        spaciousNarrowTextMetrics.viewport,
        JSON.stringify(spaciousNarrowTextMetrics),
      )
      await page.screenshot({
        path: historySpaciousNarrowScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
      await page.waitForFunction(
        () =>
          document.querySelector('.history-page')?.getAttribute('data-history-compact') === 'false',
      )
      await page.getByRole('button', { name: 'History actions' }).click()
      await page.getByRole('menuitemradio', { name: 'Comfortable' }).click()

      await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
      await page.waitForFunction(
        () =>
          document.querySelector('.history-page')?.getAttribute('data-history-density') ===
          'comfortable',
      )
      await openHistoryDeletion(page)
      await assertAccessibleNames(page, 'History deletion dialog', accessibilityTreeChecks)
      await page.getByRole('combobox', { name: 'History deletion period' }).click()
      await page.getByRole('option', { name: 'Any date' }).click()
      await page.getByText(`${historyEventsToDelete} history events will be deleted.`).waitFor()
      await page.waitForFunction(() => {
        const button = document.querySelector(
          '.history-delete-actions [data-destructive-action="true"]',
        )
        return button instanceof HTMLButtonElement && !button.disabled
      })
      await page.waitForTimeout(200)
      const historyDeleteContrast = await readContrastRatio(
        page.locator('.history-delete-actions [data-destructive-action="true"]'),
      )
      assert.ok(
        historyDeleteContrast.ratio >= 4.5,
        `History delete action should meet text contrast in light theme: ${JSON.stringify(historyDeleteContrast)}`,
      )
      destructiveContrastChecks.historyLight = historyDeleteContrast.ratio
      const narrowDeletionWidths = await page.evaluate(() => ({
        surface:
          document.querySelector('.history-delete-surface')?.getBoundingClientRect().width ?? 0,
        bodyDisplay: getComputedStyle(
          document.querySelector('.history-delete-surface .onesync-dialog-body-slot'),
        ).display,
        form: document.querySelector('.history-delete-form')?.getBoundingClientRect().width ?? 0,
      }))
      await page.screenshot({
        path: historyDeletionNarrowScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      assert.ok(
        narrowDeletionWidths.bodyDisplay === 'flex' &&
          narrowDeletionWidths.form / narrowDeletionWidths.surface >= 0.8,
        `History delete content should use its narrow dialog width: ${JSON.stringify(narrowDeletionWidths)}`,
      )
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
      await openHistoryDeletion(page)
      await page.getByRole('combobox', { name: 'History deletion period' }).click()
      await page.getByRole('option', { name: 'Any date' }).click()
      await page
        .getByRole('combobox', { name: 'History deletion period' })
        .getByText('Any date')
        .waitFor()
      await page.getByText(`${historyEventsToDelete} history events will be deleted.`).waitFor()
      const deletionWidths = await page.evaluate(() => {
        const surface = document.querySelector('.history-delete-surface')
        const body = surface?.querySelector('.onesync-dialog-body-slot')
        const form = surface?.querySelector('.history-delete-form')
        return {
          surface: surface?.getBoundingClientRect().width ?? 0,
          bodyDisplay: body ? getComputedStyle(body).display : null,
          form: form?.getBoundingClientRect().width ?? 0,
        }
      })
      await page.screenshot({
        path: historyDeletionScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      assert.ok(
        deletionWidths.bodyDisplay === 'flex' &&
          deletionWidths.form / deletionWidths.surface >= 0.8,
        `History delete content should use its dialog width: ${JSON.stringify(deletionWidths)}`,
      )
      await page.getByRole('button', { name: 'Review deletion' }).click()
      const statsBeforeHistoryDeletion = await page.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke('get_dashboard_stats'),
      )
      await page.getByRole('button', { name: 'Delete history' }).click()
      await page.getByText(`Deleted ${historyEventsToDelete} history events.`).waitFor()
      await page.getByText('No history events yet.', { exact: true }).waitFor()
      await page.screenshot({
        path: historyEmptyScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      console.log('[native-ui] History deletion confirmed')

      const deleted = await page.evaluate(async () =>
        window.__TAURI_INTERNALS__.invoke('query_history', {
          filters: { level: null, syncId: null, query: '', from: null, to: null },
          options: {
            page: 1,
            limit: 25,
            sortKey: 'time',
            sortDirection: 'desc',
            includeUnassigned: false,
          },
        }),
      )
      assert.equal(deleted.summary.events, 0)
      const statsAfterHistoryDeletion = await page.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke('get_dashboard_stats'),
      )
      assert.equal(statsAfterHistoryDeletion.totalFiles, statsBeforeHistoryDeletion.totalFiles)
      assert.equal(statsAfterHistoryDeletion.filesToday, statsBeforeHistoryDeletion.filesToday)
      deletedEvents = deleted.summary.events
    }

    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const themeDropdown = page.getByRole('combobox', { name: 'Theme', exact: true })
    await themeDropdown.click()
    await page.getByRole('option', { name: 'System', exact: true }).click()
    await page.waitForFunction(async () => {
      const settings = await window.__TAURI_INTERNALS__.invoke('get_settings')
      return settings.theme === 'system'
    })
    const initialRemoteAdminStatus = await page.evaluate(async () =>
      window.__TAURI_INTERNALS__.invoke('get_remote_account_status'),
    )
    assert.equal(initialRemoteAdminStatus.administratorExists, false)
    await page.screenshot({
      path: remoteAdminUnconfiguredScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })

    await page.emulateMedia({ colorScheme: 'dark' })
    await page.locator('.app-frame[data-theme="dark"]').waitFor()
    await page.getByRole('button', { name: 'Create Administrator', exact: true }).click()
    const createAdminDialog = page.locator('#remote-admin-dialog')
    await createAdminDialog.waitFor()
    formControlHeightChecks.remoteAdminCreateDark = await assertFormControlHeight(
      createAdminDialog,
      32,
      'Wide dark Administrator setup dialog',
    )
    const darkAdministratorPasswordButtons = createAdminDialog.locator(
      '.onesync-password-visibility',
    )
    assert.equal(await darkAdministratorPasswordButtons.count(), 2)
    await darkAdministratorPasswordButtons.first().hover()
    const darkAdministratorEyeHoverBackground = await darkAdministratorPasswordButtons
      .first()
      .evaluate((button) => getComputedStyle(button).backgroundColor)
    assert.equal(
      darkAdministratorEyeHoverBackground,
      'rgba(0, 0, 0, 0)',
      `Password eye hover must remain transparent in the desktop app: ${darkAdministratorEyeHoverBackground}`,
    )
    await darkAdministratorPasswordButtons.first().click()
    const darkAdministratorEyeSelectedMetrics = await darkAdministratorPasswordButtons
      .first()
      .evaluate((button) => ({
        pressed: button.getAttribute('aria-pressed'),
        backgroundColor: getComputedStyle(button).backgroundColor,
        focused: document.activeElement === button,
      }))
    assert.equal(
      darkAdministratorEyeSelectedMetrics.pressed,
      'true',
      JSON.stringify(darkAdministratorEyeSelectedMetrics),
    )
    assert.equal(
      darkAdministratorEyeSelectedMetrics.backgroundColor,
      'rgba(0, 0, 0, 0)',
      `Selected password eye must remain transparent in the desktop app: ${JSON.stringify(darkAdministratorEyeSelectedMetrics)}`,
    )
    assert.equal(
      darkAdministratorEyeSelectedMetrics.focused,
      true,
      JSON.stringify(darkAdministratorEyeSelectedMetrics),
    )
    await page.screenshot({
      path: remoteAdminCreateDialogDarkScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.mouse.move(0, 0)
    await createAdminDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await createAdminDialog.waitFor({ state: 'detached' })

    await page.emulateMedia({ colorScheme: 'light' })
    await page.locator('.app-frame[data-theme="light"]').waitFor()
    await page.getByRole('button', { name: 'Create Administrator', exact: true }).click()
    await createAdminDialog.waitFor()
    await createAdminDialog
      .getByRole('textbox', { name: 'Administrator username', exact: true })
      .fill('native.admin')
    await createAdminDialog.getByLabel('Password', { exact: true }).fill('NativeAdminPassword123!')
    await createAdminDialog
      .getByLabel('Confirm password', { exact: true })
      .fill('NativeAdminPassword123!')
    assert.equal(await createAdminDialog.locator('.onesync-password-visibility').count(), 2)
    const nativePasswordRevealHidden = await page.evaluate(() =>
      [...document.styleSheets].some((sheet) => {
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
    )
    assert.equal(
      nativePasswordRevealHidden,
      true,
      'OneSync password fields must hide the native reveal control.',
    )
    await page.screenshot({
      path: remoteAdminCreateDialogPopulatedScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await createAdminDialog
      .getByRole('button', { name: 'Create Administrator', exact: true })
      .click()
    await createAdminDialog.waitFor({ state: 'detached' })
    await page
      .getByText(
        'An Administrator account is configured. Manage Standard Users and remote registration from the Accounts page.',
      )
      .waitFor()
    await page.screenshot({
      path: remoteAdminConfiguredScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })

    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    await page.getByRole('button', { name: 'Reset password', exact: true }).click()
    const resetAdminDialog = page.locator('#remote-admin-dialog')
    await resetAdminDialog.waitFor()
    formControlHeightChecks.remoteAdminResetNarrow = await assertFormControlHeight(
      resetAdminDialog,
      40,
      'Narrow Administrator password dialog',
    )
    await page.screenshot({
      path: remoteAdminResetDialogNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await resetAdminDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await resetAdminDialog.waitFor({ state: 'detached' })
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })

    await page.emulateMedia({ colorScheme: 'dark' })
    await page.locator('.app-frame[data-theme="dark"]').waitFor()
    await page.screenshot({
      path: settingsDarkScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Help for Remote access', exact: true }).click()
    const remoteAccessHelpDark = page.locator('.onesync-help-popover').last()
    await remoteAccessHelpDark.waitFor({ state: 'visible' })
    const remoteAccessHelpDarkMetrics = await remoteAccessHelpDark.evaluate((surface) => ({
      scrollHeight: surface.querySelector('.onesync-help-scroll').scrollHeight,
      clientHeight: surface.querySelector('.onesync-help-scroll').clientHeight,
      arrow: Boolean(surface.querySelector('[data-onesync-arrow]')?.getBoundingClientRect().width),
    }))
    assert.ok(remoteAccessHelpDarkMetrics.arrow, JSON.stringify(remoteAccessHelpDarkMetrics))
    assert.ok(
      remoteAccessHelpDarkMetrics.scrollHeight <= remoteAccessHelpDarkMetrics.clientHeight + 1,
      `Dark Settings help should not scroll while it fits: ${JSON.stringify(remoteAccessHelpDarkMetrics)}`,
    )
    await page.screenshot({
      path: settingsRemoteHelpDarkScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await page.emulateMedia({ colorScheme: 'light' })
    await page.locator('.app-frame[data-theme="light"]').waitFor()
    const englishLanguageDropdown = page.getByRole('combobox', { name: 'Language', exact: true })
    await englishLanguageDropdown.click()
    await page.getByRole('option', { name: 'Tiếng Việt', exact: true }).click()
    await page.getByRole('button', { name: 'Tổng quan', exact: true }).waitFor()

    await page.getByRole('button', { name: 'Cài đặt', exact: true }).click()
    await page.getByRole('combobox', { name: 'Ngôn ngữ', exact: true }).waitFor()
    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    const settingsNarrowLayout = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.ok(
      settingsNarrowLayout.document <= settingsNarrowLayout.viewport,
      `Vietnamese Settings should not overflow at 390px: ${JSON.stringify(settingsNarrowLayout)}`,
    )
    await page.screenshot({
      path: settingsNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    const remoteAccessHelpNarrowButton = page.getByRole('button', {
      name: 'Trợ giúp về Truy cập từ xa',
      exact: true,
    })
    await remoteAccessHelpNarrowButton.scrollIntoViewIfNeeded()
    await remoteAccessHelpNarrowButton.click()
    const remoteAccessHelpNarrow = page.locator('.onesync-help-popover').last()
    await remoteAccessHelpNarrow.waitFor({ state: 'visible' })
    const remoteAccessHelpNarrowMetrics = await remoteAccessHelpNarrow.evaluate((surface) => ({
      scrollHeight: surface.querySelector('.onesync-help-scroll').scrollHeight,
      clientHeight: surface.querySelector('.onesync-help-scroll').clientHeight,
      viewportHeight: innerHeight,
    }))
    assert.ok(
      remoteAccessHelpNarrowMetrics.scrollHeight <= remoteAccessHelpNarrowMetrics.clientHeight + 1,
      `Narrow Settings help should not scroll when it fits: ${JSON.stringify(remoteAccessHelpNarrowMetrics)}`,
    )
    assert.ok(
      remoteAccessHelpNarrowMetrics.clientHeight <=
        remoteAccessHelpNarrowMetrics.viewportHeight - 32,
      JSON.stringify(remoteAccessHelpNarrowMetrics),
    )
    await page.screenshot({
      path: settingsRemoteHelpNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.keyboard.press('Escape')
    await setSimulatedWebViewViewport(page, { width: 2560, height: 1440 })
    const settingsVietnameseLayout = await captureLargeLayout(
      'Vietnamese Settings',
      settingsVietnameseScreenshotPath,
    )
    assert.ok(
      settingsVietnameseLayout.pageWidth >= 900,
      `Vietnamese Settings should remain readable on a large display: ${JSON.stringify(settingsVietnameseLayout)}`,
    )
    await setSimulatedWebViewViewport(page, { width: 3840, height: 2160 })
    const ultrawideViewportGeometry = await readNativeWindowGeometry(page)
    assertSimulatedViewportWithoutNativeResize(
      restoredNativeWindowGeometry,
      ultrawideViewportGeometry,
      3840,
      2160,
    )
    const settingsVietnameseUltrawideLayout = await captureLargeLayout(
      'Vietnamese Settings at 4K',
      settingsVietnameseUltrawideScreenshotPath,
    )
    assert.ok(
      settingsVietnameseUltrawideLayout.pageWidth >= 1200,
      `Vietnamese Settings should use a readable width at 4K: ${JSON.stringify(settingsVietnameseUltrawideLayout)}`,
    )
    const profilesForVietnameseOverview = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('list_profiles'),
    )
    assert.ok(profilesForVietnameseOverview.length > 0, 'The Overview badge check needs a profile.')
    // The fixture was installed by direct IPC, which bypasses the import/create UI's state update.
    await page.reload()
    await setSimulatedWebViewViewport(page, { width: 2560, height: 1440 })
    await page.getByRole('button', { name: 'Tổng quan', exact: true }).click()
    await page.getByRole('heading', { name: 'Tổng quan', exact: true }).waitFor()
    await page.locator('.overview-sync-card__status [data-slot=badge]').waitFor()
    const populatedBanner = page.locator('.overview-sync-card__banner')
    await populatedBanner.waitFor()
    await populatedBanner.evaluate((banner) => banner.decode())
    const overviewPreviewLayout = await page.evaluate(() => {
      const card = document.querySelector('.overview-sync-card')?.getBoundingClientRect()
      const preview = document
        .querySelector('.overview-sync-card__preview')
        ?.getBoundingClientRect()
      const banner = document.querySelector('.overview-sync-card__banner')
      if (!card || !preview || !banner) return null
      return {
        cardWidth: Math.round(card.width),
        cardHeight: Math.round(card.height),
        previewWidth: Math.round(preview.width),
        previewHeight: Math.round(preview.height),
        cardPadding: getComputedStyle(document.querySelector('.overview-sync-card')).padding,
        previewInset: [
          Math.round(preview.top - card.top),
          Math.round(preview.right - card.right),
          Math.round(preview.bottom - card.bottom),
          Math.round(preview.left - card.left),
        ],
        bannerLoaded: banner.complete && banner.naturalWidth > 0,
        bannerBoundsMatch:
          Math.round(preview.width) >= Math.round(card.width) - 2 &&
          Math.round(banner.getBoundingClientRect().width) === Math.round(preview.width),
      }
    })
    assert.ok(
      overviewPreviewLayout &&
        overviewPreviewLayout.previewWidth >= 300 &&
        overviewPreviewLayout.previewHeight >= 150 &&
        overviewPreviewLayout.previewWidth >= overviewPreviewLayout.cardWidth - 2 &&
        overviewPreviewLayout.previewInset.every((inset) => inset >= -1 && inset <= 2) &&
        overviewPreviewLayout.bannerLoaded &&
        overviewPreviewLayout.bannerBoundsMatch,
      `Overview CardPreview banner should fill its responsive image area: ${JSON.stringify(overviewPreviewLayout)}`,
    )
    console.log('[native-ui] populated Overview banner fills its preview')
    const overviewVietnameseLayout = await captureLargeLayout(
      'Vietnamese Overview',
      overviewVietnameseScreenshotPath,
    )
    await setSimulatedWebViewViewport(page, { width: 3840, height: 2160 })
    const overviewUltrawideLayout = await page.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      contentWidth: Math.round(
        document.querySelector('.page-content')?.getBoundingClientRect().width ?? 0,
      ),
      statusBadgeHeight: Math.round(
        document.querySelector('.overview-sync-card [data-slot=badge]')?.getBoundingClientRect()
          .height ?? 0,
      ),
      statusBadgeText:
        document.querySelector('.overview-sync-card [data-slot=badge]')?.textContent?.trim() ??
        null,
    }))
    assert.ok(
      overviewUltrawideLayout.document <= overviewUltrawideLayout.viewport &&
        overviewUltrawideLayout.contentWidth >= 2400,
      `Vietnamese Overview should use the available width at 4K: ${JSON.stringify(overviewUltrawideLayout)}`,
    )
    assert.ok(
      overviewUltrawideLayout.statusBadgeText && overviewUltrawideLayout.statusBadgeHeight <= 32,
      `Vietnamese status badges should stay on one line: ${JSON.stringify(overviewUltrawideLayout)}`,
    )
    await page.screenshot({
      path: overviewUltrawideScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await setSimulatedWebViewViewport(page, { width: 2560, height: 1440 })

    await page.reload()
    await page.getByRole('heading', { name: 'Tổng quan', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Hồ sơ', exact: true }).click()
    await page.locator('.profiles-page').waitFor()
    await page.locator('.profile-card').first().waitFor()
    const profilesVietnameseLayout = await captureLargeLayout(
      'Vietnamese Profiles',
      profilesVietnameseScreenshotPath,
    )
    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    await page.locator('.profile-card__tools button').last().click()
    await page.locator('.profile-delete-surface').waitFor()
    const profileDeleteNarrowLayout = await page.evaluate(() => {
      const surface = document.querySelector('.profile-delete-surface')
      const bounds = surface?.getBoundingClientRect()
      return {
        viewport: document.documentElement.clientWidth,
        surfaceLeft: bounds ? Math.round(bounds.left) : 0,
        surfaceRight: bounds ? Math.round(bounds.right) : 0,
        surfaceWidth: bounds?.width ?? 0,
        copyWidth: surface?.querySelector('p')?.getBoundingClientRect().width ?? 0,
      }
    })
    assert.ok(
      profileDeleteNarrowLayout.surfaceLeft >= 0 &&
        profileDeleteNarrowLayout.surfaceRight <= profileDeleteNarrowLayout.viewport &&
        profileDeleteNarrowLayout.copyWidth / profileDeleteNarrowLayout.surfaceWidth >= 0.8,
      `Profile delete dialog should fit and use its width at 390px: ${JSON.stringify(profileDeleteNarrowLayout)}`,
    )
    await page.screenshot({
      path: profilesDeleteNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    const profileDeleteContrast = await readContrastRatio(
      page.locator('.profile-delete-actions [data-destructive-action="true"]'),
    )
    assert.ok(
      profileDeleteContrast.ratio >= 4.5,
      `Profile delete action should meet text contrast in light theme: ${JSON.stringify(profileDeleteContrast)}`,
    )
    destructiveContrastChecks.profileLight = profileDeleteContrast.ratio
    await setSimulatedWebViewViewport(page, { width: 2560, height: 1440 })
    await page.screenshot({
      path: profilesDeleteScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('.profile-delete-actions button').first().click()
    await page.locator('.profile-delete-surface').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Thêm hồ sơ', exact: true }).click()
    const vietnameseProfileEditor = page.getByRole('dialog')
    await page.getByRole('textbox', { name: 'Tên hồ sơ', exact: true }).waitFor()
    await page.getByRole('textbox', { name: 'Thư mục nguồn', exact: true }).waitFor()
    await page.getByRole('textbox', { name: 'Thư mục đích', exact: true }).waitFor()
    const profileEditorVietnameseBounds = await vietnameseProfileEditor.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      return {
        left: Math.round(bounds.left),
        right: Math.round(bounds.right),
        width: Math.round(bounds.width),
      }
    })
    assert.ok(
      profileEditorVietnameseBounds.left >= 0 && profileEditorVietnameseBounds.right <= 2560,
      `Vietnamese profile editor should stay within the viewport: ${JSON.stringify(profileEditorVietnameseBounds)}`,
    )
    await page.screenshot({
      path: profileEditorVietnameseScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Hủy', exact: true }).click()
    await vietnameseProfileEditor.waitFor({ state: 'detached' })
    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    const profilesVietnameseNarrowLayout = await page.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    assert.ok(
      profilesVietnameseNarrowLayout.document <= profilesVietnameseNarrowLayout.viewport,
      `Vietnamese Profiles should fit a narrow window: ${JSON.stringify(profilesVietnameseNarrowLayout)}`,
    )
    await page.screenshot({
      path: profilesVietnameseNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })

    await setSimulatedWebViewViewport(page, { width: 2560, height: 1440 })
    await page.getByRole('button', { name: 'Lịch sử', exact: true }).click()
    await page.locator('.history-page').waitFor()
    await setSimulatedWebViewViewport(page, { width: 2560, height: 1440 })
    const historyVietnameseLayout = await captureLargeLayout(
      'Vietnamese History',
      historyVietnameseScreenshotPath,
    )
    await page.getByRole('button', { name: 'Giới thiệu', exact: true }).click()
    await page.locator('.about-page').waitFor()
    const aboutVietnameseLayout = await captureLargeLayout(
      'Vietnamese About',
      aboutVietnameseScreenshotPath,
    )
    const aboutReleaseLayout = await page.evaluate(() => {
      const row = document.querySelector('.about-release-notes > ol > li')?.getBoundingClientRect()
      const meta = document.querySelector('.about-release-meta')?.getBoundingClientRect()
      const notes = document
        .querySelector('.about-release-notes > ol > li > ul')
        ?.getBoundingClientRect()
      return {
        rowWidth: row ? Math.round(row.width) : null,
        columnGap: meta && notes ? Math.round(notes.left - meta.right) : null,
        notesLeft: notes ? Math.round(notes.left) : null,
        notesRight: notes ? Math.round(notes.right) : null,
      }
    })
    assert.ok(
      aboutReleaseLayout.columnGap !== null && aboutReleaseLayout.columnGap <= 24,
      `About release notes should keep version metadata and details visually connected: ${JSON.stringify(aboutReleaseLayout)}`,
    )
    await page.getByRole('button', { name: 'Hướng dẫn đồng bộ', exact: true }).click()
    await page.getByRole('heading', { name: 'Hướng dẫn nhanh về OneSync', exact: true }).waitFor()
    await page.screenshot({
      path: aboutHelpVietnameseScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    const aboutHelpNarrowLayout = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
      contentClientWidth: document.querySelector('.page-content')?.clientWidth ?? 0,
      contentScrollWidth: document.querySelector('.page-content')?.scrollWidth ?? 0,
    }))
    assert.ok(
      aboutHelpNarrowLayout.document <= aboutHelpNarrowLayout.viewport &&
        aboutHelpNarrowLayout.contentScrollWidth <= aboutHelpNarrowLayout.contentClientWidth,
      `About guide should fit at 390px: ${JSON.stringify(aboutHelpNarrowLayout)}`,
    )
    await page.screenshot({
      path: aboutHelpNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await setSimulatedWebViewViewport(page, { width: 2560, height: 1440 })
    await page.getByRole('button', { name: 'Ẩn hướng dẫn đồng bộ', exact: true }).click()
    assert.ok(
      Math.abs(
        aboutVietnameseLayout.pageWidth - Math.min(aboutVietnameseLayout.contentWidth, 1280),
      ) <= 2,
      `Vietnamese About should fill its readable 1280px layout without overflowing: ${JSON.stringify(aboutVietnameseLayout)}`,
    )

    await page.getByRole('button', { name: 'Cài đặt', exact: true }).click()
    const vietnameseLanguageDropdown = page.getByRole('combobox', { name: 'Ngôn ngữ', exact: true })
    await vietnameseLanguageDropdown.click()
    await page.getByRole('option', { name: 'English', exact: true }).click()
    await page.getByRole('button', { name: 'Overview', exact: true }).waitFor()

    const savedUserPreferences = await page.evaluate(async () =>
      window.__TAURI_INTERNALS__.invoke('update_user_preferences', {
        notificationsEnabled: false,
        formatLocale: 'en-GB',
      }),
    )
    assert.equal(savedUserPreferences.language, 'en')
    assert.equal(savedUserPreferences.notificationsEnabled, false)
    assert.equal(savedUserPreferences.formatLocale, 'en-GB')

    await page.getByRole('button', { name: 'About' }).click()
    await setAppTheme(page, 'dark')
    await page.waitForTimeout(300)
    await page.screenshot({ path: darkScreenshotPath, fullPage: true, animations: 'disabled' })
    await setAppTheme(page, 'light')
    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    await page.waitForTimeout(300)
    await page.screenshot({ path: narrowScreenshotPath, fullPage: true, animations: 'disabled' })
    await setSimulatedWebViewViewport(page, { width: 1180, height: 780 })

    const stressProfiles = Array.from({ length: watcherStressProfileCount }, (_, index) => {
      const suffix = String(index + 1)
      const source = path.join(appDataParent, 'sync-fixtures', 'source-' + suffix)
      const destination = path.join(appDataParent, 'sync-fixtures', 'destination-' + suffix)
      fs.mkdirSync(source, { recursive: true })
      fs.mkdirSync(destination, { recursive: true })
      return {
        name: 'Native smoke profile ' + suffix,
        source,
        destination,
        burstSource: path.join(source, 'nested', 'burst'),
        burstDestination: path.join(destination, 'nested', 'burst'),
        compareMode: index === 1 ? 'content' : 'fast',
        expectedFiles: [],
      }
    })
    const totalWatcherCopies = watcherStressCount * watcherStressProfileCount
    for (const stressProfile of stressProfiles) {
      stressProfile.created = await page.evaluate(
        async (profile) => window.__TAURI_INTERNALS__.invoke('create_profile', { profile }),
        {
          name: stressProfile.name,
          source: stressProfile.source,
          destination: stressProfile.destination,
          mode: 'one-way',
          includeSubfolders: true,
          exclusions: '',
          includePatterns: '',
          maxFileSizeMB: 0,
          includeHidden: false,
          conflictPolicy: 'newest',
          compareMode: stressProfile.compareMode,
          autoStart: false,
          maxConcurrentFiles: 8,
        },
      )
    }
    await page.reload()
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    const initialDashboardStats = await page.evaluate(async () =>
      window.__TAURI_INTERNALS__.invoke('get_dashboard_stats'),
    )
    const initialSyncStatus = await page.evaluate(async () =>
      window.__TAURI_INTERNALS__.invoke('get_sync_status'),
    )
    assert.deepEqual(initialSyncStatus, [])

    await page.getByRole('button', { name: 'Profiles', exact: true }).click()
    await page.getByRole('button', { name: 'Start all' }).click()
    await page.waitForTimeout(250)
    const initialBurstFileCount = watcherStressChurn
      ? Math.floor(watcherStressCount / (watcherStressChurnCycles + 1))
      : watcherStressCount
    for (const [profileIndex, stressProfile] of stressProfiles.entries()) {
      fs.mkdirSync(stressProfile.burstSource, { recursive: true })
      for (let index = 0; index < initialBurstFileCount; index += 1) {
        const name = `burst-${String(index).padStart(5, '0')}.bin`
        const bytes = Buffer.from(`isolated watcher burst ${index} profile ${profileIndex + 1}`)
        fs.writeFileSync(path.join(stressProfile.burstSource, name), bytes)
        stressProfile.expectedFiles.push({ name, bytes })
      }
    }
    if (watcherStressChurn) {
      let currentBurstFileCount = initialBurstFileCount
      for (let cycleIndex = 0; cycleIndex < watcherStressChurnCycles; cycleIndex += 1) {
        let partialStatus = []
        const partialProgressDeadline = Date.now() + 30_000
        while (Date.now() < partialProgressDeadline) {
          partialStatus = await page.evaluate(async () =>
            window.__TAURI_INTERNALS__.invoke('get_sync_status'),
          )
          if (
            partialStatus.some((run) =>
              stressProfiles.some(
                (stressProfile) =>
                  run.profileId === stressProfile.created.id &&
                  run.copied > 0 &&
                  run.copied < watcherStressCount,
              ),
            )
          )
            break
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        assert.ok(
          partialStatus.some((run) =>
            stressProfiles.some(
              (stressProfile) =>
                run.profileId === stressProfile.created.id &&
                run.copied > 0 &&
                run.copied < watcherStressCount,
            ),
          ),
          `Expected partial stress progress before stop cycle ${cycleIndex + 1}; status=${JSON.stringify(partialStatus.map(({ profileId, phase, scanned, copied }) => ({ profileId, phase, scanned, copied })))}`,
        )
        await page.getByRole('button', { name: 'Pause all' }).click()
        let stoppedStatus = partialStatus
        const stoppedDeadline = Date.now() + 10_000
        while (Date.now() < stoppedDeadline) {
          stoppedStatus = await page.evaluate(async () =>
            window.__TAURI_INTERNALS__.invoke('get_sync_status'),
          )
          if (stoppedStatus.length === 0) break
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        assert.deepEqual(
          stoppedStatus,
          [],
          `Pause all should drain runs in cycle ${cycleIndex + 1}`,
        )
        await page.getByRole('button', { name: 'Start all' }).click()
        await page.waitForTimeout(250)
        const nextBurstFileCount =
          cycleIndex === watcherStressChurnCycles - 1
            ? watcherStressCount
            : Math.floor((watcherStressCount * (cycleIndex + 2)) / (watcherStressChurnCycles + 1))
        for (const [profileIndex, stressProfile] of stressProfiles.entries()) {
          for (let index = currentBurstFileCount; index < nextBurstFileCount; index += 1) {
            const name = `burst-${String(index).padStart(5, '0')}.bin`
            const bytes = Buffer.from(`isolated watcher burst ${index} profile ${profileIndex + 1}`)
            fs.writeFileSync(path.join(stressProfile.burstSource, name), bytes)
            stressProfile.expectedFiles.push({ name, bytes })
          }
        }
        currentBurstFileCount = nextBurstFileCount
      }
      watcherStopStartChurnPassed = true
    }
    await Promise.all(
      stressProfiles.map((stressProfile) =>
        waitForCopies(stressProfile.burstDestination, watcherStressCount),
      ),
    )
    for (const stressProfile of stressProfiles) {
      for (const expected of stressProfile.expectedFiles) {
        assert.deepEqual(
          fs.readFileSync(path.join(stressProfile.burstSource, expected.name)),
          expected.bytes,
        )
        assert.deepEqual(
          fs.readFileSync(path.join(stressProfile.burstDestination, expected.name)),
          expected.bytes,
        )
      }
    }

    const contentCheckProfile = stressProfiles[1]
    const contentCheckSource = path.join(contentCheckProfile.source, 'cng-check.txt')
    const contentCheckDestination = path.join(contentCheckProfile.destination, 'cng-check.txt')
    const contentCheckSourceBytes = Buffer.from('CNG source value')
    const contentCheckDestinationBytes = Buffer.from('CNG target value')
    assert.equal(contentCheckSourceBytes.length, contentCheckDestinationBytes.length)
    const contentCheckTime = new Date('2025-01-01T00:00:00.000Z')
    fs.writeFileSync(contentCheckDestination, contentCheckDestinationBytes)
    fs.utimesSync(contentCheckDestination, contentCheckTime, contentCheckTime)
    fs.writeFileSync(contentCheckSource, contentCheckSourceBytes)
    fs.utimesSync(contentCheckSource, contentCheckTime, contentCheckTime)
    const contentCheckDeadline = Date.now() + 30_000
    while (Date.now() < contentCheckDeadline) {
      if (
        fs.existsSync(contentCheckDestination) &&
        fs.readFileSync(contentCheckDestination).equals(contentCheckSourceBytes)
      )
        break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.deepEqual(fs.readFileSync(contentCheckDestination), contentCheckSourceBytes)

    const stressProfileIds = new Set(
      stressProfiles.map((stressProfile) => stressProfile.created.id),
    )
    let activeStatus = []
    const progressDeadline = Date.now() + 120_000
    while (Date.now() < progressDeadline) {
      activeStatus = await page.evaluate(async () =>
        window.__TAURI_INTERNALS__.invoke('get_sync_status'),
      )
      const completedProfileIds = new Set(
        activeStatus
          .filter(
            (run) =>
              stressProfileIds.has(run.profileId) && run.phase === 'watching' && run.scanId > 0,
          )
          .map((run) => run.profileId),
      )
      if (
        stressProfiles.every((stressProfile) => completedProfileIds.has(stressProfile.created.id))
      )
        break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const completedRuns = activeStatus.filter(
      (run) => stressProfileIds.has(run.profileId) && run.phase === 'watching' && run.scanId > 0,
    )
    for (const stressProfile of stressProfiles) {
      assert.ok(
        completedRuns.some((run) => run.profileId === stressProfile.created.id && run.runId),
        `Each stress profile should return to watching with a scan ID; exact file bytes were verified separately: ${JSON.stringify(activeStatus.map(({ profileId, phase, scanId, scanned, copied }) => ({ profileId, phase, scanId, scanned, copied })))}`,
      )
    }
    await page.getByRole('button', { name: 'Profiles', exact: true }).click()
    try {
      for (const stressProfile of stressProfiles) {
        const profileCard = page.locator('.profile-card').filter({
          has: page.getByRole('heading', { name: stressProfile.name, exact: true }),
        })
        const profileStatus = profileCard.locator('.profile-card__status')
        const badgeStatus = (
          (await profileStatus.locator('.profile-badge').textContent()) ?? ''
        ).trim()
        assert.match(
          badgeStatus,
          /Monitoring/i,
          `${stressProfile.name} should show its monitoring state; received ${JSON.stringify(badgeStatus)}`,
        )
        assert.equal(
          await profileStatus
            .locator(':is([data-slot=spinner],[data-slot=labeled-spinner])')
            .count(),
          0,
          `${stressProfile.name} should not show a busy spinner after its burst completes`,
        )
      }
      await assertAccessibleNames(page, 'Profiles monitoring', accessibilityTreeChecks)
      await page.screenshot({
        path: profilesWatchingScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await setAppTheme(page, 'dark')
      await page.screenshot({
        path: profilesDarkScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
      await setAppTheme(page, 'light')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const reducedMotionState = await page.evaluate(
        (profileNames) => {
          const activeProfileCards = Array.from(document.querySelectorAll('.profile-card')).filter(
            (card) =>
              profileNames.includes(card.querySelector('.profile-card__name')?.textContent?.trim()),
          )
          return {
            prefersReducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
            pageAnimation: getComputedStyle(document.querySelector('.page-content')).animationName,
            activeProfileSpinnerCount: activeProfileCards.reduce(
              (count, card) =>
                count +
                card.querySelectorAll(
                  '.profile-card__status > :is([data-slot=spinner],[data-slot=labeled-spinner])',
                ).length,
              0,
            ),
          }
        },
        stressProfiles.map((stressProfile) => stressProfile.name),
      )
      assert.ok(
        reducedMotionState.prefersReducedMotion &&
          reducedMotionState.pageAnimation === 'none' &&
          reducedMotionState.activeProfileSpinnerCount === 0,
        `Steady monitoring should stay still and page motion should respect reduced motion: ${JSON.stringify(reducedMotionState)}`,
      )
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    } catch (error) {
      const visibleProgress = await page.locator('.profile-badge').allTextContents()
      const runCounters = activeStatus.map(({ phase, scanned, copied }) => ({
        phase,
        scanned,
        copied,
      }))
      throw new Error(
        `Profile monitoring assertions failed: ${error.message}; status=${JSON.stringify(runCounters)}; UI=${JSON.stringify(visibleProgress)}`,
        { cause: error },
      )
    }
    await page.getByRole('button', { name: 'History', exact: true }).click()
    await page.locator('.history-page').waitFor()
    await page.locator('.history-table-scroll tbody tr').first().waitFor()
    const compactHistoryLayouts = {}
    for (const width of [390, 320]) {
      await setSimulatedWebViewViewport(page, { width, height: 844 })
      await page.waitForFunction(
        () => document.querySelectorAll('.history-table-scroll thead th').length === 3,
      )
      const visibleFileCell = await page
        .locator('.history-table-scroll tbody tr')
        .first()
        .locator('.history-file-cell')
        .innerText()
      assert.match(visibleFileCell, /burst-|cng-check/)
      const compactHistoryLayout = await page.evaluate(() => {
        const scroller = document.querySelector('.history-table-scroll')
        const row = document.querySelector('.history-table-scroll tbody tr')
        const fileCell = row?.querySelector('.history-file-cell')
        const fileLabel = row?.querySelector('.history-file-path-label')
        const detailsCell = row?.querySelector('.history-mobile-details')
        const statusRow = row?.querySelector('.history-mobile-details__status')
        const fileCellBounds = fileCell?.getBoundingClientRect()
        const fileLabelBounds = fileLabel?.getBoundingClientRect()
        const detailsCellBounds = detailsCell?.getBoundingClientRect()
        const fileButton = fileCell?.querySelector('.history-file-open')
        const fileButtonContent = fileButton?.querySelector('.onesync-button-content')
        const fileButtonIcon = fileButton?.querySelector('[data-icon]')
        const rect = (element) => {
          const bounds = element?.getBoundingClientRect()
          return bounds
            ? {
                left: Math.round(bounds.left),
                right: Math.round(bounds.right),
                width: Math.round(bounds.width),
              }
            : null
        }
        const table = scroller?.querySelector('[data-slot=table]')
        const scrollerBounds = scroller?.getBoundingClientRect()
        const overflowingElements = Array.from(scroller?.querySelectorAll('*') ?? [])
          .map((element) => ({
            element,
            bounds: element.getBoundingClientRect(),
            style: getComputedStyle(element),
          }))
          .filter(
            ({ element, bounds, style }) =>
              element.getClientRects().length > 0 &&
              style.visibility !== 'hidden' &&
              style.display !== 'none' &&
              scrollerBounds &&
              bounds.right > scrollerBounds.right + 1,
          )
          .slice(0, 8)
          .map(({ element, bounds, style }) => ({
            tag: element.tagName,
            className: typeof element.className === 'string' ? element.className : '',
            right: Math.round(bounds.right),
            scrollerRight: scrollerBounds ? Math.round(scrollerBounds.right) : 0,
            overflow: style.overflow,
            whiteSpace: style.whiteSpace,
          }))
        return {
          viewport: document.documentElement.clientWidth,
          document: document.documentElement.scrollWidth,
          columns: document.querySelectorAll('.history-table-scroll thead th').length,
          rowCells: row?.querySelectorAll('td').length ?? 0,
          clientWidth: scroller?.clientWidth ?? 0,
          scrollWidth: scroller?.scrollWidth ?? 0,
          tableWidth: table ? Math.round(table.getBoundingClientRect().width) : 0,
          overflowX: scroller ? getComputedStyle(scroller).overflowX : null,
          overflowingElements,
          columnWidths: Array.from(row?.querySelectorAll('td') ?? [], (cell) =>
            Math.round(cell.getBoundingClientRect().width),
          ),
          columnMinWidths: Array.from(
            row?.querySelectorAll('td') ?? [],
            (cell) => getComputedStyle(cell).minWidth,
          ),
          fileLabelClipped: fileLabel
            ? getComputedStyle(fileLabel).textOverflow === 'ellipsis' &&
              getComputedStyle(fileLabel).overflow === 'hidden'
            : false,
          fileGeometry: {
            cell: rect(fileCell),
            button: rect(fileButton),
            icon: rect(fileButtonIcon),
            content: rect(fileButtonContent),
            label: rect(fileLabel),
            buttonStyle: fileButton
              ? {
                  width: getComputedStyle(fileButton).width,
                  minWidth: getComputedStyle(fileButton).minWidth,
                  maxWidth: getComputedStyle(fileButton).maxWidth,
                  paddingInline: `${getComputedStyle(fileButton).paddingLeft} ${getComputedStyle(fileButton).paddingRight}`,
                }
              : null,
          },
          fileLabelInsideCell: Boolean(
            fileLabelBounds &&
            fileCellBounds &&
            fileLabelBounds.left >= fileCellBounds.left &&
            fileLabelBounds.right <= fileCellBounds.right + 1,
          ),
          fileDoesNotOverlapDetails: Boolean(
            fileCellBounds &&
            detailsCellBounds &&
            fileCellBounds.right <= detailsCellBounds.left + 1,
          ),
          narrowStatusStacked:
            window.innerWidth > 360 ||
            (statusRow && getComputedStyle(statusRow).flexDirection === 'column'),
        }
      })
      assert.equal(compactHistoryLayout.columns, 3)
      assert.equal(compactHistoryLayout.rowCells, 3)
      assert.ok(
        compactHistoryLayout.clientWidth > 0 &&
          compactHistoryLayout.tableWidth <= compactHistoryLayout.clientWidth + 1 &&
          compactHistoryLayout.scrollWidth <= compactHistoryLayout.clientWidth + 1 &&
          compactHistoryLayout.overflowingElements.length === 0 &&
          compactHistoryLayout.document <= compactHistoryLayout.viewport &&
          compactHistoryLayout.fileLabelClipped &&
          compactHistoryLayout.fileLabelInsideCell &&
          compactHistoryLayout.fileDoesNotOverlapDetails &&
          compactHistoryLayout.narrowStatusStacked,
        `Compact History should fit at ${width}px without horizontal scrolling: ${JSON.stringify(compactHistoryLayout)}`,
      )
      compactHistoryLayouts[width] = compactHistoryLayout
      await page.screenshot({
        path:
          width === 390 ? historyPopulatedNarrowScreenshotPath : historyPopulated320ScreenshotPath,
        fullPage: true,
        animations: 'disabled',
      })
    }
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    await page.waitForFunction(
      () => document.querySelectorAll('.history-table-scroll thead th').length === 6,
    )
    await page.getByRole('button', { name: 'Overview' }).click()
    await page.locator('.overview-sync-card').waitFor()
    const recentActivityRows = page.locator('.recent-activity-list li')
    await recentActivityRows.first().waitFor()
    assert.ok(
      (await recentActivityRows.count()) <= 3,
      'Overview should show only the three most recent events',
    )
    assert.match(await recentActivityRows.first().innerText(), /Native smoke profile|Copied file/i)
    const showFullPathButton = page.getByRole('button', { name: 'Show full path' }).first()
    await showFullPathButton.waitFor({ state: 'visible' })
    await showFullPathButton.click()
    const recentActivityPathPopover = page.locator('.recent-activity-full-path-popover').last()
    await recentActivityPathPopover.waitFor({ state: 'visible' })
    await page.waitForFunction(
      () => {
        const surface = document.querySelector('.recent-activity-full-path-popover')
        const trigger = document.querySelector('.recent-activity-path-toggle[aria-expanded="true"]')
        if (!surface || !trigger) return false
        const surfaceBounds = surface.getBoundingClientRect()
        const triggerBounds = trigger.getBoundingClientRect()
        const path = surface.querySelector('.recent-activity-full-path')
        const requiredHeight =
          surfaceBounds.height +
          Math.max(
            0,
            (path?.scrollHeight ?? surface.scrollHeight) -
              (path?.clientHeight ?? surface.clientHeight),
          )
        const viewportTop = window.visualViewport?.offsetTop ?? 0
        const viewportBottom = viewportTop + (window.visualViewport?.height ?? window.innerHeight)
        const spaceAbove = triggerBounds.top - viewportTop - 8
        const spaceBelow = viewportBottom - triggerBounds.bottom - 8
        const inBounds =
          surfaceBounds.top >= viewportTop - 1 && surfaceBounds.bottom <= viewportBottom + 1
        if (!inBounds) return false
        if (spaceBelow >= requiredHeight) return surfaceBounds.top >= triggerBounds.bottom - 8
        if (spaceAbove >= requiredHeight || spaceAbove > spaceBelow)
          return surfaceBounds.bottom <= triggerBounds.top + 8
        return true
      },
      null,
      { timeout: 1500 },
    )
    recentActivityPathPopoverMetrics = await recentActivityPathPopover.evaluate((surface) => {
      const bounds = surface.getBoundingClientRect()
      const trigger = document.querySelector('.recent-activity-path-toggle[aria-expanded="true"]')
      const triggerBounds = trigger?.getBoundingClientRect()
      const path = surface.querySelector('.recent-activity-full-path')
      const requiredHeight =
        bounds.height +
        Math.max(
          0,
          (path?.scrollHeight ?? surface.scrollHeight) -
            (path?.clientHeight ?? surface.clientHeight),
        )
      const viewportHeight = window.visualViewport?.height ?? innerHeight
      return {
        scrollHeight: surface.scrollHeight,
        clientHeight: surface.clientHeight,
        maxHeight: getComputedStyle(surface).maxHeight,
        arrow: Boolean(
          surface.querySelector('[data-onesync-arrow]')?.getBoundingClientRect().width,
        ),
        requiredHeight,
        spaceBelow: triggerBounds ? viewportHeight - triggerBounds.bottom - 8 : 0,
        bounds: { top: bounds.top, bottom: bounds.bottom, height: bounds.height },
        viewport: { width: innerWidth, height: viewportHeight },
        trigger: triggerBounds ? { top: triggerBounds.top, bottom: triggerBounds.bottom } : null,
      }
    })
    assert.ok(
      recentActivityPathPopoverMetrics.arrow,
      JSON.stringify(recentActivityPathPopoverMetrics),
    )
    if (
      recentActivityPathPopoverMetrics.spaceBelow >= recentActivityPathPopoverMetrics.requiredHeight
    ) {
      assert.ok(
        recentActivityPathPopoverMetrics.bounds.top >=
          recentActivityPathPopoverMetrics.trigger.bottom - 8,
        `Full-path popover should stay below while there is room: ${JSON.stringify(recentActivityPathPopoverMetrics)}`,
      )
    }
    assert.ok(
      recentActivityPathPopoverMetrics.scrollHeight <=
        recentActivityPathPopoverMetrics.clientHeight + 1,
      `Short full-path popover should not scroll while space remains: ${JSON.stringify(recentActivityPathPopoverMetrics)}`,
    )
    assert.ok(
      recentActivityPathPopoverMetrics.bounds.top >= 0 &&
        recentActivityPathPopoverMetrics.bounds.bottom <=
          recentActivityPathPopoverMetrics.viewport.height,
      JSON.stringify(recentActivityPathPopoverMetrics),
    )
    await page.screenshot({
      path: recentActivityPathPopoverScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: 'Hide full path' }).first().click()
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    const wideOverviewSize = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      content: document.documentElement.scrollWidth,
    }))
    assert.ok(
      wideOverviewSize.content <= wideOverviewSize.viewport,
      'wide Overview should not overflow horizontally',
    )
    const widePageButtonHeights = await page
      .locator('.page-content [data-slot=button]')
      .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).height))
    assert.ok(
      widePageButtonHeights.length > 0 &&
        widePageButtonHeights.every((height) => height === '32px'),
      JSON.stringify(widePageButtonHeights),
    )
    await page.screenshot({ path: overviewScreenshotPath, fullPage: true, animations: 'disabled' })
    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    const narrowOverviewLayout = await page.evaluate(() => {
      const viewport = document.documentElement.clientWidth
      const offenders = Array.from(document.querySelectorAll('body *'))
        .map((element) => {
          const bounds = element.getBoundingClientRect()
          return {
            tag: element.tagName.toLowerCase(),
            className: typeof element.className === 'string' ? element.className.slice(0, 100) : '',
            left: Math.round(bounds.left),
            right: Math.round(bounds.right),
            width: Math.round(bounds.width),
          }
        })
        .filter((element) => element.right > viewport + 1 || element.left < -1)
        .slice(0, 12)
      return {
        viewport,
        document: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        offenders,
      }
    })
    await page.screenshot({
      path: overviewNarrowScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    assert.ok(
      narrowOverviewLayout.document <= narrowOverviewLayout.viewport,
      `narrow Overview should not overflow horizontally: ${JSON.stringify(narrowOverviewLayout)}`,
    )
    await setSimulatedWebViewViewport(page, { width: 320, height: 800 })
    const overview320Layout = await page.evaluate(() => {
      const navigation = document.querySelector('.primary-nav')
      const navigationStyle = getComputedStyle(navigation)
      const navigationBounds = navigation.getBoundingClientRect()
      const selectedNavigationItem = navigation.querySelector(
        '.onesync-nav-item[aria-current="page"]',
      )
      const selectedBounds = selectedNavigationItem?.getBoundingClientRect()
      const selectedIconBounds = selectedNavigationItem
        ?.querySelector('.onesync-nav-icon')
        ?.getBoundingClientRect()
      const selectedLabelBounds = selectedNavigationItem
        ?.querySelector('.nav-label')
        ?.getBoundingClientRect()
      const selectedMarker =
        selectedNavigationItem && getComputedStyle(selectedNavigationItem, '::after')
      const visibleStart = navigationBounds.left + navigation.clientLeft
      const visibleEnd = visibleStart + navigation.clientWidth
      return {
        navigationToggleDisplay: getComputedStyle(
          document.querySelector('.app-titlebar .sidebar-collapse-toggle'),
        ).display,
        titlebarIdentityDisplay: getComputedStyle(document.querySelector('.app-titlebar__identity'))
          .display,
        navigation: {
          rows: new Set(
            Array.from(navigation.querySelectorAll('.onesync-nav-item')).map((item) =>
              Math.round(item.getBoundingClientRect().top),
            ),
          ).size,
          overflowX: navigationStyle.overflowX,
          flexWrap: navigationStyle.flexWrap,
          scrollbarWidth: navigationStyle.scrollbarWidth,
          scrollWidth: navigation.scrollWidth,
          clientWidth: navigation.clientWidth,
          selectedVisible: Boolean(
            selectedBounds &&
            selectedBounds.left >= visibleStart - 1 &&
            selectedBounds.right <= visibleEnd + 1,
          ),
          markerWidth: selectedMarker ? Number.parseFloat(selectedMarker.width) : 0,
          markerCenter:
            selectedBounds && selectedMarker
              ? selectedBounds.left +
                (selectedBounds.width - Number.parseFloat(selectedMarker.width)) / 2 +
                Number.parseFloat(selectedMarker.width) / 2
              : null,
          iconCenter: selectedIconBounds
            ? selectedIconBounds.left + selectedIconBounds.width / 2
            : null,
          labelCenter: selectedLabelBounds
            ? selectedLabelBounds.left + selectedLabelBounds.width / 2
            : null,
        },
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
        formControlToken: getComputedStyle(document.documentElement)
          .getPropertyValue('--onesync-form-control-height')
          .trim(),
        pageButtonHeights: Array.from(
          document.querySelectorAll('.page-content [data-slot=button]'),
        ).map((button) => getComputedStyle(button).height),
        cardWidth: Math.round(
          document.querySelector('.overview-sync-card')?.getBoundingClientRect().width ?? 0,
        ),
        cardTop: Math.round(
          document.querySelector('.overview-sync-card')?.getBoundingClientRect().top ?? 0,
        ),
        cardBottom: Math.round(
          document.querySelector('.overview-sync-card')?.getBoundingClientRect().bottom ?? 0,
        ),
        cardLeft: Math.round(
          document.querySelector('.overview-sync-card')?.getBoundingClientRect().left ?? 0,
        ),
        cardRight: Math.round(
          document.querySelector('.overview-sync-card')?.getBoundingClientRect().right ?? 0,
        ),
        previewWidth: Math.round(
          document.querySelector('.overview-sync-card__preview')?.getBoundingClientRect().width ??
            0,
        ),
        previewTop: Math.round(
          document.querySelector('.overview-sync-card__preview')?.getBoundingClientRect().top ?? 0,
        ),
        previewLeft: Math.round(
          document.querySelector('.overview-sync-card__preview')?.getBoundingClientRect().left ?? 0,
        ),
        previewRight: Math.round(
          document.querySelector('.overview-sync-card__preview')?.getBoundingClientRect().right ??
            0,
        ),
        previewBottom: Math.round(
          document.querySelector('.overview-sync-card__preview')?.getBoundingClientRect().bottom ??
            0,
        ),
        contentWidth: Math.round(
          document.querySelector('.overview-sync-card__content')?.getBoundingClientRect().width ??
            0,
        ),
        contentTop: Math.round(
          document.querySelector('.overview-sync-card__content')?.getBoundingClientRect().top ?? 0,
        ),
        contentBottom: Math.round(
          document.querySelector('.overview-sync-card__content')?.getBoundingClientRect().bottom ??
            0,
        ),
      }
    })
    assert.ok(
      overview320Layout.document <= overview320Layout.viewport &&
        overview320Layout.formControlToken === '40px' &&
        overview320Layout.navigation.rows === 1 &&
        overview320Layout.navigation.overflowX === 'auto' &&
        overview320Layout.navigation.flexWrap === 'nowrap' &&
        overview320Layout.navigation.scrollbarWidth === 'none' &&
        overview320Layout.navigation.scrollWidth > overview320Layout.navigation.clientWidth &&
        overview320Layout.navigation.selectedVisible &&
        overview320Layout.navigation.markerWidth > 0 &&
        Math.abs(
          overview320Layout.navigation.markerCenter - overview320Layout.navigation.iconCenter,
        ) <= 2 &&
        Math.abs(
          overview320Layout.navigation.markerCenter - overview320Layout.navigation.labelCenter,
        ) <= 2 &&
        overview320Layout.navigationToggleDisplay === 'none' &&
        overview320Layout.titlebarIdentityDisplay === 'none' &&
        overview320Layout.pageButtonHeights.length > 0 &&
        overview320Layout.pageButtonHeights.every(
          (height) => height === overview320Layout.formControlToken,
        ) &&
        overview320Layout.previewWidth >= overview320Layout.cardWidth - 2 &&
        overview320Layout.previewTop >= overview320Layout.cardTop &&
        overview320Layout.previewTop <= overview320Layout.cardTop + 2 &&
        overview320Layout.previewLeft >= overview320Layout.cardLeft &&
        overview320Layout.previewLeft <= overview320Layout.cardLeft + 2 &&
        overview320Layout.previewRight >= overview320Layout.cardRight - 2 &&
        overview320Layout.previewBottom >= overview320Layout.cardBottom - 2 &&
        overview320Layout.contentTop >= overview320Layout.cardTop &&
        overview320Layout.contentBottom <= overview320Layout.cardBottom &&
        overview320Layout.contentWidth >= overview320Layout.cardWidth * 0.8,
      `Overview banner should cover the card background and leave its text readable at 320px: ${JSON.stringify(overview320Layout)}`,
    )
    await page.screenshot({
      path: overview320ScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    await setAppTheme(page, 'dark')
    await page.screenshot({
      path: overviewDarkScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await setAppTheme(page, 'light')
    await setSimulatedWebViewViewport(page, { width: 1180, height: 780 })
    await page.getByRole('button', { name: 'Profiles', exact: true }).click()
    await page.getByRole('button', { name: 'Pause all' }).click()
    let stoppedStatus = activeStatus
    const stoppedDeadline = Date.now() + 10_000
    while (Date.now() < stoppedDeadline) {
      stoppedStatus = await page.evaluate(async () =>
        window.__TAURI_INTERNALS__.invoke('get_sync_status'),
      )
      if (stoppedStatus.length === 0) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.deepEqual(stoppedStatus, [])
    await setAppTheme(page, 'dark')
    await page.locator('.profile-card__tools button').last().click()
    await page.locator('.profile-delete-surface').waitFor()
    const darkProfileDeleteContrast = await readContrastRatio(
      page.locator('.profile-delete-actions [data-destructive-action="true"]'),
    )
    assert.ok(
      darkProfileDeleteContrast.ratio >= 4.5,
      `Profile delete action should meet text contrast in dark theme: ${JSON.stringify(darkProfileDeleteContrast)}`,
    )
    destructiveContrastChecks.profileDark = darkProfileDeleteContrast.ratio
    await page.screenshot({
      path: profilesDeleteDarkScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('.profile-delete-actions button').first().click()
    await page.locator('.profile-delete-surface').waitFor({ state: 'detached' })
    await setAppTheme(page, 'light')
    const profileSearchFixtureDirectory = path.join(appDataParent, 'profile-search-fixtures')
    fs.mkdirSync(profileSearchFixtureDirectory, { recursive: true })
    const searchProfileDrafts = Array.from({ length: 51 }, (_, index) => {
      const suffix = String(index + 1).padStart(4, '0')
      const isTarget = index === 50
      const name = isTarget ? 'Zzz Tài liệu cá nhân' : `Search Profile ${suffix}`
      const source = path.join(profileSearchFixtureDirectory, `source-${suffix}`)
      const destination = path.join(
        profileSearchFixtureDirectory,
        isTarget ? 'destination-Lưu trữ' : `destination-${suffix}`,
      )
      fs.mkdirSync(source, { recursive: true })
      fs.mkdirSync(destination, { recursive: true })
      return {
        name,
        source,
        destination,
        mode: 'one-way',
        includeSubfolders: true,
        exclusions: '',
        includePatterns: '',
        maxFileSizeMB: 0,
        includeHidden: false,
        conflictPolicy: 'newest',
        compareMode: 'fast',
        autoStart: false,
        maxConcurrentFiles: 4,
      }
    })
    const createdSearchProfiles = await page.evaluate(async (drafts) => {
      const created = []
      for (const profile of drafts) {
        created.push(await window.__TAURI_INTERNALS__.invoke('create_profile', { profile }))
      }
      return created
    }, searchProfileDrafts)
    await page.reload()
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Profiles', exact: true }).click()
    const profileSearch = page.getByRole('textbox', { name: 'Search profiles', exact: true })
    await profileSearch.waitFor()
    await page.getByRole('group', { name: 'Search and sort profiles', exact: true }).waitFor()
    await page.getByRole('navigation', { name: 'Profiles pagination', exact: true }).waitFor()
    assert.equal(await page.locator('nav[aria-label="Profiles pagination"] input').count(), 1)
    const paginationTouchSession = await page.context().newCDPSession(page)
    await paginationTouchSession.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 1,
    })
    const paginationTouchMedia = await page.evaluate(() => ({
      pointer: matchMedia('(pointer: coarse)').matches,
      anyPointer: matchMedia('(any-pointer: coarse)').matches,
      hover: matchMedia('(hover: none)').matches,
    }))
    assert.ok(
      paginationTouchMedia.anyPointer && paginationTouchMedia.hover,
      JSON.stringify(paginationTouchMedia),
    )
    await setSimulatedWebViewViewport(page, { width: 640, height: 844 })
    await page.locator('.profiles-pagination').scrollIntoViewIfNeeded()
    async function assertProfilesHeader(minHeight) {
      // CDP applies the viewport before the responsive header transitions finish.
      const selector = '.profile-page-heading'
      await page.waitForFunction(
        ({ selector, minHeight }) => {
          const header = document.querySelector(selector)
          if (!header || Number.parseFloat(getComputedStyle(header).minHeight) !== minHeight)
            return false
          return !header
            .getAnimations()
            .some((animation) => animation.pending || animation.playState === 'running')
        },
        { selector, minHeight },
        { timeout: 3000 },
      )
      const geometry = await page.locator(selector).evaluate((header) => {
        const box = header.getBoundingClientRect()
        const css = getComputedStyle(header)
        const parts = Array.from(header.children).map((child) => {
          const bounds = child.getBoundingClientRect()
          return {
            x: bounds.left - box.left,
            y: bounds.top - box.top,
            right: bounds.right - box.left,
            bottom: bounds.bottom - box.top,
            height: bounds.height,
          }
        })
        return {
          width: box.width,
          height: box.height,
          minHeight: parseFloat(css.minHeight),
          paddingBottom: parseFloat(css.paddingBottom),
          borderBottom: parseFloat(css.borderBottomWidth),
          parts,
        }
      })
      assert.equal(geometry.minHeight, minHeight, JSON.stringify(geometry))
      assert.equal(
        geometry.parts.length,
        3,
        'Profiles title, search/sort, and actions must be present',
      )
      for (const part of geometry.parts) {
        assert.ok(
          part.height > 0 &&
            part.x >= -1 &&
            part.y >= -1 &&
            part.right <= geometry.width + 1 &&
            part.bottom <= geometry.height + 1,
          JSON.stringify(geometry),
        )
      }
      // A populated Profiles header can wrap; it should use only the height its controls need.
      const occupied =
        Math.max(...geometry.parts.map((part) => part.bottom)) +
        geometry.paddingBottom +
        geometry.borderBottom
      assert.ok(
        geometry.height >= minHeight - 1 && geometry.height <= Math.max(minHeight, occupied) + 2,
        JSON.stringify(geometry),
      )
      return Math.round(geometry.height)
    }
    const profilesPaginationTouch640 = await page
      .locator('.profiles-pagination')
      .evaluate((footer) => {
        const summary = footer
          .querySelector('.profiles-pagination__summary')
          .getBoundingClientRect()
        const header = document.querySelector('.topbar')?.getBoundingClientRect()
        const navigation = footer.querySelector('.profiles-pagination__controls')
        const navBounds = navigation.getBoundingClientRect()
        const buttons = Array.from(navigation.querySelectorAll('button'))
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
          headerHeight: Math.round(header?.height ?? 0),
          footerHeight: Math.round(footer.getBoundingClientRect().height),
          summaryCenter: Math.round((summary.top + summary.bottom) / 2),
          controlsCenter: Math.round((navBounds.top + navBounds.bottom) / 2),
          overlaps:
            summary.left < navBounds.right &&
            summary.right > navBounds.left &&
            summary.top < navBounds.bottom &&
            summary.bottom > navBounds.top,
          controlRows: new Set(
            buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
          ).size,
          controlHeights: buttons.map((button) =>
            Math.round(button.getBoundingClientRect().height),
          ),
          touchTargets,
        }
      })
    assert.equal(
      profilesPaginationTouch640.document,
      640,
      JSON.stringify(profilesPaginationTouch640),
    )
    await assertProfilesHeader(48)
    assert.ok(
      Math.abs(
        profilesPaginationTouch640.summaryCenter - profilesPaginationTouch640.controlsCenter,
      ) <= 2,
      `Profiles Showing and controls should share a row at 640px when their measured widths fit: ${JSON.stringify(profilesPaginationTouch640)}`,
    )
    assert.equal(
      profilesPaginationTouch640.overlaps,
      false,
      JSON.stringify(profilesPaginationTouch640),
    )
    assert.equal(
      profilesPaginationTouch640.controlRows,
      1,
      JSON.stringify(profilesPaginationTouch640),
    )
    assert.ok(
      profilesPaginationTouch640.controlHeights.every((height) => height === 40),
      JSON.stringify(profilesPaginationTouch640),
    )
    assert.ok(
      profilesPaginationTouch640.touchTargets.every(
        (target) => target.hitWidth >= 44 && target.hitHeight >= 44,
      ),
      JSON.stringify(profilesPaginationTouch640.touchTargets),
    )
    assert.ok(
      profilesPaginationTouch640.footerHeight <= 52,
      JSON.stringify(profilesPaginationTouch640),
    )
    await page.screenshot({
      path: path.join(evidenceDirectory, `${evidenceId}-profiles-pagination-touch-640.png`),
      fullPage: true,
      animations: 'disabled',
    })

    await page.locator('.page-content').evaluate((content) => {
      content.scrollTop = 0
      content.dispatchEvent(new Event('scroll'))
    })
    await page.waitForFunction(
      () => document.querySelector('.app-frame')?.getAttribute('data-scroll-hidden') === 'false',
    )
    await setSimulatedWebViewViewport(page, { width: 390, height: 844 })
    await page.locator('.profiles-pagination').scrollIntoViewIfNeeded()
    const profilesPaginationTouch390 = await page
      .locator('.profiles-pagination')
      .evaluate((footer) => {
        const summary = footer
          .querySelector('.profiles-pagination__summary')
          .getBoundingClientRect()
        const header = document.querySelector('.topbar')?.getBoundingClientRect()
        const navigation = footer.querySelector('.profiles-pagination__controls')
        const navBounds = navigation.getBoundingClientRect()
        const buttons = Array.from(navigation.querySelectorAll('button'))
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
          headerHeight: Math.round(header?.height ?? 0),
          footerHeight: Math.round(footer.getBoundingClientRect().height),
          summaryCenter: Math.round((summary.top + summary.bottom) / 2),
          controlsCenter: Math.round((navBounds.top + navBounds.bottom) / 2),
          overlaps:
            summary.left < navBounds.right &&
            summary.right > navBounds.left &&
            summary.top < navBounds.bottom &&
            summary.bottom > navBounds.top,
          controlRows: new Set(
            buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
          ).size,
          controlHeights: buttons.map((button) =>
            Math.round(button.getBoundingClientRect().height),
          ),
          touchTargets,
        }
      })
    assert.equal(
      profilesPaginationTouch390.document,
      390,
      JSON.stringify(profilesPaginationTouch390),
    )
    await assertProfilesHeader(48)
    assert.ok(
      Math.abs(
        profilesPaginationTouch390.summaryCenter - profilesPaginationTouch390.controlsCenter,
      ) <= 2,
      `Compact Profiles range and controls should share a row when their measured content fits at 390px: ${JSON.stringify(profilesPaginationTouch390)}`,
    )
    assert.equal(
      profilesPaginationTouch390.overlaps,
      false,
      JSON.stringify(profilesPaginationTouch390),
    )
    assert.equal(
      profilesPaginationTouch390.controlRows,
      1,
      JSON.stringify(profilesPaginationTouch390),
    )
    assert.ok(
      profilesPaginationTouch390.controlHeights.every((height) => height === 40),
      JSON.stringify(profilesPaginationTouch390),
    )
    assert.ok(
      profilesPaginationTouch390.touchTargets.every(
        (target) => target.hitWidth >= 44 && target.hitHeight >= 44,
      ),
      JSON.stringify(profilesPaginationTouch390.touchTargets),
    )
    assert.ok(
      profilesPaginationTouch390.footerHeight <= 52,
      JSON.stringify(profilesPaginationTouch390),
    )
    await page.screenshot({
      path: path.join(evidenceDirectory, `${evidenceId}-profiles-pagination-touch-390.png`),
      fullPage: true,
      animations: 'disabled',
    })

    await page.locator('.primary-nav .onesync-nav-item[aria-label="History"]').click()
    await page.getByRole('heading', { name: 'History', exact: true }).waitFor()
    const historyPagination = page.locator('.history-pagination')
    await historyPagination.locator(':scope > .history-item-range[aria-live="polite"]').waitFor()
    const historyPaginationTouch390 = await historyPagination.evaluate((footer) => {
      const range = footer.querySelector(':scope > .history-item-range[aria-live="polite"]')
      const summary = range.getBoundingClientRect()
      const fullRange = range.querySelector('.history-item-range__full')
      const compactRange = range.querySelector('.history-item-range__compact')
      const pageSize = footer
        .querySelector('.history-pagination__page-size[data-slot=select-trigger]')
        .getBoundingClientRect()
      const footerBounds = footer.getBoundingClientRect()
      const centerY = (rect) => (rect.top + rect.bottom) / 2
      return {
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        footerHeight: Math.round(footerBounds.height),
        summaryCenter: Math.round(centerY(summary)),
        pageSizeCenter: Math.round(centerY(pageSize)),
        fullRangeDisplay: getComputedStyle(fullRange).display,
        fullRangeClipped: getComputedStyle(fullRange).clipPath !== 'none',
        compactRangeDisplay: getComputedStyle(compactRange).display,
        compactRangeAriaHidden: compactRange.getAttribute('aria-hidden'),
      }
    })
    assert.equal(historyPaginationTouch390.document, 390, JSON.stringify(historyPaginationTouch390))
    assert.ok(
      Math.abs(
        historyPaginationTouch390.summaryCenter - historyPaginationTouch390.pageSizeCenter,
      ) <= 2,
      JSON.stringify(historyPaginationTouch390),
    )
    assert.ok(
      historyPaginationTouch390.footerHeight <= 52,
      JSON.stringify(historyPaginationTouch390),
    )
    assert.equal(
      historyPaginationTouch390.fullRangeDisplay,
      'block',
      JSON.stringify(historyPaginationTouch390),
    )
    assert.equal(
      historyPaginationTouch390.compactRangeDisplay,
      'inline',
      JSON.stringify(historyPaginationTouch390),
    )
    assert.equal(historyPaginationTouch390.fullRangeClipped, true)
    assert.equal(historyPaginationTouch390.compactRangeAriaHidden, 'true')
    await historyPagination.scrollIntoViewIfNeeded()
    await page.screenshot({
      path: path.join(evidenceDirectory, `${evidenceId}-history-pagination-touch-390.png`),
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('.primary-nav .onesync-nav-item[aria-label="Profiles"]').click()
    await page.getByRole('heading', { name: 'Profiles', exact: true }).waitFor()

    await setSimulatedWebViewViewport(page, { width: 768, height: 900 })
    await page.waitForTimeout(220)
    await page.locator('.page-content').evaluate((content) => {
      content.scrollTop = 0
      content.dispatchEvent(new Event('scroll'))
    })
    await page.waitForFunction(
      () => document.querySelector('.app-frame')?.getAttribute('data-scroll-hidden') === 'false',
    )
    const appPageHeaderTabletHeight = await assertProfilesHeader(56)
    await page.screenshot({
      path: path.join(evidenceDirectory, `${evidenceId}-page-header-tablet.png`),
      fullPage: true,
      animations: 'disabled',
    })

    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    const appPageHeaderWideHeight = await assertProfilesHeader(64)
    await paginationTouchSession.send('Emulation.setTouchEmulationEnabled', {
      enabled: false,
      maxTouchPoints: 1,
    })
    await paginationTouchSession.detach()
    await page.screenshot({
      path: profilesSearchScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('combobox', { name: 'Sort profiles', exact: true }).click()
    await page.getByRole('option', { name: 'Name Z–A', exact: true }).click()
    assert.equal(
      ((await page.locator('.profile-card h2').first().textContent()) ?? '').trim(),
      'Zzz Tài liệu cá nhân',
    )
    await profileSearch.fill('tai lieu')
    await page.getByRole('heading', { name: 'Zzz Tài liệu cá nhân', exact: true }).waitFor()
    assert.equal(await page.locator('.profile-card-grid > .profile-card').count(), 1)
    await profileSearch.fill('luu tru')
    await page.getByRole('heading', { name: 'Zzz Tài liệu cá nhân', exact: true }).waitFor()
    assert.equal(await page.locator('.profile-card-grid > .profile-card').count(), 1)
    await profileSearch.fill('missing folder')
    await page.getByText('No profiles match this search.', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Clear search', exact: true }).click()
    await page.waitForFunction(
      () => document.querySelectorAll('.profile-card-grid > .profile-card').length === 50,
    )
    const profilesSidebarWasCollapsed = await page
      .locator('.app-frame')
      .evaluate((frame) => frame.classList.contains('app-frame--sidebar-collapsed'))
    if (profilesSidebarWasCollapsed) {
      await page.getByRole('button', { name: 'Expand navigation' }).click()
      await page.locator('.app-frame--sidebar-collapsed').waitFor({ state: 'detached' })
    }
    await setSimulatedWebViewViewport(page, { width: 1120, height: 900 })
    const profilesToolbarWide = await page.evaluate(() => {
      const controls = document.querySelector('.profile-list-controls')?.getBoundingClientRect()
      const actions = document.querySelector('.profile-page-actions')?.getBoundingClientRect()
      return {
        controlsTop: controls ? Math.round(controls.top) : null,
        controlsRight: controls ? Math.round(controls.right) : null,
        actionsTop: actions ? Math.round(actions.top) : null,
        actionsLeft: actions ? Math.round(actions.left) : null,
        actionsGap: controls && actions ? Math.round(actions.left - controls.right) : null,
      }
    })
    assert.ok(
      profilesToolbarWide.controlsTop !== null &&
        profilesToolbarWide.actionsTop !== null &&
        Math.abs(profilesToolbarWide.controlsTop - profilesToolbarWide.actionsTop) <= 1 &&
        profilesToolbarWide.controlsRight < profilesToolbarWide.actionsLeft &&
        profilesToolbarWide.actionsGap <= 32,
      `Profiles search and sort controls should share the top row with profile actions at 1120px: ${JSON.stringify(profilesToolbarWide)}`,
    )
    await page.screenshot({
      path: profilesSearchScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    if (profilesSidebarWasCollapsed) {
      await page.getByRole('button', { name: 'Collapse navigation' }).click()
      await page.locator('.app-frame--sidebar-collapsed').waitFor()
    }
    for (const width of [390, 320]) {
      await setSimulatedWebViewViewport(page, { width, height: 844 })
      const searchLayout = await page.evaluate(() => {
        const viewport = document.documentElement.clientWidth
        const pageContent = document.querySelector('.page-content')
        const pageContentBounds = pageContent?.getBoundingClientRect()
        const toolbar = document.querySelector('.profile-list-controls')?.getBoundingClientRect()
        const overflowItems =
          pageContent && pageContentBounds
            ? Array.from(pageContent.querySelectorAll('*'))
                .map((element) => {
                  const bounds = element.getBoundingClientRect()
                  return {
                    tag: element.tagName.toLowerCase(),
                    className:
                      typeof element.className === 'string' ? element.className.slice(0, 100) : '',
                    left: Math.round(bounds.left),
                    right: Math.round(bounds.right),
                    width: Math.round(bounds.width),
                    scrollWidth: element.scrollWidth,
                    clientWidth: element.clientWidth,
                  }
                })
                .filter(
                  (item) =>
                    item.right > pageContentBounds.right + 1 ||
                    item.scrollWidth > item.clientWidth + 1,
                )
                .slice(0, 12)
            : []
        return {
          viewport,
          document: document.documentElement.scrollWidth,
          pageContentClientWidth: pageContent?.clientWidth ?? 0,
          pageContentScrollWidth: pageContent?.scrollWidth ?? 0,
          toolbarLeft: toolbar ? Math.round(toolbar.left) : null,
          toolbarRight: toolbar ? Math.round(toolbar.right) : null,
          overflowItems,
        }
      })
      assert.ok(
        searchLayout.document <= searchLayout.viewport &&
          searchLayout.pageContentScrollWidth <= searchLayout.pageContentClientWidth &&
          searchLayout.toolbarLeft !== null &&
          searchLayout.toolbarLeft >= 0 &&
          searchLayout.toolbarRight !== null &&
          searchLayout.toolbarRight <= searchLayout.viewport,
        `Large Profiles search controls should fit at ${width}px: ${JSON.stringify(searchLayout)}`,
      )
      if (width === 390) {
        await page.screenshot({
          path: profilesSearchNarrowScreenshotPath,
          fullPage: true,
          animations: 'disabled',
        })
      } else {
        await page.screenshot({
          path: profilesSearch320ScreenshotPath,
          fullPage: true,
          animations: 'disabled',
        })
      }
    }
    await setSimulatedWebViewViewport(page, { width: 1440, height: 900 })
    await page.evaluate(
      async (profileIds) => {
        for (const profileId of profileIds) {
          await window.__TAURI_INTERNALS__.invoke('delete_profile', { profileId })
        }
      },
      createdSearchProfiles.map((profile) => profile.id),
    )
    fs.rmSync(profileSearchFixtureDirectory, { recursive: true, force: true })
    await page.reload()
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    profileSearchSortE2ePassed = true
    await page.getByRole('button', { name: 'Overview' }).click()
    await page.locator('.overview-sync-card').getByText('Latest result').waitFor()
    const idleOverviewStatus = await page.locator('.overview-sync-card').innerText()
    assert.match(idleOverviewStatus, /Copied file|Sync completed|Sync paused|Sync complete/i)
    await page.screenshot({
      path: overviewIdleScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    const finalDashboardStats = await page.evaluate(async () =>
      window.__TAURI_INTERNALS__.invoke('get_dashboard_stats'),
    )
    assert.equal(
      finalDashboardStats.filesToday - initialDashboardStats.filesToday,
      totalWatcherCopies + 1,
    )
    assert.equal(
      finalDashboardStats.totalFiles - initialDashboardStats.totalFiles,
      totalWatcherCopies + 1,
    )
    const localizedHistorySearch = await page.evaluate(async () =>
      window.__TAURI_INTERNALS__.invoke('query_history', {
        filters: {
          level: null,
          syncId: null,
          query: 'Đã sao chép tệp',
          from: null,
          to: null,
          localizedMessageKeys: ['copiedFile'],
        },
        options: {
          page: 1,
          limit: 50,
          sortKey: 'time',
          sortDirection: 'desc',
          includeUnassigned: false,
        },
      }),
    )
    assert.ok(localizedHistorySearch.summary.events > 0)
    assert.ok(localizedHistorySearch.items.some((event) => event.messageKey === 'copiedFile'))
    localizedHistorySearchPassed = true
    console.log('[native-ui] Rust sync progress, bulk controls, and dashboard stats verified')
    postSyncProcessTreeMemory = readProcessTreeMemory(tauriProcess.pid)

    let settingsPath = path.join(portableDirectory, 'OneSyncData', 'settings.json')
    const settingsBeforeRestart = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    assert.equal(settingsBeforeRestart.language, 'en')
    assert.equal(settingsBeforeRestart.theme, 'light')
    assert.equal(settingsBeforeRestart.formatLocale, 'en-GB')
    await Promise.race([
      page
        .evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }))
        .catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 1_000)),
    ])
    firstProcessClosedCleanly = await waitForExit(tauriProcess, 5_000)
    if (!firstProcessClosedCleanly) {
      spawnSync('taskkill.exe', ['/PID', String(tauriProcess.pid), '/T', '/F'], {
        encoding: 'utf8',
        windowsHide: true,
      })
    }
    assert.equal(
      firstProcessClosedCleanly,
      true,
      'closing the main window should complete orderly Tauri shutdown',
    )
    await browser.close().catch(() => {})
    browser = undefined
    if (!(await waitForExit(tauriProcess))) {
      throw new Error('First Portable process did not exit before the persistence restart check.')
    }

    if (portableExecutable) {
      const relocatedPortableDirectory = path.join(appDataParent, 'relocated-portable')
      fs.renameSync(portableDirectory, relocatedPortableDirectory)
      portableDirectory = relocatedPortableDirectory
      portableExecutable = path.join(portableDirectory, path.basename(portableExecutable))
      settingsPath = path.join(portableDirectory, 'OneSyncData', 'settings.json')
      assert.ok(fs.statSync(path.join(portableDirectory, 'OneSyncPortable.flag')).isFile())
      assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), settingsBeforeRestart)
    }

    const restartDebugPort = await reserveDebugPort()
    const restartEnv = {
      ...env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${restartDebugPort}`,
    }
    const restartLogs = []
    activeTauriProcess = spawn(portableExecutable || process.execPath, launchArgs, {
      cwd: portableExecutable ? path.dirname(portableExecutable) : appDirectory,
      env: restartEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    activeTauriProcess.stdout.on('data', (data) => restartLogs.push(data.toString()))
    activeTauriProcess.stderr.on('data', (data) => restartLogs.push(data.toString()))
    await waitForCdp(restartDebugPort, activeTauriProcess, restartLogs)
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${restartDebugPort}`)
    page = await waitForTauriPage(browser, activeTauriProcess, restartLogs, isDevMode)
    attachPageDiagnostics(page, pageErrors, pageConsoleErrors)
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()

    const reopenedState = await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      const [settings, profiles, stats, history, legacyPath, runs] = await Promise.all([
        invoke('get_settings'),
        invoke('list_profiles'),
        invoke('get_dashboard_stats'),
        invoke('query_history', {
          filters: { level: null, syncId: null, query: '', from: null, to: null },
          options: {
            page: 1,
            limit: 25,
            sortKey: 'time',
            sortDirection: 'desc',
            includeUnassigned: false,
          },
        }),
        invoke('get_legacy_settings_path'),
        invoke('get_sync_status'),
      ])
      return { settings, profiles, stats, history, legacyPath, runs }
    })
    assert.equal(reopenedState.settings.language, 'en')
    assert.equal(reopenedState.settings.theme, 'light')
    assert.equal(reopenedState.settings.formatLocale, 'en-GB')
    assert.equal(reopenedState.settings.notificationsEnabled, false)
    assert.equal(reopenedState.profiles.length, watcherStressProfileCount + 1)
    for (const stressProfile of stressProfiles) {
      const reopenedProfile = reopenedState.profiles.find(
        (profile) => profile.source === stressProfile.source,
      )
      assert.ok(reopenedProfile)
      assert.equal(reopenedProfile.destination, stressProfile.destination)
    }
    if (!skipLegacyImport) {
      const migratedProfile = reopenedState.profiles.find(
        (profile) => profile.id === 'legacy-profile-1',
      )
      assert.ok(migratedProfile)
      assert.equal(migratedProfile.source, legacySourceDirectory)
      assert.equal(migratedProfile.destination, legacyDestinationDirectory)
    } else {
      const layoutProfile = reopenedState.profiles.find(
        (profile) => profile.id === skipLegacyLayoutProfileId,
      )
      assert.ok(layoutProfile)
      assert.equal(layoutProfile.source, legacySourceDirectory)
      assert.equal(layoutProfile.destination, legacyDestinationDirectory)
    }
    assert.equal(reopenedState.stats.totalFiles, finalDashboardStats.totalFiles)
    assert.equal(reopenedState.history.summary.files, totalWatcherCopies + 1)
    assert.equal(reopenedState.legacyPath, null)
    assert.deepEqual(reopenedState.runs, [])
    const portableRestartPersisted = true

    const openResult = await page.evaluate(async (filePath) => {
      try {
        await window.__TAURI_INTERNALS__.invoke('open_synced_file', { filePath })
        return 'unexpectedly-opened'
      } catch (error) {
        return String(error)
      }
    }, unrecordedFilePath)
    assert.match(openResult, /file_not_recorded/)
    const interruptedSettingsBytes = Buffer.from('{"theme":"dark",')
    fs.writeFileSync(settingsPath, interruptedSettingsBytes)
    await page.reload()
    const settingsError = await page
      .getByRole('group', { name: 'Settings need attention' })
      .innerText()
    assert.match(settingsError, /Saved settings could not be read/)
    await page.screenshot({
      path: settingsRecoveryScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('.app-status-item--issues-button').click()
    await page.locator('.app-issue-surface').waitFor()
    await page.screenshot({
      path: issueSummaryScreenshotPath,
      fullPage: true,
      animations: 'disabled',
    })
    await page.locator('.app-issue-actions button').last().click()
    await page.locator('.app-issue-surface').waitFor({ state: 'detached' })
    assert.deepEqual(fs.readFileSync(settingsPath), interruptedSettingsBytes)
    assert.deepEqual(fs.readFileSync(legacySettingsPath), legacySettingsBytes)
    assert.deepEqual(fs.readFileSync(legacyHistoryPath), legacyHistoryBytes)

    await page.close().catch(() => {})
    await browser.close().catch(() => {})
    browser = undefined
    if (activeTauriProcess.exitCode === null) {
      spawnSync('taskkill.exe', ['/PID', String(activeTauriProcess.pid), '/T', '/F'], {
        encoding: 'utf8',
        windowsHide: true,
      })
      if (!(await waitForExit(activeTauriProcess))) {
        throw new Error('Tauri process did not exit before the corrupt-settings recovery check.')
      }
    }

    const recoveryDebugPort = await reserveDebugPort()
    const recoveryEnv = {
      ...env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${recoveryDebugPort}`,
    }
    const recoveryLogs = []
    activeTauriProcess = spawn(portableExecutable || process.execPath, launchArgs, {
      cwd: portableExecutable ? path.dirname(portableExecutable) : appDirectory,
      env: recoveryEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    activeTauriProcess.stdout.on('data', (data) => recoveryLogs.push(data.toString()))
    activeTauriProcess.stderr.on('data', (data) => recoveryLogs.push(data.toString()))
    await waitForCdp(recoveryDebugPort, activeTauriProcess, recoveryLogs)
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${recoveryDebugPort}`)
    page = await waitForTauriPage(browser, activeTauriProcess, recoveryLogs, isDevMode)
    attachPageDiagnostics(page, pageErrors, pageConsoleErrors)
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    const recoveredSettings = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('get_settings'),
    )
    assert.equal(recoveredSettings.theme, 'system')
    assert.equal(typeof recoveredSettings.recoveryBackup, 'string')
    assert.deepEqual(fs.readFileSync(recoveredSettings.recoveryBackup), interruptedSettingsBytes)
    assert.equal(fs.existsSync(settingsPath), false)
    const recoveredAlert = await page
      .getByRole('group', { name: 'Settings need attention' })
      .innerText()
    assert.match(recoveredAlert, /Saved settings could not be read/)
    assert.match(recoveredAlert, /settings\.json\.corrupt-/)
    const recoveryHistory = await page.evaluate(async () =>
      window.__TAURI_INTERNALS__.invoke('query_history', {
        filters: { level: null, syncId: null, query: '', from: null, to: null },
        options: {
          page: 1,
          limit: 25,
          sortKey: 'time',
          sortDirection: 'desc',
          includeUnassigned: false,
        },
      }),
    )
    assert.ok(recoveryHistory.items.some((item) => item.messageKey === 'settingsRecovered'))
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(pageConsoleErrors, [])

    const result = {
      result: 'passed',
      portableRuntimeTested: appInfo.portable === true,
      packagedPortableRuntimeTested: Boolean(portableExecutable),
      portableMarkerDetected: appInfo.portable === true,
      aboutMetadataLoaded: true,
      windowControlsAlignedToRightEdge: true,
      nativeWindowGeometry: {
        baseline: nativeWindowBaseline,
        restored: restoredNativeWindowGeometry,
        simulatedUltrawide: ultrawideViewportGeometry,
      },
      windowControlsLayout,
      collapsedNavigationLayout,
      overviewFirstRunBannerAbsent: true,
      overviewPreviewLayout,
      aboutScreenshotCaptured: true,
      accessibilityTreeChecks,
      settingsScreenshotCaptured: true,
      settingsDarkScreenshotCaptured: true,
      themeSelectionViaSettingsPassed: true,
      settingsThemePreferenceScreenshotCaptured: true,
      forcedColorsScreenshotCaptured: true,
      forcedColorsModePassed: true,
      settingsNarrowScreenshotCaptured: true,
      settingsRecoveryScreenshotCaptured: true,
      issueSummaryScreenshotCaptured: true,
      overviewEmptyScreenshotCaptured: true,
      recentActivityPathPopoverScreenshotCaptured: true,
      recentActivityPathPopoverMetrics,
      overview320ScreenshotCaptured: true,
      darkThemeScreenshotCaptured: true,
      narrowLayoutScreenshotCaptured: true,
      overviewWideScreenshotCaptured: true,
      overviewMinimumScreenshotCaptured: true,
      overviewNarrowScreenshotCaptured: true,
      overviewDarkScreenshotCaptured: true,
      overviewIdleResultScreenshotCaptured: true,
      overviewVietnameseLargeScreenshotCaptured: true,
      overviewUltrawideScreenshotCaptured: true,
      vietnameseScreenshotsCaptured: true,
      aboutHelpScreenshotCaptured: true,
      aboutHelpVietnameseScreenshotCaptured: true,
      aboutHelpNarrowScreenshotCaptured: true,
      aboutHelpNarrowLayout,
      settingsVietnameseUltrawideScreenshotCaptured: true,
      profileEditorVietnameseScreenshotCaptured: true,
      largeLayout: {
        settings: settingsLargeLayout,
        settingsVietnamese: settingsVietnameseLayout,
        settingsVietnameseUltrawide: settingsVietnameseUltrawideLayout,
        overviewVietnamese: overviewVietnameseLayout,
        overviewUltrawide: overviewUltrawideLayout,
        profilesVietnamese: profilesVietnameseLayout,
        profilesVietnameseNarrow: profilesVietnameseNarrowLayout,
        historyVietnamese: historyVietnameseLayout,
        aboutVietnamese: aboutVietnameseLayout,
      },
      historyNarrowScreenshotCaptured: true,
      historyMediumScreenshotCaptured: historyMediumLayoutPassed,
      historyEmptyScreenshotCaptured: true,
      historyMediumLayoutPassed,
      historyVietnameseMediumScreenshotCaptured: true,
      historyVietnameseHeaderWrapPassed: true,
      historyKeyboardSortPassed,
      historyPopulatedNarrowScreenshotCaptured: true,
      historyDetailsTouchScreenshotCaptured: true,
      historyDetailsTouchDarkScreenshotCaptured: true,
      historyActivityFilterScreenshotCaptured: true,
      historyFilterPopoverScreenshotCaptured: true,
      historySortPopoverScreenshotCaptured: true,
      historyFilterPopoverDarkScreenshotCaptured: true,
      historySortPopoverDarkScreenshotCaptured: true,
      historyFilterDialogNarrowScreenshotCaptured: true,
      historySortDialogNarrowScreenshotCaptured: true,
      historySpaciousScreenshotCaptured: true,
      historySpaciousNarrowScreenshotCaptured: true,
      historySpaciousTextMetrics,
      historyMaxWindowScreenshotCaptured: historyMaxRowRenderMs !== null,
      historyDarkScreenshotCaptured: true,
      historyMaxWindowRows: 100,
      historyMaxWindowRenderMs: historyMaxRowRenderMs,
      historyMaxWindowDomNodes: historyMaxRowDomNodes,
      historyScrollSizing,
      historyStatusBadgeFontSize,
      historyRealtimeFiltersPassed: true,
      historyColumnFiltersFitNarrow: true,
      historySpaciousWrapPassed: true,
      compactHistoryLayouts,
      historyDeletionScreenshotCaptured: true,
      historyDeletionNarrowScreenshotCaptured: true,
      offlineAlertScreenshotCaptured: true,
      emptyProfilesLightScreenshotCaptured: true,
      emptyProfilesDarkScreenshotCaptured: true,
      profileEditorScreenshotCaptured: true,
      profileEditorPopulatedScreenshotCaptured: true,
      profileEditorDarkScreenshotCaptured: true,
      profileEditorTwoWayScreenshotCaptured: true,
      profileEditorAdvancedScreenshotCaptured: true,
      profileEditorAdvancedNarrowScreenshotCaptured: true,
      profileEditorAdvancedDarkScreenshotCaptured: true,
      profileEditorAdvancedBottomScreenshotCaptured: true,
      profileEditorValidationScreenshotCaptured: true,
      profileEditorNarrowScreenshotCaptured: true,
      remoteAdminUnconfiguredScreenshotCaptured: true,
      remoteAdminCreateDialogDarkScreenshotCaptured: true,
      remoteAdminCreateDialogPopulatedScreenshotCaptured: true,
      remoteAdminConfiguredScreenshotCaptured: true,
      remoteAdminResetDialogNarrowScreenshotCaptured: true,
      passwordVisibilityControlsPassed: true,
      formControlHeightChecks,
      visualEvidenceFiles: {
        recentActivityPathPopover: path.basename(recentActivityPathPopoverScreenshotPath),
        profileEditorBlank: path.basename(profileEditorScreenshotPath),
        profileEditorPopulated: path.basename(profileEditorPopulatedScreenshotPath),
        profileEditorAdvanced: path.basename(profileEditorAdvancedScreenshotPath),
        profileEditorAdvancedNarrow: path.basename(profileEditorAdvancedNarrowScreenshotPath),
        profileEditorAdvancedDark: path.basename(profileEditorAdvancedDarkScreenshotPath),
        profileEditorNarrow: path.basename(profileEditorNarrowScreenshotPath),
        remoteAdminUnconfigured: path.basename(remoteAdminUnconfiguredScreenshotPath),
        remoteAdminCreateDialogDark: path.basename(remoteAdminCreateDialogDarkScreenshotPath),
        remoteAdminCreateDialogPopulated: path.basename(
          remoteAdminCreateDialogPopulatedScreenshotPath,
        ),
        remoteAdminConfigured: path.basename(remoteAdminConfiguredScreenshotPath),
        remoteAdminResetDialogNarrow: path.basename(remoteAdminResetDialogNarrowScreenshotPath),
        profilesPaginationTouch640: `${evidenceId}-profiles-pagination-touch-640.png`,
        profilesPaginationTouch390: `${evidenceId}-profiles-pagination-touch-390.png`,
        historyPaginationTouch390: `${evidenceId}-history-pagination-touch-390.png`,
        pageHeaderTablet: `${evidenceId}-page-header-tablet.png`,
      },
      profileDeleteScreenshotCaptured: true,
      profileDeleteNarrowScreenshotCaptured: true,
      profileDeleteNarrowLayout,
      profileDeleteDarkScreenshotCaptured: true,
      destructiveContrastChecks,
      profilesLargeSearchScreenshotCaptured: true,
      profilesDarkScreenshotCaptured: true,
      profilesLargeSearchNarrowScreenshotCaptured: true,
      profilesLargeSearch320ScreenshotCaptured: true,
      profilesPaginationTouch: {
        media: paginationTouchMedia,
        wideTouch: profilesPaginationTouch640,
        narrowTouch: profilesPaginationTouch390,
      },
      appPageHeaderHeights: {
        mobile: profilesPaginationTouch390.headerHeight,
        tablet: appPageHeaderTabletHeight,
        wide: appPageHeaderWideHeight,
      },
      historyPaginationTouch390,
      profileSearchSortE2ePassed,
      profileWatchingScreenshotCaptured: true,
      watcherStopStartChurnPassed,
      watcherStopStartChurnCycles: watcherStopStartChurnPassed ? watcherStressChurnCycles : 0,
      legacyImportExercised: !skipLegacyImport,
      historyEventsImported: importedEvents,
      historyEventsDeleted: deletedEvents === 0 ? historyEventsToDelete : null,
      localizedHistorySearchPassed,
      contentHashFlowPassed: fs
        .readFileSync(contentCheckDestination)
        .equals(contentCheckSourceBytes),
      concurrentSettingsWritesPreserved,
      corruptedSettingsPreserved: true,
      corruptedSettingsRecoveredToBackup: true,
      recoveryWarningRecordedInHistory: true,
      diagnosticLogWritten,
      singleInstanceSecondLaunchForwarded,
      portableSidecarRelocated: Boolean(portableExecutable),
      firstPortableProcessClosedCleanly: firstProcessClosedCleanly,
      portableRestartPersisted,
      timingsMs: {
        launchToOverview: launchToOverviewMs,
        aboutNavigation: aboutNavigationMs,
        settingsNavigation: settingsNavigationMs,
        historyNavigation: historyNavigationMs,
      },
      processTreeMemory: {
        idle: idleProcessTreeMemory,
        afterSync: postSyncProcessTreeMemory,
        note: 'Process-tree values include accessible descendants; summed per-process peak working sets are upper bounds because process peaks may occur at different times.',
      },
      formatLocalePersisted: savedUserPreferences.formatLocale === 'en-GB',
      syncProgressPublished:
        completedRuns.length === watcherStressProfileCount &&
        completedRuns.every((run) => Boolean(run.runId)),
      copiedFilesToday: finalDashboardStats.filesToday,
      watcherBurstProfiles: watcherStressProfileCount,
      watcherBurstFilesPerProfile: watcherStressCount,
      watcherBurstTotalFiles: totalWatcherCopies,
      unrecordedFileBlocked: true,
      sourceFilesPreserved: true,
      pageErrors: pageErrors.length,
      consoleErrors: pageConsoleErrors,
    }
    fs.writeFileSync(evidencePath, `${JSON.stringify(result, null, 2)}\n`)
    console.log(JSON.stringify({ ...result, evidence: evidencePath }))
  }

  try {
    await runScenario()
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (secondInstanceProcess && secondInstanceProcess.exitCode === null) {
      spawnSync('taskkill.exe', ['/PID', String(secondInstanceProcess.pid), '/T', '/F'], {
        encoding: 'utf8',
        windowsHide: true,
      })
      if (!(await waitForExit(secondInstanceProcess)))
        cleanupError = new Error('Second Tauri process did not exit before fixture cleanup.')
    }
    if (activeTauriProcess && activeTauriProcess.exitCode === null) {
      spawnSync('taskkill.exe', ['/PID', String(activeTauriProcess.pid), '/T', '/F'], {
        encoding: 'utf8',
        windowsHide: true,
      })
      if (!(await waitForExit(activeTauriProcess)))
        cleanupError = new Error('Tauri process did not exit before fixture cleanup.')
    }
    try {
      fs.rmSync(appDataParent, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
    } catch (error) {
      cleanupError = error
    }
    try {
      assertAutostartUnchanged(autostartBaseline)
    } catch (error) {
      cleanupError = error
    }
    if (cleanupError) console.warn('[native-ui] fixture cleanup:', cleanupError.message)
  }
  if (cleanupError) throw cleanupError
}

run().catch((error) => {
  fs.mkdirSync(evidenceDirectory, { recursive: true })
  fs.writeFileSync(
    evidencePath,
    `${JSON.stringify(
      {
        ...desktopLayoutEvidence,
        result: 'failed',
        message: error.message,
        stack: error.stack,
        cause: error.cause?.message,
      },
      null,
      2,
    )}\n`,
  )
  console.error(error.message)
  console.error(`Native UI evidence: ${evidencePath}`)
  process.exitCode = 1
})
