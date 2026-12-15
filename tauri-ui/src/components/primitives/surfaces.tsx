import { useLayoutEffect, type ComponentProps, type HTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Avatar as ShadcnAvatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge as ShadcnBadge } from '@/components/ui/badge'
import { Card as ShadcnCard, CardHeader as ShadcnCardHeader } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Skeleton as ShadcnSkeleton } from '@/components/ui/skeleton'
import { Spinner as ShadcnSpinner } from '@/components/ui/spinner'
import { TooltipProvider } from '@/components/ui/tooltip'

export {
  Table,
  TableBody,
  TableCell,
  TableHead as TableHeaderCell,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

export function ThemeScope({
  dark,
  className,
  children,
}: {
  dark: boolean
  className?: string
  children?: ReactNode
}) {
  useLayoutEffect(() => {
    const html = document.documentElement
    html.classList.toggle('dark', dark)
    return () => html.classList.remove('dark')
  }, [dark])
  return (
    <TooltipProvider delayDuration={400}>
      <div className={cn('onesync-theme', className)}>{children}</div>
    </TooltipProvider>
  )
}

type BadgeProps = Omit<ComponentProps<typeof ShadcnBadge>, 'color'> & {
  appearance?: string
  color?: string
  size?: string
}
export function Badge({ appearance, color, size, className, ...props }: BadgeProps) {
  return (
    <ShadcnBadge
      {...props}
      className={className}
      data-tone={color}
      data-control-size={size}
      variant={appearance === 'outline' ? 'outline' : 'secondary'}
    />
  )
}

export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
    .toLocaleUpperCase()
  return (
    <ShadcnAvatar className={size === 20 ? 'size-5!' : 'size-8!'} aria-hidden="true">
      <AvatarFallback>{initials}</AvatarFallback>
    </ShadcnAvatar>
  )
}

export function Card({
  orientation,
  ...props
}: ComponentProps<typeof ShadcnCard> & { orientation?: string }) {
  return <ShadcnCard {...props} data-orientation={orientation} />
}

export function CardHeader({
  header,
  action,
  description,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  header?: ReactNode
  action?: ReactNode
  description?: ReactNode
}) {
  return (
    <ShadcnCardHeader {...props}>
      {header}
      {description}
      {children}
      {action && <div data-slot="card-action">{action}</div>}
    </ShadcnCardHeader>
  )
}

export function CardPreview(props: HTMLAttributes<HTMLDivElement>) {
  return <div data-slot="card-preview" {...props} />
}

export function MessageBar({
  intent,
  layout,
  shape: _shape,
  politeness,
  ...props
}: ComponentProps<typeof Alert> & {
  intent?: string
  layout?: string
  shape?: string
  politeness?: 'off' | 'polite' | 'assertive'
}) {
  return (
    <Alert
      {...props}
      aria-live={politeness}
      data-tone={intent}
      data-layout={layout}
      variant={intent === 'error' ? 'destructive' : 'default'}
      className={cn('has-data-[slot=alert-action]:pr-4', props.className)}
    />
  )
}
export const MessageBarBody = AlertDescription
export const MessageBarTitle = AlertTitle
export function MessageBarActions({
  containerAction,
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & { containerAction?: ReactNode }) {
  return (
    <AlertAction {...props} className={cn('static', className)}>
      {children}
      {containerAction}
    </AlertAction>
  )
}
export function MessageBarGroup({
  animate: _animate,
  ...props
}: HTMLAttributes<HTMLDivElement> & { animate?: string }) {
  return <div {...props} />
}

export function ProgressBar({
  value,
  max = 1,
  color,
  thickness,
  shape: _shape,
  ...props
}: Omit<ComponentProps<typeof Progress>, 'color'> & {
  color?: string
  thickness?: string
  shape?: string
}) {
  return (
    <Progress
      {...props}
      max={max}
      value={value == null ? null : Math.max(0, Math.min(max, value))}
      data-tone={color}
      data-thickness={thickness}
    />
  )
}

export function Spinner({
  label,
  size,
  className,
  ...props
}: Omit<ComponentProps<typeof ShadcnSpinner>, 'size' | 'ref'> & {
  label?: ReactNode
  size?: string
}) {
  const icon = (
    <ShadcnSpinner
      {...props}
      aria-hidden={label ? true : props['aria-hidden']}
      className={cn(size === 'tiny' ? 'size-3' : 'size-4', !label && className)}
    />
  )
  return label ? (
    <span data-slot="labeled-spinner" role="status" className={className}>
      {icon}
      {label}
    </span>
  ) : (
    icon
  )
}

export function Skeleton({
  animation: _animation,
  ...props
}: ComponentProps<typeof ShadcnSkeleton> & { animation?: string }) {
  return <ShadcnSkeleton {...props} />
}
export function SkeletonItem({
  shape,
  size,
  className,
  ...props
}: ComponentProps<typeof ShadcnSkeleton> & { shape?: string; size?: number }) {
  return (
    <ShadcnSkeleton
      {...props}
      data-shape={shape}
      className={cn('onesync-skeleton-item', className)}
      style={
        size
          ? { minHeight: size, ...(shape === 'circle' ? { width: size } : {}), ...props.style }
          : props.style
      }
    />
  )
}

export function Text({
  block,
  weight,
  size,
  className,
  ...props
}: HTMLAttributes<HTMLElement> & {
  block?: boolean
  size?: number
  weight?: 'semibold' | 'regular'
}) {
  const Tag = block ? 'div' : 'span'
  return (
    <Tag
      {...props}
      data-text-size={size}
      className={cn(weight === 'semibold' && 'font-semibold', className)}
    />
  )
}
