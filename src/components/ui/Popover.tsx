import { Popover as RACPopover, type PopoverProps } from "react-aria-components"
import { tv } from "tailwind-variants/lite"

/**
 * A popover surface; see button.ts for the `base:` override pattern. Callers
 * add placement, width and padding, and use the same component inside menus,
 * comboboxes and standalone popovers.
 */
const popover = tv({
  base: "base:rounded-md base:border base:border-[var(--color-border-subtle)] base:bg-[var(--color-surface-raised)] base:shadow-lg base:outline-none",
})

export function Popover({ className, ...props }: Omit<PopoverProps, "className"> & { className?: string }) {
  return <RACPopover {...props} className={popover({ class: className })} />
}
