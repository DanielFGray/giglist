import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react"
import { errorMessage } from "./form"
import { finishDirection, navigate, step, type Direction } from "./grid-keys"
import { usePointerDrag, type Point } from "./pointer-drag"

/** One suggestion of a choice column: the value it saves, and what the list shows. */
export type Choice = { readonly value: string; readonly label: string; readonly hint?: string }

/**
 * How a column edits. Every editor saves a string; "" means the cell was
 * cleared, and the column's `save` decides what that means (inherit, unset,
 * or refuse with an error).
 */
export type ColumnEdit<R> = {
  /** The text an edit starts from. */
  readonly text: (row: R) => string
  /** Resolves once the server holds the value; the grid shows the typed value until the page renders a new row object. */
  readonly save: (row: R, value: string) => Promise<void>
} & (
  | { readonly kind: "text"; readonly inputMode?: "text" | "numeric" | "decimal"; readonly placeholder?: string }
  | { readonly kind: "choice"; readonly choices: (query: string) => ReadonlyArray<Choice> }
)

export type GridColumn<R> = {
  readonly key: string
  readonly label: string
  readonly width?: string
  readonly align?: "left" | "right"
  readonly view: (row: R) => ReactNode
  /** Absent for a read-only column, which focus still visits. */
  readonly edit?: ColumnEdit<R>
}

/** The empty last row, where typing in `column` adds a row. */
export type NewRow<R> = {
  readonly column: string
  readonly placeholder: string
  /** Resolves to the new row once the page holds it. */
  readonly create: (value: string) => Promise<R>
}

const NEW = "\u0000new"
const DRAFT = "\u0000draft"

/** The focused cell by row key, and the row's index when it was focused, for when that row leaves. */
type Active = { readonly row: string; readonly col: string; readonly index: number }
type Editing = { readonly text: string | null }

/**
 * A cell's last save: the editor text (`value`), how it reads (`shown`), and
 * the row object it saved over (`from`; none for the edit that makes a new
 * row). The cell shows `shown` while the save runs, and after it settles for
 * as long as the page still renders `from`: the page's refresh can render
 * after the save resolves. `save` numbers the save, so only the latest save
 * to a cell changes its entry.
 */
type Pending<R> = {
  readonly value: string
  readonly shown: string
  readonly from: R | undefined
  readonly saving: boolean
  readonly save: number
}

/**
 * A spreadsheet: arrows and Tab move between cells, typing edits, Enter saves
 * and moves down (see `grid-keys.ts` for the keys). Each saved cell calls its
 * column's `save` and shows what was typed until the page renders the saved
 * row, marked `aria-busy` while the save runs. The rows are shown in the order
 * given.
 */
