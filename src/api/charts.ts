import { Schema as S } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { RateLimitMiddleware } from "./rate-limit"
import { SessionMiddleware } from "./session"
import { ChartKind, musicalKey } from "./songs"

// --- Charts schemas ---

/**
 * A chart with the text of its newest revision. `source` is the stored
 * ChordPro text, which the browser draws with `renderLyrics` and edits as
 * chords over lyrics (`exportChords`); it is null for a score, whose bytes are
 * fetched separately.
 */
export const Chart = S.Struct({
  id: S.String.check(S.isUUID()),
  song_id: S.String.check(S.isUUID()),
  kind: ChartKind,
  name: S.String,
  written_key: S.NullOr(musicalKey),
  /** Set while nobody has vouched for a chart written from a score (docs/adr/0014); null otherwise. */
  draft: S.NullOr(S.Literals(["generated", "unchecked"])),
  revision_id: S.String.check(S.isUUID()),
  source: S.NullOr(S.String),
  created_at: S.Date,
})

/** A lyrics chart made from text pasted as chords over lyrics. */
export const LyricsChartInsert = S.Struct({
  song_id: S.String.check(S.isUUID()),
  name: S.String.pipe(S.check(S.isMinLength(1)), S.check(S.isMaxLength(200))),
  written_key: S.NullOr(musicalKey),
  pasted: S.String.pipe(S.check(S.isMinLength(1)), S.check(S.isMaxLength(100000))),
})

export class ChartForbidden extends S.TaggedError<ChartForbidden, { readonly brand: unique symbol }>()("ChartForbidden", {
  message: S.String,
}, { httpApiStatus: 403 }) {}

/** One replacement in a change set: `[from, to)` of the earlier anchor text became `insert` characters; optional `source` names the exact earlier anchor range copied as a move. */
export const ChartChange = S.Struct({
  from: S.Int.check(S.isGreaterThanOrEqualTo(0)),
  to: S.Int.check(S.isGreaterThanOrEqualTo(0)),
  insert: S.Int.check(S.isGreaterThanOrEqualTo(0)),
  source: S.optional(S.Int.check(S.isGreaterThanOrEqualTo(0))),
})

/**
 * A new revision of a lyrics chart, saved by the editor. `parent_id` must be
 * the chart's newest revision and `changes` must explain how the text became
 * `source` (docs/adr/0001).
 */
export const ChartRevisionInsert = S.Struct({
  parent_id: S.String.check(S.isUUID()),
  // An empty source is a chart whose last block was deleted; it parses to one empty line.
  source: S.String.pipe(S.check(S.isMaxLength(200000))),
  changes: S.NullOr(S.Array(ChartChange).pipe(S.check(S.isMaxLength(10000)))),
})

/** Someone saved a newer revision since the editor loaded the chart. */
export class ChartConflict extends S.TaggedError<ChartConflict, { readonly brand: unique symbol }>()("ChartConflict", {
  message: S.String,
}, { httpApiStatus: 409 }) {}

/** The revision is not one the editor could have made from its parent. */
export class ChartInvalid extends S.TaggedError<ChartInvalid, { readonly brand: unique symbol }>()("ChartInvalid", {
  message: S.String,
}, { httpApiStatus: 400 }) {}

// --- Alignment: which bars of a score each chart line goes with (docs/adr/0014) ---

/** An inclusive range of bars, as positions in playing order counted from 1. */
export const BarRange = S.Tuple([S.Int, S.Int])

/** One matched line as `chart_alignments.lines` stores it; `start` and `end` are a range of the revision's anchor text. */
export const AlignmentEntry = S.Struct({
  start: S.Int,
  end: S.Int,
  bars: S.Array(BarRange),
  guess: S.Boolean,
})

/** The alignment of a lyrics chart's newest revision, one entry for each line that can be matched. */
export const Alignment = S.Struct({
  chart_id: S.String.check(S.isUUID()),
  revision_id: S.String.check(S.isUUID()),
  /** False until the chart has been matched to a score. */
  matched: S.Boolean,
  /** True when the score was replaced since the match, so the bars are not to be trusted. */
  stale: S.Boolean,
  lines: S.Array(
    S.Struct({
      words: S.String,
      section: S.NullOr(S.String),
      /** Empty for an unmatched line. */
      bars: S.Array(BarRange),
      /** True until a person has tapped the line. */
      guess: S.Boolean,
    }),
  ),
})

/** Plain lyrics, with section headings if the writer has them, to match to the song's newest score. */
export const LyricsMatch = S.Struct({
  song_id: S.String.check(S.isUUID()),
  lyrics: S.String.pipe(S.check(S.isMinLength(1)), S.check(S.isMaxLength(20000))),
})

