import { readFileSync } from "node:fs"
import { exporter, importer, Settings } from "@coderline/alphatab"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Schema as S } from "effect"
import { HttpClientResponse } from "effect/http"
import { makeWorkerUtils, quickAddJob, runOnce } from "graphile-worker"
import { Alignment, Chart } from "../../api/charts"
import { OwnerPool } from "@danielfgray/stompbox/visitor"
import { effectTask } from "@danielfgray/stompbox/worker"
import { draftChartsFromScores, ScoreDrafter } from "../services/draftChart"
import { SongListItem } from "../../api/songs"
import { baseUrl, TestHttpClientLive } from "../test/apiHarness"
import { anonymous, createBand, createSong, postBytes, postJson, sendJson, signedIn } from "../test/clients"

const runId = Math.random().toString(36).slice(2, 8)
const pasted = "G       C\nAmazing grace how sweet"
const score = new Uint8Array(readFileSync(new URL("../../../tests/fixtures/four-tracks.gp5", import.meta.url)))
const sung = new Uint8Array(readFileSync(new URL("../../../tests/fixtures/amazing-grace.gp", import.meta.url)))
const chordsOnly = new Uint8Array(readFileSync(new URL("../../../tests/fixtures/sections.gp", import.meta.url)))
/**
 * A file of under 1 MB whose 8000 bars each repeat 120 times: far over the time
 * limit to read. The one sung word gives it a draft when nothing stops the read.
 */
const heavyScore = () => {
  const settings = new Settings()
  const reader = new importer.AlphaTexImporter()
  const bar = String.raw`\ro \rc 120 3.3.4 3.3 3.3 3.3`
  reader.initFromString(`. 3.3.1{lyrics "Hey"} | ${Array.from({ length: 8000 }, () => bar).join(" | ")}`, settings)
  return new exporter.Gp7Exporter().export(reader.readScore(), settings)
}
/** Queues the draft job and runs it with the service it runs with in the server. */
const runDraftJob = Effect.gen(function* () {
  const context = yield* Effect.context<OwnerPool>()
  const drafter = yield* ScoreDrafter
  const task = effectTask(context)(S.Unknown, draftChartsFromScores(drafter))
  yield* Effect.promise(async () => {
    const connectionString = process.env.DATABASE_URL
    await quickAddJob({ connectionString }, "charts__draft_from_scores", {})
    await runOnce({ connectionString, taskList: { charts__draft_from_scores: task } })
  })
}).pipe(Effect.provide([ScoreDrafter.layer, OwnerPool.layer]))
const decodeChart = HttpClientResponse.schemaBodyJson(Chart)

