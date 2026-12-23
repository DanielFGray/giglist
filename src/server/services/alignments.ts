/**
 * Matching a song's lyrics to its score (docs/adr/0014). The page and the agent
 * command both call this service. Each method runs as the request's user and
 * opens its own transactions, so that the score is read while no database
 * connection is held.
 */
import { Context, Effect, Layer, Option, Schema as S } from "effect"
import { sql } from "kysely"
import { anchorText, parseDoc, serializeDoc } from "gigbag.js/charts/doc"
import { follow, type Step } from "gigbag.js/charts/follow"
import { importPasted } from "gigbag.js/charts/lyrics"
import { AlignmentEntry, type Alignment, type AlignmentTaps, type LyricsMatch } from "../../api/charts"
import { visitorDb, withAuthContext } from "../db"
import { IdRow } from "../rows"
import { placeScoreChords } from "./alignment/chords"
import { guessBars } from "./alignment/guess"
import { chartLines, type ChartLineRef } from "./alignment/lines"
import { applyTaps, type Placed } from "./alignment/taps"
import type { ScoreTimeline } from "./alignment/timeline"
import { ChartRefused, ChartRejected, ChartRevisionConflict } from "./charts"
import { ScoreDrafter } from "./draftChart"

const ChartRow = S.Struct({
  id: S.String,
  song_id: S.String,
  kind: S.String,
  draft: S.NullOr(S.String),
})

const RevisionRow = S.Struct({
  id: S.String,
  source: S.NullOr(S.String),
  changes: S.NullOr(S.Array(S.Struct({ from: S.Int, to: S.Int, insert: S.Int, source: S.optional(S.Int) }))),
  score_revision_id: S.NullOr(S.String),
  lines: S.NullOr(S.Array(AlignmentEntry)),
})

const notMember = () => new ChartRefused({ message: "You are not a member of that band" })

/** The chart's lines with the bars the newest stored alignment gives each, carried to the newest revision. */
function carried(revisions: ReadonlyArray<typeof RevisionRow.Type>): {
  lines: ReadonlyArray<ChartLineRef>
  placed: Array<Placed>
  scoreRevision: string | null
} {
  const newest = revisions.at(-1)!
  const { lines } = chartLines(newest.source ?? "")
  const placed: Array<Placed> = lines.map(() => ({ bars: [], guess: false }))
  const at = revisions.findLastIndex((r) => r.lines !== null)
  if (at < 0) return { lines, placed, scoreRevision: null }
  const text = (r: typeof RevisionRow.Type) => anchorText(parseDoc(r.source ?? ""))
  const steps: Array<Step> = revisions
    .slice(at + 1)
    .map((r, i) => ({ before: text(revisions[at + i]!), after: text(r), recorded: r.changes }))
  for (const entry of revisions[at]!.lines!) {
    const found = follow(entry, steps)
    if (found.state === "orphaned") continue
    // An entry belongs to the line that holds its start; two on one line join their bars.
    const i = lines.findIndex((l) => found.start >= l.start && found.start <= l.end)
    if (i < 0) continue
    placed[i] = { bars: [...placed[i]!.bars, ...entry.bars], guess: placed[i]!.guess || entry.guess }
  }
  return { lines, placed, scoreRevision: revisions[at]!.score_revision_id }
}

// The guess runs in the server, and its time and memory grow with lines times bars. No song comes near these.
const MAX_LINES = 500
const MAX_BARS = 2000

const guessed = (lines: ReadonlyArray<ChartLineRef>, timeline: ScoreTimeline) =>
  lines.length > MAX_LINES || timeline.bars.length > MAX_BARS
    ? Effect.fail(new ChartRejected({ message: "This is too long to match: a song has at most 500 lines and 2000 bars" }))
    : Effect.sync((): Array<Placed> => guessBars(lines, timeline).map((bars) => ({ bars, guess: bars.length > 0 })))

const entries = (lines: ReadonlyArray<ChartLineRef>, placed: ReadonlyArray<Placed>) =>
  JSON.stringify(
    lines.flatMap((line, i) =>
      placed[i]!.bars.length > 0 ? [{ start: line.start, end: line.end, ...placed[i]! }] : [],
    ),
  )

/**
 * `Visitor` stays a requirement of the methods: they run as the caller.
 *
 * @effect-expect-leaking Visitor
 */
