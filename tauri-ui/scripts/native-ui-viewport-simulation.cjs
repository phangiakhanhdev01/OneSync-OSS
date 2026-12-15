const assert = require('node:assert/strict')

const viewportSessions = new WeakMap()

async function setSimulatedWebViewViewport(page, { width, height }) {
  // Playwright's Chromium page.setViewportSize can also send Browser.setWindowBounds.
  // Change renderer metrics alone, never the containing OneSync native window.
  let session = viewportSessions.get(page)
  if (!session) {
    session = page.context().newCDPSession(page)
    viewportSessions.set(page, session)
  }
  await (
    await session
  ).send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    screenWidth: width,
    screenHeight: height,
    deviceScaleFactor: 1,
    mobile: false,
    screenOrientation: { angle: 0, type: 'landscapePrimary' },
  })
}

async function readNativeWindowGeometry(page) {
  return page.evaluate(async () => {
    const invoke = (command) =>
      globalThis.__TAURI_INTERNALS__.invoke(`plugin:window|${command}`, { label: 'main' })
    const [position, size, monitor] = await Promise.all([
      invoke('outer_position'),
      invoke('outer_size'),
      globalThis.__TAURI_INTERNALS__.invoke('plugin:window|current_monitor'),
    ])
    return {
      native: { position, size, workArea: monitor?.workArea ?? null },
      viewport: { width: globalThis.innerWidth, height: globalThis.innerHeight },
    }
  })
}

function assertNativeWindowWithinWorkArea({ native: { position, size, workArea } }) {
  assert.ok(workArea, 'The native window must be on a detected monitor')
  const { position: origin, size: area } = workArea
  assert.ok(
    position.x >= origin.x &&
      position.y >= origin.y &&
      position.x + size.width <= origin.x + area.width &&
      position.y + size.height <= origin.y + area.height,
    'The native window must fit inside its monitor work area',
  )
}

function assertSimulatedViewportWithoutNativeResize(baseline, simulated, width, height) {
  assert.deepEqual(simulated.native, baseline.native, 'Viewport simulation moved the native window')
  assert.deepEqual(simulated.viewport, { width, height }, 'The renderer viewport was not simulated')
}

module.exports = {
  setSimulatedWebViewViewport,
  readNativeWindowGeometry,
  assertNativeWindowWithinWorkArea,
  assertSimulatedViewportWithoutNativeResize,
}
