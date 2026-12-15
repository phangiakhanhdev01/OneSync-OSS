import { z } from 'zod'

const requiredString = z.string().min(1)
const utf8 = new TextEncoder()

// Match Rust str::trim rather than JavaScript trim (which differs for NEL and BOM).
const accountUsernameSchema = z.string().refine((value) => {
  const username = value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
  return username.length >= 3 && username.length <= 32 && !/[^a-zA-Z0-9._-]/.test(username)
})

export const newPasswordSchema = z.string().refine(
  (value) =>
    // With the u flag, a surrogate pair is a single code point and won't match this range.
    !/[\uD800-\uDFFF]/u.test(value) &&
    Array.from(value).length >= 12 &&
    utf8.encode(value).length <= 1024,
)

const accountRoleSchema = z.enum(['administrator', 'standard_user'])
const passwordFields = {
  password: newPasswordSchema,
  confirmPassword: requiredString,
}
const passwordsMatch = (value: { password: string; confirmPassword: string }) =>
  value.password === value.confirmPassword

export const loginSchema = z.object({ username: requiredString, password: requiredString })

export const registrationSchema = z
  .object({ username: accountUsernameSchema, ...passwordFields })
  .refine(passwordsMatch, { path: ['confirmPassword'] })

export const accountCreationSchema = z
  .object({
    username: accountUsernameSchema,
    role: accountRoleSchema,
    ...passwordFields,
  })
  .refine(passwordsMatch, { path: ['confirmPassword'] })

export const accountUpdateSchema = z.object({ role: accountRoleSchema, enabled: z.boolean() })

export const passwordResetSchema = z
  .object(passwordFields)
  .refine(passwordsMatch, { path: ['confirmPassword'] })

export const passwordChangeSchema = z
  .object({
    currentPassword: requiredString,
    newPassword: newPasswordSchema,
    confirmPassword: requiredString,
  })
  .refine((value) => value.newPassword === value.confirmPassword, { path: ['confirmPassword'] })

export const pairingSchema = z.object({
  code: z.string().refine((value) => {
    const code = value.replaceAll('-', '')
    return code.length === 12 && !/[^a-fA-F0-9]/.test(code)
  }),
})
