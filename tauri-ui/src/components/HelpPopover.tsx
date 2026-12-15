import { Button, Popover, PopoverSurface, PopoverTrigger } from '@/components/primitives'
import { Info as InfoRegular } from 'lucide-react'

export default function HelpPopover({
  label,
  description,
  className,
}: {
  label: string
  description: string
  className?: string
}) {
  return (
    <Popover
      withArrow
      positioning={{
        position: 'below',
        align: 'start',
        fallbackPositions: ['above-start', 'below-end', 'above-end'],
      }}
    >
      <PopoverTrigger disableButtonEnhancement>
        <Button
          type="button"
          appearance="subtle"
          size="small"
          className={['onesync-help-button', className].filter(Boolean).join(' ')}
          icon={<InfoRegular />}
          aria-label={label}
          aria-haspopup="dialog"
        />
      </PopoverTrigger>
      <PopoverSurface
        className="onesync-help-popover"
        aria-label={label}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="onesync-help-scroll">{description}</div>
      </PopoverSurface>
    </Popover>
  )
}
