import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import HelpPopover from './HelpPopover'

afterEach(cleanup)

describe('HelpPopover', () => {
  it('opens wrapped help content from a labeled button', async () => {
    render(
      <HelpPopover
        label="Help for sync mode"
        description="One-way uses Source as the authority."
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Help for sync mode' }))

    expect(await screen.findByText('One-way uses Source as the authority.')).toBeTruthy()
  })
})
