import { createElement, useState } from "react"
import { usePointerDrag, type Point } from "./pointer-drag"

/** A row held by its handle, and the index it would take if dropped now. */
type Held = { readonly key: string; readonly to: number }

export type RowMark = {
  /** Classes that dim the held row or draw the line where the dropped row lands. */
  readonly className: string
  /** Data attributes that say the same for anything reading the row's state. */
  readonly attributes: {
    readonly "data-held"?: true
    readonly "data-drop-side"?: "before" | "after"
  }
}

/**
 * Row reordering for a list whose rows carry handles: a press on a handle
 * becomes a drag, the held row dims, and a line marks the row it would land
 * beside. `keys` are the placed row keys in order, `rows` finds their elements
 * in that same order, and `onMove` receives the key and its new index.
 */
export function useRowDrag({
  keys,
  onMove,
  rows,
}: {
  keys: ReadonlyArray<string>
  onMove?: (key: string, index: number) => void
  rows: () => ReadonlyArray<HTMLElement>
}) {
  const [held, setHeld] = useState<Held | null>(null)
  // A row removed while held (another member deleted it) takes its handle away, so its drop never comes.
  const lifted = held !== null && keys.includes(held.key) ? held : null

  /**
   * The index of the row level with `y`, clamped to the first and last one.
   * Only height counts: a thumb on the handle drifts sideways off the list.
   */
  const indexAt = (y: number) => {
    const placed = rows()
    const at = placed.findIndex((row) => y < row.getBoundingClientRect().bottom)
    return at < 0 ? placed.length - 1 : at
  }

  const handle = (key: string) => ({
    onDrag: (point: Point) => setHeld({ key, to: indexAt(point.y) }),
    onDrop: (point: Point | null) => {
      setHeld(null)
      if (point) onMove?.(key, indexAt(point.y))
    },
  })

  const mark = (key: string, index: number): RowMark => {
    if (lifted === null) return { className: "", attributes: {} }
    if (lifted.key === key) return { className: "opacity-50", attributes: { "data-held": true } }
    const from = keys.indexOf(lifted.key)
    if (lifted.to !== index || from === index) return { className: "", attributes: {} }
    const after = from < index
    return {
      // The line shows which side of the row the dropped row lands on.
      className: after
        ? "shadow-[inset_0_-2px_0_var(--color-amber-accent)]"
        : "shadow-[inset_0_2px_0_var(--color-amber-accent)]",
      attributes: { "data-drop-side": after ? "after" : "before" },
    }
  }

  return { handle, mark }
}

/**
 * The grip at the start of a row. It is hidden from assistive technology,
 * because a list has another way to move a row without a drag. `as` picks the
 * row's own element.
 */
export function RowHandle({
  as,
  pwid,
  className,
  onDrag,
  onDrop,
}: {
  as: "td" | "span"
  pwid: string
  className?: string
  onDrag: (point: Point) => void
  onDrop: (point: Point | null) => void
}) {
  const { handlers } = usePointerDrag({ onDrag, onDrop })
  return createElement(
    as,
    {
      "aria-hidden": true,
      "data-pwid": pwid,
      ...handlers,
      className: `cursor-grab select-none touch-none text-zinc-600 ${className ?? ""}`,
    },
    "⋮⋮",
  )
}
