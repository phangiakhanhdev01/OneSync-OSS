const assert = require('node:assert/strict')

async function verifyPageHeader(header, canvasSelector) {
  const result = await header.evaluate((element, selector) => {
    const doc = element.ownerDocument
    const view = doc.defaultView
    const style = view.getComputedStyle(element)
    const rule = view.getComputedStyle(element, '::after')
    const heading = element.querySelector('h1').getBoundingClientRect()
    const box = element.getBoundingClientRect()
    const border = doc.createElement('span')
    border.className = 'border-border'
    element.append(border)
    const expectedRule = view.getComputedStyle(border).borderBottomColor
    border.remove()
    return {
      background: style.backgroundColor,
      canvas: view.getComputedStyle(element.closest(selector)).backgroundColor,
      headerBorder: style.borderBottomColor,
      ruleWidth: rule.borderBottomWidth,
      ruleColor: rule.borderBottomColor,
      expectedRule,
      ruleInset: Number.parseFloat(rule.insetInlineStart),
      titleInset: heading.left - box.left,
      viewport: view.innerWidth,
    }
  }, canvasSelector)
  assert.equal(result.background, result.canvas, 'Header and workspace share the same background')
  assert.equal(result.headerBorder, 'rgba(0, 0, 0, 0)', 'No second full-width line')
  assert.equal(result.ruleWidth, '1px')
  assert.equal(result.ruleColor, result.expectedRule)
  assert.ok(Math.abs(result.ruleInset - result.titleInset) <= 1, JSON.stringify(result))
  return result
}

async function verifyBorders(page, expectations) {
  const measured = {}
  for (const [selector, side, expected, pseudo] of expectations) {
    const nodes = page.locator(selector)
    await nodes.first().waitFor({ state: 'attached' })
    const widths = await nodes.evaluateAll(
      (elements, { side, pseudo }) =>
        elements.map((element) =>
          element.ownerDocument.defaultView
            .getComputedStyle(element, pseudo)
            .getPropertyValue('border-' + side + '-width'),
        ),
      { side, pseudo },
    )
    assert.ok(widths.length > 0)
    assert.ok(
      widths.every((width) => width === expected),
      JSON.stringify({ selector, side, expected, pseudo, widths }),
    )
    measured[selector + (pseudo ?? '') + ':' + side] = widths
  }
  return measured
}

module.exports = { verifyPageHeader, verifyBorders }
