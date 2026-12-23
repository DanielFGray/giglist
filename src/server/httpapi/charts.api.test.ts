import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema as S } from "effect"
import { HttpClientResponse } from "effect/http"
import { quickAddJob, runOnce } from "graphile-worker"
import { Chart } from "../../api/charts"
import { draftChartsFromScores } from "../services/draftChart"
import { SongListItem } from "../../api/songs"
import { baseUrl, TestHttpClientLive } from "../test/apiHarness"
import { anonymous, createBand, createSong, postBytes, postJson, sendJson, signedIn } from "../test/clients"

const runId = Math.random().toString(36).slice(2, 8)
const pasted = "G       C\nAmazing grace how sweet"
const score = new Uint8Array(readFileSync(new URL("../../../tests/fixtures/four-tracks.gp5", import.meta.url)))
const sung = new Uint8Array(readFileSync(new URL("../../../tests/fixtures/amazing-grace.gp", import.meta.url)))
const chordsOnly = new Uint8Array(readFileSync(new URL("../../../tests/fixtures/sections.gp", import.meta.url)))
const decodeChart = HttpClientResponse.schemaBodyJson(Chart)

describe("charts and scores over HTTP", () => {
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

      const run = Effect.promise(async () => {
        const connectionString = process.env.DATABASE_URL
        await quickAddJob({ connectionString }, "charts__draft_from_scores", {})
        await runOnce({ connectionString, taskList: { charts__draft_from_scores: draftChartsFromScores } })
      })
      yield* run
      const [backfilled] = yield* lyricsCharts
      expect(backfilled).toMatchObject({ draft: "generated", source: made!.source })
      yield* run
      expect((yield* lyricsCharts).map((c) => c.revision_id)).toEqual([backfilled!.revision_id])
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
