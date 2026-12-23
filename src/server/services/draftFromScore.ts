import { importer, Settings } from "@coderline/alphatab"
import { guessKey, importPasted } from "gigbag.js/charts/lyrics"
import type { MusicalKey } from "gigbag.js/charts/key"
import { chartFromScore } from "gigbag.js/charts/score-chart"

/** The arguments `app_public.write_draft_chart` stores a score's chart with. */
export type DraftChart = { readonly source: string; readonly writtenKey: MusicalKey | null }

/** The most text `chart_revisions.source` holds. */
const MAX_SOURCE = 200_000

/**
 * A Guitar Pro file's chords and lyrics as a lyrics chart, or null when it has
 * neither, or more than a chart holds. Throws when alphaTab cannot read the file.
 *
 * The work has no bound: a small file of long repeats runs for minutes. The
 * server calls it only through `ScoreDrafter`.
 */
export function draftFromScore(bytes: Uint8Array): DraftChart | null {
  const chart = chartFromScore(importer.ScoreLoader.loadScoreFromBytes(bytes, new Settings()))
  if (chart === null) return null
  const writtenKey = chart.key ?? guessKey(chart.text)
  const source = importPasted(chart.text, writtenKey)
  return source.length > MAX_SOURCE ? null : { source, writtenKey }
}
