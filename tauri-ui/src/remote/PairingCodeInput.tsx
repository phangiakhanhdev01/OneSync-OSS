import { Fragment, useState } from 'react'
import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from '@/components/ui/input-otp'

type PairingCodeInputProps = {
  cspNonce: string
  label: string
  autoFocus?: boolean
  id?: string
  'aria-describedby'?: string
}

const groupStarts = [0, 4, 8]

export function PairingCodeInput({
  cspNonce,
  label,
  autoFocus,
  ...inputProps
}: PairingCodeInputProps) {
  const [value, setValue] = useState('')

  return (
    <InputOTP
      {...inputProps}
      aria-label={label}
      name="code"
      nonce={cspNonce}
      value={value}
      onChange={(next) => setValue(next.toUpperCase())}
      pasteTransformer={(text) => text.trim().replaceAll('-', '')}
      maxLength={12}
      minLength={12}
      pattern="^[0-9a-fA-F]*$"
      autoComplete="one-time-code"
      autoCapitalize="characters"
      inputMode="text"
      autoFocus={autoFocus}
      required
      containerClassName="w-full min-w-0 gap-1"
    >
      {groupStarts.map((start) => (
        <Fragment key={start}>
          {start !== 0 && (
            <InputOTPSeparator aria-hidden="true" className="w-2 shrink-0 [&>svg]:size-2!" />
          )}
          <InputOTPGroup aria-hidden="true" className="min-w-0 flex-1">
            {[0, 1, 2, 3].map((offset) => (
              <InputOTPSlot
                key={offset}
                index={start + offset}
                className="h-(--onesync-form-control-height) w-auto min-w-0 flex-1 font-mono"
              />
            ))}
          </InputOTPGroup>
        </Fragment>
      ))}
    </InputOTP>
  )
}
