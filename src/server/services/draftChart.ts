import { importer, Settings } from "@coderline/alphatab"
import type { Task } from "graphile-worker"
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
 */
export function draftFromScore(bytes: Uint8Array): DraftChart | null {
  const chart = chartFromScore(importer.ScoreLoader.loadScoreFromBytes(bytes, new Settings()))
  if (chart === null) return null
  const writtenKey = chart.key ?? guessKey(chart.text)
  const source = importPasted(chart.text, writtenKey)
  return source.length > MAX_SOURCE ? null : { source, writtenKey }
}

/**
 * Gives every song that has a score and no lyrics chart a draft chart, from its
 * newest score. Safe to run again: a song with a lyrics chart is not selected.
 * A file that cannot be read is logged and passed over.
 */
export const draftChartsFromScores: Task = async (_payload, { withPgClient, logger }) => {
  const { rows: scores } = await withPgClient(client =>
    client.query<{ id: string }>(
      `select distinct on (c.song_id) r.id
       from app_public.charts c join app_public.chart_revisions r on r.chart_id = c.id
       where c.kind = 'score'
         and not exists (select 1 from app_public.charts l where l.song_id = c.song_id and l.kind = 'lyrics')
       order by c.song_id, r.created_at desc, r.id`,
    ),
  )
  for (const { id } of scores) {
    // One file in memory at a time.
    const { rows } = await withPgClient(client =>
      client.query<{ bytes: Uint8Array }>("select bytes from app_public.score_files where revision_id = $1", [id]),
    )
    let draft: DraftChart | null
    try {
      draft = draftFromScore(rows[0]!.bytes)
    } catch (error) {
      logger.warn(`charts__draft_from_scores: cannot read score revision ${id}: ${error}`)
      continue
    }
    if (draft === null) continue
    await withPgClient(client =>
      client.query("select app_public.write_draft_chart($1, $2, $3)", [id, draft.source, draft.writtenKey]),
    )
  }
  logger.info(`charts__draft_from_scores: looked at ${scores.length} scored songs without a chart`)
}
