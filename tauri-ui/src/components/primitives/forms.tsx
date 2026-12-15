import {
  createContext,
  useContext,
  useId,
  type ChangeEvent,
  type ComponentProps,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { cn } from '@/lib/utils'
import { Input as ShadcnInput } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Field as ShadcnField,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field'
import { Switch as ShadcnSwitch } from '@/components/ui/switch'
import { Checkbox as ShadcnCheckbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Search, X } from 'lucide-react'
import { InputGroupButton } from '@/components/ui/input-group'

const FieldContext = createContext<{
  id: string
  descriptionId?: string
  errorId?: string
  required?: boolean
} | null>(null)

type FieldProps = HTMLAttributes<HTMLDivElement> & {
  label?: ReactNode
  description?: ReactNode
  required?: boolean
  validationMessage?: ReactNode
  validationState?: 'error' | 'warning' | 'success' | 'none'
}

export function Field({
  label,
  description,
  required,
  validationMessage,
  validationState,
  children,
  ...props
}: FieldProps) {
  const id = useId()
  const descriptionId = description ? `${id}-description` : undefined
  const errorId = validationMessage ? `${id}-error` : undefined
  return (
    <ShadcnField data-invalid={validationState === 'error' || undefined} {...props}>
      {label && (
        <FieldLabel htmlFor={id}>
          {label}
          {required && <span aria-hidden="true">*</span>}
        </FieldLabel>
      )}
      <FieldContext.Provider value={{ id, descriptionId, errorId, required }}>
        {children}
      </FieldContext.Provider>
      {description && <FieldDescription id={descriptionId}>{description}</FieldDescription>}
      {validationMessage && <FieldError id={errorId}>{validationMessage}</FieldError>}
    </ShadcnField>
  )
}

export type InputProps = Omit<ComponentProps<'input'>, 'onChange' | 'size'> & {
  onChange?: (event: ChangeEvent<HTMLInputElement>, data: { value: string }) => void
  contentBefore?: ReactNode
  contentAfter?: ReactNode
  size?: 'small' | 'medium' | 'large'
  appearance?: string
}

export function Input({
  className,
  onChange,
  contentBefore,
  contentAfter,
  size,
  appearance: _appearance,
  ...props
}: InputProps) {
  const field = useContext(FieldContext)
  const inputProps = {
    ...props,
    id: props.id ?? field?.id,
    required: props.required ?? field?.required,
    'aria-invalid': props['aria-invalid'] ?? (field?.errorId ? true : undefined),
    'aria-describedby':
      [props['aria-describedby'], field?.descriptionId, field?.errorId].filter(Boolean).join(' ') ||
      undefined,
    onChange: (event: ChangeEvent<HTMLInputElement>) =>
      onChange?.(event, { value: event.currentTarget.value }),
    'data-control-size': size,
  }
  if (!contentBefore && !contentAfter) return <ShadcnInput {...inputProps} className={className} />
  return (
    <InputGroup className={className}>
      <InputGroupInput {...inputProps} />
      {contentBefore && <InputGroupAddon align="inline-start">{contentBefore}</InputGroupAddon>}
      {contentAfter && <InputGroupAddon align="inline-end">{contentAfter}</InputGroupAddon>}
    </InputGroup>
  )
}

export function SearchBox({
  className,
  contentBefore,
  clearLabel,
  onClear,
  ...props
}: InputProps & { clearLabel?: string; onClear?: () => void }) {
  return (
    <Input
      type="search"
      contentBefore={contentBefore ?? <Search aria-hidden="true" />}
      contentAfter={
        props.value &&
        onClear && (
          <InputGroupButton
            type="button"
            size="icon-xs"
            aria-label={clearLabel}
            title={clearLabel}
            onClick={onClear}
          >
            <X aria-hidden="true" />
          </InputGroupButton>
        )
      }
      className={cn('onesync-search-box', className)}
      {...props}
    />
  )
}

const encodeOption = (value: string) => `value:${value}`

type DropdownProps = Omit<ComponentProps<'button'>, 'onChange' | 'value' | 'onSelect'> & {
  value?: string
  selectedOptions?: string[]
  onOptionSelect?: (event: null, data: { optionValue: string; optionText?: string }) => void
  size?: 'small' | 'medium' | 'large'
  appearance?: string
}

export function Dropdown({
  value,
  selectedOptions,
  onOptionSelect,
  children,
  className,
  disabled,
  appearance: _appearance,
  size,
  ...props
}: DropdownProps) {
  const field = useContext(FieldContext)
  const selected = selectedOptions?.[0]
  return (
    <Select
      disabled={disabled}
      required={field?.required}
      value={selected === undefined ? '' : encodeOption(selected)}
      onValueChange={(next) => onOptionSelect?.(null, { optionValue: next.slice('value:'.length) })}
    >
      <SelectTrigger
        type="button"
        size={size === 'small' ? 'sm' : 'default'}
        {...props}
        className={className}
        id={props.id ?? field?.id}
        aria-invalid={props['aria-invalid'] ?? (field?.errorId ? true : undefined)}
        aria-describedby={
          [props['aria-describedby'], field?.descriptionId, field?.errorId]
            .filter(Boolean)
            .join(' ') || undefined
        }
      >
        <SelectValue placeholder={value}>{selected === undefined ? undefined : value}</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" align="start" collisionPadding={8}>
        <SelectGroup>{children}</SelectGroup>
      </SelectContent>
    </Select>
  )
}

export function Option({
  value,
  text,
  children,
  ...props
}: Omit<ComponentProps<typeof SelectItem>, 'value'> & { value: string; text?: string }) {
  return (
    <SelectItem {...props} value={encodeOption(value)} textValue={text}>
      {children}
    </SelectItem>
  )
}

type SwitchProps = Omit<ComponentProps<typeof ShadcnSwitch>, 'onChange'> & {
  label?: ReactNode
  onChange?: (event: null, data: { checked: boolean }) => void
}

export function Switch({ label, onChange, id, ...props }: SwitchProps) {
  const defaultId = useId()
  const control = (
    <ShadcnSwitch
      id={id ?? defaultId}
      {...props}
      onCheckedChange={(checked) => onChange?.(null, { checked })}
    />
  )
  return label ? (
    <label className="onesync-check-label" htmlFor={id ?? defaultId}>
      {control}
      {label}
    </label>
  ) : (
    control
  )
}

type CheckboxProps = Omit<ComponentProps<typeof ShadcnCheckbox>, 'onChange'> & {
  label?: ReactNode
  onChange?: (event: null, data: { checked: boolean | 'indeterminate' }) => void
}

export function Checkbox({ label, id, onChange, ...props }: CheckboxProps) {
  const defaultId = useId()
  const control = (
    <ShadcnCheckbox
      id={id ?? defaultId}
      {...props}
      onCheckedChange={(checked) => onChange?.(null, { checked })}
    />
  )
  return label ? (
    <label className="onesync-check-label" htmlFor={id ?? defaultId}>
      {control}
      {label}
    </label>
  ) : (
    control
  )
}
