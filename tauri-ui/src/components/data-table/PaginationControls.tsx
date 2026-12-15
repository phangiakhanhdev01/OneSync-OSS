import { MaskedNumberInput } from '@/components/MaskedNumberInput'
import { pageNumber } from '@/lib/input-validation'
import { useId, useState, type FormEvent } from 'react'
import { Button, Tooltip } from '@/components/primitives'
import { FieldError, FieldLabel } from '@/components/ui/field'
import { Pagination } from '@/components/ui/pagination'
import {
  CornerDownLeft as ArrowEnterRegular,
  ChevronsLeft as ChevronDoubleLeftRegular,
  ChevronsRight as ChevronDoubleRightRegular,
  ChevronLeft as ChevronLeftRegular,
  ChevronRight as ChevronRightRegular,
} from 'lucide-react'
import { t, type SupportedLocale } from '@/i18n'

type PaginationControlsProps = {
  ariaLabel: string
  currentPage: number
  disabled?: boolean
  formatLocale?: string | null
  locale: SupportedLocale
  onPageChange: (page: number) => void
  pageCount: number
  className?: string
}

export default function PaginationControls({
  ariaLabel,
  currentPage,
  disabled = false,
  formatLocale,
  locale,
  onPageChange,
  pageCount,
  className,
}: PaginationControlsProps) {
  const inputId = useId()
  const errorId = inputId + '-error'
  const totalId = `${inputId}-total`
  const lastPage = Number.isSafeInteger(pageCount) && pageCount > 0 ? pageCount : 1
  const normalizedCurrentPage = Number.isFinite(currentPage) ? Math.floor(currentPage) : 1
  const activePage = Math.min(Math.max(normalizedCurrentPage, 1), lastPage)
  const pageStateKey = `${activePage}:${lastPage}`
  const [pageDraftState, setPageDraftState] = useState({
    key: pageStateKey,
    value: String(activePage),
  })
  const pageDraft = pageDraftState.key === pageStateKey ? pageDraftState.value : String(activePage)

  const parsedPage = pageNumber(lastPage).safeParse(pageDraft)
  const showPageDraftError = !parsedPage.success
  const paginationLayoutClass =
    lastPage > 1 ? 'page-navigation--multi-page' : 'page-navigation--single-page'
  const controlsClassName = ['page-navigation', paginationLayoutClass, className]
    .filter(Boolean)
    .join(' ')

  function submitPage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || !parsedPage.success) return
    onPageChange(parsedPage.data)
  }

  return (
    <Pagination className={`m-0 w-auto ${controlsClassName}`} aria-label={ariaLabel}>
      <div className="page-navigation__edge-group page-navigation__edge-group--start">
        {lastPage > 1 && (
          <Tooltip withArrow content={t(locale, 'pagination.first_page')} relationship="label">
            <Button
              appearance="secondary"
              icon={<ChevronDoubleLeftRegular />}
              className="page-navigation__icon-button page-navigation__extreme-button page-navigation__first"
              aria-label={t(locale, 'pagination.first_page')}
              disabled={disabled || activePage <= 1}
              onClick={() => onPageChange(1)}
            />
          </Tooltip>
        )}
        <Tooltip withArrow content={t(locale, 'button.previous')} relationship="label">
          <Button
            appearance="secondary"
            icon={<ChevronLeftRegular />}
            className="page-navigation__icon-button page-navigation__previous"
            aria-label={t(locale, 'button.previous')}
            disabled={disabled || activePage <= 1}
            onClick={() => onPageChange(activePage - 1)}
          />
        </Tooltip>
      </div>
      {lastPage > 1 && (
        <form className="page-navigation__jump" onSubmit={submitPage}>
          <div className="page-navigation__jump-controls">
            <FieldLabel htmlFor={inputId}>{t(locale, 'pagination.page_label')}</FieldLabel>
            <MaskedNumberInput
              id={inputId}
              className="page-navigation__input"
              locale={formatLocale ?? Intl.NumberFormat().resolvedOptions().locale}
              precision={0}
              min={1}
              max={lastPage}
              aria-label={t(locale, 'pagination.page_number')}
              placeholder={t(locale, 'pagination.page_label')}
              aria-describedby={showPageDraftError ? totalId + ' ' + errorId : totalId}
              aria-invalid={showPageDraftError}
              disabled={disabled}
              value={pageDraft}
              onValueChange={(value) => setPageDraftState({ key: pageStateKey, value })}
              onBlur={() => {
                if (!disabled && parsedPage.success && parsedPage.data !== activePage)
                  onPageChange(parsedPage.data)
              }}
            />
            <span id={totalId} className="page-navigation__total">
              {t(locale, 'pagination.page_of_total', {
                total: lastPage.toLocaleString(formatLocale ?? undefined),
              })}
            </span>
            <Button
              type="submit"
              appearance="secondary"
              icon={<ArrowEnterRegular />}
              className="page-navigation__icon-button page-navigation__submit"
              aria-label={t(locale, 'pagination.go_to_page')}
              disabled={disabled || !parsedPage.success || parsedPage.data === activePage}
            />
          </div>
          {showPageDraftError && (
            <FieldError
              id={errorId}
              className="page-navigation__error"
              role="status"
              aria-live="polite"
            >
              {t(locale, 'pagination.invalid_page', {
                total: lastPage.toLocaleString(formatLocale ?? undefined),
              })}
            </FieldError>
          )}
        </form>
      )}
      <div className="page-navigation__edge-group page-navigation__edge-group--end">
        <Tooltip withArrow content={t(locale, 'button.next')} relationship="label">
          <Button
            appearance="secondary"
            icon={<ChevronRightRegular />}
            className="page-navigation__icon-button page-navigation__next"
            aria-label={t(locale, 'button.next')}
            disabled={disabled || activePage >= lastPage}
            onClick={() => onPageChange(activePage + 1)}
          />
        </Tooltip>
        {lastPage > 1 && (
          <Tooltip withArrow content={t(locale, 'pagination.last_page')} relationship="label">
            <Button
              appearance="secondary"
              icon={<ChevronDoubleRightRegular />}
              className="page-navigation__icon-button page-navigation__extreme-button page-navigation__last"
              aria-label={t(locale, 'pagination.last_page')}
              disabled={disabled || activePage >= lastPage}
              onClick={() => onPageChange(lastPage)}
            />
          </Tooltip>
        )}
      </div>
    </Pagination>
  )
}
