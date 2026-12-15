import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { FieldError, FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field'
import { cn } from '@/lib/utils'

const filterGrid = 'onesync-history-filter-grid'

export function HistoryFilterLayout({
  className,
  dateLabel,
  dates,
  scope,
  advancedLabel,
  advancedCount,
  advanced,
  advancedError,
  feedback,
}: {
  className?: string
  dateLabel: string
  dates: ReactNode
  scope: ReactNode
  advancedLabel: string
  advancedCount: number
  advanced: ReactNode
  advancedError?: string
  feedback?: ReactNode
}) {
  const [advancedOpen, setAdvancedOpen] = useState(advancedCount > 0)

  return (
    <FieldGroup className={cn('onesync-history-filter-fields min-w-0 gap-3', className)}>
      <FieldSet className="min-w-0">
        <FieldLegend variant="label" className="mb-1.5">
          {dateLabel}
        </FieldLegend>
        <div className={filterGrid}>{dates}</div>
      </FieldSet>
      <div className={filterGrid}>{scope}</div>
      <Collapsible
        open={advancedOpen}
        onOpenChange={setAdvancedOpen}
        className="min-w-0 border-t pt-2"
      >
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="group/filter-disclosure w-full justify-start"
          >
            {advancedLabel}
            {advancedCount > 0 && (
              <Badge variant="secondary" aria-hidden="true">
                {advancedCount}
              </Badge>
            )}
            <ChevronDown
              aria-hidden="true"
              className="ms-auto size-4 transition-transform group-aria-expanded/filter-disclosure:rotate-180 motion-reduce:transition-none"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className={cn(filterGrid, 'pt-2')}>{advanced}</div>
        </CollapsibleContent>
        {!advancedOpen && advancedError && (
          <FieldError className="mt-2">{advancedError}</FieldError>
        )}
      </Collapsible>
      {feedback}
    </FieldGroup>
  )
}
