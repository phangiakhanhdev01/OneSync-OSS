/* global document */
const assert = require('node:assert/strict')

async function selectLeapDayFromHistoryCalendar(page, field, whileYearMenuOpen) {
  const before = await field.inputValue()
  await field.locator('..').getByRole('button').first().click()
  const calendar = page.locator('[data-slot="calendar"]')
  await calendar.waitFor()
  const month = calendar.getByRole('combobox').nth(0)
  // Radix hides the trigger from the accessibility tree while the list owns focus.
  const year = calendar.getByRole('combobox', { includeHidden: true }).nth(1)
  const list = page.getByRole('listbox')
  const waitForMenuClose = () =>
    page.locator('[data-slot="select-content"]').waitFor({ state: 'detached', timeout: 4000 })

  await year.click()
  await list.waitFor({ timeout: 4000 })
  const viewport = list.locator('[data-radix-select-viewport]')
  for (const delta of [-180, 180, -180, 180, -180, 180]) {
    await viewport.hover()
    const top = await viewport.evaluate((node) => node.scrollTop)
    await page.mouse.wheel(0, delta)
    await page.waitForFunction(
      (previous) =>
        document.querySelector('[role=listbox] [data-radix-select-viewport]')?.scrollTop !==
        previous,
      top,
      { timeout: 2500 },
    )
  }
  await list.getByRole('option', { name: '2025', exact: true }).click()
  await waitForMenuClose()
  assert.equal((await year.innerText()).trim(), '2025')

  await year.press('Enter')
  await list.waitFor()
  await page.keyboard.press('Escape')
  await waitForMenuClose()
  assert.ok(await calendar.isVisible(), 'Escape closes the year list, not the calendar')
  await year.click()
  await list.waitFor()
  await whileYearMenuOpen?.(list, year)
  await list.getByRole('option', { name: '2024', exact: true }).click()
  await waitForMenuClose()
  assert.equal((await year.innerText()).trim(), '2024')

  await month.click()
  await list.waitFor({ timeout: 4000 })
  const firstMonth = (await list.getByRole('option').first().innerText()).trim()
  await list.getByRole('option').first().click()
  await waitForMenuClose()
  assert.equal((await month.innerText()).trim(), firstMonth)
  await month.press('Enter')
  await list.waitFor()
  const secondMonth = (await list.getByRole('option').nth(1).innerText()).trim()
  const waitForFocusedOption = (label) =>
    page.waitForFunction(
      (text) =>
        document.activeElement?.getAttribute('role') === 'option' &&
        document.activeElement.textContent.trim() === text,
      label,
    )
  await waitForFocusedOption(firstMonth)
  await page.keyboard.press('Home')
  await waitForFocusedOption(firstMonth)
  await page.keyboard.press('ArrowDown')
  await waitForFocusedOption(secondMonth)
  await page.keyboard.press('Enter')
  await waitForMenuClose()
  assert.equal((await month.innerText()).trim(), secondMonth)

  const currentMonth = await month.innerText()
  await calendar.locator('.rdp-button_previous').click()
  assert.notEqual(await month.innerText(), currentMonth, 'Previous-month arrow still works')
  await calendar.locator('.rdp-button_next').click()
  assert.equal(await month.innerText(), currentMonth, 'Next-month arrow still works')

  assert.equal(await field.inputValue(), before, 'Navigation must not commit a date')
  await calendar.locator('td[data-day="2024-02-29"] button').click()
  await calendar.waitFor({ state: 'hidden' })
  return field.inputValue()
}

async function expandAdvancedHistoryFilters(dialog) {
  const toggle = dialog.getByRole('button', { name: 'Advanced filters', exact: true })
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
}

async function assertNoHorizontalOverflow(container) {
  const geometry = await container.evaluate((node) => ({
    width: node.clientWidth,
    scrollWidth: node.scrollWidth,
    scrollLeft: node.scrollLeft,
  }))
  assert.ok(
    geometry.scrollWidth <= geometry.width + 1 && geometry.scrollLeft === 0,
    'Content must fit horizontally: ' + JSON.stringify(geometry),
  )
}

async function assertCalendarKeyboardAndFit(page, field) {
  const trigger = field.locator('..').getByRole('button').first()
  const assertRheaRing = async (target) =>
    target.evaluate(async (node) => {
      await Promise.allSettled(node.getAnimations().map((animation) => animation.finished))
      const style = node.ownerDocument.defaultView.getComputedStyle(node)
      return style.outlineStyle !== 'solid' && style.boxShadow.includes('0px 0px 0px 3px')
    })
  await field.click()
  assert.ok(await assertRheaRing(field.locator('..')), 'Date input group should use the Rhea ring')
  await page.keyboard.press('Tab')
  assert.ok(await trigger.evaluate((node) => node === document.activeElement))
  assert.ok(await assertRheaRing(trigger), 'Calendar trigger should use the Rhea ring')
  await page.keyboard.press('Enter')
  const calendar = page.locator('[data-slot="calendar"]')
  await calendar.waitFor()
  await assertNoHorizontalOverflow(calendar.locator('..'))
  const calendarSurface = await calendar.evaluate((node) => {
    const surface = node.closest('[data-onesync-calendar-surface]')
    if (surface?.getAttribute('data-slot') !== 'dialog-content') return null
    const style = node.ownerDocument.defaultView.getComputedStyle(surface)
    return {
      corners: [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomLeftRadius,
        style.borderBottomRightRadius,
      ],
      background: node.ownerDocument.defaultView.getComputedStyle(node).backgroundColor,
    }
  })
  if (calendarSurface) {
    assert.deepEqual(calendarSurface.corners, Array(4).fill('24px'), 'Rhea dialog corners')
    assert.equal(
      calendarSurface.background,
      'rgba(0, 0, 0, 0)',
      'The calendar grid must not paint a square background over the dialog corners',
    )
  }
  const gridDayFocused = () =>
    page.waitForFunction(
      () => document.activeElement?.matches('[data-slot="calendar"] td[data-day] button'),
      undefined,
      { timeout: 2500 },
    )
  await gridDayFocused()
  const day = () => page.locator('[data-slot="calendar"] td[data-day] button:focus')
  const before = await day().getAttribute('data-day')
  await page.keyboard.press('ArrowRight')
  await gridDayFocused()
  assert.notEqual(await day().getAttribute('data-day'), before)
  await page.keyboard.press('Escape')
  await calendar.waitFor({ state: 'hidden' })
  await page.waitForFunction(
    (label) => document.activeElement?.getAttribute('aria-label') === label,
    await trigger.getAttribute('aria-label'),
  )
}

module.exports = {
  selectLeapDayFromHistoryCalendar,
  expandAdvancedHistoryFilters,
  assertNoHorizontalOverflow,
  assertCalendarKeyboardAndFit,
}
