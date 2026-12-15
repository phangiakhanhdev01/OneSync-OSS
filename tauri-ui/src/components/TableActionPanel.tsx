import type { ReactElement, ReactNode } from 'react'
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Popover,
  PopoverSurface,
  PopoverTrigger,
} from '@/components/primitives'
import { X as DismissRegular } from 'lucide-react'
import './TableActionPanel.css'

type TableActionPanelProps = {
  active?: boolean
  children: (close: () => void) => ReactNode
  closeLabel: string
  compact: boolean
  icon: ReactElement
  iconOnly?: boolean
  kind: 'filter' | 'sort'
  label: string
  panelSize?: 'default' | 'field'
  onOpenChange: (open: boolean) => void
  open: boolean
  actions?: (close: () => void) => ReactNode
}

export default function TableActionPanel({
  active,
  actions,
  children,
  closeLabel,
  compact,
  icon,
  iconOnly,
  kind,
  label,
  panelSize = 'default',
  onOpenChange,
  open,
}: TableActionPanelProps) {
  const close = () => onOpenChange(false)
  const trigger = (
    <Button
      appearance="secondary"
      className="onesync-table-action-panel__trigger"
      icon={icon}
      aria-pressed={active}
      aria-label={iconOnly ? label : undefined}
      title={iconOnly ? label : undefined}
    >
      {iconOnly ? undefined : label}
    </Button>
  )
  const panelClassName = [
    'onesync-table-action-panel__surface',
    `onesync-table-action-panel__surface--${kind}`,
    panelSize === 'field' ? 'onesync-table-action-panel__surface--field' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const compactPanelClassName = compact ? 'onesync-table-action-panel__surface--compact' : ''

  if (compact) {
    return (
      <div className="onesync-table-action-panel" data-compact="true">
        <Dialog open={open} onOpenChange={(_, data) => onOpenChange(data.open)}>
          <DialogTrigger>{trigger}</DialogTrigger>
          <DialogSurface
            className={`${panelClassName} ${compactPanelClassName} onesync-table-action-panel__dialog`}
          >
            <DialogBody>
              <div className="onesync-dialog-title-row onesync-table-action-panel__title-row">
                <DialogTitle
                  action={
                    <Button
                      appearance="subtle"
                      className="onesync-dialog-close-button onesync-touch-target"
                      icon={<DismissRegular />}
                      aria-label={closeLabel}
                      onClick={close}
                    />
                  }
                >
                  {label}
                </DialogTitle>
              </div>
              <DialogContent className="onesync-table-action-panel__content">
                {children(close)}
              </DialogContent>
              {actions && <DialogActions>{actions(close)}</DialogActions>}
            </DialogBody>
          </DialogSurface>
        </Dialog>
      </div>
    )
  }

  return (
    <div className="onesync-table-action-panel" data-compact="false">
      <Popover
        withArrow
        open={open}
        positioning="below-start"
        onOpenChange={(_, data) => onOpenChange(data.open)}
      >
        <PopoverTrigger disableButtonEnhancement>{trigger}</PopoverTrigger>
        <PopoverSurface
          className={`${panelClassName} onesync-table-action-panel__popover`}
          aria-label={label}
        >
          <div className="onesync-table-action-panel__content">{children(close)}</div>
          {actions && <div className="onesync-table-action-panel__actions">{actions(close)}</div>}
        </PopoverSurface>
      </Popover>
    </div>
  )
}
