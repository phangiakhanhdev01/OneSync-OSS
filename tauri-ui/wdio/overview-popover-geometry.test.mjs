// @vitest-environment node
import { expect, test } from 'vitest'
import geometry from './overview-popover-geometry.cjs'

const { overviewPopoverPlacementError } = geometry
const ciLayout = {
  visualTop: 0,
  visualBottom: 780,
  triggerTop: 649,
  triggerBottom: 689,
  top: 558,
  bottom: 638,
  height: 80,
  requiredHeight: 80,
  arrowHeight: 5,
  side: 'top',
}

test('allows the CI popover above the trigger when its arrow and gap do not fit below', () => {
  expect(overviewPopoverPlacementError(ciLayout)).toBeNull()
})

test('still requires below when the full popover, offset and arrow fit', () => {
  expect(overviewPopoverPlacementError({ ...ciLayout, visualBottom: 810 })).toMatch(/below/)
  expect(
    overviewPopoverPlacementError({
      ...ciLayout,
      visualBottom: 810,
      top: 700,
      bottom: 780,
      side: 'bottom',
    }),
  ).toBeNull()
})

test('does not accept a clipped or detached-side popover', () => {
  expect(overviewPopoverPlacementError({ ...ciLayout, top: -2 })).toMatch(/clipped/)
  expect(overviewPopoverPlacementError({ ...ciLayout, side: 'bottom' })).toMatch(/above/)
})

test('uses the full text height when the popover content can scroll', () => {
  expect(
    overviewPopoverPlacementError({ ...ciLayout, visualBottom: 810, requiredHeight: 104 }),
  ).toBeNull()
})