export function Grid<R>({
  label,
  rows,
  rowKey,
  columns,
  newRow,
  onMoveRow,
  onDeleteRow,
  actions,
  pwid,
}: {
  label: string
  rows: ReadonlyArray<R>
  rowKey: (row: R) => string
  columns: ReadonlyArray<GridColumn<R>>
  newRow?: NewRow<R>
  /** Puts a row at an index; turns on Alt+Up/Down and drag handles. */
  onMoveRow?: (key: string, index: number) => void
  /** Removes a row; turns on Ctrl+Delete. */
  onDeleteRow?: (key: string) => void
  /** Buttons at the end of each row, outside the keyboard grid. */
  actions?: (row: R) => ReactNode
  pwid: string
}) {
  /*
   * A value typed in the new row becomes a draft row at once, so Tab moves
   * along it while `create` runs, and typing lands where the person looks. A
   * cell saved in a draft waits on the draft's `create`. Once the page holds
   * the row, it renders under the draft's React key, so an editor open in it
   * keeps its text.
   */
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string | null>>(new Map())
  const creating = useRef(new Map<string, Promise<R>>())
  const draftCount = useRef(0)
  const saveCount = useRef(0)
  /**
   * One save at a time per cell: the edits a person makes in order must reach
   * the server in that order. Two saves of one cell run on the server at once
   * otherwise, and the earlier one can commit last — typing an override, then
   * clearing it while the typed save is still in flight, leaves the typed
   * value in the row.
   */
  const saveChain = useRef(new Map<string, Promise<unknown>>())
  const rowKeys = rows.map(rowKey)
  const arrived = (draft: string) => {
    const created = drafts.get(draft)
    return created !== undefined && created !== null && rowKeys.includes(created) ? created : null
  }
  const waiting = [...drafts.keys()].filter((draft) => arrived(draft) === null)
  const draftOf = new Map(
    [...drafts.keys()].flatMap((draft): ReadonlyArray<readonly [string, string]> => {
      const created = arrived(draft)
      return created === null ? [] : [[created, draft]]
    }),
  )
  const isDraft = (key: string) => drafts.has(key)
  /** A row keeps its draft's identity, for React and for the value shown while a save runs. */
  const identity = (key: string) => draftOf.get(key) ?? key

  const keys = [...rowKeys, ...waiting, ...(newRow ? [NEW] : [])]
  const size = { rows: keys.length, cols: columns.length }
  const [active, setActive] = useState<Active>({ row: keys[0] ?? NEW, col: columns[0]!.key, index: 0 })
  const [editing, setEditing] = useState<Editing | null>(null)
  const [pending, setPending] = useState<ReadonlyMap<string, Pending<R>>>(new Map())
  const [error, setError] = useState<string | null>(null)
  const cells = useRef(new Map<string, HTMLTableCellElement>())
  const ownsFocus = useRef(false)
  const body = useRef<HTMLTableSectionElement>(null)
  /** The row held by its handle, and the index it would take if dropped now. */
  const [held, setHeld] = useState<{ readonly key: string; readonly to: number } | null>(null)
  // A row removed while held (another member deleted it) takes its handle away, so its drop never comes.
  const lifted = held !== null && rowKeys.includes(held.key) ? held : null

  // A focused draft whose row arrived is that row.
  const activeRow = (isDraft(active.row) ? arrived(active.row) : null) ?? active.row
  // A row that left (deleted, or filtered out) gives its place to the row now there.
  const found = keys.indexOf(activeRow)
  const rowIndex = found >= 0 ? found : active.index
  // A focused row that moved (Alt+arrows, or another person's edit) takes its new index with it.
  if (found >= 0 && found !== active.index) setActive({ ...active, index: found })
  const colIndex = Math.max(columns.findIndex((column) => column.key === active.col), 0)
  const current = { row: Math.min(rowIndex, size.rows - 1), col: colIndex }
  const activeId = cellId(keys[current.row] ?? NEW, columns[current.col]!.key)

  // Keyboard focus follows the active cell, but only once the person is working in the grid.
  useEffect(() => {
    if (editing === null && ownsFocus.current) cells.current.get(activeId)?.focus()
  }, [activeId, editing])

  const goTo = (cell: { row: number; col: number }) => {
    setActive({ row: keys[cell.row] ?? NEW, col: columns[cell.col]!.key, index: cell.row })
    // Focus moves with the state, at once: the focus effect runs after a render,
    // and a keystroke that arrives in between would land on the cell the state
    // just left.
    cells.current.get(cellId(keys[cell.row] ?? NEW, columns[cell.col]!.key))?.focus()
  }

  const rowAt = (key: string) => rows.find((row) => rowKey(row) === key)

  /**
   * Shows a cell's save, as described at `Pending`. `saving` resolves with the
   * row object the save wrote over. A failed save stops showing at once: the
   * error banner explains it.
   */
  const showUntil = (id: string, value: string, shown: string, saving: Promise<R | undefined>) => {
    const save = saveCount.current++
    const settle = (next: (map: Map<string, Pending<R>>) => void) =>
      setPending((map) => {
        if (map.get(id)?.save !== save) return map
        const copy = new Map(map)
        next(copy)
        return copy
      })
    setPending((map) => new Map(map).set(id, { value, shown, from: undefined, saving: true, save }))
    saving.then(
      (from) => settle((map) => map.set(id, { value, shown, from, saving: false, save })),
      (e: unknown) => {
        setError(errorMessage(e))
        settle((map) => map.delete(id))
      },
    )
  }

  /**
   * Saves one cell, shows the typed value until the page renders the saved
   * row, then moves on. A value equal to the stored one is not saved: the
   * edit only moves.
   */
  const commit = (key: string, column: GridColumn<R>, value: string, shown: string, direction: Direction) => {
    setEditing(null)
    ownsFocus.current = true
    const from = { row: keys.indexOf(key), col: columns.indexOf(column) }
    const row = rowAt(key)
    // A cell still waiting for the page to reload its row holds what was typed
    // last; the row object is older, so comparing against it would drop an edit
    // that undoes the previous one (type 87, then Delete before the reload).
    const awaiting = pending.get(cellId(identity(key), column.key))
    const stored = awaiting ? awaiting.value : row !== undefined && column.edit ? column.edit.text(row) : ""
    if (value === stored) return goTo(step(from, direction, size))
    setError(null)
    if (key === NEW && newRow) return startDraft(newRow, column, value, shown, direction, from)
    const saved = row !== undefined ? Promise.resolve(row) : creating.current.get(key)
    if (saved && column.edit) {
      const edit = column.edit
      const id = cellId(identity(key), column.key)
      const prior = saveChain.current.get(id) ?? Promise.resolve()
      const save = prior.catch(() => undefined).then(() => saved.then((target) => edit.save(target, value).then(() => target)))
      saveChain.current.set(id, save.catch(() => undefined))
      showUntil(id, value, shown, save)
    }
    goTo(step(from, direction, size))
  }

  /** Enter in the new row stays there for the next one; Tab goes on along the draft. */
  const startDraft = (
    newRow: NewRow<R>,
    column: GridColumn<R>,
    value: string,
    shown: string,
    direction: Direction,
    from: { row: number; col: number },
  ) => {
    const draft = `${DRAFT}${draftCount.current++}`
    const created = newRow.create(value)
    creating.current.set(draft, created)
    setDrafts((map) => new Map(map).set(draft, null))
    if (direction === "next") setActive({ row: draft, col: columns[from.col + 1]?.key ?? column.key, index: from.row })
    else goTo(step(from, direction, size))
    showUntil(
      cellId(draft, column.key),
      value,
      shown,
      created.then(
        (row) => {
          setDrafts((map) => new Map(map).set(draft, rowKey(row)))
          return undefined
        },
        (e: unknown) => {
          // A draft whose row was never made leaves, and the edits waiting on it fail with it.
          setDrafts((map) => {
            const next = new Map(map)
            next.delete(draft)
            return next
          })
          throw e
        },
      ),
    )
  }

  const editable = (key: string, column: GridColumn<R>) =>
    key === NEW ? newRow?.column === column.key : column.edit !== undefined

  /**
   * The index of the placed row level with `y`, clamped to the first and last
   * one. Only height counts: a thumb on the handle drifts sideways off the
   * table. Placed rows come first in `keys`, so their index is their place.
   */
  const rowIndexAt = (y: number) => {
    const placed = [...(body.current?.querySelectorAll<HTMLElement>("tr[data-row-key]") ?? [])]
    const at = placed.findIndex((row) => y < row.getBoundingClientRect().bottom)
    return at < 0 ? placed.length - 1 : at
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    // Keys from an editor or a row button are theirs, not the grid's.
    if (editing !== null) return
    // The key belongs to the cell that holds focus. A click focuses a cell
    // natively, but the render that moves `active` may not have run yet, so the
    // state can still name the previous cell — a Delete read from it would
    // clear the wrong cell, or none. Find the focused cell among the grid's.
    let focused: { readonly row: string; readonly col: number; readonly index: number } | undefined
    for (let index = 0; index < keys.length && focused === undefined; index++) {
      const col = columns.findIndex((column) => cells.current.get(cellId(keys[index]!, column.key)) === event.target)
      if (col >= 0) focused = { row: keys[index]!, col, index }
    }
    if (focused === undefined) return
    const id = cellId(focused.row, columns[focused.col]!.key)
    // Bring the state to the focused cell; the focus effect is catching up anyway.
    if (id !== activeId) setActive({ row: focused.row, col: columns[focused.col]!.key, index: focused.index })
    const intent = navigate({ row: focused.index, col: focused.col }, event, size)
    const key = focused.row
    const column = columns[focused.col]!
    switch (intent.kind) {
      case "none":
        return
      case "move":
        // Tab at either end of the grid leaves it, so the keyboard is never trapped.
        if (event.key === "Tab" && intent.to.row === current.row && intent.to.col === current.col) return
        goTo(intent.to)
        break
      case "edit":
        if (!editable(key, column)) return
        setEditing({ text: intent.text })
        break
      case "clear":
        if (key === NEW || !column.edit) return
        commit(key, column, "", "", "stay")
        break
      case "moveRow":
        if (!onMoveRow || key === NEW || isDraft(key)) return
        onMoveRow(key, Math.min(Math.max(current.row + intent.delta, 0), rows.length - 1))
        break
      case "deleteRow":
        if (!onDeleteRow || key === NEW || isDraft(key)) return
        onDeleteRow(key)
        break
    }
    event.preventDefault()
  }

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)]">
        <table
          role="grid"
          aria-label={label}
          aria-rowcount={size.rows + 1}
          data-pwid={pwid}
          onKeyDown={onKeyDown}
          onFocus={() => {
            ownsFocus.current = true
          }}
          className="w-full border-collapse text-sm"
        >
          <thead>
            <tr role="row" className="text-left text-xs uppercase tracking-wide text-zinc-500">
              {onMoveRow && <th aria-hidden className="w-6" />}
              {columns.map((column) => (
                <th
                  key={column.key}
                  role="columnheader"
                  style={{ width: column.width }}
                  className={`px-3 py-2 font-medium border-b border-[var(--color-border-subtle)] ${column.align === "right" ? "text-right" : ""}`}
                >
                  {column.label}
                </th>
              ))}
              {actions && <th aria-hidden className="border-b border-[var(--color-border-subtle)]" />}
            </tr>
          </thead>
          <tbody ref={body}>
            {keys.map((key, index) => {
              const row = rowAt(key)
              // The new row and draft rows have no place in the order yet, so they neither drag nor take drops.
              const fixed = key === NEW || isDraft(key)
              const from = lifted === null ? -1 : keys.indexOf(lifted.key)
              return (
                <tr
                  key={identity(key)}
                  role="row"
                  aria-rowindex={index + 2}
                  data-pwid={key === NEW ? "grid-new-row" : isDraft(key) ? "grid-draft-row" : "grid-row"}
                  data-row-key={fixed ? undefined : key}
                  className={`border-b border-[var(--color-border-subtle)] last:border-b-0 ${lifted?.key === key ? "opacity-50" : ""} ${
                    lifted === null || lifted.to !== index || from === index
                      ? ""
                      : // The line shows which side of the row the dropped row lands on.
                        from < index
                        ? "shadow-[inset_0_-2px_0_var(--color-amber-accent)]"
                        : "shadow-[inset_0_2px_0_var(--color-amber-accent)]"
                  }`}
                >
                  {onMoveRow &&
                    (fixed ? (
                      <td aria-hidden />
                    ) : (
                      <RowHandle
                        onDrag={(point) => setHeld({ key, to: rowIndexAt(point.y) })}
                        onDrop={(point) => {
                          setHeld(null)
                          if (point) onMoveRow(key, rowIndexAt(point.y))
                        }}
                      />
                    ))}
                  {columns.map((column) => {
                    const id = cellId(key, column.key)
                    const isActive = id === activeId
                    const isEditing = isActive && editing !== null
                    const entry = pending.get(cellId(identity(key), column.key))
                    const shown = entry !== undefined && (entry.saving || rowAt(key) === entry.from) ? entry.shown : undefined
                    const saving = entry?.saving === true
                    return (
                      <td
                        key={column.key}
                        id={`${pwid}-${id}`}
                        role="gridcell"
                        tabIndex={isActive && !isEditing ? 0 : -1}
                        aria-readonly={!editable(key, column)}
                        aria-busy={saving}
                        data-pwid={`cell-${column.key}`}
                        ref={(element) => {
                          if (element) cells.current.set(id, element)
                          else cells.current.delete(id)
                        }}
                        onMouseDown={() => {
                          ownsFocus.current = true
                        }}
                        onClick={() => {
                          if (isActive && !isEditing && editable(key, column)) setEditing({ text: null })
                          else setActive({ row: key, col: column.key, index })
                        }}
                        onDoubleClick={() => {
                          if (editable(key, column)) setEditing({ text: null })
                        }}
                        style={{ width: column.width }}
                        className={`relative px-3 py-1.5 h-9 outline-none whitespace-nowrap ${
                          column.align === "right" ? "text-right tabular-nums" : ""
                        } ${isActive ? "ring-2 ring-inset ring-[var(--color-amber-accent)]" : ""}`}
                      >
                        {isEditing ? (
                          <CellEditor
                            edit={key === NEW ? newRowEdit(columns, newRow) : column.edit}
                            initial={
                              editing.text ??
                              (shown !== undefined ? entry!.value : row !== undefined && column.edit ? column.edit.text(row) : "")
                            }
                            caretAtEnd={editing.text !== null}
                            onFinish={(value, shownText, direction) => commit(key, column, value, shownText, direction)}
                            onCancel={() => {
                              ownsFocus.current = true
                              setEditing(null)
                            }}
                          />
                        ) : shown !== undefined ? (
                          <span className="text-zinc-400">{shown}</span>
                        ) : row !== undefined ? (
                          column.view(row)
                        ) : key === NEW && newRow?.column === column.key ? (
                          <span className="text-zinc-600">{newRow.placeholder}</span>
                        ) : null}
                      </td>
                    )
                  })}
                  {actions && <td className="px-2 text-right whitespace-nowrap">{row !== undefined && actions(row)}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {error && (
        <div role="alert" data-pwid={`${pwid}-error`} className="text-sm text-red-400">
          {error}
        </div>
      )}
    </div>
  )
}

const cellId = (row: string, col: string) => `${row}:${col}`

/**
 * The grip at the start of a placed row. It is hidden from assistive
 * technology, because Alt+Up/Down moves a row from the keyboard.
 */
function RowHandle({ onDrag, onDrop }: { onDrag: (point: Point) => void; onDrop: (point: Point | null) => void }) {
  const { handlers } = usePointerDrag({ onDrag, onDrop })
  return (
    <td aria-hidden data-pwid="grid-drag" {...handlers} className="text-center text-zinc-600 select-none touch-none cursor-grab">
      ⋮⋮
    </td>
  )
}

/** The new row's editor is its column's, with `save` unused (the grid calls `create`). */
const newRowEdit = <R,>(columns: ReadonlyArray<GridColumn<R>>, newRow: NewRow<R> | undefined) =>
  columns.find((column) => column.key === newRow?.column)?.edit

/**
 * The input inside a cell being edited. Enter and Tab save and move, Escape
 * cancels, and leaving the cell (a click elsewhere) saves where it is. A
 * choice column lists its matches under the input, the best one marked:
 * arrows pick, and Enter or Tab saves the marked one.
 */
function CellEditor<R>({
  edit,
  initial,
  caretAtEnd,
  onFinish,
  onCancel,
}: {
  edit: ColumnEdit<R> | undefined
  initial: string
  caretAtEnd: boolean
  onFinish: (value: string, shown: string, direction: Direction) => void
  onCancel: () => void
}) {
  const [text, setText] = useState(initial)
  const [marked, setMarked] = useState(0)
  const finished = useRef(false)
  const input = useRef<HTMLInputElement>(null)

  useLayoutEffect(() => {
    const element = input.current
    if (!element) return
    element.focus()
    // Typing into a cell replaces its value, so the caret goes after the typed character; Enter selects the value to edit.
    if (caretAtEnd) element.setSelectionRange(element.value.length, element.value.length)
    else element.select()
  }, [caretAtEnd])

  const choices = edit?.kind === "choice" ? edit.choices(text) : []
  const markedChoice = choices[Math.min(marked, choices.length - 1)]

  const finish = (direction: Direction) => {
    if (finished.current) return
    if (edit?.kind === "choice") {
      // An emptied choice cell is cleared; text that matches nothing keeps the editor open.
      if (text.trim() === "") {
        finished.current = true
        onFinish("", "", direction)
      } else if (markedChoice) {
        finished.current = true
        onFinish(markedChoice.value, markedChoice.label, direction)
      }
      return
    }
    finished.current = true
    onFinish(text.trim(), text.trim(), direction)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
    if (event.key === "Escape") {
      event.preventDefault()
      finished.current = true
      onCancel()
      return
    }
    if (edit?.kind === "choice" && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault()
      const delta = event.key === "ArrowDown" ? 1 : -1
      setMarked((index) => Math.min(Math.max(index + delta, 0), Math.max(choices.length - 1, 0)))
      return
    }
    const direction = finishDirection(event)
    if (direction !== null) {
      event.preventDefault()
      finish(direction)
    }
  }

  const listId = useRef(`choices-${Math.random().toString(36).slice(2)}`).current
  return (
    <>
      <input
        ref={input}
        data-pwid="grid-editor"
        value={text}
        inputMode={edit?.kind === "text" ? edit.inputMode : undefined}
        placeholder={edit?.kind === "text" ? edit.placeholder : undefined}
        role={edit?.kind === "choice" ? "combobox" : undefined}
        aria-expanded={edit?.kind === "choice" ? choices.length > 0 : undefined}
        aria-controls={edit?.kind === "choice" ? listId : undefined}
        aria-activedescendant={markedChoice ? `${listId}-${markedChoice.value}` : undefined}
        onChange={(e) => {
          setText(e.target.value)
          setMarked(0)
        }}
        onKeyDown={onKeyDown}
        onBlur={() => finish("stay")}
        onClick={(e) => e.stopPropagation()}
        className="absolute inset-0 w-full bg-[var(--color-surface)] px-3 text-sm outline-none ring-2 ring-inset ring-[var(--color-amber-accent)]"
      />
      {edit?.kind === "choice" && <ChoiceList id={listId} anchor={input} choices={choices} marked={markedChoice} text={text} onPick={(choice) => {
        finished.current = true
        onFinish(choice.value, choice.label, "stay")
      }} />}
    </>
  )
}

/**
 * The matches under a choice editor. It is placed with fixed coordinates
 * because the grid scrolls sideways, and a scrolling box would clip it.
 */
function ChoiceList({
  id,
  anchor,
  choices,
  marked,
  text,
  onPick,
}: {
  id: string
  anchor: RefObject<HTMLInputElement | null>
  choices: ReadonlyArray<Choice>
  marked: Choice | undefined
  text: string
  onPick: (choice: Choice) => void
}) {
  const [place, setPlace] = useState<{ left: number; top: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const measure = () => {
      const rect = anchor.current?.getBoundingClientRect()
      if (rect) setPlace({ left: rect.left, top: rect.bottom, width: Math.max(rect.width, 240) })
    }
    measure()
    window.addEventListener("scroll", measure, true)
    window.addEventListener("resize", measure)
    return () => {
      window.removeEventListener("scroll", measure, true)
      window.removeEventListener("resize", measure)
    }
  }, [anchor])
  if (place === null || (choices.length === 0 && text.trim() === "")) return null
  return (
    <ul
      id={id}
      role="listbox"
      data-pwid="grid-choices"
      style={{ position: "fixed", left: place.left, top: place.top, width: place.width }}
      className="z-50 max-h-64 overflow-y-auto rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] py-1 shadow-lg"
    >
      {choices.length === 0 ? (
        <li className="px-3 py-1.5 text-zinc-500">No match for “{text}”</li>
      ) : (
        choices.map((choice) => (
          <li
            key={choice.value}
            id={`${id}-${choice.value}`}
            role="option"
            aria-selected={choice === marked}
            data-pwid="grid-choice"
            // Keep focus in the input, so its blur does not save before the pick.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation()
              onPick(choice)
            }}
            className={`flex justify-between gap-3 px-3 py-1.5 cursor-pointer ${
              choice === marked ? "bg-[var(--color-amber-accent)]/15 text-zinc-100" : "text-zinc-300"
            }`}
          >
            <span className="truncate">{choice.label}</span>
            {choice.hint && <span className="truncate text-zinc-500">{choice.hint}</span>}
          </li>
        ))
      )}
    </ul>
  )
}
