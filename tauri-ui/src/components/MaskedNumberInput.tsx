import { useMemo, useState } from 'react'
import { maskitoTransform } from '@maskito/core'
import { maskitoNumber, maskitoWithNumberDefaults } from '@maskito/kit'
import { useMaskito } from '@maskito/react'
import { Input, type InputProps } from './primitives'
import type { MaskedInputState } from './MaskedDateInput'

type Props = Omit<InputProps, 'value' | 'onChange' | 'onInput' | 'type' | 'ref' | 'min' | 'max'> & {
  locale: string
  value: string
  onValueChange: (value: string, state: MaskedInputState) => void
  precision?: number
  min?: number
  max?: number
}

export function MaskedNumberInput({
  locale,
  value,
  onValueChange,
  precision,
  min,
  max,
  onPaste,
  ...props
}: Props) {
  const { symbols, options } = useMemo(() => {
    // The mask formats digits, but never rounds or clamps them. Business
    // constraints are evaluated separately so an invalid filter cannot broaden.
    const params = { locale, maximumFractionDigits: Infinity, minusSign: '-' }
    return { symbols: maskitoWithNumberDefaults(params), options: maskitoNumber(params) }
  }, [locale])
  const mask = useMaskito({ options })
  const toDisplay = (text: string) =>
    /^-?\d+(?:\.\d+)?$/.test(text)
      ? maskitoTransform(text.replace('.', symbols.decimalSeparator), options)
      : text
  const [edit, setEdit] = useState(() => ({
    locale,
    source: value,
    display: toDisplay(value),
    sent: value,
  }))
  if (edit.source !== value || edit.locale !== locale) {
    setEdit({
      locale,
      source: value,
      sent: value,
      display: edit.locale === locale && edit.sent === value ? edit.display : toDisplay(value),
    })
  }

  function publish(display: string) {
    const ungrouped = symbols.thousandSeparator
      ? display.replaceAll(symbols.thousandSeparator, '')
      : display
    const unlocalized = ungrouped.replace(symbols.decimalSeparator, '.').replace(/^[−-]/, '-')
    const numeric = /^-?\.\d/.test(unlocalized) ? unlocalized.replace('.', '0.') : unlocalized
    const number = Number(numeric)
    let state: MaskedInputState = 'valid'
    if (!display) state = 'empty'
    else if (/^-?(?:\d*\.)?$/.test(numeric)) state = 'incomplete'
    else if (
      !/^-?\d+(?:\.\d+)?$/.test(numeric) ||
      !Number.isFinite(number) ||
      (precision !== undefined && (numeric.split('.')[1]?.length ?? 0) > precision) ||
      (min !== undefined && number < min) ||
      (max !== undefined && number > max)
    )
      state = 'invalid'
    const next = state === 'valid' ? numeric : display
    setEdit({ locale, source: value, display, sent: next })
    onValueChange(next, state)
  }

  return (
    <Input
      {...props}
      ref={mask}
      type="text"
      inputMode={precision === 0 ? 'numeric' : 'decimal'}
      value={edit.display}
      onInput={(event) => publish(event.currentTarget.value)}
      onPaste={(event) => {
        onPaste?.(event)
        if (event.defaultPrevented) return
        const text = event.clipboardData.getData('text').trim()
        const ungrouped = symbols.thousandSeparator
          ? text.replaceAll(symbols.thousandSeparator, '')
          : text
        const normalized = ungrouped.replace(symbols.decimalSeparator, '.').replace(/^−/, '-')
        // Do not let the mask silently turn pasted scientific notation or
        // other nonnumeric text into a different filter value.
        if (!text || /^-?\d*(?:\.\d*)?$/.test(normalized)) return
        event.preventDefault()
        const input = event.currentTarget
        const start = input.selectionStart ?? input.value.length
        const end = input.selectionEnd ?? start
        publish(input.value.slice(0, start) + text + input.value.slice(end))
      }}
    />
  )
}
