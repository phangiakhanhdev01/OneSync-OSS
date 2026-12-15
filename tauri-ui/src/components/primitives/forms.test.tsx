import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Dropdown, Field, Input, Option } from './forms'

afterEach(cleanup)

it('connects a field’s existing help, description and validation to its text input', () => {
  render(
    <>
      <p id="external-help">Shown only on LAN.</p>
      <Field
        label="Name"
        description="Pick a short name."
        validationState="error"
        validationMessage="Name is missing."
      >
        <Input aria-describedby="external-help" />
      </Field>
    </>,
  )
  const input = screen.getByRole('textbox', { name: 'Name' })
  const describe = input
    .getAttribute('aria-describedby')
    ?.split(' ')
    .map((id) => document.getElementById(id)?.textContent)
  expect(describe).toEqual(['Shown only on LAN.', 'Pick a short name.', 'Name is missing.'])
  expect(input.getAttribute('aria-invalid')).toBe('true')
})

it('connects help and validation to the select trigger without overwriting caller descriptions', () => {
  render(
    <>
      <p id="external-help">Shown only on LAN.</p>
      <Field
        label="Mode"
        description="Choose a mode."
        required
        validationState="error"
        validationMessage="A mode is required."
      >
        <Dropdown aria-describedby="external-help" value="Select" selectedOptions={[]}>
          <Option value="one-way">One way</Option>
        </Dropdown>
      </Field>
    </>,
  )
  const trigger = screen.getByRole('combobox', { name: 'Mode' })
  const describe = trigger
    .getAttribute('aria-describedby')
    ?.split(' ')
    .map((id) => document.getElementById(id)?.textContent)
  expect(describe).toEqual(['Shown only on LAN.', 'Choose a mode.', 'A mode is required.'])
  expect(trigger.getAttribute('aria-invalid')).toBe('true')
  expect(trigger.getAttribute('aria-required')).toBe('true')
})
