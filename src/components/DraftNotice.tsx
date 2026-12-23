import type { ChartInfo } from "~/api/client"

/** Says that nobody has vouched for a chart written from a score; nothing for any other chart. */
export function DraftNotice({ draft }: { draft: ChartInfo["draft"] }) {
  if (!draft) return null
  return (
    <p data-pwid="chart-draft" className="text-sm text-amber-300">
      {draft === "generated"
        ? "Draft, worked out from the notes. Check it against a recording."
        : "Draft. Nobody has checked these lyrics yet."}
    </p>
  )
}
