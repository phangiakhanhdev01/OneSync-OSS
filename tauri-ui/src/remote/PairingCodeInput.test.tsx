import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PairingCodeInput } from './PairingCodeInput'

afterEach(cleanup)

describe('LAN pairing code input', () => {
  it.each(['abcd-1234-efab', 'abcd1234efab'])('pastes %s as one accessible form value', (code) => {
    render(
      <form aria-label="Guest pairing">
        <PairingCodeInput cspNonce="test-csp" label="Pairing code" />
      </form>,
    )
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Pairing code' })
    input.focus()
    fireEvent.paste(input, { clipboardData: { getData: () => code } })

    expect(input.value).toBe('ABCD1234EFAB')
    expect(new FormData(screen.getByRole<HTMLFormElement>('form')).get('code')).toBe('ABCD1234EFAB')
    expect(input.checkValidity()).toBe(true)
  })

  it('keeps one required text input and places the supplied nonce on the OTP stylesheet', () => {
    const { container } = render(<PairingCodeInput cspNonce="test-csp" label="Pairing code" />)
    const inputs = screen.getAllByRole<HTMLInputElement>('textbox')
    expect(inputs).toHaveLength(1)
    expect(inputs[0].name).toBe('code')
    expect(inputs[0].required).toBe(true)
    expect(inputs[0].autocomplete).toBe('one-time-code')
    expect(inputs[0].checkValidity()).toBe(false)
    expect(container.querySelectorAll('[data-slot="input-otp-slot"]')).toHaveLength(12)
    expect(document.head.querySelector<HTMLStyleElement>('style#input-otp-style')?.nonce).toBe(
      'test-csp',
    )
  })
})
