// @vitest-environment node
import assert from 'node:assert/strict'
import { test } from 'vitest'
import viewport from './viewport.cjs'

const { centeredWindowRect, setCenteredViewport } = viewport

const primary = { name: 'primary', x: 0, y: 0, width: 1920, height: 1032, primary: true }
const secondary = { name: 'secondary', x: -3200, y: -663, width: 1600, height: 952 }
const current = { x: -3100, y: -580, width: 1180, height: 780 }

test('centers a resize on the current work area even with negative origins', () => {
  assert.deepEqual(centeredWindowRect([primary, secondary], current, 390, 844), {
    area: secondary,
    x: -2595,
    y: -609,
    width: 390,
    height: 844,
  })
})

test('moves to a fitting monitor when the current work area is too small', () => {
  assert.deepEqual(centeredWindowRect([primary, secondary], current, 1920, 1032), {
    area: primary,
    x: 0,
    y: 0,
    width: 1920,
    height: 1032,
  })
})

test('reports genuinely unsupported geometry without silently resizing the viewport', async () => {
  assert.equal(centeredWindowRect([primary, secondary], current, 1440, 1200), null)
  const warnings = []
  const driver = {
    execute: async () => ({ width: current.width, height: current.height }),
  }
  const native = {
    get: async () => current,
    move: () => assert.fail('do not move or resize to smaller dimensions'),
  }
  assert.equal(
    await setCenteredViewport(driver, [primary, secondary], 1440, 1200, {
      native,
      matrix: 'Overview',
      warn: (message) => warnings.push(message),
    }),
    false,
  )
  assert.match(warnings.join(' '), /SKIP.*Overview.*1440.?1200.*1920.?1032.*1600.?952/)
  await assert.rejects(
    setCenteredViewport(driver, [primary, secondary], 1440, 1200, { native }),
    /1440.?1200/,
  )
})

test('uses a single native move/resize and requires the exact effective web viewport', async () => {
  const moves = []
  const driver = {
    execute: async () =>
      moves.length ? { width: 390, height: 844 } : { width: current.width, height: current.height },
    waitUntil: async (predicate) => assert.equal(await predicate(), true),
  }
  const native = {
    get: async () => current,
    move: async ({ x, y, width, height }) => {
      const rect = { x, y, width, height }
      moves.push(rect)
      return rect
    },
  }
  assert.equal(await setCenteredViewport(driver, [primary, secondary], 390, 844, { native }), true)
  assert.deepEqual(moves, [{ x: -2595, y: -609, width: 390, height: 844 }])
})

test('fails rather than accepting a mismatched WebView viewport after a native move', async () => {
  let resized = false
  const driver = {
    execute: async () =>
      resized ? { width: 389, height: 844 } : { width: current.width, height: current.height },
    waitUntil: async (predicate) => {
      if (!(await predicate())) throw new Error('resize did not settle')
    },
  }
  const native = {
    get: async () => current,
    move: async (target) => {
      resized = true
      return target
    },
  }
  await assert.rejects(
    setCenteredViewport(driver, [primary, secondary], 390, 844, { native }),
    /390[x×]844.*viewport=\{"width":389,"height":844\}/,
  )
})

test('calculates native fit and centering using the destination monitor scale', () => {
  const scaled = { ...secondary, width: 3200, height: 1904, scale: 2 }
  assert.deepEqual(centeredWindowRect([primary, scaled], current, 390, 844), {
    area: scaled,
    x: -1990,
    y: -555,
    width: 780,
    height: 1688,
  })
  assert.equal(centeredWindowRect([primary, scaled], current, 1920, 780).area, primary)
})

test('fits an exact 1920px viewport without counting the invisible Win32 frame', async () => {
  let moved
  const native = {
    get: async () => ({
      x: 362,
      y: 125,
      width: 1196,
      height: 789,
      visible: { x: 370, y: 126, width: 1180, height: 780 },
    }),
    move: async (target) => {
      moved = target
      return { ...target, visible: { x: 0, y: 126, width: 1920, height: 780 } }
    },
  }
  const driver = {
    execute: async () => ({ width: moved ? 1920 : 1180, height: 780, devicePixelRatio: 1 }),
    waitUntil: async (predicate) => assert.equal(await predicate(), true),
  }
  assert.equal(await setCenteredViewport(driver, [primary], 1920, 780, { native }), true)
  assert.deepEqual(moved, { x: -8, y: 125, width: 1936, height: 789 })
})

test('never touches a live window unless an adapter is supplied', async () => {
  await assert.rejects(setCenteredViewport({}, [], 390, 844), /native window adapter is required/)
})

test('recalibrates after a monitor transfer changes the effective nonclient frame', async () => {
  const scaled = { ...secondary, width: 3200, height: 1904, scale: 2 }
  const moves = []
  const source = {
    x: 362,
    y: 125,
    width: 1196,
    height: 789,
    visible: { x: 370, y: 126, width: 1180, height: 780 },
  }
  const destination = (target) => ({
    ...target,
    visible: {
      x: target.x + 11,
      y: target.y,
      width: target.width - 22,
      height: target.height - 11,
    },
  })
  const native = {
    get: async () => (moves.length ? destination(moves.at(-1)) : source),
    move: async (target) => {
      moves.push(target)
      return destination(target)
    },
  }
  const driver = {
    execute: async () =>
      moves.length
        ? {
            devicePixelRatio: 2,
            width: (moves.at(-1).width - 26) / 2,
            height: (moves.at(-1).height - 14) / 2,
          }
        : { devicePixelRatio: 1, width: 1180, height: 780 },
    waitUntil: async (predicate) => {
      if (!(await predicate())) throw new Error('resize did not settle')
    },
  }
  assert.equal(await setCenteredViewport(driver, [scaled], 640, 640, { native }), true)
  assert.equal(moves.length, 2)
  assert.equal(moves[1].width, 1306)
  assert.equal(moves[1].height, 1294)
})
