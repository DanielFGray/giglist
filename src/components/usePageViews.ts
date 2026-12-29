import { useEffect, useRef } from "react"
import { useMatches } from "@tanstack/react-router"
import { startPageViews, type PageViews } from "@danielfgray/stompbox/pageviews/client"
import { PAGE_VIEW_PATH } from "~/api/pageViews"

/**
 * Give stompbox only the route pattern. Raw URLs can contain band and user names.
 */
export function usePageViews() {
  const pattern = useMatches({
    select: (matches) => routePattern(matches.at(-1)?.fullPath ?? "/"),
  })
  const tracker = useRef<PageViews | null>(null)

  useEffect(() => {
    if (tracker.current) {
      tracker.current.navigate(pattern)
      return
    }
    tracker.current = startPageViews({
      endpoint: PAGE_VIEW_PATH,
      visitIdKey: "giglist.visit-id",
      path: pattern,
    })
  }, [pattern])

  // Strict Mode runs mount, unmount and mount again, so the tracker is
  // stopped here and started again by the effect above.
  useEffect(() => () => {
    tracker.current?.stop()
    tracker.current = null
  }, [])
}

export function routePattern(fullPath: string) {
  return fullPath.replace(/\$(\w+)/g, ":$1")
}