export class Alignments extends Context.Service<Alignments>()("giglist/alignments", {
  make: Effect.gen(function* () {
    const drafter = yield* ScoreDrafter

    /** The song's newest score revision, or null. An upload after a match replaces the score it was made with. */
    const newestScore = Effect.fnUntraced(function* (songId: string) {
      const found = yield* visitorDb.maybe(IdRow, (k) =>
        k
          .selectFrom("app_public.chart_revisions as r")
          .innerJoin("app_public.charts as c", "c.id", "r.chart_id")
          .select("r.id")
          .where("c.song_id", "=", songId)
          .where("c.kind", "=", "score")
          .orderBy("r.created_at", "desc")
          .orderBy("r.id")
          .limit(1),
      )
      return Option.getOrNull(Option.map(found, (row) => row.id))
    })

    const scoreBytes = Effect.fnUntraced(function* (songId: string) {
      const revisionId = yield* newestScore(songId)
      if (revisionId === null) return yield* new ChartRejected({ message: "This song has no score to match" })
      const file = yield* visitorDb.one(S.Struct({ bytes: S.Uint8Array }), (k) =>
        k.selectFrom("app_public.score_files").select("bytes").where("revision_id", "=", revisionId),
      )
      return { revisionId, bytes: new Uint8Array(file.bytes) }
    })

    const readTimeline = Effect.fnUntraced(function* (bytes: Uint8Array) {
      const timeline = yield* drafter.timeline(bytes)
      if (timeline === null) return yield* new ChartRejected({ message: "The song's score cannot be read" })
      return timeline
    })

    /** The chart and its revisions, oldest first, each with its stored alignment. */
    const history = Effect.fnUntraced(function* (chartId: string, lock = false) {
      const chart = yield* visitorDb.maybe(ChartRow, (k) => {
        const query = k
          .selectFrom("app_public.charts")
          .select(["id", "song_id", "kind", "draft"])
          .where("id", "=", chartId)
        return lock ? query.forUpdate() : query
      })
      if (Option.isNone(chart)) return yield* notMember()
      if (chart.value.kind !== "lyrics") {
        return yield* new ChartRejected({ message: "Only a lyrics chart is matched to a score" })
      }
      const revisions = yield* visitorDb.all(RevisionRow, (k) =>
        k
          .selectFrom("app_public.chart_revisions as r")
          .leftJoin("app_public.chart_alignments as a", "a.revision_id", "r.id")
          .select(["r.id", "r.source", "r.changes", "a.score_revision_id", "a.lines"])
          .where("r.chart_id", "=", chartId)
          .orderBy("r.created_at"),
      )
      if (revisions.length === 0) return yield* notMember()
      return { chart: chart.value, revisions }
    })

    const present = Effect.fnUntraced(function* (chartId: string) {
      const { chart, revisions } = yield* history(chartId)
      const { lines, placed, scoreRevision } = carried(revisions)
      const score = yield* newestScore(chart.song_id)
      return {
        chart_id: chart.id,
        revision_id: revisions.at(-1)!.id,
        matched: scoreRevision !== null,
        stale: scoreRevision !== null && scoreRevision !== score,
        lines: lines.map((line, i) => ({ words: line.words, section: line.section, ...placed[i]! })),
      } satisfies typeof Alignment.Type
    })

    const store = (revisionId: string, scoreRevisionId: string, lines: string) =>
      visitorDb.exec((k) =>
        k
          .insertInto("app_public.chart_alignments")
          .values({ revision_id: revisionId, score_revision_id: scoreRevisionId, lines })
          .onConflict((c) => c.column("revision_id").doUpdateSet({ score_revision_id: scoreRevisionId, lines })),
      )

    const addRevision = (chartId: string, parentId: string | null, source: string, changes: string | null) =>
      visitorDb.one(IdRow, (k) =>
        k
          .insertInto("app_public.chart_revisions")
          .values({ chart_id: chartId, parent_id: parentId, source, changes })
          .returning("id"),
      )

    const read = Effect.fn("Alignments.read")((chartId: string) => withAuthContext(present(chartId)))

    /**
     * Writes pasted lyrics as a chart with the score's chords over them, and
     * stores the guessed alignment. The lyrics replace a generated draft, whose
     * words came from the score; otherwise they are a new chart, so no chart a
     * person wrote changes. Returns the chart's id.
     */
    const matchLyrics = Effect.fn("Alignments.matchLyrics")(function* (payload: typeof LyricsMatch.Type) {
      const score = yield* withAuthContext(
        Effect.gen(function* () {
          const songs = yield* visitorDb.all(IdRow, (k) =>
            k.selectFrom("app_public.songs").select("id").where("id", "=", payload.song_id),
          )
          if (songs.length === 0) return yield* notMember()
          return yield* scoreBytes(payload.song_id)
        }),
      )
      const timeline = yield* readTimeline(score.bytes)
      const pasted = chartLines(importPasted(payload.lyrics, timeline.key))
      if (pasted.lines.length === 0) return yield* new ChartRejected({ message: "There are no lines of lyrics here" })
      const placed = yield* guessed(pasted.lines, timeline)
      const source = serializeDoc(
        placeScoreChords(
          pasted.doc,
          pasted.lines,
          placed.map((p) => p.bars),
          timeline,
        ).doc,
      )
      return yield* withAuthContext(
        Effect.gen(function* () {
          // The lock `write_draft_chart` takes, so an upload cannot rewrite the draft meanwhile.
          yield* visitorDb.exec((k) =>
            k.selectNoFrom(sql`pg_advisory_xact_lock(hashtextextended(${payload.song_id}::text, 0))`.as("locked")),
          )
          const draft = yield* visitorDb.maybe(IdRow, (k) =>
            k
              .selectFrom("app_public.charts")
              .select("id")
              .where("song_id", "=", payload.song_id)
              .where("draft", "=", "generated")
              .orderBy("created_at")
              .limit(1)
              .forUpdate(),
          )
          const label = { draft: "unchecked" as const, written_key: timeline.key }
          const chart = yield* Option.match(draft, {
            onSome: (row) =>
              visitorDb.one(IdRow, (k) =>
                k.updateTable("app_public.charts").set(label).where("id", "=", row.id).returning("id"),
              ),
            onNone: () =>
              visitorDb.one(IdRow, (k) =>
                k
                  .insertInto("app_public.charts")
                  .values({ song_id: payload.song_id, kind: "lyrics", name: "Lyrics", ...label })
                  .returning("id"),
              ),
          })
          const parent = Option.isSome(draft) ? (yield* history(chart.id)).revisions.at(-1)!.id : null
          // No change set: the words are new, so marks follow a diff of the whole text.
          const revision = yield* addRevision(chart.id, parent, source, null)
          yield* store(revision.id, score.revisionId, entries(chartLines(source).lines, placed))
          return chart.id
        }),
      )
    })

    /**
     * Applies a person's taps to a chart's alignment, guessing first when the
     * chart has none. Only a chart whose chords the app placed and nobody has
     * vouched for gets its chords moved; every other chart keeps its text.
     */
    const align = Effect.fn("Alignments.align")(function* (chartId: string, payload: typeof AlignmentTaps.Type) {
      const conflict = () => new ChartRevisionConflict({ message: "The chart changed since you opened it" })
      const before = yield* withAuthContext(
        Effect.gen(function* () {
          const { chart, revisions } = yield* history(chartId)
          if (revisions.at(-1)!.id !== payload.revision_id) return yield* conflict()
          return { score: yield* scoreBytes(chart.song_id), ...carried(revisions) }
        }),
      )
      if (payload.taps.some((t) => t.line >= before.lines.length)) return yield* conflict()
      const timeline = yield* readTimeline(before.score.bytes)
      // Bars counted in another file say nothing about this one.
      const usable = before.scoreRevision === before.score.revisionId
      const start = usable ? before.placed : yield* guessed(before.lines, timeline)
      const placed = applyTaps(start, payload.taps, timeline)
      return yield* withAuthContext(
        Effect.gen(function* () {
          const { chart, revisions } = yield* history(chartId, true)
          const newest = revisions.at(-1)!
          if (newest.id !== payload.revision_id) return yield* conflict()
          let revisionId = newest.id
          let lines = before.lines
          if (chart.draft === "unchecked") {
            const out = placeScoreChords(
              parseDoc(newest.source ?? ""),
              lines,
              placed.map((p) => p.bars),
              timeline,
            )
            const source = serializeDoc(out.doc)
            if (source !== newest.source) {
              revisionId = (yield* addRevision(chartId, newest.id, source, JSON.stringify(out.changes))).id
              lines = chartLines(source).lines
            }
          }
          yield* store(revisionId, before.score.revisionId, entries(lines, placed))
          return yield* present(chartId)
        }),
      )
    })

    return { read, matchLyrics, align }
  }),
}) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(ScoreDrafter.layer))
}
