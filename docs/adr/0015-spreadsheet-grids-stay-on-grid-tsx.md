---
status: proposed
---

# Spreadsheet grids stay on Grid.tsx

`Grid.tsx` is the spreadsheet on the Songs page's edit mode and a setlist's page (docs/adr/0009). A spike asked whether React Aria Components' (`react-aria-components`; RAC) `Table` can carry its behaviour so the grid can be rebuilt on it. The answer is that RAC `Table` can carry the editing with extra key handling, but it replaces too little and adds limits. The spike recommends keeping `Grid.tsx`. The spike code and browser drivers are on the throwaway branch `prototype/rac-table-spike`; they do not land.

## What the spike tested

A throwaway route rendered the setlist page's seven columns (`#`, `Song`, `Artist`, `Key`, `BPM`, `Length`, `Notes`) plus the drag handle and row actions in RAC `Table`. It had editable text (`BPM`, `Notes`) and choice (`Song`, `Key`) columns using the real `CellEditor` from `Grid.tsx`, `Alt+ArrowUp`/`Alt+ArrowDown` row move and pointer drag. Two Chromium drivers drove it with RAC's default `keyboardNavigationBehavior="arrow"` and with `"tab"`.

## What worked

With `keyboardNavigationBehavior="tab"`: cell arrows; read-only cells take focus; type-to-edit; Enter and F2 start an edit; ArrowLeft/ArrowRight move the text caret; ArrowUp/ArrowDown pick a choice; Enter, Tab, Shift+Enter and Shift+Tab save and move; Escape cancels and returns focus to the cell; Delete clears; Ctrl+Delete removes a row; Alt+ArrowUp/Down moves a row and focus follows; double-click edits; a mouse click picks a choice; clicking away saves; mouse and emulated touch drag reorder; Tab and Shift+Tab leave the grid at its ends.

## Key handling that had to be stopped

- With the default `keyboardNavigationBehavior="arrow"`, `useGridCell`'s capture-phase `onKeyDownCapture` takes ArrowLeft, ArrowRight, ArrowUp and ArrowDown before the editor sees them. Focus moves to the neighbour cell and its blur saves the edit. An editor's `stopPropagation` runs too late. Setting the public `keyboardNavigationBehavior="tab"` prop removes that handler.
- A capture-phase handler above the table takes type-to-edit, Enter, F2, Delete, Tab, Shift+Tab, Alt+ArrowUp/Down and Ctrl+Delete through `grid-keys.ts`.
- Type-ahead: RAC `Table` 1.22.1 removes `disallowTypeAhead` before it calls `useTable`, so passing the prop has no effect; a letter on a read-only cell jumps to another row. The handler above the table swallows printable keys on read-only cells.
- `Grid.tsx`'s `CellEditor` stops every key at its input, so Home and End move the caret in both modes, and it handles Enter, Tab and Escape itself.

## Grid features with no RAC place

- No keyboard-excluded column: the drag handle and row actions are ordinary cells, so arrows, Home and End reach them. `Grid.tsx` keeps them outside the grid.
- No focused-cell prop: focus after save, cancel and row move is moved by a DOM query in a `requestAnimationFrame`. RAC replaces the cell ref map with a lookup, not removes it.
- Grid edges: ArrowUp from the first row focuses the header, and ArrowLeft past the first cell focuses the row. `Grid.tsx` stops at its edge cells.
- RAC caches a rendered row by its item, so editing state must be listed in `TableBody`'s `dependencies`.
- Edit state, pending-save display, the per-cell save queue and the draft new row have no RAC equivalent and stay in app code.

## Not tested

Draft new row, pending-save display and save order, single click on the focused cell to edit, Ctrl+arrow jumps, screen reader output and real devices. Touch drag used Chromium's touch emulation.

## Recommendation

Keep `Grid.tsx`. RAC `Table` can carry the editing with `keyboardNavigationBehavior="tab"` and a capture handler above the table, but it replaces only the active-cell state, `tabIndex` and arrow movement. It adds the limits above and does not remove the cell lookup, so a rebuild would move complexity without removing it.
