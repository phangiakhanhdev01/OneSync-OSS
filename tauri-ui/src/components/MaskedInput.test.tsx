import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Field } from './primitives'
import { MaskedDateInput } from './MaskedDateInput'
import { MaskedNumberInput } from './MaskedNumberInput'
// Load the calendar module before timing interactions in jsdom.
import './DatePickerCalendar'

afterEach(cleanup)

describe('localized input masking', () => {
  it('renders a canonical date in Vietnamese and validates leap days without coercing them', () => {
    const change = vi.fn()
    render(
      <Field label="Date">
        <MaskedDateInput locale="vi-VN" value="2024-02-29" onValueChange={change} />
      </Field>,
    )
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Date' })
    expect(input.value).toBe('29/02/2024')
    fireEvent.input(input, { target: { value: '29/02/2023' } })
    expect(change).toHaveBeenLastCalledWith('29/02/2023', 'invalid')
    expect(input.value).toBe('29/02/2023')
    fireEvent.input(input, { target: { value: '29/0' } })
    expect(change).toHaveBeenLastCalledWith('29/0', 'incomplete')
  })

  it('accepts a full ISO date pasted into an English mask', () => {
    const change = vi.fn()
    render(<MaskedDateInput aria-label="Date" locale="en-US" value="" onValueChange={change} />)
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Date' })
    fireEvent.paste(input, { clipboardData: { getData: () => '2026-12-13' } })
    expect(change).toHaveBeenLastCalledWith('2026-12-13', 'valid')
    expect(input.value).toBe('12/13/2026')
  })

  it('selects a year, month and leap day and publishes a date-only value', async () => {
    const change = vi.fn()
    render(
      <MaskedDateInput
        aria-label="Date"
        calendarLabel="Open calendar"
        locale="vi-VN"
        min="2023-01-01"
        max="2026-12-31"
        value="2025-04-12"
        onValueChange={change}
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Open calendar' })
    trigger.focus()
    fireEvent.click(trigger)
    const popup = await screen.findByRole('dialog', { name: 'Open calendar' })
    const year = await within(popup).findByRole('combobox', { name: 'Chọn năm' }, { timeout: 5000 })
    const month = within(popup).getByRole('combobox', { name: 'Chọn tháng' })
    fireEvent.keyDown(year, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: /^2024$/ }))
    fireEvent.keyDown(month, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: /tháng 2$/i }))
    expect(change).not.toHaveBeenCalled()
    fireEvent.click(within(popup).getByRole('button', { name: /29 tháng 02 năm 2024/ }))
    expect(change).toHaveBeenLastCalledWith('2024-02-29', 'valid')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Date' }).value).toBe('29/02/2024')
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  }, 8_000)

  it('disables calendar choices outside the input range', async () => {
    const change = vi.fn()
    render(
      <MaskedDateInput
        calendarLabel="Open calendar"
        locale="en-US"
        min="2024-02-15"
        max="2024-02-29"
        value="2024-02-20"
        onValueChange={change}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }))
    const popup = await screen.findByRole('dialog', { name: 'Open calendar' })
    const tooEarly = await within(popup).findByRole<HTMLButtonElement>('button', {
      name: /February 14/,
    })
    expect(tooEarly.disabled).toBe(true)
    expect(
      within(popup).getByRole<HTMLButtonElement>('button', { name: /February 29/ }).disabled,
    ).toBe(false)
    expect(change).not.toHaveBeenCalled()
  })

  it('reports localized numbers canonically and preserves negatives for range validation', () => {
    const change = vi.fn()
    render(
      <Field label="Size">
        <MaskedNumberInput locale="vi-VN" value="1234.5" min={0} onValueChange={change} />
      </Field>,
    )
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Size' })
    expect(input.value).toBe('1.234,5')
    fireEvent.input(input, { target: { value: '1.235,25' } })
    expect(change).toHaveBeenLastCalledWith('1235.25', 'valid')
    fireEvent.input(input, { target: { value: '-1,5' } })
    expect(change).toHaveBeenLastCalledWith('-1,5', 'invalid')
    expect(input.value).toBe('-1,5')
    fireEvent.input(input, { target: { value: '' } })
    expect(change).toHaveBeenLastCalledWith('', 'empty')
  })

  it('never silently converts a pasted fractional integer into a different integer', () => {
    const change = vi.fn()
    render(
      <MaskedNumberInput
        aria-label="Bytes"
        locale="en-US"
        precision={0}
        value=""
        onValueChange={change}
      />,
    )
    const input = screen.getByRole('textbox', { name: 'Bytes' })
    fireEvent.input(input, { target: { value: '12.5' } })
    expect(change).toHaveBeenLastCalledWith('12.5', 'invalid')
  })
  it('does not turn scientific notation pasted by mistake into unrelated digits', () => {
    const change = vi.fn()
    render(<MaskedNumberInput aria-label="Bytes" locale="en-US" value="" onValueChange={change} />)
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bytes' })
    fireEvent.paste(input, { clipboardData: { getData: () => '1e3' } })
    expect(change).toHaveBeenLastCalledWith('1e3', 'invalid')
    expect(input.value).toBe('1e3')
  })

  it('keeps pasted large integers exact rather than parsing through a floating-point value', () => {
    const change = vi.fn()
    render(
      <MaskedNumberInput
        aria-label="Bytes"
        locale="en-US"
        precision={0}
        value=""
        onValueChange={change}
      />,
    )
    const input = screen.getByRole('textbox', { name: 'Bytes' })
    fireEvent.input(input, { target: { value: '9,007,199,254,740,993' } })
    expect(change).toHaveBeenLastCalledWith('9007199254740993', 'valid')
  })
})
