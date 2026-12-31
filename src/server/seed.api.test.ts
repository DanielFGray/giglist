/**
 * `bun run seed` writes rows as the table owner, past the app's own validation.
 * This reads them back through the API as a seeded member, so a migration the
 * seed does not satisfy, or a row the app cannot send, fails here.
 */
import { describe, expect, it } from "@effect/vitest"
import { OwnerPool } from "@danielfgray/stompbox/visitor"
import { Effect, Schema as S } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { seed, SEED_PASSWORD } from "../../seeds/seed"
import { baseUrl, TestHttpClientLive } from "./test/apiHarness"
import { anonymous, login } from "./test/clients"

const Row = S.Struct({ id: S.String })

describe("seed data", () => {
  it.effect("everything a seeded member can open is readable", () =>
    Effect.gen(function* () {
      yield* seed(1)
      const demo = yield* anonymous
      expect((yield* login(demo, "demo", SEED_PASSWORD)).status).toBe(200)

      const read = (client: HttpClient.HttpClient, path: string) =>
        client.get(`${baseUrl}${path}`).pipe(
          Effect.tap((response) => Effect.sync(() => expect(response.status, path).toBe(200))),
        )
      const rows = (path: string) =>
        read(demo, path).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Row))))

      let charts = 0
      let marks = 0
      for (const band of yield* rows("/my/bands")) {
        for (const song of yield* rows(`/songs/band/${band.id}`)) {
          const found = yield* read(demo, `/charts/song/${song.id}`).pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(S.Struct({ id: S.String, kind: S.String })))),
          )
          for (const chart of found) {
            charts += 1
            const seen = yield* read(demo, `/marks/chart/${chart.id}`).pipe(
              Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Struct({ marks: S.Array(Row) }))),
            )
            marks += seen.marks.length
            if (chart.kind === "lyrics") yield* read(demo, `/charts/${chart.id}/alignment`)
          }
        }
        for (const setlist of yield* rows(`/setlists/band/${band.id}`)) {
          yield* read(demo, `/setlists/${setlist.id}/entries`)
        }
        for (const gig of yield* rows(`/gigs/band/${band.id}`)) {
          yield* read(demo, `/gigs/${gig.id}/entries`)
        }
      }
      expect(charts).toBeGreaterThan(0)
      expect(marks).toBeGreaterThan(0)
      yield* read(demo, "/stamps")
      expect((yield* rows("/my/bands/invitations")).length).toBeGreaterThan(0)
      const visitor = yield* anonymous
      yield* read(visitor, "/public/bands/night-shift")
      yield* read(visitor, "/public/users/demo")
    }).pipe(Effect.provide([TestHttpClientLive, OwnerPool.layer])))
})
