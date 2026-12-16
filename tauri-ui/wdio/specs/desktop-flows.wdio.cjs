const assert = require('node:assert/strict')
const fs = require('node:fs')
const { readSettingsGeometry, assertSettingsGeometry } = require('../settings-geometry.cjs')
const {
  overviewPopoverPlacementError,
  overviewTriggerIsStable,
} = require('../overview-popover-geometry.cjs')
const path = require('node:path')

const { readViewport, readWindowsWorkAreas, setCenteredNativeViewport } = require('../viewport.cjs')

let workAreas
function resizeViewport(width, height, matrix) {
  workAreas ??= readWindowsWorkAreas()
  return setCenteredNativeViewport(browser, workAreas, width, height, { matrix })
}

async function visibleTooltipContaining(fragment) {
  let matchingTooltip
  await browser.waitUntil(
    async () => {
      const tooltips = await $$('[role="tooltip"]')
      for (const tooltip of tooltips) {
        if ((await tooltip.isDisplayed()) && (await tooltip.getText()).includes(fragment)) {
          matchingTooltip = tooltip
          return true
        }
      }
      return false
    },
    { timeout: 5000, interval: 100 },
  )
  return matchingTooltip
}

async function selectThemeInSettings(theme, returnRoute) {
  const originalWindowSize = await readViewport(browser)
  const restoreNarrowWindow = originalWindowSize.width <= 760
  if (restoreNarrowWindow) await resizeViewport(1024, originalWindowSize.height)

  async function navigateTo(route) {
    // The popover matrix scrolls Overview; compact navigation only reappears on scroll up.
    await browser.execute(() => {
      const content = document.querySelector('.page-content')
      if (content) {
        content.scrollTop = 0
        content.dispatchEvent(new Event('scroll'))
      }
    })
    await browser.waitUntil(
      async () => (await $('.app-frame').getAttribute('data-scroll-hidden')) === 'false',
      {
        timeout: 3000,
        timeoutMsg: 'Navigation did not reappear at the top before opening ' + route,
      },
    )
    const selector = `button[aria-label="${route}"]`
    await browser.execute((itemSelector) => {
      document.querySelector(itemSelector)?.scrollIntoView({ block: 'nearest', inline: 'center' })
    }, selector)
    await $(selector).click()
  }
  await navigateTo('Settings')
  await browser.waitUntil(async () => (await $('h1').getText()) === 'Settings')
  const themeDropdown = await $('[role="combobox"][aria-label="Theme"]')
  await themeDropdown.waitForDisplayed()
  await themeDropdown.click()
  let matchingOption
  await browser.waitUntil(async () => {
    for (const option of await $$('[role="option"]')) {
      if ((await option.getText()).trim() === theme) {
        matchingOption = option
        return true
      }
    }
    return false
  })
  await matchingOption.click()
  const expectedTheme = theme.toLowerCase()
  await browser.waitUntil(
    async () =>
      (await browser.execute(() =>
        document.querySelector('.app-frame')?.getAttribute('data-theme'),
      )) === expectedTheme,
  )
  await navigateTo(returnRoute)
  await browser.waitUntil(async () => (await $('h1').getText()) === returnRoute)
  if (restoreNarrowWindow) await resizeViewport(originalWindowSize.width, originalWindowSize.height)
}

async function captureHistoryScreenshot(filename) {
  if (process.env.ONESYNC_CAPTURE_HISTORY_SCREENSHOTS !== '1') return
  const screenshotPath = path.resolve(
    __dirname,
    `../../../dist/test-results/tauri-wdio/${filename}`,
  )
  fs.mkdirSync(path.dirname(screenshotPath), { recursive: true })
  await browser.saveScreenshot(screenshotPath)
}

