import { cloneElement, isValidElement, type ComponentProps, type ReactElement } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button as ShadcnButton } from '@/components/ui/button'

export type ButtonProps = Omit<ComponentProps<typeof ShadcnButton>, 'size'> & {
  appearance?: 'primary' | 'secondary' | 'subtle' | 'outline' | 'transparent'
  size?: 'small' | 'medium' | 'large'
  icon?: ReactElement
  iconPosition?: 'before' | 'after'
  'data-destructive-action'?: string
}

function ButtonIcon({
  icon,
  position,
}: {
  icon?: ReactElement
  position: 'inline-start' | 'inline-end'
}) {
  if (!isValidElement<Record<string, unknown>>(icon)) return null
  return cloneElement(icon, { 'data-icon': position, 'aria-hidden': true, focusable: false })
}

export function Button({
  appearance,
  variant,
  type = 'button',
  size,
  icon,
  iconPosition = 'before',
  children,
  className,
  asChild,
  ...props
}: ButtonProps) {
  const buttonVariant =
    variant ??
    (props['data-destructive-action'] === 'true'
      ? 'destructive'
      : appearance === 'primary'
        ? 'default'
        : appearance === 'subtle' || appearance === 'transparent'
          ? 'ghost'
          : 'outline')
  const buttonSize =
    !children && icon
      ? size === 'small'
        ? 'icon-sm'
        : size === 'large'
          ? 'icon-lg'
          : 'icon'
      : size === 'small'
        ? 'sm'
        : size === 'large'
          ? 'lg'
          : 'default'
  const iconNode = (
    <ButtonIcon icon={icon} position={iconPosition === 'before' ? 'inline-start' : 'inline-end'} />
  )
  return (
    <ShadcnButton
      {...props}
      data-slot="button"
      asChild={asChild}
      type={asChild ? undefined : type}
      variant={buttonVariant}
      size={buttonSize}
      className={className}
    >
      {asChild ? (
        children
      ) : (
        <>
          {iconPosition === 'before' && iconNode}
          {children}
          {iconPosition === 'after' && iconNode}
        </>
      )}
    </ShadcnButton>
  )
}

export function MenuButton({ children, className, ...props }: ButtonProps) {
  return (
    <Button {...props} className={cn('onesync-menu-button', className)}>
      {children}
      <ChevronDown aria-hidden="true" data-icon="inline-end" />
    </Button>
  )
}
