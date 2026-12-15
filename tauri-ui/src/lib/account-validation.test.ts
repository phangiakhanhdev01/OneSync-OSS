import { describe, expect, it } from 'vitest'
import {
  accountCreationSchema,
  accountUpdateSchema,
  loginSchema,
  newPasswordSchema,
  pairingSchema,
  passwordChangeSchema,
  passwordResetSchema,
  registrationSchema,
} from './account-validation'

describe('account validation', () => {
  it('checks Rust username syntax and Unicode whitespace without transforming the value', () => {
    const username = '\u0085Audit.User-1_\u00a0'
    const password = ' password123 '
    expect(registrationSchema.parse({ username, password, confirmPassword: password })).toEqual({
      username,
      password,
      confirmPassword: password,
    })
    for (const invalid of ['ab', 'x'.repeat(33), 'a b', '\uFEFFabc', 'nguy\u1ec5n']) {
      expect(
        registrationSchema.safeParse({ username: invalid, password, confirmPassword: password })
          .success,
      ).toBe(false)
    }
  })

  it('counts Unicode scalars and bounds UTF-8 bytes rather than UTF-16 units', () => {
    const scalar = '\u{1f642}'
    expect(newPasswordSchema.safeParse(scalar.repeat(11)).success).toBe(false)
    expect(newPasswordSchema.safeParse(scalar.repeat(12)).success).toBe(true)
    expect(newPasswordSchema.safeParse(scalar.repeat(256)).success).toBe(true)
    expect(newPasswordSchema.safeParse(scalar.repeat(257)).success).toBe(false)
    expect(newPasswordSchema.safeParse('a'.repeat(12) + '\ud800').success).toBe(false)
  })

  it('preserves existing sign-in and current passwords without applying the new-password minimum', () => {
    expect(loginSchema.parse({ username: 'A User', password: ' old ' })).toEqual({
      username: 'A User',
      password: ' old ',
    })
    expect(loginSchema.safeParse({ username: 'reader', password: '' }).success).toBe(false)
    expect(
      passwordChangeSchema.parse({
        currentPassword: ' old ',
        newPassword: '0123456789ab',
        confirmPassword: '0123456789ab',
      }),
    ).toEqual({
      currentPassword: ' old ',
      newPassword: '0123456789ab',
      confirmPassword: '0123456789ab',
    })
  })

  it('requires matching passwords and valid account roles', () => {
    const password = '0123456789ab'
    expect(
      passwordResetSchema.safeParse({ password, confirmPassword: '0123456789aB' }).success,
    ).toBe(false)
    expect(passwordResetSchema.safeParse({ password, confirmPassword: null }).success).toBe(false)
    expect(
      accountCreationSchema.safeParse({
        username: 'reader',
        password,
        confirmPassword: password,
        role: 'guest',
      }).success,
    ).toBe(false)
    expect(accountUpdateSchema.safeParse({ role: 'administrator', enabled: true }).success).toBe(
      true,
    )
    expect(accountUpdateSchema.safeParse({ role: 'standard_user', enabled: 'true' }).success).toBe(
      false,
    )
  })

  it('validates the pairing shape without mutating a grouped code', () => {
    expect(pairingSchema.parse({ code: 'abcd-1234-EF90' })).toEqual({ code: 'abcd-1234-EF90' })
    expect(pairingSchema.safeParse({ code: 'abcd-1234-EF9' }).success).toBe(false)
    expect(pairingSchema.safeParse({ code: ' abcd1234ef90' }).success).toBe(false)
  })
})
