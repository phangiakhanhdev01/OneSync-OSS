import { X as DismissRegular } from 'lucide-react'
import type { ReactNode } from 'react'
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
} from '@/components/primitives'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'

export function RemoteDialog({
  open,
  onOpenChange,
  title,
  closeLabel = 'Close dialog',
  children,
  actions,
  className,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  closeLabel?: string
  children: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <Dialog open={open} onOpenChange={(_, data) => onOpenChange(data.open)}>
      <DialogSurface className={['remote-dialog', className].filter(Boolean).join(' ')}>
        <DialogBody>
          <div className="onesync-dialog-title-row remote-dialog-title-row">
            <DialogTitle
              action={
                <Button
                  appearance="subtle"
                  icon={<DismissRegular />}
                  className="onesync-dialog-close-button remote-dialog-close onesync-touch-target"
                  aria-label={closeLabel}
                  onClick={() => onOpenChange(false)}
                />
              }
            >
              {title}
            </DialogTitle>
          </div>
          <DialogContent>{children}</DialogContent>
          {actions && <DialogActions>{actions}</DialogActions>}
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}

export function EmptyState({
  title,
  description,
  icon,
}: {
  title: string
  description?: string
  icon?: ReactNode
}) {
  return (
    <Empty className="remote-empty-state" role="status">
      <EmptyHeader className="contents">
        {icon && (
          <EmptyMedia variant="icon" className="remote-empty-state__icon mb-0" aria-hidden="true">
            {icon}
          </EmptyMedia>
        )}
        <EmptyTitle className="text-sm font-semibold tracking-normal">{title}</EmptyTitle>
        {description && (
          <EmptyDescription className="remote-secondary-copy">{description}</EmptyDescription>
        )}
      </EmptyHeader>
    </Empty>
  )
}

export function SectionHeading({
  children,
  actions,
}: {
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="remote-section-heading">
      <h2>{children}</h2>
      {actions && <div className="remote-section-actions">{actions}</div>}
    </div>
  )
}
