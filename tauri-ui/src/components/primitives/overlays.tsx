import {
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { cn } from '@/lib/utils'
import {
  Dialog as DialogRoot,
  DialogContent as DialogPopup,
  DialogFooter,
  DialogTitle as ShadcnDialogTitle,
  DialogTrigger as ShadcnDialogTrigger,
} from '@/components/ui/dialog'
import {
  Popover as PopoverRoot,
  PopoverContent,
  PopoverTrigger as ShadcnPopoverTrigger,
} from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip as TooltipRoot, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

function asTrigger(children: ReactNode) {
  return isValidElement(children) ? children : <span>{children}</span>
}

type OverlayChange = (event: null, data: { open: boolean }) => void
type TriggerProps = { children?: ReactNode; disableButtonEnhancement?: boolean }

export function Dialog({
  onOpenChange,
  ...props
}: Omit<ComponentProps<typeof DialogRoot>, 'onOpenChange'> & { onOpenChange?: OverlayChange }) {
  return <DialogRoot {...props} onOpenChange={(open) => onOpenChange?.(null, { open })} />
}

export function DialogTrigger({ children }: TriggerProps) {
  return <ShadcnDialogTrigger asChild>{asTrigger(children)}</ShadcnDialogTrigger>
}

export function DialogSurface({ className, ...props }: ComponentProps<typeof DialogPopup>) {
  const opener = useRef<HTMLElement | null>(null)
  return (
    <DialogPopup
      showCloseButton={false}
      aria-describedby={undefined}
      className={cn('onesync-dialog-surface', className)}
      {...props}
      onOpenAutoFocus={(event) => {
        opener.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null
        props.onOpenAutoFocus?.(event)
      }}
      onCloseAutoFocus={(event) => {
        props.onCloseAutoFocus?.(event)
        if (
          !event.defaultPrevented &&
          opener.current?.isConnected &&
          opener.current !== document.body
        ) {
          event.preventDefault()
          opener.current.focus()
        }
      }}
    />
  )
}

export function DialogBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cn('onesync-dialog-body-slot', className)} />
}

export function DialogContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cn('onesync-dialog-content', className)} />
}

export function DialogTitle({
  className,
  action,
  ...props
}: ComponentProps<typeof ShadcnDialogTitle> & { action?: ReactNode }) {
  if (!action) return <ShadcnDialogTitle {...props} className={className} />
  return (
    <>
      <ShadcnDialogTitle {...props} className={className} />
      <span className="onesync-dialog-title-action">{action}</span>
    </>
  )
}

export function DialogActions(props: ComponentProps<typeof DialogFooter>) {
  return <DialogFooter {...props} />
}

type Positioning =
  | string
  | { position?: string; align?: string; fallbackPositions?: string[]; [key: string]: unknown }
function sideFor(positioning?: Positioning) {
  const position = typeof positioning === 'string' ? positioning : positioning?.position
  return position?.startsWith('above')
    ? 'top'
    : position?.startsWith('before')
      ? 'left'
      : position?.startsWith('after')
        ? 'right'
        : 'bottom'
}

type PopoverContextValue = {
  side: 'top' | 'bottom' | 'left' | 'right'
  align: 'start' | 'center' | 'end'
  arrow?: boolean
  hover?: (over: boolean) => void
}
const PopoverContext = createContext<PopoverContextValue>({ side: 'bottom', align: 'center' })

export function Popover({
  withArrow,
  positioning,
  openOnHover,
  open,
  onOpenChange,
  ...props
}: Omit<ComponentProps<typeof PopoverRoot>, 'onOpenChange'> & {
  withArrow?: boolean
  positioning?: Positioning
  openOnHover?: boolean
  onOpenChange?: OverlayChange
}) {
  const [hoverOpen, setHoverOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const align = typeof positioning === 'string' ? positioning.split('-')[1] : positioning?.align
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <PopoverContext.Provider
      value={{
        side: sideFor(positioning),
        align: align === 'start' || align === 'end' ? align : 'center',
        arrow: withArrow,
        hover: openOnHover
          ? (over) => {
              clearTimeout(timer.current)
              timer.current = setTimeout(() => setHoverOpen(over), over ? 260 : 180)
            }
          : undefined,
      }}
    >
      <PopoverRoot
        {...props}
        open={open ?? (openOnHover ? hoverOpen : undefined)}
        onOpenChange={(next) => {
          clearTimeout(timer.current)
          setHoverOpen(next)
          onOpenChange?.(null, { open: next })
        }}
      />
    </PopoverContext.Provider>
  )
}

