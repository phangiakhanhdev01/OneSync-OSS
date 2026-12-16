/* global document, requestAnimationFrame */
const assert = require('node:assert/strict')

async function assertWheelRoundTrips(
  page,
  {
    scrollport,
    shell,
    cycles = 3,
    keepScrollportHeight = false,
    requireChrome = true,
    onBottom,
    onTop,
  },
) {
  const target = page.locator(scrollport)
  const frame = page.locator(shell)
  const measure = () =>
    target.evaluate((node) => ({
      x: node.getBoundingClientRect().x,
      y: node.getBoundingClientRect().y,
      height: node.clientHeight,
      top: node.scrollTop,
      max: node.scrollHeight - node.clientHeight,
    }))
  const first = await measure()
  assert.ok(first.max > 30, 'The wheel test requires naturally scrollable content')
  const box = await target.boundingBox()
  assert.ok(box)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.65)
  const waitAt = (bottom) =>
    page.waitForFunction(
      ({ scrollport, shell, bottom }) => {
        const node = document.querySelector(scrollport)
        const hidden = document.querySelector(shell)?.getAttribute('data-scroll-hidden')
        if (!node) return false
        return bottom
          ? node.scrollHeight - node.clientHeight - node.scrollTop <= 2 && hidden === 'true'
          : node.scrollTop <= 2 && hidden === 'false'
      },
      { scrollport, shell, bottom },
      { timeout: 5000 },
    )
  const driveWheelTo = async (bottom) => {
    const step = Math.max(28, Math.min(260, Math.ceil(first.max / 4)))
    let position = await measure()
    let gestures = 0
    const atBoundary = () => (bottom ? position.max - position.top <= 2 : position.top <= 2)
    while (!atBoundary() && gestures < 32) {
      gestures++
      await page.mouse.wheel(0, bottom ? step : -step)
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      position = await measure()
    }
    assert.ok(
      atBoundary(),
      'Wheel did not reach the expected boundary: ' + JSON.stringify(position),
    )
    try {
      if (requireChrome) await waitAt(bottom)
    } catch (error) {
      throw new Error(
        'Chrome did not update after wheel gestures: ' +
          JSON.stringify({
            bottom,
            gestures,
            position,
            hidden: await frame.getAttribute('data-scroll-hidden'),
          }),
        { cause: error },
      )
    }
    return position
  }
  await driveWheelTo(false)
  const results = []
  for (let round = 0; round < cycles; round++) {
    const bottom = await driveWheelTo(true)
    const chromeHiddenAtBottom = (await frame.getAttribute('data-scroll-hidden')) === 'true'
    assert.ok(bottom.top > 30)
    await onBottom?.(bottom)

    const top = await driveWheelTo(false)
    await onTop?.(top)
    if (keepScrollportHeight) {
      assert.ok(
        Math.abs(top.height - bottom.height) <= 1,
        'The overlay should not change the scrollport height',
      )
    }
    results.push({
      bottom: Math.round(bottom.top),
      top: Math.round(top.top),
      viewportDelta: Math.round(bottom.height - top.height),
      chromeHiddenAtBottom,
      chromeVisibleAtTop: (await frame.getAttribute('data-scroll-hidden')) === 'false',
    })
  }
  return results
}

async function reachWithTab(page, field, key = 'Tab', limit = 20) {
  for (let count = 0; count <= limit; count++) {
    if (await field.evaluate((node) => node === document.activeElement)) return count
    if (count < limit) await page.keyboard.press(key)
  }
  throw new Error(
    `${key} could not reach ${await field.getAttribute('id')} within ${limit} presses`,
  )
}

async function assertMaskedDateThroughKeys(page, { from, to, digits, printed }) {
  const toFrom = await reachWithTab(page, from)
  await page.keyboard.press('Control+a')
  await from.pressSequentially(digits)
  assert.equal(
    await from.inputValue(),
    printed,
    'Individual keystrokes must pass through the date mask',
  )
  await page.keyboard.press('Backspace')
  assert.notEqual(await from.inputValue(), printed, 'Backspace must edit the masked input')
  await from.pressSequentially(digits.at(-1))
  assert.equal(
    await from.inputValue(),
    printed,
    'The edited mask must return to the completed date',
  )
  const fromTo = await reachWithTab(page, to, 'Tab', 5)
  const backToFrom = await reachWithTab(page, from, 'Shift+Tab', 5)
  assert.ok(
    fromTo > 0 && backToFrom > 0,
    'Distinct date fields must be reachable in both directions',
  )
  return { toFrom, fromTo, backToFrom }
}

// Use a real browser clipboard only on a disposable GitHub-hosted runner.
// Do not read or replace a person's desktop clipboard when running locally.
async function verifyHostedPaste(page, field, iso, printed) {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
    return 'skipped: shared/local clipboard'
  }
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: new URL(page.url()).origin,
  })
  await page.bringToFront()
  await field.click()
  await page.evaluate((text) => navigator.clipboard.writeText(text), iso)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  assert.equal(await field.inputValue(), '')
  await page.keyboard.press('Control+v')
  await page.waitForFunction((expected) => document.activeElement?.value === expected, printed, {
    timeout: 4000,
  })
  return 'passed: Ctrl+V'
}

async function dragWithTouch(client, { x, y }, { dx, dy }) {
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  try {
    for (let step = 1; step <= 10; step++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: x + (dx * step) / 10, y: y + (dy * step) / 10 }],
      })
      // Tick across browser frames so Chromium can classify the actual gesture.
      await new Promise((resolve) => setTimeout(resolve, 16))
    }
  } finally {
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
}

module.exports = {
  assertWheelRoundTrips,
  assertMaskedDateThroughKeys,
  verifyHostedPaste,
  dragWithTouch,
}
