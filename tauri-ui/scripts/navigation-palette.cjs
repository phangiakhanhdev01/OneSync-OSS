const assert = require('node:assert/strict')
const { assertTextContrast, textContrast } = require('./theme-contrast.cjs')

async function verifyNavigationPalette(page, { surface, nav, label, touch = false }) {
  const bar = page.locator(surface)
  const selected = page.locator(nav + ' [aria-current="page"]')
  const other = page
    .locator(nav + ' [data-slot="sidebar-menu-button"]:not([aria-current="page"])')
    .first()
  await selected.waitFor()

  const read = (item) =>
    item.evaluate(async (node, surfaceSelector) => {
      const view = node.ownerDocument.defaultView
      const css = view.getComputedStyle(node)
      // Flush styles so that an in-flight hover transition is included.
      void css.backgroundColor
      await Promise.allSettled(node.getAnimations().map((animation) => animation.finished))
      const canvas = node.ownerDocument.createElement('canvas')
      canvas.width = canvas.height = 1
      const pixel = canvas.getContext('2d', { willReadFrequently: true })
      const normalize = (value) => {
        pixel.clearRect(0, 0, 1, 1)
        pixel.fillStyle = value.trim()
        pixel.fillRect(0, 0, 1, 1)
        return [...pixel.getImageData(0, 0, 1, 1).data].join(',')
      }
      const token = (name) => css.getPropertyValue(name)
      return {
        surface: normalize(view.getComputedStyle(node.closest(surfaceSelector)).backgroundColor),
        fill: normalize(css.backgroundColor),
        ink: normalize(css.color),
        marker: normalize(view.getComputedStyle(node, '::after').backgroundColor),
        focus: node.matches(':focus-visible'),
        radius: css.borderTopLeftRadius,
        font: [css.fontFamily, css.fontSize, css.lineHeight, css.fontWeight, css.textTransform],
        outline: [
          css.outlineStyle,
          css.outlineWidth,
          css.outlineOffset,
          normalize(css.outlineColor),
        ],
        sidebar: normalize(token('--sidebar')),
        idle: normalize(token('--sidebar-foreground')),
        primary: normalize(token('--primary')),
        foreground: normalize(token('--primary-foreground')),
        hover: normalize(
          'color-mix(in oklch, ' + token('--primary') + ', ' + token('--foreground') + ' 10%)',
        ),
      }
    }, surface)

  // Keyboard inputs must actually move focus; no programmatic focus calls.
  await bar.waitFor()
  const active = await read(selected)
  assert.equal(active.surface, active.sidebar, label + ': navigation surface')
  assert.equal(active.fill, active.primary, label + ': selected fill')
  assert.equal(active.ink, active.foreground, label + ': selected text')
  assert.equal(active.marker, active.foreground, label + ': selected marker')
  assert.equal(active.radius, '8px', label + ': selected radius')
  assert.deepEqual(
    active.font.slice(1),
    ['14px', '20px', '500', 'none'],
    label + ': Rhea selected type',
  )
  assert.match(active.font[0], /Inter Variable/)
  assertTextContrast(await textContrast(selected), label + ': selected text')
  const idle = await read(other)
  assert.equal(idle.ink, idle.idle, label + ': neutral text')
  assert.deepEqual(
    idle.font.slice(1),
    ['14px', '20px', '400', 'none'],
    label + ': Rhea neutral type',
  )
  assert.equal(idle.fill, '0,0,0,0', label + ': neutral fill')

  if (touch) {
    assert.equal(await page.evaluate(() => globalThis.matchMedia('(hover: none)').matches), true)
    await other.tap()
    await page.waitForFunction(
      (selector) => !globalThis.document.querySelector(selector)?.matches(':active'),
      nav + ' [aria-current="page"]',
    )
    const tapped = await read(selected)
    assert.equal(tapped.fill, tapped.primary, label + ': selected tap has no lingering hover')
    return
  }

  await other.hover()
  const hover = await read(other)
  assert.equal(hover.fill, hover.hover, label + ': hover fill')
  assert.equal(hover.ink, hover.foreground, label + ': hover text')
  assert.equal(hover.radius, '8px', label + ': hover radius')
  assertTextContrast(await textContrast(other), label + ': hover text')
  await selected.hover()
  const selectedHover = await read(selected)
  assert.equal(
    selectedHover.fill,
    selectedHover.primary,
    label + ': selected fill stays stable on hover',
  )
  await selected.click()
  await page.mouse.move(0, 0)
  await page.keyboard.press('Tab')
  const focused = await read(other)
  assert.equal(focused.focus, true, label + ': keyboard focus on next item')
  assert.deepEqual(
    focused.outline,
    ['solid', '2px', '-3px', focused.idle],
    label + ': neutral focus outline',
  )
  await page.keyboard.press('Shift+Tab')
  const activeFocus = await read(selected)
  assert.equal(activeFocus.focus, true, label + ': keyboard focus on selected item')
  assert.deepEqual(
    activeFocus.outline,
    ['solid', '2px', '-3px', activeFocus.foreground],
    label + ': selected focus outline',
  )
}
module.exports = { verifyNavigationPalette }
