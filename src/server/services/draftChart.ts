import { Context, Effect, Layer, Schema as S, Semaphore, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as BunServices from "@effect/platform-bun/BunServices"
import { sql } from "kysely"
import { MAX_SCORE_BYTES, scoreFormat } from "gigbag.js/charts/score-file"
import { musicalKey } from "../../api/songs"
import { ownerDb } from "../db"
import { IdRow, ScoreFileRow } from "../rows"

/** A score still being read after this gets no draft. An ordinary file takes well under a second. */
const DRAFT_TIMEOUT = "5 seconds"

/** Each read is one CPU-bound process, so more at once would only slow each other. */
const MAX_CONCURRENT_DRAFTS = 2

const DraftOutput = S.fromJsonString(S.NullOr(S.Struct({ source: S.String, writtenKey: S.NullOr(musicalKey) })))

const TimelineOutput = S.fromJsonString(
  S.Struct({
    bars: S.Array(S.Struct({ tick: S.Finite, ticks: S.Finite, ms: S.Finite, section: S.NullOr(S.String) })),
    chords: S.Array(S.Struct({ tick: S.Finite, name: S.String })),
    key: S.NullOr(musicalKey),
    melody: S.Array(S.Finite),
  }),
)

const PROGRAM = new URL("./readScore.main.ts", import.meta.url).pathname

/**
 * Reads an uploaded, untrusted score in a child process, so that the server
 * keeps answering and a file that costs too much is killed. It gives the draft
 * chart, or the timeline that lines are matched to. A file that gives neither
 * answers null; the reason is logged.
 */
export class ScoreDrafter extends Context.Service<ScoreDrafter>()("giglist/draftChart/ScoreDrafter", {
  make: Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const permits = yield* Semaphore.make(MAX_CONCURRENT_DRAFTS)

    const none = (reason: string) => Effect.logWarning(`Nothing read from a score: ${reason}`).pipe(Effect.as(null))

    const run = Effect.fnUntraced(
      function* (what: "draft" | "timeline", bytes: Uint8Array) {
        const handle = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [PROGRAM, what], {
            stdin: Stream.succeed(bytes),
            stderr: "ignore",
            forceKillAfter: "1 second",
          }),
        )
        const [text, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
          { concurrency: "unbounded" },
        )
        if (exitCode !== ChildProcessSpawner.ExitCode(0)) return yield* none("the score cannot be read")
        return text.slice(text.lastIndexOf("\n") + 1)
      },
      Effect.scoped,
      Effect.timeoutOrElse({ duration: DRAFT_TIMEOUT, orElse: () => none("the score takes too long to read") }),
      Effect.orDie,
    )

    const read = (what: "draft" | "timeline", bytes: Uint8Array) =>
      // A file the upload refuses is not worth a process.
      bytes.length > MAX_SCORE_BYTES || scoreFormat(bytes) === null
        ? Effect.succeed(null)
        : permits.withPermit(run(what, bytes))

    const draft = Effect.fn("ScoreDrafter.draft")(function* (bytes: Uint8Array) {
      const out = yield* read("draft", bytes)
      return out === null ? null : yield* S.decodeEffect(DraftOutput)(out).pipe(Effect.orDie)
    })

    const timeline = Effect.fn("ScoreDrafter.timeline")(function* (bytes: Uint8Array) {
      const out = yield* read("timeline", bytes)
      return out === null ? null : yield* S.decodeEffect(TimelineOutput)(out).pipe(Effect.orDie)
    })

    return { draft, timeline }
  }),
}) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(BunServices.layer))
}

/**
 * The `charts__draft_from_scores` job: gives every song that has a score and no
 * lyrics chart a draft chart, from its newest score. Safe to run again: a song
 * with a lyrics chart is not selected. A file that gives no draft is passed over.
 */
export const draftChartsFromScores = (drafter: ScoreDrafter["Service"]) => () =>
  Effect.gen(function* () {
    const scores = yield* ownerDb.all(IdRow, (k) =>
      k
        .selectFrom("app_public.charts as c")
        .innerJoin("app_public.chart_revisions as r", "r.chart_id", "c.id")
        .distinctOn("c.song_id")
        .select("r.id")
        .where("c.kind", "=", "score")
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom("app_public.charts as l")
                .select("l.id")
                .whereRef("l.song_id", "=", "c.song_id")
                .where("l.kind", "=", "lyrics"),
            ),
          ),
        )
        .orderBy("c.song_id")
        .orderBy("r.created_at", "desc")
        .orderBy("r.id"),
    )
    for (const { id } of scores) {
      // One file in memory at a time.
      const file = yield* ownerDb.maybe(ScoreFileRow, (k) =>
        k.selectFrom("app_public.score_files").select("bytes").where("revision_id", "=", id),
      )
      // A member deleted the score after the job listed it.
      if (file._tag === "None") continue
      const draft = yield* drafter.draft(file.value.bytes).pipe(Effect.annotateLogs({ scoreRevision: id }))
      if (draft === null) continue
      yield* ownerDb.exec((k) =>
        k.selectNoFrom(sql`app_public.write_draft_chart(${id}, ${draft.source}, ${draft.writtenKey})`.as("written")),
      )
    }
    yield* Effect.logInfo(`charts__draft_from_scores: looked at ${scores.length} scored songs without a chart`)
  })
