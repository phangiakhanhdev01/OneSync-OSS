// @vitest-environment node
import { expect, test } from 'vitest'
import geometry from './overview-popover-geometry.cjs'

const { overviewPopoverPlacementError, overviewTriggerIsStable } = geometry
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

const readyTrigger = {
  fileName: 'wdio-proof.txt',
  left: 26,
  right: 148,
  top: 684,
  bottom: 724,
  rowHeight: 151,
  viewportWidth: 320,
  viewportHeight: 780,
  safeTop: 172,
  safeBottom: 740,
  scrollTop: 380,
  chromeHidden: 'true',
  chromeIsMoving: false,
  centerHitsTrigger: true,
}

test('does not authorize a click on the first measurement or during compact chrome motion', () => {
  expect(overviewTriggerIsStable(null, readyTrigger)).toBe(false)
  expect(overviewTriggerIsStable(readyTrigger, { ...readyTrigger, chromeIsMoving: true })).toBe(
    false,
  )
  expect(overviewTriggerIsStable(readyTrigger, { ...readyTrigger, top: 671, bottom: 711 })).toBe(
    false,
  )
  expect(overviewTriggerIsStable(readyTrigger, { ...readyTrigger, chromeHidden: 'false' })).toBe(
    false,
  )
  expect(overviewTriggerIsStable(readyTrigger, { ...readyTrigger, scrollTop: 359 })).toBe(false)
})

test('waits for an unobstructed button inside its actual scroll region', () => {
  for (const changes of [
    { centerHitsTrigger: false },
    { top: 150, bottom: 190 },
    { top: 719, bottom: 759 },
  ]) {
    const sample = { ...readyTrigger, ...changes }
    expect(overviewTriggerIsStable(sample, sample)).toBe(false)
  }
  expect(overviewTriggerIsStable(readyTrigger, { ...readyTrigger, top: 684.125 })).toBe(true)
})
