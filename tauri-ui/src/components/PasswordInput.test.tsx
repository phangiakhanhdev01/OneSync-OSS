import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PasswordInput } from './PasswordInput'

afterEach(cleanup)

describe('PasswordInput', () => {
  it('uses one accessible eye button to toggle the masked value', () => {
    const view = render(
      <PasswordInput
        aria-label="Password"
        defaultValue="OneSyncPassword123!"
        showPasswordLabel="Show password"
        hidePasswordLabel="Hide password"
      />,
    )
    const input = screen.getByLabelText('Password') as HTMLInputElement

    expect(input.type).toBe('password')
    expect(view.container.querySelectorAll('.onesync-password-visibility')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(input.type).toBe('text')
    expect(input.value).toBe('OneSyncPassword123!')
    expect(screen.getByRole('button', { name: 'Hide password' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
  })

  it('disables the eye button together with its password field', () => {
    render(
      <PasswordInput
        aria-label="Password"
        disabled
        showPasswordLabel="Show password"
        hidePasswordLabel="Hide password"
      />,
    )

    expect((screen.getByLabelText('Password') as HTMLInputElement).disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: 'Show password' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })
})
