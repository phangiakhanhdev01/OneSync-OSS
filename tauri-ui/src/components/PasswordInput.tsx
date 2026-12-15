import { useState } from 'react'
import { Input, type InputProps } from '@/components/primitives'
import { EyeOff as EyeOffRegular, Eye as EyeRegular } from 'lucide-react'
import { InputGroupButton } from '@/components/ui/input-group'
import { cn } from '@/lib/utils'
import './PasswordInput.css'

export type PasswordInputProps = Omit<InputProps, 'contentAfter' | 'type'> & {
  hidePasswordLabel: string
  showPasswordLabel: string
}

export function PasswordInput({
  className,
  disabled,
  hidePasswordLabel,
  showPasswordLabel,
  ...inputProps
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false)

  return (
    <Input
      {...inputProps}
      className={cn('onesync-password-input', className)}
      disabled={disabled}
      type={visible ? 'text' : 'password'}
      contentAfter={
        <InputGroupButton
          type="button"
          variant="ghost"
          size="icon-sm"
          className="onesync-password-visibility"
          aria-label={visible ? hidePasswordLabel : showPasswordLabel}
          aria-pressed={visible}
          disabled={disabled}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <EyeOffRegular aria-hidden="true" /> : <EyeRegular aria-hidden="true" />}
        </InputGroupButton>
      }
    />
  )
}
