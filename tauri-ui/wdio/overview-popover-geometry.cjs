const COLLISION_PADDING = 8
const SIDE_OFFSET = 6
const PIXEL_TOLERANCE = 1

function overviewPopoverPlacementError(layout) {
  if (
    layout.top < layout.visualTop - PIXEL_TOLERANCE ||
    layout.bottom > layout.visualBottom + PIXEL_TOLERANCE
  ) {
    return 'Popover is clipped vertically'
  }

  // Radix reserves the side offset plus the arrow height, not just the collision padding.
  const required = layout.requiredHeight + SIDE_OFFSET + layout.arrowHeight
  const above = layout.triggerTop - layout.visualTop - COLLISION_PADDING
  const below = layout.visualBottom - layout.triggerBottom - COLLISION_PADDING
  const expectedSide = below >= required || below >= above ? 'bottom' : 'top'
  if (expectedSide === 'bottom') {
    if (layout.side !== 'bottom' || layout.top < layout.triggerBottom - PIXEL_TOLERANCE) {
      return 'Expected the popover below the trigger'
    }
  } else if (layout.side !== 'top' || layout.bottom > layout.triggerTop + PIXEL_TOLERANCE) {
    return 'Expected the popover above the trigger'
  }

  return null
}

module.exports = { overviewPopoverPlacementError }
