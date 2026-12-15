const assert = require('node:assert/strict')

async function selectLeapDayFromHistoryCalendar(page, field) {
  const before = await field.inputValue()
  await field.locator('..').getByRole('button').first().click()
  const calendar = page.locator('[data-slot="calendar"]')
  await calendar.waitFor()
  const month = calendar.locator('select.rdp-months_dropdown')
  const year = calendar.locator('select.rdp-years_dropdown')
  // selectOption alone bypasses pointer hit-testing. These checks must catch an overlay.
  await month.click({ trial: true, timeout: 4000 })
  await year.click({ trial: true, timeout: 4000 })

  const previous = calendar.locator('.rdp-button_previous')
  const currentMonth = await month.inputValue()
  await previous.click()
  assert.notEqual(await month.inputValue(), currentMonth, 'Previous-month arrow still works')
  await calendar.locator('.rdp-button_next').click()
  assert.equal(await month.inputValue(), currentMonth, 'Next-month arrow still works')

  await year.selectOption('2024')
  await month.selectOption('1')
  assert.equal(await year.inputValue(), '2024')
  assert.equal(await month.inputValue(), '1')
  assert.equal(await field.inputValue(), before, 'Navigation must not commit a date')
  await calendar.locator('td[data-day="2024-02-29"] button').click()
  await calendar.waitFor({ state: 'hidden' })
  return field.inputValue()
}

module.exports = { selectLeapDayFromHistoryCalendar }