describe('OneSync desktop flows', () => {
  it('keeps the application status bar across pages and separates the Overview metrics', async () => {
    const statusBar = await $('.app-status-bar')
    await statusBar.waitForDisplayed()
    assert.match(await statusBar.getText(), /No profiles watching folders/)
    assert.match(await statusBar.getText(), /No issues/)
    assert.equal((await $$('.dashboard-metric-card')).length, 4)
    const firstRun = $('.overview-sync-card--first-run')
    await firstRun.waitForDisplayed()
    assert.equal(await firstRun.$('button=Add profile').isDisplayed(), true)
    assert.equal((await $$('button=Add profile')).length, 1)
    await captureHistoryScreenshot('overview-first-run-wide.png')

    await $('button[aria-label="History"]').click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'History')
    await browser.waitUntil(async () => {
      const emptyMessage = await $('.history-message[role="status"]')
      return (
        (await emptyMessage.isDisplayed()) &&
        (await emptyMessage.getText()) === 'No history events yet.'
      )
    })
    await captureHistoryScreenshot('history-empty.png')

    await $('button[aria-label="Profiles"]').click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Profiles')
    assert.equal(await statusBar.isDisplayed(), true)

    await $('button[aria-label="Settings"]').click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Settings')
    assert.equal(await statusBar.isDisplayed(), true)
    const appearance = $('section[aria-labelledby="settings-appearance-title"]')
    await appearance.$('[role="combobox"][aria-label="Theme"]').waitForDisplayed()
    const remoteSection = $('section[aria-labelledby="settings-remote-access-title"]')
    await remoteSection.$('[role="switch"][aria-label="Remote access"]').waitForDisplayed()
    await remoteSection.$('button=Create Administrator').waitForDisplayed()

    await resizeViewport(390, 844)
    for (const label of ['Overview', 'Profiles', 'History', 'Settings', 'About']) {
      assert.equal(await $(`button[aria-label="${label}"] .nav-label`).isDisplayed(), true)
    }
    assert.equal(await statusBar.isDisplayed(), true)
    assert.equal(
      await browser.execute(() => document.documentElement.scrollWidth <= window.innerWidth),
      true,
    )
    assert.deepEqual(
      await browser.execute(() => ({
        pageTitle: getComputedStyle(document.querySelector('.topbar-title h1')).fontSize,
        body: getComputedStyle(document.querySelector('.app-frame')).fontSize,
        status: getComputedStyle(document.querySelector('.app-status-bar')).fontSize,
      })),
      { pageTitle: '20px', body: '14px', status: '12px' },
    )

    await $('button[aria-label="Language"]').click()
    const languageOptions = await $$('[role="option"]')
    let vietnameseOption
    for (const option of languageOptions) {
      if ((await option.getText()).trim() === 'Tiếng Việt') {
        vietnameseOption = option
        break
      }
    }
    assert.ok(vietnameseOption, 'The Vietnamese language option should be available.')
    await vietnameseOption.click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Cài đặt')
    await resizeViewport(320, 844)
    for (const label of ['Tổng quan', 'Hồ sơ', 'Lịch sử', 'Cài đặt', 'Giới thiệu']) {
      assert.equal(await $(`button[aria-label="${label}"] .nav-label`).isDisplayed(), true)
    }
    assert.equal(
      await browser.execute(
        () => document.documentElement.scrollWidth <= Math.max(window.innerWidth, 320),
      ),
      true,
    )

    await $('button[aria-label="Tổng quan"]').click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Tổng quan')
    assert.equal((await $$('.dashboard-metric-card')).length, 4)
    const narrowFirstRunAction = $('.overview-sync-card--first-run button')
    await narrowFirstRunAction.waitForDisplayed()
    assert.equal((await narrowFirstRunAction.getText()).trim(), 'Thêm hồ sơ')
    assert.equal((await $$('button=Thêm hồ sơ')).length, 1)
    await captureHistoryScreenshot('overview-first-run-vi-320.png')

    await $('button[aria-label="Cài đặt"]').click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Cài đặt')
    await $('button[aria-label="Ngôn ngữ"]').click()
    const englishOptions = await $$('[role="option"]')
    let englishOption
    for (const option of englishOptions) {
      if ((await option.getText()).trim() === 'English') {
        englishOption = option
        break
      }
    }
    assert.ok(englishOption, 'The English language option should be available.')
    await englishOption.click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Settings')
    await resizeViewport(1180, 780)

    await $('button[aria-label="Overview"]').click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Overview')
  })

  it('supports keyboard focus and activation across primary navigation', async () => {
    const primaryNav = await $('.primary-nav')
    await primaryNav.waitForDisplayed()
    await $('button[aria-label="Overview"]').click()
    await browser.keys(['Tab'])
    const profilesFocus = await browser.execute(() => ({
      label: document.activeElement.getAttribute('aria-label'),
      focusVisible: document.activeElement.matches(':focus-visible'),
    }))
    assert.deepEqual(profilesFocus, { label: 'Profiles', focusVisible: true })

    await browser.keys(['Enter'])
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Profiles')
    assert.deepEqual(
      await browser.execute(() => ({
        label: document.activeElement.getAttribute('aria-label'),
        currentPage: document.activeElement.getAttribute('aria-current'),
      })),
      { label: 'Profiles', currentPage: 'page' },
    )
  })

  it('adapts the selected navigation marker to the horizontal layout on narrow windows', async () => {
    const originalWindowSize = await readViewport(browser)
    const readStoredCollapse = () =>
      browser.execute(() => localStorage.getItem('onesync.ui.sidebarCollapsed') === 'true')
    const originalSidebarCollapsed = await readStoredCollapse()

    async function setStoredCollapse(collapsed) {
      await resizeViewport(1180, 768)
      const toggle = $('.app-titlebar .sidebar-collapse-toggle')
      await toggle.waitForDisplayed()
      if ((await readStoredCollapse()) !== collapsed) {
        await toggle.click()
      }
      await browser.waitUntil(async () => (await readStoredCollapse()) === collapsed)
    }

    const measurements = []
    const captureNavigation = process.env.ONESYNC_CAPTURE_NAVIGATION_SCREENSHOTS === '1'

    try {
      for (const collapsed of [true, false]) {
        await setStoredCollapse(collapsed)

        const sizes = [
          ...[1440, 1024, 800, 761, 760, 390, 320].map((width) => [width, 768]),
          [390, 400],
          [320, 360],
        ]
        for (const [width, height] of sizes) {
          if (!(await resizeViewport(width, height, 'navigation'))) continue
          await $('.app-titlebar').moveTo()
          await browser.waitUntil(
            () =>
              browser.execute(() => {
                const frame = document.querySelector('.app-frame')
                const sidebar = frame.querySelector('.app-sidebar')
                const forcedRail = matchMedia('(761px <= width <= 1024px)').matches
                // Resizing starts a short grid transition before the compact rail settles.
                void sidebar.offsetWidth
                return (
                  (frame.dataset.sidebarRail === 'true') === forcedRail &&
                  !frame.getAnimations().some((animation) => animation.playState === 'running')
                )
              }),
            { timeout: 3000, timeoutMsg: 'Sidebar did not settle after resizing to ' + width },
          )
          const measurement = await browser.execute(() => {
            const sidebar = document.querySelector('.app-sidebar[data-slot="sidebar"]')
            const navigation = sidebar?.querySelector('.primary-nav')
            const menu = navigation?.querySelector('[data-slot="sidebar-menu"]')
            const selectedItem = menu?.querySelector(
              '[data-slot="sidebar-menu-button"][aria-current="page"]',
            )
            const toggle = document.querySelector('.app-titlebar .sidebar-collapse-toggle')
            const icon = selectedItem?.querySelector('.onesync-nav-icon')
            const label = selectedItem?.querySelector('.nav-label')
            if (!navigation || !menu || !selectedItem || !icon || !label || !toggle) return null

            const marker = getComputedStyle(selectedItem, '::after')
            const selectedStyle = getComputedStyle(selectedItem)
            const sidebarStyle = getComputedStyle(sidebar)
            const canvas = document.createElement('canvas').getContext('2d')
            const normalizeColor = (color) => {
              canvas.fillStyle = color.trim()
              return canvas.fillStyle
            }
            const matchesColor = (actual, token) =>
              normalizeColor(actual) === normalizeColor(selectedStyle.getPropertyValue(token))
            const itemRect = selectedItem.getBoundingClientRect()
            const iconRect = icon.getBoundingClientRect()
            const labelRect = label.getBoundingClientRect()
            const markerLeft =
              itemRect.left +
              Number.parseFloat(marker.insetInlineStart) +
              Number.parseFloat(marker.marginInlineStart)
            const markerRight = markerLeft + Number.parseFloat(marker.width)
            const markerTop =
              itemRect.bottom - Number.parseFloat(marker.bottom) - Number.parseFloat(marker.height)
            const markerRightEdge = markerLeft + Number.parseFloat(marker.width)
            const navigationRect = navigation.getBoundingClientRect()
            const menuStyle = getComputedStyle(menu)
            return {
              theme: document.querySelector('.app-frame')?.getAttribute('data-theme'),
              active: selectedItem.getAttribute('data-active'),
              rheaSurface: matchesColor(sidebarStyle.backgroundColor, '--sidebar'),
              primaryFill: matchesColor(selectedStyle.backgroundColor, '--primary'),
              primaryText: matchesColor(selectedStyle.color, '--primary-foreground'),
              primaryMarker: matchesColor(marker.backgroundColor, '--primary-foreground'),
              storedCollapse: localStorage.getItem('onesync.ui.sidebarCollapsed') === 'true',
              forcedRail: document.querySelector('.app-frame')?.dataset.sidebarRail === 'true',
              effectiveCollapse: sidebar.classList.contains('app-sidebar--collapsed'),
              navigationDirection: menuStyle.flexDirection,
              navigationWrap: menuStyle.flexWrap,
              navigationOverflow: getComputedStyle(navigation).overflowX,
              toggleVisible:
                getComputedStyle(toggle).display !== 'none' && toggle.getClientRects().length > 0,
              selectedVisible:
                itemRect.left >= navigationRect.left - 1 &&
                itemRect.right <= navigationRect.right + 1,
              viewportWidth: window.innerWidth,
              viewportHeight: window.innerHeight,
              gap: iconRect.left - markerRight,
              markerInsideButton:
                markerLeft >= itemRect.left - 0.5 && markerRightEdge <= itemRect.right + 0.5,
              iconLabelGap: labelRect.top - iconRect.bottom,
              labelMarkerGap: markerTop - labelRect.bottom,
              markerWidth: Number.parseFloat(marker.width),
              markerHeight: Number.parseFloat(marker.height),
              markerBottom: Number.parseFloat(marker.bottom),
              markerInsetInlineStart: marker.insetInlineStart,
              markerInsetInlineEnd: marker.insetInlineEnd,
              markerMarginInlineStart: marker.marginInlineStart,
              markerMarginInlineEnd: marker.marginInlineEnd,
            }
          })
          assert.ok(measurement, 'Expected the official Sidebar menu and active item')
          measurements.push({ collapsed, requestedWidth: width, ...measurement })
          if (captureNavigation && height === 768 && [1440, 760, 320].includes(width)) {
            const screenshotPath = path.resolve(
              __dirname,
              `../../../dist/test-results/tauri-wdio/sidebar-${measurement.theme}-${width}-${collapsed ? 'collapsed' : 'expanded'}.png`,
            )
            fs.mkdirSync(path.dirname(screenshotPath), { recursive: true })
            await browser.saveScreenshot(screenshotPath)
          }
        }
      }

      assert.ok(measurements.length > 0, 'No navigation viewport could be tested')
      for (const measurement of measurements) {
        const forcedRail = measurement.viewportWidth > 760 && measurement.viewportWidth <= 1024
        assert.equal(measurement.storedCollapse, measurement.collapsed, 'Saved Sidebar preference')
        assert.equal(measurement.forcedRail, forcedRail, 'Responsive Sidebar rail')
        assert.equal(measurement.effectiveCollapse, measurement.collapsed || forcedRail)
        assert.ok(
          measurement.rheaSurface &&
            measurement.primaryFill &&
            measurement.primaryText &&
            measurement.primaryMarker,
          `Sidebar should keep the same palette at ${measurement.viewportWidth}px: ${JSON.stringify(measurement)}`,
        )
      }

      const desktopViolations = measurements.filter(
        (measurement) =>
          measurement.viewportWidth > 760 &&
          (measurement.active !== 'true' ||
            measurement.navigationDirection !== 'column' ||
            measurement.toggleVisible !== measurement.viewportWidth > 1024 ||
            measurement.gap < 12 ||
            !measurement.markerInsideButton ||
            measurement.markerWidth !== 3 ||
            measurement.markerHeight !== 20),
      )
      const horizontalViolations = measurements.filter(
        (measurement) =>
          measurement.viewportWidth <= 760 &&
          (measurement.active !== 'true' ||
            measurement.navigationDirection !== 'row' ||
            measurement.navigationWrap !== 'nowrap' ||
            measurement.navigationOverflow !== 'auto' ||
            measurement.toggleVisible ||
            !measurement.selectedVisible ||
            measurement.markerWidth !== 24 ||
            measurement.markerHeight !== 3 ||
            measurement.markerBottom !== 0 ||
            measurement.markerInsetInlineStart !== '0px' ||
            measurement.markerInsetInlineEnd !== '0px' ||
            Math.abs(
              Number.parseFloat(measurement.markerMarginInlineStart) -
                Number.parseFloat(measurement.markerMarginInlineEnd),
            ) > 0.5),
      )
      const unevenMobileSpacing = measurements.filter(
        (measurement) =>
          measurement.viewportWidth <= 760 &&
          (measurement.iconLabelGap < 4 ||
            measurement.labelMarkerGap < 4 ||
            Math.abs(measurement.iconLabelGap - measurement.labelMarkerGap) > 1),
      )
      for (const expanded of measurements.filter(
        (entry) => !entry.collapsed && entry.viewportWidth <= 760,
      )) {
        const collapsed = measurements.find(
          (entry) =>
            entry.collapsed &&
            entry.viewportWidth === expanded.viewportWidth &&
            entry.viewportHeight === expanded.viewportHeight,
        )
        if (!collapsed) continue
        for (const gap of ['iconLabelGap', 'labelMarkerGap']) {
          assert.ok(
            Math.abs(expanded[gap] - collapsed[gap]) <= 0.5,
            `${gap} at ${expanded.viewportWidth}×${expanded.viewportHeight}px must not depend on the saved Sidebar preference`,
          )
        }
      }

      assert.deepEqual(
        {
          desktop: desktopViolations,
          horizontal: horizontalViolations,
          spacing: unevenMobileSpacing,
        },
        { desktop: [], horizontal: [], spacing: [] },
        `Expected a vertical desktop rail and evenly spaced icon, label, and bottom rail on horizontal nav; measured ${JSON.stringify(measurements)}.`,
      )

      const negativeArea = workAreas.find(({ x, y }) => x < 0 || y < 0)
      if (negativeArea) {
        await setCenteredNativeViewport(browser, [negativeArea], 640, 640, {
          matrix: 'negative-origin native monitor',
        })
        const primaryArea = workAreas.find(({ primary }) => primary)
        if (primaryArea) {
          await setCenteredNativeViewport(browser, [primaryArea], 1024, 768, {
            matrix: 'return to primary native monitor',
          })
        }
      } else {
        console.warn('[wdio-viewport] SKIP negative-origin native monitor: none attached.')
      }
    } finally {
      await setStoredCollapse(originalSidebarCollapsed)
      await resizeViewport(originalWindowSize.width, originalWindowSize.height)
    }
  })

  it('creates a profile, copies a file, and starts and pauses background sync', async () => {
    const sourceDirectory = process.env.ONESYNC_WDIO_SOURCE_DIRECTORY
    const destinationDirectory = process.env.ONESYNC_WDIO_DESTINATION_DIRECTORY
    const expectedFile = process.env.ONESYNC_WDIO_EXPECTED_FILE
    const captureHistoryScreenshots = process.env.ONESYNC_CAPTURE_HISTORY_SCREENSHOTS === '1'
    assert.ok(sourceDirectory)
    assert.ok(destinationDirectory)
    assert.ok(expectedFile)

    const extraSourceFiles = captureHistoryScreenshots
      ? Array.from({ length: 59 }, (_, index) =>
          path.join(sourceDirectory, `wdio-history-page-${String(index + 1).padStart(2, '0')}.txt`),
        )
      : []
    for (const filePath of extraSourceFiles) {
      fs.writeFileSync(filePath, 'WDIO history pagination fixture')
    }

    await $('button[aria-label="Profiles"]').click()
    await $('button=Add profile').click()
    const modeHelpButton = await $('button[aria-label="Help for Synchronization mode"]')
    await modeHelpButton.click()
    const modeHelpPopover = await $('.onesync-help-popover')
    await modeHelpPopover.waitForDisplayed()
    assert.equal(
      (await modeHelpPopover.getText()).trim(),
      'Copies changes from Source to Destination. Source is authoritative; deletions are not propagated and empty folders are not copied.',
    )
    assert.equal(await $('div.profile-editor-advanced-fields').isExisting(), false)
    await $('button=Advanced').click()
    assert.equal(await $('div.profile-editor-advanced-fields').isDisplayed(), true)
    const originalProfileEditorSize = await readViewport(browser)
    for (const width of [1024, 800, 760, 390, 320]) {
      if (!(await resizeViewport(width, 780, 'profile editor'))) continue
      const switchLayout = await browser.execute(() => {
        const surface = document.querySelector('.profile-editor-surface')
        const group = document.querySelector('.profile-editor-switches')
        const surfaceRect = surface?.getBoundingClientRect()
        const groupRect = group?.getBoundingClientRect()
        const switches = Array.from(group?.querySelectorAll('.onesync-check-label') ?? []).map(
          (control) => {
            const rect = control.getBoundingClientRect()
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              height: rect.height,
            }
          },
        )
        const switchRows = new Set(switches.map((control) => Math.round(control.top)))
        return {
          count: switches.length,
          groupWidth: groupRect?.width ?? 0,
          groupLeft: groupRect?.left ?? Infinity,
          groupRight: groupRect?.right ?? Infinity,
          surfaceLeft: surfaceRect?.left ?? Infinity,
          surfaceRight: surfaceRect?.right ?? -Infinity,
          rowCount: switchRows.size,
          switches,
        }
      })
      assert.equal(
        switchLayout.count,
        3,
        'The profile switch group should contain all three switches at ' +
          width +
          'px: ' +
          JSON.stringify(switchLayout),
      )
      assert.ok(
        switchLayout.groupLeft >= switchLayout.surfaceLeft - 1,
        'Profile switches escape the dialog at ' + width + 'px: ' + JSON.stringify(switchLayout),
      )
      assert.ok(
        switchLayout.groupRight <= switchLayout.surfaceRight + 1,
        'Profile switches escape the dialog at ' + width + 'px: ' + JSON.stringify(switchLayout),
      )
      assert.ok(
        switchLayout.rowCount >= 1 && switchLayout.rowCount <= 3,
        'Profile switches have an invalid row count at ' +
          width +
          'px: ' +
          JSON.stringify(switchLayout),
      )
      if (switchLayout.groupWidth >= 500) {
        assert.equal(
          switchLayout.rowCount,
          1,
          'Profile switches should share one row when the dialog has enough width at ' +
            width +
            'px: ' +
            JSON.stringify(switchLayout),
        )
      }
      for (const control of switchLayout.switches) {
        assert.ok(
          control.height >= 44,
          'Profile switch target is too short at ' + width + 'px: ' + JSON.stringify(switchLayout),
        )
        assert.ok(
          control.left >= switchLayout.groupLeft - 1 &&
            control.right <= switchLayout.groupRight + 1,
          'Profile switch is clipped at ' + width + 'px: ' + JSON.stringify(switchLayout),
        )
      }
      for (let firstIndex = 0; firstIndex < switchLayout.switches.length; firstIndex += 1) {
        for (
          let secondIndex = firstIndex + 1;
          secondIndex < switchLayout.switches.length;
          secondIndex += 1
        ) {
          const first = switchLayout.switches[firstIndex]
          const second = switchLayout.switches[secondIndex]
          const separated =
            first.right <= second.left ||
            second.right <= first.left ||
            first.bottom <= second.top ||
            second.bottom <= first.top
          assert.equal(
            separated,
            true,
            'Profile switches overlap at ' + width + 'px: ' + JSON.stringify(switchLayout),
          )
        }
      }
      if (process.env.ONESYNC_CAPTURE_PROFILE_SWITCHES === '1' && [800, 320].includes(width)) {
        await browser.execute(() => {
          const surface = document.querySelector('.profile-editor-surface')
          if (surface) surface.scrollTop = surface.scrollHeight
        })
        await browser.pause(150)
        const screenshotPath = path.resolve(
          __dirname,
          '../../../dist/test-results/tauri-wdio/profile-editor-switches-' + width + '.png',
        )
        fs.mkdirSync(path.dirname(screenshotPath), { recursive: true })
        await browser.saveScreenshot(screenshotPath)
      }
      await browser.execute(() => {
        const surface = document.querySelector('.profile-editor-surface')
        if (surface) surface.scrollTop = 0
      })
    }
    await resizeViewport(originalProfileEditorSize.width, originalProfileEditorSize.height)
    const compareHelpButton = await $('button[aria-label="Help for Compare mode"]')
    await compareHelpButton.click()
    const compareHelpPopover = await $('.onesync-help-popover')
    await compareHelpPopover.waitForDisplayed()
    assert.match(await compareHelpPopover.getText(), /file size and modified time/)
    await $('.app-titlebar').moveTo()
    await browser.pause(300)
    await $('button=Basics').click()
    await $('input[aria-label="Profile name"]').setValue('WDIO smoke profile')
    await $('input[aria-label="Source folder"]').setValue(sourceDirectory)
    await $('input[aria-label="Destination folder"]').setValue(destinationDirectory)
    await $('button=Save profile').click()
    await $('h2=WDIO smoke profile').waitForDisplayed()
    assert.equal(
      await $('.profile-card__header h2')
        .getCSSProperty('font-size')
        .then(({ value }) => value),
      '16px',
    )

    await $('button[aria-label="Run sync for WDIO smoke profile"]').click()
    const expectedFiles = [
      expectedFile,
      ...extraSourceFiles.map((filePath) =>
        path.join(destinationDirectory, path.basename(filePath)),
      ),
    ]
    await browser.waitUntil(() => expectedFiles.every((filePath) => fs.existsSync(filePath)), {
      timeout: 30000,
      interval: 250,
      timeoutMsg: 'The Rust sync engine did not copy the fixture file.',
    })
    assert.equal(fs.readFileSync(expectedFile, 'utf8'), 'WDIO desktop sync fixture')

    const monitoringStatus = await $('.profile-badge')
    await monitoringStatus.waitForDisplayed()
    await browser.waitUntil(
      async () => (await monitoringStatus.getText()).trim() === 'Monitoring',
      {
        timeout: 15000,
        interval: 250,
        timeoutMsg: 'The profile did not transition from its initial sync to monitoring.',
      },
    )
    const statusBar = await $('.app-status-bar')
    await browser.waitUntil(
      async () => /Profiles watching folders: 1/.test(await statusBar.getText()),
      {
        timeout: 15000,
        interval: 250,
        timeoutMsg: 'The global status bar did not report the running profile.',
      },
    )

    await $('button=Pause all').click()
    await browser.waitUntil(
      async () => /No profiles watching folders/.test(await statusBar.getText()),
      {
        timeout: 15000,
        interval: 250,
        timeoutMsg: 'The global status bar did not return to idle after pausing.',
      },
    )

    const overviewWindowSize = await readViewport(browser)
    await $('button[aria-label="Overview"]').click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Overview')
    async function verifyFullPathPopover(width, height, screenshotName) {
      if (!(await resizeViewport(width, height, 'Overview full-path popover'))) return false
      // History fixtures can finish in any order. Keep the same row for every check.
      await browser.waitUntil(async () => (await $$('.recent-activity-path-toggle')).length > 0)
      const [pathToggle] = await $$('.recent-activity-path-toggle')
      await pathToggle.waitForDisplayed()
      async function readPathTrigger(reveal = false) {
        return browser.execute(
          (trigger, shouldReveal) => {
            const scroller = trigger?.closest('.page-content')
            const frame = scroller?.closest('.app-frame')
            if (!(trigger instanceof HTMLElement) || !trigger.isConnected || !scroller || !frame) {
              return null
            }

            const viewportTop = window.visualViewport?.offsetTop ?? 0
            const viewportBottom =
              viewportTop + (window.visualViewport?.height ?? window.innerHeight)
            const scrollBounds = scroller.getBoundingClientRect()
            const statusBarTop =
              document.querySelector('.app-status-bar')?.getBoundingClientRect().top ??
              viewportBottom
            const safeTop = Math.max(viewportTop, scrollBounds.top) + 8
            const safeBottom = Math.min(viewportBottom, scrollBounds.bottom, statusBarTop) - 8
            if (shouldReveal) {
              const targetBottom = Math.max(safeTop, Math.min(viewportBottom - 56, safeBottom))
              const delta = trigger.getBoundingClientRect().bottom - targetBottom
              scroller.scrollTop = Math.max(
                0,
                Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + delta),
              )
            }
            const rect = trigger.getBoundingClientRect()
            const hit = document.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            )
            return {
              fileName:
                trigger.closest('li')?.querySelector('.recent-activity-file-name')?.textContent ??
                '',
              rowHeight: trigger.closest('li')?.getBoundingClientRect().height ?? 0,
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              viewportWidth: window.innerWidth,
              viewportHeight: window.innerHeight,
              safeTop,
              safeBottom,
              scrollTop: scroller.scrollTop,
              chromeHidden: frame.getAttribute('data-scroll-hidden'),
              chromeIsMoving: [
                frame,
                frame.querySelector('.topbar'),
                frame.querySelector('.app-sidebar'),
              ].some((element) =>
                element
                  ?.getAnimations()
                  .some((animation) => animation.pending || animation.playState === 'running'),
              ),
              centerHitsTrigger: hit === trigger || trigger.contains(hit),
              expanded: trigger.getAttribute('aria-expanded'),
              controls: trigger.getAttribute('aria-controls'),
              surfaceCount: document.querySelectorAll('.recent-activity-full-path-popover').length,
            }
          },
          pathToggle,
          reveal,
        )
      }

      // Scrolling at compact widths collapses or reveals the chrome and can move the
      // button after a successful hit test. Wait for a stable hit target before one real click.
      await readPathTrigger(true)
      let triggerBeforeClick
      let stableSince
      let lastRevealAt = performance.now()
      await browser
        .waitUntil(
          async () => {
            const sample = await readPathTrigger()
            const now = performance.now()
            if (overviewTriggerIsStable(triggerBeforeClick, sample)) {
              stableSince ??= now
            } else {
              stableSince = undefined
            }
            triggerBeforeClick = sample
            if (
              sample &&
              !sample.chromeIsMoving &&
              (sample.top < sample.safeTop || sample.bottom > sample.safeBottom) &&
              now - lastRevealAt >= 200
            ) {
              await readPathTrigger(true)
              triggerBeforeClick = null
              lastRevealAt = now
            }
            return stableSince !== undefined && now - stableSince >= 90
          },
          { timeout: 3500, interval: 35 },
        )
        .catch((error) => {
          throw new Error(
            'Full-path trigger did not settle at ' +
              width +
              'px: ' +
              JSON.stringify(triggerBeforeClick),
            { cause: error },
          )
        })
      const expectedPath = expectedFiles.find(
        (file) => path.basename(file) === triggerBeforeClick.fileName,
      )
      assert.ok(expectedPath, 'Unexpected copy in Overview: ' + triggerBeforeClick.fileName)
      await pathToggle.click()
      let triggerAfterClick
      await browser
        .waitUntil(
          async () => {
            triggerAfterClick = await readPathTrigger()
            return triggerAfterClick?.expanded === 'true' && Boolean(triggerAfterClick.controls)
          },
          { timeout: 3000, interval: 50 },
        )
        .catch((error) => {
          throw new Error(
            'Full-path trigger did not open at ' +
              width +
              'px: ' +
              JSON.stringify({ before: triggerBeforeClick, after: triggerAfterClick }),
            { cause: error },
          )
        })
      const popoverId = triggerAfterClick.controls
      const popover = await $('[id="' + popoverId + '"].recent-activity-full-path-popover')
      try {
        await popover.waitForDisplayed({ timeout: 3000, interval: 50 })
      } catch (error) {
        const diagnostics = await browser.execute((trigger) => {
          const triggerBounds = trigger?.getBoundingClientRect()
          const statusBar = document.querySelector('.app-status-bar')?.getBoundingClientRect()
          return {
            expanded: trigger?.getAttribute('aria-expanded') ?? 'missing',
            placement: trigger?.getAttribute('data-path-placement') ?? 'missing',
            viewport: { width: innerWidth, height: innerHeight },
            trigger: triggerBounds
              ? { top: triggerBounds.top, bottom: triggerBounds.bottom }
              : null,
            statusBarTop: statusBar?.top ?? null,
            surfaceCount: document.querySelectorAll('.recent-activity-full-path-popover').length,
          }
        }, pathToggle)
        throw new Error(
          `Full-path Popover did not render at ${width}px: ${JSON.stringify(diagnostics)}; ${error.message}`,
          { cause: error },
        )
      }
      let popoverLayout
      await browser
        .waitUntil(
          async () => {
            popoverLayout = await browser.execute(
              (trigger, id) => {
                const popover = document.getElementById(id)
                if (
                  !popover ||
                  !trigger ||
                  popover.getAnimations().some((a) => a.playState === 'running')
                ) {
                  return null
                }
                const rect = popover.getBoundingClientRect()
                const triggerRect = trigger.getBoundingClientRect()
                const path = popover.querySelector('.recent-activity-full-path')
                const arrow = popover.querySelector('[data-onesync-arrow]')
                const visualTop = window.visualViewport?.offsetTop ?? 0
                return {
                  left: rect.left,
                  right: rect.right,
                  width: rect.width,
                  height: rect.height,
                  top: rect.top,
                  bottom: rect.bottom,
                  side: popover.getAttribute('data-side'),
                  viewportWidth: window.innerWidth,
                  visualTop,
                  visualBottom: visualTop + (window.visualViewport?.height ?? window.innerHeight),
                  triggerTop: triggerRect.top,
                  triggerBottom: triggerRect.bottom,
                  requiredHeight:
                    rect.height +
                    Math.max(
                      0,
                      popover.scrollHeight - popover.clientHeight,
                      (path?.scrollHeight ?? 0) - (path?.clientHeight ?? 0),
                    ),
                  arrowHeight: Number(arrow?.getAttribute('height') ?? 0),
                  rowHeight: trigger.closest('li')?.getBoundingClientRect().height ?? 0,
                  path: path?.textContent ?? '',
                  expanded: trigger.getAttribute('aria-expanded'),
                  hasArrow: Boolean(arrow),
                }
              },
              pathToggle,
              popoverId,
            )
            return Boolean(popoverLayout && !overviewPopoverPlacementError(popoverLayout))
          },
          { timeout: 1500, interval: 25 },
        )
        .catch((error) => {
          const reason = popoverLayout
            ? overviewPopoverPlacementError(popoverLayout)
            : error.message
          throw new Error(
            `Full-path Popover did not settle at ${width}px: ${reason}; ${JSON.stringify(popoverLayout)}`,
            { cause: error },
          )
        })
      assert.ok(
        popoverLayout.left >= -1 && popoverLayout.right <= popoverLayout.viewportWidth + 1,
        'Full-path Popover is clipped horizontally at ' +
          width +
          'px: ' +
          JSON.stringify(popoverLayout),
      )
      assert.ok(
        popoverLayout.width <= Math.min(520, popoverLayout.viewportWidth - 32) + 2,
        'Full-path Popover is too wide at ' + width + 'px: ' + JSON.stringify(popoverLayout),
      )
      assert.equal(
        popoverLayout.path,
        expectedPath,
        'Full-path Popover must display the destination of the clicked row at ' + width + 'px.',
      )
      assert.equal(popoverLayout.expanded, 'true')
      assert.equal(popoverLayout.hasArrow, true, 'Full-path Popover should render its arrow.')
      assert.ok(
        Math.abs(popoverLayout.rowHeight - triggerBeforeClick.rowHeight) <= 1,
        'Opening the full path should not add height to the activity row at ' + width + 'px.',
      )
      if (process.env.ONESYNC_CAPTURE_FULL_PATH_POPOVER === '1' && screenshotName) {
        await browser.pause(250)
        const screenshotPath = path.resolve(
          __dirname,
          '../../../dist/test-results/tauri-wdio/' + screenshotName,
        )
        fs.mkdirSync(path.dirname(screenshotPath), { recursive: true })
        await browser.saveScreenshot(screenshotPath)
      }
      await pathToggle.click()
      await popover.waitForDisplayed({ reverse: true })
      assert.equal(await pathToggle.getAttribute('aria-expanded'), 'false')
      return true
    }

    async function verifyPopoverMatrix(suffix) {
      const tall = await verifyFullPathPopover(1440, 1200, 'overview-full-path-1440' + suffix)
      if (!tall) {
        // This is an independent exact-height case, not a substituted tall assertion.
        await verifyFullPathPopover(1440, 780, 'overview-full-path-1440x780' + suffix)
      }
      for (const width of [1024, 320]) {
        await verifyFullPathPopover(width, 780, 'overview-full-path-' + width + suffix)
      }
    }

    await verifyPopoverMatrix('.png')
    await selectThemeInSettings('Light', 'Overview')
    await verifyPopoverMatrix('-light.png')
    await selectThemeInSettings('Dark', 'Overview')
    await resizeViewport(overviewWindowSize.width, overviewWindowSize.height)

    await $('button[aria-label="History"]').click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'History')
    const historySearch = $('input[aria-label="Search history"]')
    await historySearch.waitForDisplayed()
    const copiedName = path.basename(expectedFile)
    await historySearch.setValue('no-such-wdio-history-fixture.txt')
    await browser.waitUntil(
      async () => {
        const empty = $('.history-message')
        return (
          (await empty.isDisplayed()) &&
          (await empty.getText()) === 'No history events match these filters.'
        )
      },
      { timeoutMsg: 'The non-matching filename should leave History empty.' },
    )
    await historySearch.setValue(copiedName)
    let compactFilePath
    await browser.waitUntil(
      async () => {
        for (const button of await $$('.history-file-open')) {
          if ((await button.getAttribute('aria-label'))?.endsWith(copiedName)) {
            compactFilePath = button
            return true
          }
        }
        return false
      },
      { timeoutMsg: 'The expected copied fixture should appear in the filtered History.' },
    )
    await compactFilePath.waitForDisplayed()
    await compactFilePath.moveTo()
    const revealedFilePath = await visibleTooltipContaining(path.basename(expectedFile))
    const revealedFilePathText = await revealedFilePath.getText()
    assert.ok(revealedFilePathText.endsWith(path.basename(expectedFile)))
    assert.equal(await statusBar.isDisplayed(), true)

    if (captureHistoryScreenshots) {
      // Exercise real pagination after removing the filename filter.
      await $('button[aria-label="Clear search"]').click()
      const historyItemRange = await $('.history-item-range__full')
      await browser.waitUntil(
        async () => {
          const total = Number(
            (await historyItemRange.getText()).match(/of\s+([\d,]+)/)?.[1]?.replaceAll(',', ''),
          )
          return total > 50
        },
        {
          timeout: 15000,
          interval: 250,
          timeoutMsg: 'The History fixture did not create enough rows to show page navigation.',
        },
      )
      const historyPageNumber = await $('input[aria-label="Page number"]')
      await historyPageNumber.setValue('2')
      await $('button[aria-label="Go to page"]').click()
      await browser.waitUntil(async () =>
        (await historyItemRange.getText()).startsWith('Showing 51'),
      )
      assert.equal(await historyPageNumber.getValue(), '2')

      for (let width of [1920, 1440, 1200, 1024, 900, 800, 761, 760, 390, 320]) {
        if (!(await resizeViewport(width, 780, 'History pagination'))) {
          if (width !== 1920) continue
          // A separate near-full case when even the visible outer frame cannot fit.
          if (!(await resizeViewport(1880, 780, 'History pagination (near full)'))) continue
          width = 1880
        }
        const layout = await browser.execute(() => {
          const navigation = document.querySelector('.history-pagination .page-navigation')
          const navigationRect = navigation?.getBoundingClientRect()
          const historyPagination = document.querySelector('.history-pagination')
          const historyPaginationRect = historyPagination?.getBoundingClientRect()
          const paginationContainer = navigation?.closest('.history-pagination')
          const pageSizeButton = document.querySelector(
            '.history-pagination__page-size[data-slot=select-trigger]',
          )
          const pageSizeRect = pageSizeButton?.getBoundingClientRect()
          const rectFor = (selector) => {
            const element = navigation?.querySelector(selector)
            if (!element) return null
            const rect = element.getBoundingClientRect()
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            }
          }
          const first = rectFor('.page-navigation__first')
          const last = rectFor('.page-navigation__last')
          const previous = rectFor('.page-navigation__previous')
          const next = rectFor('.page-navigation__next')
          const startGroup = rectFor('.page-navigation__edge-group--start')
          const endGroup = rectFor('.page-navigation__edge-group--end')
          const pageInput = navigation?.querySelector('.page-navigation__input')
          const pageInputRect = pageInput?.getBoundingClientRect()
          const firstLabel = navigation?.querySelector('.page-navigation__extreme-label')
          const firstIcon = navigation?.querySelector(
            '.page-navigation__extreme-button [data-icon]',
          )
          const previousIcon = navigation?.querySelector('.page-navigation__previous [data-icon]')
          const nextIcon = navigation?.querySelector('.page-navigation__next [data-icon]')
          const iconCenterError = (selector) => {
            const button = navigation?.querySelector(selector)
            const icon = button?.querySelector('[data-icon]')
            if (!button || !icon) return Infinity
            const iconRect = icon.getBoundingClientRect()
            const buttonRect = button.getBoundingClientRect()
            return Math.abs(
              (iconRect.left + iconRect.right) / 2 - (buttonRect.left + buttonRect.right) / 2,
            )
          }
          return {
            documentWidth: document.documentElement.scrollWidth,
            viewportWidth: window.innerWidth,
            navigationRight: navigationRect?.right ?? Infinity,
            navigationHeight: navigationRect?.height ?? Infinity,
            historyPaginationHeight: historyPaginationRect?.height ?? Infinity,
            paginationContainerWidth: paginationContainer?.getBoundingClientRect().width ?? 0,
            navigationWidth: navigationRect?.width ?? 0,
            startGroup,
            endGroup,
            pageInputWidth: pageInputRect?.width ?? 0,
            pageInputHeight: pageInputRect?.height ?? 0,
            pageSizeWidth: pageSizeRect?.width ?? 0,
            pageSizeHeight: pageSizeRect?.height ?? 0,
            startGroupWidth: startGroup?.width ?? 0,
            controlFontSize: previous
              ? getComputedStyle(navigation.querySelector('.page-navigation__previous')).fontSize
              : 'missing',
            firstLabelDisplay: firstLabel ? getComputedStyle(firstLabel).display : 'missing',
            firstIconDisplay: firstIcon ? getComputedStyle(firstIcon).display : 'missing',
            firstAriaLabel:
              navigation?.querySelector('.page-navigation__first')?.getAttribute('aria-label') ??
              'missing',
            lastAriaLabel:
              navigation?.querySelector('.page-navigation__last')?.getAttribute('aria-label') ??
              'missing',
            previousAriaLabel: previous
              ? navigation.querySelector('.page-navigation__previous').getAttribute('aria-label')
              : 'missing',
            nextAriaLabel: next
              ? navigation.querySelector('.page-navigation__next').getAttribute('aria-label')
              : 'missing',
            firstWidth: first?.width ?? 0,
            lastWidth: last?.width ?? 0,
            previousWidth: previous?.width ?? 0,
            nextWidth: next?.width ?? 0,
            firstHeight: first?.height ?? 0,
            lastHeight: last?.height ?? 0,
            previousHeight: previous?.height ?? 0,
            nextHeight: next?.height ?? 0,
            edgeCenterError:
              startGroup && endGroup && navigationRect
                ? Math.abs(
                    (startGroup.left + startGroup.right + endGroup.left + endGroup.right) / 2 -
                      navigationRect.left -
                      navigationRect.right,
                  )
                : Infinity,
            previousIconLeading:
              previous && previousIcon
                ? previousIcon.getBoundingClientRect().left - previous.left
                : null,
            nextIconTrailing:
              next && nextIcon ? next.right - nextIcon.getBoundingClientRect().right : null,
            previousIconDisplay: previousIcon ? getComputedStyle(previousIcon).display : 'missing',
            nextIconDisplay: nextIcon ? getComputedStyle(nextIcon).display : 'missing',
            previousIconCenterError: iconCenterError('.page-navigation__previous'),
            nextIconCenterError: iconCenterError('.page-navigation__next'),
            previousIconEndMargin: previousIcon
              ? getComputedStyle(previousIcon).marginInlineEnd
              : null,
            nextIconStartMargin: nextIcon ? getComputedStyle(nextIcon).marginInlineStart : null,
            nextIconEndMargin: nextIcon ? getComputedStyle(nextIcon).marginInlineEnd : null,
          }
        })
        assert.ok(
          layout.documentWidth <= layout.viewportWidth,
          'History pagination overflows at ' + width + 'px: ' + JSON.stringify(layout),
        )
        assert.ok(
          layout.navigationRight <= layout.viewportWidth + 1,
          'History pagination is clipped at ' + width + 'px: ' + JSON.stringify(layout),
        )
        assert.ok(
          layout.pageInputWidth > 0,
          'Page entry is not visible at ' + width + 'px: ' + JSON.stringify(layout),
        )
        assert.ok(
          layout.pageSizeWidth >= 80 && layout.pageSizeWidth <= 88,
          'History page-size dropdown is not compact at ' + width + 'px: ' + JSON.stringify(layout),
        )
        assert.ok(
          Math.abs(layout.pageInputHeight - layout.previousHeight) <= 0.5,
          'History page entry height differs from the navigation buttons at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        assert.ok(
          Math.abs(layout.pageSizeHeight - layout.previousHeight) <= 0.5,
          'History page-size dropdown height differs from the navigation buttons at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        const expectedControlHeight = width <= 760 ? 40 : 32
        const expectedFontSize = width <= 760 || layout.paginationContainerWidth <= 568 ? 12 : 14
        assert.ok(
          Math.abs(layout.previousHeight - expectedControlHeight) <= 0.5,
          'History control sizing is not responsive at ' + width + 'px: ' + JSON.stringify(layout),
        )
        assert.equal(
          Number.parseFloat(layout.controlFontSize),
          expectedFontSize,
          'History control typography is not responsive at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        assert.ok(
          layout.previousIconCenterError <= 1,
          'History previous icon is not centered in its button at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        assert.ok(
          layout.nextIconCenterError <= 1,
          'History next icon is not centered in its button at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        assert.equal(layout.previousAriaLabel, 'Previous')
        assert.equal(layout.nextAriaLabel, 'Next')
        assert.equal(layout.firstAriaLabel, 'First page')
        assert.equal(layout.lastAriaLabel, 'Last page')
        if (layout.paginationContainerWidth >= 424) {
          assert.ok(
            layout.navigationHeight <= expectedControlHeight + 1,
            'History navigation wraps despite having enough container width at ' +
              width +
              'px: ' +
              JSON.stringify(layout),
          )
        } else {
          assert.ok(
            layout.navigationHeight <= 100,
            'History navigation should fit in two rows at ' +
              width +
              'px: ' +
              JSON.stringify(layout),
          )
        }
        if (width <= 420) {
          assert.ok(
            layout.navigationHeight <= 100,
            'History navigation should fit in two rows at ' +
              width +
              'px: ' +
              JSON.stringify(layout),
          )
          assert.ok(
            layout.historyPaginationHeight <= 150,
            'History pagination should preserve record space at ' +
              width +
              'px: ' +
              JSON.stringify(layout),
          )
        }
        assert.ok(
          Math.abs(layout.firstWidth - layout.lastWidth) <= 0.5,
          'History first/last buttons differ in width at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        assert.ok(
          Math.abs(layout.previousWidth - layout.nextWidth) <= 0.5,
          'History previous/next buttons differ in width at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        assert.ok(
          Math.abs(layout.firstHeight - layout.lastHeight) <= 0.5,
          'History first/last buttons differ in height at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        assert.ok(
          Math.abs(layout.previousHeight - layout.nextHeight) <= 0.5,
          'History previous/next buttons differ in height at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        if (layout.navigationHeight <= expectedControlHeight + 1) {
          assert.ok(
            layout.edgeCenterError <= 1,
            'History start/end groups are not mirrored at ' +
              width +
              'px: ' +
              JSON.stringify(layout),
          )
        } else {
          const groupsSeparated =
            layout.startGroup &&
            layout.endGroup &&
            (layout.startGroup.bottom <= layout.endGroup.top ||
              layout.endGroup.bottom <= layout.startGroup.top ||
              layout.startGroup.right <= layout.endGroup.left ||
              layout.endGroup.right <= layout.startGroup.left)
          assert.equal(
            groupsSeparated,
            true,
            'Wrapped History navigation groups overlap at ' +
              width +
              'px: ' +
              JSON.stringify(layout),
          )
        }
        if (layout.previousIconDisplay !== 'none' && layout.nextIconDisplay !== 'none') {
          assert.ok(
            Math.abs(layout.previousIconLeading - layout.nextIconTrailing) <= 1,
            'History direction icons are not mirrored at ' +
              width +
              'px: ' +
              JSON.stringify(layout),
          )
        }
        assert.equal(
          layout.firstLabelDisplay,
          'missing',
          'History pagination should keep action labels visually hidden at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
        if (layout.paginationContainerWidth <= 420) {
          assert.equal(layout.firstWidth, 0, 'First page shortcut is hidden in compact History')
          assert.equal(layout.lastWidth, 0, 'Last page shortcut is hidden in compact History')
        } else {
          assert.ok(layout.firstWidth > 0 && layout.lastWidth > 0, 'Pagination shortcuts visible')
          assert.notEqual(layout.firstIconDisplay, 'none')
        }
        if (
          process.env.ONESYNC_CAPTURE_HISTORY_SCREENSHOTS === '1' &&
          [1920, 1440, 1024, 800, 760, 390, 320].includes(width)
        ) {
          await captureHistoryScreenshot('history-with-data-' + width + '.png')
        }
      }
      await resizeViewport(1180, 780)
    }
    await captureHistoryScreenshot('history-with-data.png')
  })

  it('filters History using persisted German dates and safely cancels deletion', async () => {
    const fixtureSource = process.env.ONESYNC_WDIO_SOURCE_DIRECTORY
    assert.ok(fixtureSource, 'This test requires the isolated WDIO fixture')
    const root = path.join(path.dirname(fixtureSource), 'localized-history')
    const source = path.join(root, 'source')
    const destination = path.join(root, 'destination')
    const fileName = 'wdio-localized-history.txt'
    const profileName = 'Localized History WDIO'
    fs.mkdirSync(source, { recursive: true })
    fs.mkdirSync(destination, { recursive: true })
    fs.writeFileSync(path.join(source, fileName), 'isolated localized History fixture')
    await resizeViewport(1180, 780)

    const profile = await browser.execute(
      (profile) => window.__TAURI_INTERNALS__.invoke('create_profile', { profile }),
      {
        name: profileName,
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
    )
    await browser.execute((profileId) => {
      void window.__TAURI_INTERNALS__.invoke('run_sync_profile', { profileId })
    }, profile.id)

    await $('button[aria-label="Settings"]').click()
    const locale = await $('[role="combobox"][aria-label="Date and number format"]')
    await locale.waitForEnabled()
    const previousLocale = await locale.getText()
    await locale.click()
    await $('[role="option"]=Deutsch (Deutschland)').click()
    await browser.waitUntil(async () => (await locale.getText()) === 'Deutsch (Deutschland)')
    await browser.refresh()
    await $('button[aria-label="Settings"]').click()
    await browser.waitUntil(async () => (await locale.getText()) === 'Deutsch (Deutschland)')

    try {
      await $('button[aria-label="History"]').click()
      const copiedFile = await $('td=' + fileName)
      await copiedFile.waitForDisplayed()
      assert.equal(
        fs.readFileSync(path.join(destination, fileName), 'utf8'),
        'isolated localized History fixture',
      )
      const rowTime = await browser.execute((fileName) => {
        const row = [...document.querySelectorAll('.history-table-scroll tbody tr')].find((row) =>
          row.textContent.includes(fileName),
        )
        const time = row?.querySelector('time')
        if (!time) return null
        const date = new Date(time.dateTime)
        const formatLocalDate = (value) =>
          [value.getDate(), value.getMonth() + 1, value.getFullYear()]
            .map((part) => String(part).padStart(2, '0'))
            .join('.')
        const tomorrow = new Date(date)
        tomorrow.setDate(date.getDate() + 1)
        return {
          text: time.textContent.trim(),
          expected: date.toLocaleString('de-DE'),
          date: formatLocalDate(date),
          tomorrow: formatLocalDate(tomorrow),
        }
      }, fileName)
      assert.ok(rowTime, 'The copied fixture must have a semantic History timestamp')
      assert.equal(rowTime.text, rowTime.expected)
      const filterTrigger = await $('button=Filter')
      await filterTrigger.click()
      const dateInputs = await $$(
        '.history-filter-fields input[inputmode="numeric"]:not([type="date"])',
      )
      assert.equal(dateInputs.length, 2, 'The History filter should expose two masked date fields')
      const setDate = async (input, date) => {
        await input.click()
        await browser.keys(['Control', 'a'])
        await browser.keys(date.replaceAll('.', '').split(''))
        assert.equal(await input.getValue(), date)
      }
      await setDate(dateInputs[0], rowTime.tomorrow)
      await $('button=Apply filters').click()
      await browser.waitUntil(
        async () => (await filterTrigger.getAttribute('aria-pressed')) === 'true',
      )
      await copiedFile.waitForDisplayed({ reverse: true })

      await filterTrigger.click()
      const [from, to] = await $$(
        '.history-filter-fields input[inputmode="numeric"]:not([type="date"])',
      )
      await setDate(from, rowTime.date)
      await setDate(to, rowTime.date)
      await $('button=Apply filters').click()
      await copiedFile.waitForDisplayed()

      await filterTrigger.click()
      await $('button=Clear filters').click()
      await $('button[aria-label="History actions"]').click()
      await $('[role="menuitem"]=Clear history').click()
      const deleteScope = await $('[role="dialog"].history-delete-surface')
      await deleteScope.waitForDisplayed()
      await deleteScope.$('[role="combobox"][aria-label="History deletion period"]').click()
      await $('[role="option"]=Any date').click()
      const preview = await deleteScope.$('button=Review deletion')
      await preview.waitForEnabled()
      await preview.click()
      const confirmation = await $('[role="alertdialog"].history-delete-surface')
      await confirmation.waitForDisplayed()
      assert.match(
        await confirmation.$('[data-slot="alert-dialog-description"]').getText(),
        /cannot be undone/i,
      )
      assert.equal(
        await confirmation.$('[data-slot="alert-dialog-action"]').getAttribute('data-variant'),
        'destructive',
      )
      await confirmation.$('button=Cancel').click()
      await confirmation.waitForDisplayed({ reverse: true })
      await deleteScope.waitForDisplayed()
      await deleteScope.$('button=Cancel').click()
      await deleteScope.waitForDisplayed({ reverse: true })
      await copiedFile.waitForDisplayed()
      assert.equal(
        fs.readFileSync(path.join(destination, fileName), 'utf8'),
        'isolated localized History fixture',
      )
    } finally {
      await browser.execute(
        (profileId) =>
          window.__TAURI_INTERNALS__.invoke('stop_sync_profile', { profileId }).catch(() => {}),
        profile.id,
      )
      // Reload to dismiss any open scope/filter before restoring the isolated preference.
      await browser.refresh()
      await $('button[aria-label="Settings"]').click()
      const restoreLocale = await $('[role="combobox"][aria-label="Date and number format"]')
      await restoreLocale.waitForEnabled()
      await restoreLocale.click()
      await $('[role="option"]=' + previousLocale).click()
      await browser.waitUntil(async () => (await restoreLocale.getText()) === previousLocale)
    }
  })

  it('checks the Desktop settings surface with axe when explicitly enabled', async function () {
    if (process.env.ONESYNC_WDIO_AXE !== '1') this.skip()
    await resizeViewport(1180, 780)
    await $('button[aria-label="Settings"]').click()
    await $('[role="combobox"][aria-label="Theme"]').waitForDisplayed()
    const axe = require('axe-core')
    await browser.execute(axe.source)
    await browser.execute(() => {
      if (!window.axe) {
        window.__ONE_SYNC_TEST_AXE__ = { error: 'axe-core did not load in the Desktop webview' }
        return
      }
      window.__ONE_SYNC_TEST_AXE__ = null
      void window.axe
        .run('.settings-page', {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
        })
        .then(
          ({ violations }) => {
            window.__ONE_SYNC_TEST_AXE__ = {
              violations: violations.map(({ id, impact, nodes }) => ({
                id,
                impact,
                targets: nodes.map(({ target }) => target),
              })),
            }
          },
          (error) => {
            window.__ONE_SYNC_TEST_AXE__ = { error: String(error) }
          },
        )
    })
    await browser.waitUntil(() => browser.execute(() => window.__ONE_SYNC_TEST_AXE__ !== null))
    const result = await browser.execute(() => window.__ONE_SYNC_TEST_AXE__)
    assert.equal(result.error, undefined)
    assert.deepEqual(result.violations, [], JSON.stringify(result.violations))
  })

  it('jumps through a large Profiles list with direct page navigation', async () => {
    const sourceDirectory = process.env.ONESYNC_WDIO_SOURCE_DIRECTORY
    assert.ok(sourceDirectory)
    const fixtureRoot = path.dirname(sourceDirectory)
    const pageProfiles = Array.from({ length: 101 }, (_, index) => {
      const suffix = String(index + 1).padStart(3, '0')
      const source = path.join(fixtureRoot, `pagination-source-${suffix}`)
      const destination = path.join(fixtureRoot, `pagination-destination-${suffix}`)
      fs.mkdirSync(source, { recursive: true })
      fs.mkdirSync(destination, { recursive: true })
      return {
        name: `Pagination fixture ${suffix}`,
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

    const seedStarted = await browser.execute((profiles) => {
      const invoke =
        window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core) ??
        window.__TAURI_INTERNALS__?.invoke
      if (typeof invoke !== 'function') {
        return false
      }

      const state = { done: false, error: null, created: 0 }
      window.__ONESYNC_PAGINATION_SEED__ = state
      void (async () => {
        for (const profile of profiles) {
          await invoke('create_profile', { profile })
          state.created += 1
        }
        state.done = true
      })().catch((error) => {
        state.error = String(error)
        state.done = true
      })
      return true
    }, pageProfiles)
    assert.equal(seedStarted, true)
    await browser.waitUntil(
      async () => await browser.execute(() => window.__ONESYNC_PAGINATION_SEED__?.done ?? false),
      {
        timeout: 120000,
        interval: 250,
        timeoutMsg: 'Timed out while seeding profiles for the pagination screenshot.',
      },
    )
    const seedResult = await browser.execute(() => window.__ONESYNC_PAGINATION_SEED__)
    assert.deepEqual(seedResult, { done: true, error: null, created: pageProfiles.length })

    await browser.refresh()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Overview', {
      timeout: 15000,
      timeoutMsg: 'The app did not return to Overview after reloading the fixture profiles.',
    })
    await $('button[aria-label="Profiles"]').click()
    await browser.waitUntil(async () => (await $('h1').getText()) === 'Profiles')

    const summary = await $('.profiles-pagination__summary')
    await browser.waitUntil(
      async () => {
        const text = await summary.getText()
        const total = Number((text.match(/of\s+([\d,]+)\s+profiles/) ?? [])[1]?.replaceAll(',', ''))
        return total >= pageProfiles.length
      },
      {
        timeout: 15000,
        timeoutMsg: 'The Profiles list did not load the seeded pages.',
      },
    )

    const pageNumber = await $('input[aria-label="Page number"]')
    await pageNumber.setValue('2')
    await $('button[aria-label="Go to page"]').click()
    await browser.waitUntil(async () => (await summary.getText()).startsWith('Showing 51–100 of'))
    assert.equal(await pageNumber.getValue(), '2')

    await browser.execute(() => {
      const content = document.querySelector('.page-content')
      if (content) content.scrollTop = 0
    })
    await browser.pause(250)
    if (process.env.ONESYNC_CAPTURE_PAGINATION_SCREENSHOT === '1') {
      const screenshotPath = path.resolve(
        __dirname,
        '../../../dist/test-results/tauri-wdio/profile-pagination-jump.png',
      )
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true })
      await browser.saveScreenshot(screenshotPath)
    }

    for (let width of [1920, 1440, 1200, 1024, 900, 800, 761, 760, 390, 320]) {
      if (!(await resizeViewport(width, 780, 'Profiles pagination'))) {
        if (width !== 1920) continue
        // A separate near-full case when even the visible outer frame cannot fit.
        if (!(await resizeViewport(1880, 780, 'Profiles pagination (near full)'))) continue
        width = 1880
      }
      const layout = await browser.execute(() => {
        const navigation = document.querySelector('.profiles-pagination__controls')
        const navigationRect = navigation?.getBoundingClientRect()
        const paginationContainer = navigation?.closest('.profiles-page')
        const rectFor = (selector) => {
          const element = navigation?.querySelector(selector)
          if (!element) return null
          const rect = element.getBoundingClientRect()
          return {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          }
        }
        const first = rectFor('.page-navigation__first')
        const last = rectFor('.page-navigation__last')
        const previous = rectFor('.page-navigation__previous')
        const next = rectFor('.page-navigation__next')
        const startGroup = rectFor('.page-navigation__edge-group--start')
        const endGroup = rectFor('.page-navigation__edge-group--end')
        const pageInput = navigation?.querySelector('.page-navigation__input')
        const pageInputRect = pageInput?.getBoundingClientRect()
        const firstLabel = navigation?.querySelector('.page-navigation__extreme-label')
        const firstIcon = navigation?.querySelector('.page-navigation__extreme-button [data-icon]')
        const previousIcon = navigation?.querySelector('.page-navigation__previous [data-icon]')
        const nextIcon = navigation?.querySelector('.page-navigation__next [data-icon]')
        const iconCenterError = (selector) => {
          const button = navigation?.querySelector(selector)
          const icon = button?.querySelector('[data-icon]')
          if (!button || !icon) return Infinity
          const iconRect = icon.getBoundingClientRect()
          const buttonRect = button.getBoundingClientRect()
          return Math.abs(
            (iconRect.left + iconRect.right) / 2 - (buttonRect.left + buttonRect.right) / 2,
          )
        }
        return {
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth,
          navigationRight: navigationRect?.right ?? Infinity,
          navigationHeight: navigationRect?.height ?? Infinity,
          navigationWidth: navigationRect?.width ?? 0,
          paginationContainerWidth: paginationContainer?.getBoundingClientRect().width ?? 0,
          startGroup,
          endGroup,
          pageInputWidth: pageInputRect?.width ?? 0,
          pageInputHeight: pageInputRect?.height ?? 0,
          controlFontSize: previous
            ? getComputedStyle(navigation.querySelector('.page-navigation__previous')).fontSize
            : 'missing',
          firstLabelDisplay: firstLabel ? getComputedStyle(firstLabel).display : 'missing',
          firstIconDisplay: firstIcon ? getComputedStyle(firstIcon).display : 'missing',
          firstAriaLabel:
            navigation?.querySelector('.page-navigation__first')?.getAttribute('aria-label') ??
            'missing',
          lastAriaLabel:
            navigation?.querySelector('.page-navigation__last')?.getAttribute('aria-label') ??
            'missing',
          previousAriaLabel: previous
            ? navigation.querySelector('.page-navigation__previous').getAttribute('aria-label')
            : 'missing',
          nextAriaLabel: next
            ? navigation.querySelector('.page-navigation__next').getAttribute('aria-label')
            : 'missing',
          firstWidth: first?.width ?? 0,
          lastWidth: last?.width ?? 0,
          previousWidth: previous?.width ?? 0,
          nextWidth: next?.width ?? 0,
          firstHeight: first?.height ?? 0,
          lastHeight: last?.height ?? 0,
          previousHeight: previous?.height ?? 0,
          nextHeight: next?.height ?? 0,
          edgeCenterError:
            startGroup && endGroup && navigationRect
              ? Math.abs(
                  (startGroup.left + startGroup.right + endGroup.left + endGroup.right) / 2 -
                    navigationRect.left -
                    navigationRect.right,
                )
              : Infinity,
          previousIconLeading:
            previous && previousIcon
              ? previousIcon.getBoundingClientRect().left - previous.left
              : null,
          nextIconTrailing:
            next && nextIcon ? next.right - nextIcon.getBoundingClientRect().right : null,
          previousIconDisplay: previousIcon ? getComputedStyle(previousIcon).display : 'missing',
          nextIconDisplay: nextIcon ? getComputedStyle(nextIcon).display : 'missing',
          previousIconCenterError: iconCenterError('.page-navigation__previous'),
          nextIconCenterError: iconCenterError('.page-navigation__next'),
          previousIconEndMargin: previousIcon
            ? getComputedStyle(previousIcon).marginInlineEnd
            : null,
          nextIconStartMargin: nextIcon ? getComputedStyle(nextIcon).marginInlineStart : null,
          nextIconEndMargin: nextIcon ? getComputedStyle(nextIcon).marginInlineEnd : null,
        }
      })
      assert.ok(
        layout.documentWidth <= layout.viewportWidth,
        'Profiles pagination overflows at ' + width + 'px: ' + JSON.stringify(layout),
      )
      assert.ok(
        layout.navigationRight <= layout.viewportWidth + 1,
        'Profiles pagination is clipped at ' + width + 'px: ' + JSON.stringify(layout),
      )
      assert.ok(
        layout.pageInputWidth > 0,
        'Page entry is not visible at ' + width + 'px: ' + JSON.stringify(layout),
      )
      const expectedControlHeight = width <= 760 ? 40 : 32
      const expectedFontSize = width <= 760 || layout.paginationContainerWidth <= 568 ? 12 : 14
      assert.ok(
        Math.abs(layout.previousHeight - expectedControlHeight) <= 0.5,
        'Profiles control sizing is not responsive at ' + width + 'px: ' + JSON.stringify(layout),
      )
      assert.ok(
        Math.abs(layout.pageInputHeight - layout.previousHeight) <= 0.5,
        'Profiles page entry height differs from the navigation buttons at ' +
          width +
          'px: ' +
          JSON.stringify(layout),
      )
      assert.ok(
        layout.previousIconCenterError <= 1,
        'Profiles previous icon is not centered in its button at ' +
          width +
          'px: ' +
          JSON.stringify(layout),
      )
      assert.ok(
        layout.nextIconCenterError <= 1,
        'Profiles next icon is not centered in its button at ' +
          width +
          'px: ' +
          JSON.stringify(layout),
      )
      assert.equal(layout.previousAriaLabel, 'Previous')
      assert.equal(layout.nextAriaLabel, 'Next')
      if (layout.paginationContainerWidth >= 424) {
        assert.ok(
          layout.navigationHeight <= expectedControlHeight + 1,
          'Profiles navigation wraps despite having enough container width at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
      } else {
        assert.ok(
          layout.navigationHeight <= 100,
          'Profiles navigation should fit in two rows at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
      }
      if (width <= 420) {
        assert.ok(
          layout.navigationHeight <= 100,
          'Profiles navigation should fit in two rows at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
      }
      assert.equal(
        Number.parseFloat(layout.controlFontSize),
        expectedFontSize,
        'Profiles control typography is not responsive at ' +
          width +
          'px: ' +
          JSON.stringify(layout),
      )
      assert.ok(
        Math.abs(layout.firstWidth - layout.lastWidth) <= 0.5,
        'Profiles first/last buttons differ in width at ' + width + 'px: ' + JSON.stringify(layout),
      )
      assert.ok(
        Math.abs(layout.previousWidth - layout.nextWidth) <= 0.5,
        'Profiles previous/next buttons differ in width at ' +
          width +
          'px: ' +
          JSON.stringify(layout),
      )
      assert.ok(
        Math.abs(layout.firstHeight - layout.lastHeight) <= 0.5,
        'Profiles first/last buttons differ in height at ' +
          width +
          'px: ' +
          JSON.stringify(layout),
      )
      assert.ok(
        Math.abs(layout.previousHeight - layout.nextHeight) <= 0.5,
        'Profiles previous/next buttons differ in height at ' +
          width +
          'px: ' +
          JSON.stringify(layout),
      )
      if (layout.navigationHeight <= expectedControlHeight + 1) {
        assert.ok(
          layout.edgeCenterError <= 1,
          'Profiles start/end groups are not mirrored at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
      } else {
        const groupsSeparated =
          layout.startGroup &&
          layout.endGroup &&
          (layout.startGroup.bottom <= layout.endGroup.top ||
            layout.endGroup.bottom <= layout.startGroup.top ||
            layout.startGroup.right <= layout.endGroup.left ||
            layout.endGroup.right <= layout.startGroup.left)
        assert.equal(
          groupsSeparated,
          true,
          'Wrapped Profiles navigation groups overlap at ' +
            width +
            'px: ' +
            JSON.stringify(layout),
        )
      }
      if (layout.previousIconDisplay !== 'none' && layout.nextIconDisplay !== 'none') {
        assert.ok(
          Math.abs(layout.previousIconLeading - layout.nextIconTrailing) <= 1,
          'Profiles direction icons are not mirrored at ' + width + 'px: ' + JSON.stringify(layout),
        )
      }
      assert.equal(
        layout.firstLabelDisplay,
        'missing',
        'Profiles pagination should keep action labels visually hidden at ' +
          width +
          'px: ' +
          JSON.stringify(layout),
      )
      assert.notEqual(layout.firstIconDisplay, 'none')
      assert.equal(layout.firstAriaLabel, 'First page')
      assert.equal(layout.lastAriaLabel, 'Last page')

      if (
        process.env.ONESYNC_CAPTURE_PAGINATION_SCREENSHOT === '1' &&
        [1920, 1440, 1024, 800, 760, 390, 320].includes(width)
      ) {
        const screenshotPath = path.resolve(
          __dirname,
          '../../../dist/test-results/tauri-wdio/profile-pagination-' + width + '.png',
        )
        fs.mkdirSync(path.dirname(screenshotPath), { recursive: true })
        await browser.saveScreenshot(screenshotPath)
      }
    }

    await resizeViewport(320, 780)
    await pageNumber.setValue('0')
    await browser.waitUntil(async () => await $('.page-navigation__error').isDisplayed())
    assert.equal(await pageNumber.getAttribute('aria-invalid'), 'true')
    const invalidPageLayout = await browser.execute(() => {
      const error = document.querySelector('.page-navigation__error')
      const errorRect = error?.getBoundingClientRect()
      return {
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        errorRight: errorRect?.right ?? Infinity,
      }
    })
    assert.ok(
      invalidPageLayout.documentWidth <= invalidPageLayout.viewportWidth,
      'Invalid page hint overflows at 320px: ' + JSON.stringify(invalidPageLayout),
    )
    assert.ok(
      invalidPageLayout.errorRight <= invalidPageLayout.viewportWidth + 1,
      'Invalid page hint is clipped at 320px: ' + JSON.stringify(invalidPageLayout),
    )
    if (process.env.ONESYNC_CAPTURE_PAGINATION_SCREENSHOT === '1') {
      const screenshotPath = path.resolve(
        __dirname,
        '../../../dist/test-results/tauri-wdio/profile-pagination-invalid-320.png',
      )
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true })
      await browser.saveScreenshot(screenshotPath)
    }
    await pageNumber.setValue('2')
    await browser.waitUntil(
      async () =>
        await browser.execute(() => document.querySelector('.page-navigation__error') === null),
    )
    await resizeViewport(1180, 780)

    await $('button[aria-label="First page"]').click()
    await browser.waitUntil(async () => (await summary.getText()).startsWith('Showing 1–50 of'))
    await $('button[aria-label="Last page"]').click()
    await browser.waitUntil(async () => (await summary.getText()).startsWith('Showing 101–'))

    await selectThemeInSettings('Light', 'Profiles')
    for (const width of [320, 800]) {
      if (!(await resizeViewport(width, 780, 'Profiles pagination (light)'))) continue
      const lightLayout = await browser.execute(() => {
        const navigation = document.querySelector('.profiles-pagination__controls')
        const container = navigation?.closest('.profiles-page')
        const rect = navigation?.getBoundingClientRect()
        return {
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth,
          containerWidth: container?.getBoundingClientRect().width ?? 0,
          navigationHeight: rect?.height ?? Infinity,
        }
      })
      assert.ok(
        lightLayout.documentWidth <= lightLayout.viewportWidth,
        'Light theme pagination overflows at ' + width + 'px: ' + JSON.stringify(lightLayout),
      )
      assert.ok(
        lightLayout.navigationHeight <= (lightLayout.containerWidth >= 424 ? 45 : 100),
        'Light theme pagination wraps unnecessarily at ' +
          width +
          'px: ' +
          JSON.stringify(lightLayout),
      )
      if (process.env.ONESYNC_CAPTURE_PAGINATION_SCREENSHOT === '1') {
        const screenshotPath = path.resolve(
          __dirname,
          '../../../dist/test-results/tauri-wdio/profile-pagination-' + width + '-light.png',
        )
        fs.mkdirSync(path.dirname(screenshotPath), { recursive: true })
        await browser.saveScreenshot(screenshotPath)
      }
    }
  })
  it('centers one-line and multiline Settings rows between their dividers', async () => {
    const initialViewport = await readViewport(browser)
    try {
      for (const width of [390, 1180]) {
        const resized = await resizeViewport(width, 720, 'Settings spacing')
        if (!resized) continue
        const nav = 'button[aria-label="Settings"]'
        await browser.execute((selector) => {
          document.querySelector(selector)?.scrollIntoView({ block: 'nearest', inline: 'center' })
        }, nav)
        await $(nav).click()
        await browser.waitUntil(async () => (await $('h1').getText()) === 'Settings')
        await $('.settings-row-hint').waitForDisplayed()
        await browser.execute(async () => {
          await document.fonts.ready
        })
        const geometry = await browser.execute(readSettingsGeometry)
        assertSettingsGeometry(assert, geometry)
      }
    } finally {
      await resizeViewport(initialViewport.width, initialViewport.height)
    }
  })
})
