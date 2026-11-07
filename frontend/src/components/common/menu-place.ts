// Where a row's action menu opens (ActionMenu): below its button and aligned to the button's
// start, unless that runs past the viewport. Then it aligns to the button's end, flips above the
// button, or, with room on neither side, sits against the viewport's bottom edge (the menu
// scrolls inside itself past the viewport's height).

export interface Box {
  top: number
  bottom: number
  left: number
  right: number
}

/** The gap between the button and the menu, and the menu's least distance from the viewport's edges. */
export const MENU_GAP = 4
export const MENU_EDGE = 8

export function placeMenu(button: Box, menu: { width: number; height: number }, viewport: { width: number; height: number }): { top: number; left: number } {
  let left = button.left
  if (left + menu.width > viewport.width - MENU_EDGE) left = button.right - menu.width
  left = Math.max(MENU_EDGE, Math.min(left, viewport.width - MENU_EDGE - menu.width))

  const below = button.bottom + MENU_GAP
  const above = button.top - MENU_GAP - menu.height
  let top = below
  if (below + menu.height > viewport.height - MENU_EDGE) top = above >= MENU_EDGE ? above : Math.max(MENU_EDGE, viewport.height - MENU_EDGE - menu.height)
  return { top, left }
}
