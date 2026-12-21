import { useEffect, useRef } from "react"
import { useMatches } from "@tanstack/react-router"
import { startPageViews, type PageViews } from "@danielfgray/stompbox/pageviews/client"
import { PAGE_VIEW_PATH } from "~/api/pageViews"

/**
 * Reports each page the visitor views to the stompbox page-view beacon. The reported
 * path is the leaf route's pattern, with `:name` for each parameter, so a band,
 * song or chart name never reaches the log.
 *
 * The tracker reads a same-site referrer's raw path on its own and takes no
 * option to change that, so `patches/` drops it. Keep that patch when upgrading
 * stompbox, until its client stops reading the path.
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

/** Turns a router path such as `/band/$bandId/songs/$songId` into `/band/:bandId/songs/:songId`. */
export function routePattern(fullPath: string) {
  return fullPath.replace(/\$(\w+)/g, ":$1")
}
