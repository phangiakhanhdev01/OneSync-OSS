/* global document, getComputedStyle, innerWidth */

function readSettingsGeometry() {
  const rect = (element) => element.getBoundingClientRect()
  const sections = [...document.querySelectorAll('.settings-section')]
  const rows = sections.flatMap((section) =>
    [...section.querySelectorAll(':scope > .settings-row')].map((row, index) => {
      const box = rect(row)
      const label = rect(row.firstElementChild)
      const control = rect(row.querySelector('[role="switch"], [role="combobox"]'))
      const contentTop = Math.min(label.top, control.top)
      const contentBottom = Math.max(label.bottom, control.bottom)
      const css = getComputedStyle(row)
      const rule = getComputedStyle(row, '::before')
      return {
        name: row.querySelector('h2, h3').textContent,
        height: box.height,
        top: box.top,
        bottom: box.bottom,
        labelHeight: label.height,
        controlHeight: control.height,
        before: contentTop - box.top,
        after: box.bottom - contentBottom,
        inset: parseFloat(css.paddingTop),
        divider: css.borderTopWidth !== '0px' || rule.borderTopWidth !== '0px',
        expectDivider: index > 0,
      }
    }),
  )

  return {
    width: innerWidth,
    controlHeight: parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--onesync-form-control-height'),
    ),
    rows,
    sections: sections.map((section, index) => ({
      gap: index ? rect(section).top - rect(sections[index - 1]).bottom : 0,
    })),
  }
}

function assertSettingsGeometry(assert, geometry) {
  const close = (actual, expected, label) =>
    assert.ok(Math.abs(actual - expected) < 0.6, `${label}: ${actual}px, expected ${expected}px`)

  assert.equal(geometry.rows.length, 7)
  for (const row of geometry.rows) {
    const contentHeight = Math.max(row.labelHeight, row.controlHeight, geometry.controlHeight)
    close(row.height, contentHeight + row.inset * 2, row.name)
    close(row.before, row.after, `${row.name}: content centered between lines`)
    assert.equal(row.divider, row.expectDivider, `${row.name}: divider`)
  }

  for (const section of geometry.sections) close(section.gap, 0, 'Space outside section divider')
}

module.exports = { readSettingsGeometry, assertSettingsGeometry }