export function PopoverTrigger({ children }: TriggerProps) {
  const { hover } = useContext(PopoverContext)
  return (
    <ShadcnPopoverTrigger
      asChild
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') hover?.(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') hover?.(false)
      }}
    >
      {asTrigger(children)}
    </ShadcnPopoverTrigger>
  )
}

export function PopoverSurface({ children, ...props }: ComponentProps<typeof PopoverContent>) {
  const { align, side, arrow, hover } = useContext(PopoverContext)
  return (
    <PopoverContent
      side={side}
      align={align}
      sideOffset={6}
      collisionPadding={8}
      {...props}
      onOpenAutoFocus={hover ? (event) => event.preventDefault() : props.onOpenAutoFocus}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') hover?.(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') hover?.(false)
      }}
    >
      {children}
      {arrow && <PopoverPrimitive.Arrow data-onesync-arrow className="fill-popover" />}
    </PopoverContent>
  )
}

export function Tooltip({
  children,
  content,
  positioning,
  relationship,
}: {
  children: ReactNode
  content: ReactNode
  positioning?: Positioning
  relationship?: 'label' | 'description' | 'inaccessible'
  withArrow?: boolean
}) {
  return (
    <TooltipRoot>
      <TooltipTrigger
        asChild
        aria-label={relationship === 'label' && typeof content === 'string' ? content : undefined}
      >
        {asTrigger(children)}
      </TooltipTrigger>
      <TooltipContent side={sideFor(positioning)} collisionPadding={8}>
        {content}
      </TooltipContent>
    </TooltipRoot>
  )
}

type CheckedValues = Record<string, string[]>
const MenuContext = createContext<{
  checked?: CheckedValues
  onChange?: (event: null, data: { name: string; checkedItems: string[] }) => void
}>({})

export function Menu({
  checkedValues,
  onCheckedValueChange,
  ...props
}: ComponentProps<typeof DropdownMenu> & {
  checkedValues?: CheckedValues
  onCheckedValueChange?: (event: null, data: { name: string; checkedItems: string[] }) => void
}) {
  return (
    <MenuContext.Provider value={{ checked: checkedValues, onChange: onCheckedValueChange }}>
      <DropdownMenu modal={false} {...props} />
    </MenuContext.Provider>
  )
}

export function MenuTrigger({ children }: TriggerProps) {
  return <DropdownMenuTrigger asChild>{asTrigger(children)}</DropdownMenuTrigger>
}

export function MenuPopover({ className, ...props }: ComponentProps<typeof DropdownMenuContent>) {
  return (
    <DropdownMenuContent
      align="end"
      collisionPadding={8}
      {...props}
      className={cn('data-[state=closed]:hidden', className)}
    />
  )
}

export function MenuList({ children, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div role="group" {...props}>
      {children}
    </div>
  )
}

export function MenuItem({
  icon,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuItem> & { icon?: ReactNode }) {
  return (
    <DropdownMenuItem {...props}>
      {icon}
      {children}
    </DropdownMenuItem>
  )
}

export function MenuRadioGroup({ name, children }: { name: string; children: ReactNode }) {
  const { checked, onChange } = useContext(MenuContext)
  return (
    <DropdownMenuRadioGroup
      value={checked?.[name]?.[0]}
      onValueChange={(next) => onChange?.(null, { name, checkedItems: [next] })}
    >
      {children}
    </DropdownMenuRadioGroup>
  )
}

export { DropdownMenuRadioItem as MenuItemRadio }
