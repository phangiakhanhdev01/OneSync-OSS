import { CircleHelp as QuestionCircleRegular } from 'lucide-react'
import { Button, Popover, PopoverTrigger, PopoverSurface, Text } from '@/components/primitives'

const viewportSafeOverlayPositioning = {
  position: 'below' as const,
  align: 'start' as const,
  fallbackPositions: ['above-start', 'below-end', 'above-end'] as (
    'above-start' | 'below-end' | 'above-end'
  )[],
  overflowBoundaryPadding: 8,
  autoSize: true,
}

export function HelpPopover({ label, description }: { label: string; description: string }) {
  return (
    <Popover withArrow openOnHover positioning={viewportSafeOverlayPositioning}>
      <PopoverTrigger disableButtonEnhancement>
        <Button
          appearance="subtle"
          className="remote-help-trigger"
          icon={<QuestionCircleRegular />}
          aria-label={label}
        />
      </PopoverTrigger>
      <PopoverSurface className="remote-help-surface">
        <div className="onesync-help-scroll">
          <Text>{description}</Text>
        </div>
      </PopoverSurface>
    </Popover>
  )
}
