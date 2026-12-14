import { useSyncExternalStore } from "react"

const subscribe = (notify: () => void) => {
  window.addEventListener("load", notify)
  return () => window.removeEventListener("load", notify)
}

/**
 * True once the window's `load` event has fired. A frame in the DOM holds its
 * parent's `load` until the frame's own subresources arrive, so a frame that
 * pulls from a third party (a theme's web fonts) must mount after `load` when
 * it is secondary content. The server render and first client render both
 * read false, so hydration matches.
 */
export function useWindowLoaded(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => document.readyState === "complete",
    () => false,
  )
}
