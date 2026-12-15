const { execFileSync } = require('node:child_process')
const path = require('node:path')

function runNative(operation, target) {
  if (process.platform !== 'win32')
    throw new Error('The native WDIO resize harness requires Windows')
  return JSON.parse(
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'viewport-win32.ps1')],
      {
        env: {
          ...process.env,
          ONESYNC_WDIO_NATIVE_RECT_OP: operation,
          ONESYNC_WDIO_NATIVE_RECT: JSON.stringify(target ?? null),
          ONESYNC_WDIO_NATIVE_EXE: path.resolve(__dirname, '../src-tauri/target/debug/OneSync.exe'),
        },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000,
      },
    ).trim(),
  )
}

const nativeWindow = {
  get: () => runNative('get'),
  move: (target) => runNative('move', target),
}

function readWindowsWorkAreas() {
  const result = runNative('areas')
  if (
    !Array.isArray(result) ||
    result.length === 0 ||
    result.some(
      ({ x, y, width, height }) =>
        ![x, y, width, height].every(Number.isInteger) || width <= 0 || height <= 0,
    )
  ) {
    throw new Error(`Could not read usable Windows monitor work areas: ${JSON.stringify(result)}`)
  }
  return result
}

function overlap(a, b) {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return width * height
}

function centeredWindowRect(
  areas,
  current,
  width,
  height,
  { extraWidth = 0, extraHeight = 0 } = {},
) {
  const fitting = areas
    .map((area) => ({
      area,
      width: Math.round((width + extraWidth) * (area.scale ?? 1)),
      height: Math.round((height + extraHeight) * (area.scale ?? 1)),
    }))
    .filter(({ area, width, height }) => width <= area.width && height <= area.height)
  fitting.sort(
    (a, b) =>
      overlap(b.area, current) - overlap(a.area, current) ||
      Number(Boolean(b.area.primary)) - Number(Boolean(a.area.primary)),
  )
  if (!fitting[0]) return null
  const { area, width: nativeWidth, height: nativeHeight } = fitting[0]
  return {
    area,
    x: area.x + Math.floor((area.width - nativeWidth) / 2),
    y: area.y + Math.floor((area.height - nativeHeight) / 2),
    width: nativeWidth,
    height: nativeHeight,
  }
}

async function readViewport(driver) {
  return driver.execute(() => ({
    width: globalThis.innerWidth,
    height: globalThis.innerHeight,
    devicePixelRatio: globalThis.devicePixelRatio,
  }))
}

function nativeTargetOf(areas, current, viewport, width, height) {
  const scale = viewport.devicePixelRatio || 1
  const visible = current.visible ?? current
  const centered = centeredWindowRect(areas, visible, width, height, {
    extraWidth: Math.max(0, visible.width / scale - viewport.width),
    extraHeight: Math.max(0, visible.height / scale - viewport.height),
  })
  // Center and constrain what users can see, without counting Win32's invisible
  // resize frame against the available work area.
  const scaleRatio = (centered?.area.scale ?? 1) / scale
  const target = centered && {
    x: centered.x - Math.round((visible.x - current.x) * scaleRatio),
    y: centered.y - Math.round((visible.y - current.y) * scaleRatio),
    width: centered.width + Math.round((current.width - visible.width) * scaleRatio),
    height: centered.height + Math.round((current.height - visible.height) * scaleRatio),
  }
  return { centered, target }
}

async function setCenteredViewport(
  driver,
  areas,
  width,
  height,
  { matrix, warn = console.warn, native } = {},
) {
  if (!native) throw new TypeError('A native window adapter is required')
  const current = await native.get()
  const viewport = await readViewport(driver)
  let { centered, target } = nativeTargetOf(areas, current, viewport, width, height)
  if (!target) {
    const available = areas.map(
      ({ name, x, y, width, height, scale = 1 }) =>
        `${name} ${width}×${height}px at (${x},${y}), ${scale}× DPI`,
    )
    const visible = current.visible ?? current
    const message = `Viewport ${width}×${height} cannot physically fit any Windows work area: ${available.join('; ')}. Current renderer ${viewport.width}×${viewport.height} at ${viewport.devicePixelRatio ?? 1}× DPI has visible frame ${visible.width}×${visible.height}px.`
    if (!matrix) throw new RangeError(message)
    warn(`[wdio-viewport] SKIP unsupported ${matrix} matrix case: ${message}`)
    return false
  }
  let actualRect = await native.move(target)
  let actualViewport
  const waitForViewport = () =>
    driver.waitUntil(
      async () => {
        actualViewport = await readViewport(driver)
        const frame = actualRect.visible ?? actualRect
        const area = centered.area
        return (
          actualViewport.width === width &&
          actualViewport.height === height &&
          Math.abs(frame.x - centered.x) <= 1 &&
          Math.abs(frame.y - centered.y) <= 1 &&
          frame.x >= area.x &&
          frame.y >= area.y &&
          frame.x + frame.width <= area.x + area.width &&
          frame.y + frame.height <= area.y + area.height
        )
      },
      { timeout: 2000, interval: 50 },
    )
  try {
    await waitForViewport()
  } catch {
    // WM_DPICHANGED and the destination monitor's nonclient border can change
    // the physical outer size required for the exact same CSS viewport.
    actualRect = await native.get()
    actualViewport = await readViewport(driver)
    const destination = nativeTargetOf([centered.area], actualRect, actualViewport, width, height)
    if (destination.target) {
      ;({ centered, target } = destination)
      actualRect = await native.move(target)
    }
    try {
      await waitForViewport()
    } catch (error) {
      throw new Error(
        `Could not realize centered ${width}×${height} viewport: target=${JSON.stringify(target)}, rect=${JSON.stringify(actualRect)}, viewport=${JSON.stringify(actualViewport)}`,
        { cause: error },
      )
    }
  }
  return true
}

function setCenteredNativeViewport(driver, areas, width, height, options) {
  return setCenteredViewport(driver, areas, width, height, { ...options, native: nativeWindow })
}

module.exports = {
  centeredWindowRect,
  readViewport,
  readWindowsWorkAreas,
  setCenteredViewport,
  setCenteredNativeViewport,
}
