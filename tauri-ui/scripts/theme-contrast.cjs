const assert = require('node:assert/strict')

// Sample opaque sRGB after the computed foreground/background layers are
// composited. This covers the translucent Tailwind color variants as well.
async function textContrast(locator) {
  return locator.evaluate((element) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })
    const backgrounds = []
    for (let node = element; node; node = node.parentElement) {
      backgrounds.unshift(getComputedStyle(node).backgroundColor)
    }
    const pixel = (layers) => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = 'white'
      context.fillRect(0, 0, 1, 1)
      for (const color of layers) {
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
      }
      return context.getImageData(0, 0, 1, 1).data
    }
    const luminance = (rgb) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
        const channel = rgb[index] / 255
        const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
        return sum + weight * linear
      }, 0)
    const bg = luminance(pixel(backgrounds))
    const fg = luminance(pixel([...backgrounds, getComputedStyle(element).color]))
    return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05)
  })
}

async function primaryHoverContrast(button) {
  const normal = await textContrast(button)
  const originalBackground = await button.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  )
  await button.hover()
  // Wait for the CSS background transition and a real computed state change.
  const result = await button.evaluate(async (element) => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const transitions = element
      .getAnimations()
      .filter((item) => item.transitionProperty === 'background-color')
    await Promise.allSettled(transitions.map((item) => item.finished))
    return {
      hovered: element.matches(':hover'),
      background: getComputedStyle(element).backgroundColor,
    }
  })
  assert.ok(result.hovered, 'primary button was not hovered')
  assert.notEqual(
    result.background,
    originalBackground,
    'primary hover provides no visual feedback',
  )
  return { normal, hover: await textContrast(button) }
}

function assertTextContrast(ratio, label) {
  assert.ok(ratio >= 4.5, `${label} contrast ${ratio.toFixed(2)}:1 is below 4.5:1`)
}

module.exports = { assertTextContrast, primaryHoverContrast, textContrast }
