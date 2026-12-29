import { useId, useRef, type KeyboardEvent, type ReactNode } from "react"

/**
 * A button that opens a panel sliding in from the right edge, holding view settings.
 * The panel is a non-modal popover: the page behind stays usable, so a player sees
 * a setting take effect on the chart. Escape or a click outside closes it.
 * It stays the browser's native `popover=auto`, because React Aria's non-modal
 * Popover does not dismiss on a press outside it.
 */
export function SettingsPanel({
  pwid,
  title,
  className = "px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-sm text-zinc-300 cursor-pointer",
  children,
}: {
  pwid: string
  title: string
  /** The open button's classes, so it can match the buttons beside it. */
  className?: string
  children: ReactNode
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  // Escape closes the open popover; it must not also dismiss a dialog behind it.
  const keepEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && panel.current?.matches(":popover-open")) event.stopPropagation()
  }
  return (
    <>
      <button
        data-pwid={`${pwid}-open`}
        type="button"
        popoverTarget={id}
        onKeyDown={keepEscape}
        className={className}
      >
        {title}
      </button>
      <div
        ref={panel}
        id={id}
        data-pwid={pwid}
        popover="auto"
        onKeyDown={keepEscape}
        aria-label={title}
        className="fixed inset-y-0 right-0 left-auto m-0 h-dvh w-80 max-w-full overflow-y-auto border-l border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] p-4 text-inherit shadow-xl"
      >
        <div className="flex items-center justify-between gap-4 pb-3">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button
            data-pwid={`${pwid}-close`}
            type="button"
            popoverTarget={id}
            popoverTargetAction="hide"
            className="px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-xs text-zinc-300 cursor-pointer"
          >
            Close
          </button>
        </div>
        <div className="space-y-4">{children}</div>
      </div>
    </>
  )
}
