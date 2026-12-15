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

module.exports = { selectLeapDayFromHistoryCalendar, expandAdvancedHistoryFilters }