/**
 * Taps made while the score played, on the lines of `revision_id` (counted
 * from 0). `ms` is the song time at the score's own tempo. With no taps, the
 * chart is matched by guess.
 */
export const AlignmentTaps = S.Struct({
  revision_id: S.String.check(S.isUUID()),
  taps: S.Array(
    S.Struct({
      line: S.Int.check(S.isGreaterThanOrEqualTo(0)),
      ms: S.Finite.check(S.isGreaterThanOrEqualTo(0)),
      /** Adds bars where the line is sung again, and keeps the ones it has. */
      add: S.Boolean,
    }),
  ).pipe(S.check(S.isMaxLength(1000))),
})

/** An uploaded file as the raw request or response body. */
const fileBytes = S.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "application/octet-stream" }))

export const ChartsApiGroup = HttpApiGroup.make("charts")
  .add(
    HttpApiEndpoint.get("listCharts", "/song/:songId", {
      params: { songId: S.String.check(S.isUUID()) },
      success: S.Array(Chart),
      error: ChartForbidden,
    }),
  )
  .add(
    HttpApiEndpoint.post("createLyricsChart", "/", {
      payload: LyricsChartInsert,
      success: Chart.pipe(HttpApiSchema.status(201)),
      error: ChartForbidden,
    }),
  )
  .add(
    // The body is a PDF or an image; the answer is the chords and lyrics read
    // from it, as text for the paste box. Nothing is stored.
    HttpApiEndpoint.post("readChartFile", "/read", {
      payload: fileBytes,
      success: S.Struct({ text: S.String }),
      error: [ChartForbidden, ChartInvalid],
    }).middleware(RateLimitMiddleware),
  )
  .add(
    HttpApiEndpoint.post("saveRevision", "/:id/revisions", {
      params: { id: S.String.check(S.isUUID()) },
      payload: ChartRevisionInsert,
      success: Chart.pipe(HttpApiSchema.status(201)),
      error: [
        ChartForbidden,
        ChartConflict,
        ChartInvalid,
      ],
    }),
  )
  .add(
    // "Looks right": the chart is no longer a draft.
    HttpApiEndpoint.post("approveChart", "/:id/approve", {
      params: { id: S.String.check(S.isUUID()) },
      success: Chart,
      error: ChartForbidden,
    }),
  )
  .add(
    // Matches pasted lyrics to the song's score and writes them as a chart with the score's chords.
    HttpApiEndpoint.post("matchLyrics", "/match", {
      payload: LyricsMatch,
      success: Chart.pipe(HttpApiSchema.status(201)),
      error: [ChartForbidden, ChartInvalid],
    }),
  )
  .add(
    HttpApiEndpoint.get("alignment", "/:id/alignment", {
      params: { id: S.String.check(S.isUUID()) },
      success: Alignment,
      error: [ChartForbidden, ChartInvalid],
    }),
  )
  .add(
    HttpApiEndpoint.post("align", "/:id/alignment", {
      params: { id: S.String.check(S.isUUID()) },
      payload: AlignmentTaps,
      success: Alignment,
      error: [ChartForbidden, ChartConflict, ChartInvalid],
    }),
  )
  .add(
    HttpApiEndpoint.delete("deleteChart", "/:id", {
      params: { id: S.String.check(S.isUUID()) },
      error: ChartForbidden,
    }),
  )
  .middleware(SessionMiddleware)
  .prefix("/api/charts")

// --- Scores ---

/** Where a score upload goes and what it is called; the request body is the file itself. */
export const ScoreUploadQuery = {
  song_id: S.String.check(S.isUUID()),
  name: S.String.pipe(S.check(S.isMinLength(1)), S.check(S.isMaxLength(200))),
  file_name: S.String.pipe(S.check(S.isMinLength(1)), S.check(S.isMaxLength(255))),
}

export const ScoresApiGroup = HttpApiGroup.make("scores")
  .add(
    // The body is the Guitar Pro file, stored byte for byte as the chart's first revision.
    HttpApiEndpoint.post("uploadScore", "/", {
      query: ScoreUploadQuery,
      payload: fileBytes,
      success: Chart.pipe(HttpApiSchema.status(201)),
      error: [ChartForbidden, ChartInvalid],
    }),
  )
  .add(
    // A revision never changes, so the same URL always answers the same bytes.
    HttpApiEndpoint.get("scoreFile", "/:revisionId/file", {
      params: { revisionId: S.String.check(S.isUUID()) },
      success: fileBytes,
      error: ChartForbidden,
    }),
  )
  .middleware(SessionMiddleware)
  .prefix("/api/scores")