describe("charts and scores over HTTP", () => {
  it.effect("pasted lyrics are matched to the score's bars, and taps move one line and its chords", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`match_member_${runId}`)
      const band = yield* createBand(member, `match-${runId}`)
      const song = yield* createSong(member, band.id)
      const lyrics = "Amazing grace how sweet\nthe sound"
      const match = postJson(member, "/charts/match", { song_id: song.id, lyrics })
      expect((yield* match).status).toBe(400)
      yield* postBytes(member, `/scores?song_id=${song.id}&name=Tab&file_name=amazing-grace.gp`, sung)
      const endless = yield* postJson(member, "/charts/match", { song_id: song.id, lyrics: "la\n".repeat(201) })
      expect(endless.status).toBe(400)

      // The upload's generated draft takes the lyrics: its words came from the score.
      const chart = yield* match.pipe(Effect.flatMap(decodeChart))
      expect(chart).toMatchObject({ name: "Chords", draft: "unchecked" })
      expect(chart.source).toContain("[G]Amazing")
      const decodeAlignment = HttpClientResponse.schemaBodyJson(Alignment)
      const alignmentUrl = `/charts/${chart.id}/alignment`
      const guessed = yield* member.get(`${baseUrl}${alignmentUrl}`).pipe(Effect.flatMap(decodeAlignment))
      expect(guessed).toMatchObject({ matched: true, stale: false, revision_id: chart.revision_id })
      expect(guessed.lines.map((l) => [l.words, l.guess])).toEqual([["Amazing grace how sweet", true], ["the sound", true]])

      // The second line starts at bar 4: it moves there, and the first reaches it.
      const tapped = yield* postJson(member, alignmentUrl, {
        revision_id: chart.revision_id,
        taps: [{ line: 1, ms: 9000, add: false }],
      }).pipe(Effect.flatMap(decodeAlignment))
      expect(tapped.lines.map((l) => [l.bars, l.guess])).toEqual([[[[1, 3]], true], [[[4, 4]], false]])
      // Bar 3's chord now sits on the first line, so the chart has a new revision and the old one is refused.
      expect(tapped.revision_id).not.toBe(chart.revision_id)
      const late = yield* postJson(member, alignmentUrl, { revision_id: chart.revision_id, taps: [] })
      expect(late.status).toBe(409)

      // A person's chart keeps its text: matching it adds only the alignment.
      const own = yield* postJson(member, "/charts", { song_id: song.id, name: "Mine", written_key: "G", pasted }).pipe(
        Effect.flatMap(decodeChart),
      )
      const matched = yield* postJson(member, `/charts/${own.id}/alignment`, { revision_id: own.revision_id, taps: [] }).pipe(
        Effect.flatMap(decodeAlignment),
      )
      expect(matched).toMatchObject({ matched: true, revision_id: own.revision_id })

      // A newer score makes the bars stale.
      yield* postBytes(member, `/scores?song_id=${song.id}&name=New&file_name=sections.gp`, chordsOnly)
      const stale = yield* member.get(`${baseUrl}${alignmentUrl}`).pipe(Effect.flatMap(decodeAlignment))
      expect(stale.stale).toBe(true)
      // Matching again guesses on the new score: the bars tapped in the old one say nothing about it.
      const again = yield* postJson(member, alignmentUrl, { revision_id: stale.revision_id, taps: [] }).pipe(
        Effect.flatMap(decodeAlignment),
      )
      expect(again.stale).toBe(false)
      expect(again.lines.map((l) => l.guess)).toEqual([true, true])

      const stranger = yield* signedIn(`match_stranger_${runId}`)
      expect((yield* stranger.get(`${baseUrl}${alignmentUrl}`)).status).toBe(403)
    }).pipe(Effect.provide(TestHttpClientLive)))

  it.effect("a score gives a chartless song a draft chord chart, rewritten until a person vouches for it", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`draft_member_${runId}`)
      const band = yield* createBand(member, `drafts-${runId}`)
      const song = yield* createSong(member, band.id)
      const upload = (bytes: Uint8Array, name: string) =>
        postBytes(member, `/scores?song_id=${song.id}&name=Tab&file_name=${name}`, bytes)
      const lyricsCharts = member.get(`${baseUrl}/charts/song/${song.id}`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Chart))),
        Effect.map((list) => list.filter((c) => c.kind === "lyrics")),
      )
      const listedDraft = member.get(`${baseUrl}/songs/band/${band.id}`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(SongListItem))),
        Effect.map((list) => list.map((s) => s.draft_chart)),
      )

      expect((yield* upload(chordsOnly, "sections.gp")).status).toBe(201)
      const [first] = yield* lyricsCharts
      expect(first).toMatchObject({ name: "Chords", draft: "generated" })
      expect(yield* listedDraft).toEqual([true])

      // A newer score rewrites the untouched draft: the same chart, so marks on it follow.
      yield* upload(sung, "amazing-grace.gp")
      const [second, ...others] = yield* lyricsCharts
      expect(others).toEqual([])
      expect(second).toMatchObject({ id: first!.id, draft: "generated", written_key: "G" })
      expect(second!.source).toContain("Amazing")
      expect(second!.revision_id).not.toBe(first!.revision_id)

      // "Looks right" removes the label, and the chart is then left alone.
      const approved = yield* postJson(member, `/charts/${first!.id}/approve`, {}).pipe(Effect.flatMap(decodeChart))
      expect(approved.draft).toBeNull()
      expect(yield* listedDraft).toEqual([false])
      yield* upload(chordsOnly, "sections.gp")
      expect((yield* lyricsCharts).map((c) => c.revision_id)).toEqual([second!.revision_id])
    }).pipe(Effect.provide(TestHttpClientLive)))

  it.effect("an edit removes the draft label, and a chart a person made is never replaced", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`edit_member_${runId}`)
      const outsider = yield* signedIn(`edit_outsider_${runId}`)
      const band = yield* createBand(member, `edits-${runId}`)
      const scored = yield* createSong(member, band.id, "Scored")
      const written = yield* createSong(member, band.id, "Written")
      const listCharts = (songId: string) =>
        member.get(`${baseUrl}/charts/song/${songId}`).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Chart))))
      const upload = (songId: string, bytes: Uint8Array) =>
        postBytes(member, `/scores?song_id=${songId}&name=Tab&file_name=tab.gp`, bytes)

      yield* upload(scored.id, sung)
      const draft = (yield* listCharts(scored.id)).find((c) => c.kind === "lyrics")!
      expect((yield* postJson(outsider, `/charts/${draft.id}/approve`, {})).status).toBe(403)
      // A refused save leaves the chart a draft.
      const stale = yield* postJson(member, `/charts/${draft.id}/revisions`, { parent_id: crypto.randomUUID(), source: "x", changes: null })
      expect(stale.status).toBe(409)
      expect((yield* listCharts(scored.id)).find((c) => c.id === draft.id)!.draft).toBe("generated")
      const saved = yield* postJson(member, `/charts/${draft.id}/revisions`, { parent_id: draft.revision_id, source: "[G]Mine now", changes: null }).pipe(Effect.flatMap(decodeChart))
      expect(saved.draft).toBeNull()
      yield* upload(scored.id, chordsOnly)
      expect((yield* listCharts(scored.id)).filter((c) => c.kind === "lyrics").map((c) => c.source)).toEqual(["[G]Mine now"])

      yield* postJson(member, "/charts", { song_id: written.id, name: "Lyrics", written_key: "G", pasted })
      yield* upload(written.id, sung)
      expect((yield* listCharts(written.id)).filter((c) => c.kind === "lyrics").map((c) => [c.name, c.draft])).toEqual([["Lyrics", null]])
    }).pipe(Effect.provide(TestHttpClientLive)))

  it.effect("the worker gives a song that already had a score one draft, however often it runs", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`backfill_member_${runId}`)
      const band = yield* createBand(member, `backfill-${runId}`)
      const song = yield* createSong(member, band.id)
      const lyricsCharts = member.get(`${baseUrl}/charts/song/${song.id}`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Chart))),
        Effect.map((list) => list.filter((c) => c.kind === "lyrics")),
      )
      // A score stored before drafts were written: its song has no lyrics chart.
      yield* postBytes(member, `/scores?song_id=${song.id}&name=Tab&file_name=sections.gp`, chordsOnly)
      const [made] = yield* lyricsCharts
      yield* sendJson(member, "DELETE", `/charts/${made!.id}`, {})

      const run = runDraftJob
      yield* run
      const [backfilled] = yield* lyricsCharts
      expect(backfilled).toMatchObject({ draft: "generated", source: made!.source })
      yield* run
      expect((yield* lyricsCharts).map((c) => c.revision_id)).toEqual([backfilled!.revision_id])
    }).pipe(Effect.provide(TestHttpClientLive)))

  it.effect("the worker passes over a score that is deleted while it reads another", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`gone_member_${runId}`)
      const band = yield* createBand(member, `gone-${runId}`)
      // The job takes songs in id order, so the score to delete is on the later one.
      const songs = yield* Effect.all([createSong(member, band.id), createSong(member, band.id)])
      const [earlier, later] = songs.map((song) => song.id).sort()
      const listCharts = (songId: string) =>
        member.get(`${baseUrl}/charts/song/${songId}`).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Chart))))
      for (const id of [earlier!, later!]) {
        yield* postBytes(member, `/scores?song_id=${id}&name=Tab&file_name=sections.gp`, chordsOnly)
        const generated = (yield* listCharts(id)).find((c) => c.kind === "lyrics")!
        yield* sendJson(member, "DELETE", `/charts/${generated.id}`, {})
      }
      const [doomed] = yield* listCharts(later!)

      const deletesAsItReads = {
        draft: () => sendJson(member, "DELETE", `/charts/${doomed!.id}`, {}).pipe(Effect.orDie, Effect.as(null)),
        timeline: () => Effect.succeed(null),
      }
      yield* draftChartsFromScores(deletesAsItReads)()
      expect(yield* listCharts(later!)).toEqual([])
    }).pipe(Effect.provide([TestHttpClientLive, OwnerPool.layer])))

  // Live clock: the job runs in this test's context, and its time limit must fire.
  it.live("a score that costs too much to read is stored without a draft, and the server keeps answering", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`heavy_member_${runId}`)
      const band = yield* createBand(member, `heavy-${runId}`)
      const song = yield* createSong(member, band.id)
      const lyricsCharts = member.get(`${baseUrl}/charts/song/${song.id}`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Chart))),
        Effect.map((list) => list.filter((c) => c.kind === "lyrics")),
      )

      const upload = yield* Effect.forkChild(postBytes(member, `/scores?song_id=${song.id}&name=Tab&file_name=heavy.gp`, heavyScore()))
      expect((yield* member.get(`${baseUrl}/songs/band/${band.id}`)).status).toBe(200)
      expect(upload.pollUnsafe()).toBeUndefined()
      expect((yield* Fiber.join(upload)).status).toBe(201)
      expect(yield* lyricsCharts).toEqual([])

      yield* runDraftJob
      expect(yield* lyricsCharts).toEqual([])
    }).pipe(Effect.provide(TestHttpClientLive)))

  it.effect("a late write from an older score leaves the draft as the newest score wrote it", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`late_member_${runId}`)
      const band = yield* createBand(member, `late-${runId}`)
      const song = yield* createSong(member, band.id)
      const upload = (bytes: Uint8Array) =>
        postBytes(member, `/scores?song_id=${song.id}&name=Tab&file_name=tab.gp`, bytes).pipe(Effect.flatMap(decodeChart))
      const draftSource = member.get(`${baseUrl}/charts/song/${song.id}`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Chart))),
        Effect.map((list) => list.find((c) => c.kind === "lyrics")!.source),
      )

      const older = yield* upload(chordsOnly)
      const newer = yield* upload(sung)
      const written = yield* draftSource
      // What the job does when it read a file before a newer one arrived.
      const write = (revisionId: string) =>
        Effect.promise(async () => {
          const utils = await makeWorkerUtils({ connectionString: process.env.DATABASE_URL })
          try {
            await utils.withPgClient((client) =>
              client.query("select app_public.write_draft_chart($1, $2, $3)", [revisionId, "[C]Late", "C"]),
            )
          } finally {
            await utils.release()
          }
        })

      yield* write(older.revision_id)
      expect(yield* draftSource).toBe(written)
      yield* write(newer.revision_id)
      expect(yield* draftSource).toBe("[C]Late")
    }).pipe(Effect.provide(TestHttpClientLive)))

  it.effect("a member makes, revises and deletes a lyrics chart", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`chart_member_${runId}`)
      const band = yield* createBand(member, `charts-${runId}`)
      const song = yield* createSong(member, band.id)

      const created = yield* postJson(member, "/charts", { song_id: song.id, name: "Lyrics", written_key: "G", pasted })
      expect(created.status).toBe(201)
      const chart = yield* decodeChart(created)
      expect(chart).toMatchObject({ song_id: song.id, kind: "lyrics", written_key: "G" })

      const revised = yield* postJson(member, `/charts/${chart.id}/revisions`, { parent_id: chart.revision_id, source: "[G]Amazing grace", changes: null })
      expect(revised.status).toBe(201)
      const saved = yield* decodeChart(revised)
      expect(saved.source).toBe("[G]Amazing grace")

      const stale = yield* postJson(member, `/charts/${chart.id}/revisions`, { parent_id: chart.revision_id, source: "[C]Late", changes: null })
      expect(stale.status).toBe(409)

      const listed = yield* member.get(`${baseUrl}/charts/song/${song.id}`).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Chart))))
      expect(listed.map((c) => [c.id, c.revision_id])).toEqual([[chart.id, saved.revision_id]])

      expect((yield* sendJson(member, "DELETE", `/charts/${chart.id}`, {})).status).toBe(204)
      const after = yield* member.get(`${baseUrl}/charts/song/${song.id}`).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Chart))))
      expect(after).toEqual([])
    }).pipe(Effect.provide(TestHttpClientLive)))

  it.effect("of simultaneous saves on one revision, one succeeds and the rest are refused", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`chart_race_${runId}`)
      const band = yield* createBand(member, `charts-race-${runId}`)
      const song = yield* createSong(member, band.id)
      const chart = yield* postJson(member, "/charts", { song_id: song.id, name: "Lyrics", written_key: "G", pasted }).pipe(Effect.flatMap(decodeChart))

      // The pool opens connections on demand. Without eight open ones the saves would
      // queue behind the first and never overlap.
      yield* Effect.all(
        Array.from({ length: 8 }, () => member.get(`${baseUrl}/charts/song/${song.id}`)),
        { concurrency: "unbounded" },
      )

      const saves = yield* Effect.all(
        Array.from({ length: 8 }, (_, i) =>
          postJson(member, `/charts/${chart.id}/revisions`, { parent_id: chart.revision_id, source: `[G]Save ${i}`, changes: null })),
        { concurrency: "unbounded" },
      )
      expect(saves.map((r) => r.status).sort()).toEqual([201, ...Array<number>(7).fill(409)])
    }).pipe(Effect.provide(TestHttpClientLive)))

  it.effect("a member uploads a score and reads its bytes back", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`score_member_${runId}`)
      const outsider = yield* signedIn(`score_outsider_${runId}`)
      const band = yield* createBand(member, `scores-${runId}`)
      const song = yield* createSong(member, band.id)
      const query = `song_id=${song.id}&name=Tab&file_name=four-tracks.gp5`

      const uploaded = yield* postBytes(member, `/scores?${query}`, score)
      expect(uploaded.status).toBe(201)
      const chart = yield* decodeChart(uploaded)
      expect(chart).toMatchObject({ kind: "score", name: "Tab", source: null })

      const file = yield* member.get(`${baseUrl}/scores/${chart.revision_id}/file`)
      expect(file.status).toBe(200)
      expect(new Uint8Array(yield* file.arrayBuffer)).toEqual(score)

      expect((yield* postBytes(member, `/scores?${query}`, new TextEncoder().encode("not a score"))).status).toBe(400)
      expect((yield* outsider.get(`${baseUrl}/scores/${chart.revision_id}/file`)).status).toBe(403)
      expect((yield* postBytes(outsider, `/scores?${query}`, score)).status).toBe(403)
    }).pipe(Effect.provide(TestHttpClientLive)))

  it.effect("a non-member or a signed-out caller is refused", () =>
    Effect.gen(function* () {
      const member = yield* signedIn(`chart_owner_${runId}`)
      const outsider = yield* signedIn(`chart_outsider_${runId}`)
      const nobody = yield* anonymous
      const band = yield* createBand(member, `charts-closed-${runId}`)
      const song = yield* createSong(member, band.id)
      const chart = yield* postJson(member, "/charts", { song_id: song.id, name: "Lyrics", written_key: null, pasted }).pipe(Effect.flatMap(decodeChart))

      for (const client of [outsider, nobody]) {
        expect((yield* client.get(`${baseUrl}/charts/song/${song.id}`)).status).toBe(403)
        expect((yield* postJson(client, "/charts", { song_id: song.id, name: "Mine", written_key: null, pasted })).status).toBe(403)
        expect((yield* postJson(client, `/charts/${chart.id}/revisions`, { parent_id: chart.revision_id, source: "x", changes: null })).status).toBe(403)
        yield* sendJson(client, "DELETE", `/charts/${chart.id}`, {})
      }
      expect((yield* nobody.get(`${baseUrl}/scores/${chart.revision_id}/file`)).status).toBe(403)
      // Reading a file costs the server OCR time, so a signed-out caller cannot.
      expect((yield* postBytes(nobody, "/charts/read", score)).status).toBe(403)
      const kept = yield* member.get(`${baseUrl}/charts/song/${song.id}`).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Chart))))
      expect(kept.map((c) => c.revision_id)).toEqual([chart.revision_id])
    }).pipe(Effect.provide(TestHttpClientLive)))
})
