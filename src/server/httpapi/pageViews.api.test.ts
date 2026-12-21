import { Context, Effect, Layer, Logger, References } from "effect"
import { describe, expect, it } from "@effect/vitest"
import { HttpRouter, HttpServer } from "effect/http"
import { PAGE_VIEW_PATH } from "../../api/pageViews"
import { HttpApiLive } from "../runtime"
import { RateLimiterMemory } from "../services/rateLimiter"

const humanAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
const botAgent = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"

const visitId = "5b0e3a4e-6f1c-4d8a-9a4e-2f6c1d9b7e10"
const beacon = {
  path: "/band/:bandId/songs/:songId",
  previous_path: "/band/:bandId/songs/",
  time_on_page_ms: 4200,
  visit_id: visitId,
  referrer_host: "",
}

/** Each `page_view` log record the beacon writes, as its annotations. */
const pageViewRecords: Array<Record<string, unknown>> = []
const pageViewLogger = Logger.make((options) => {
  const annotations = options.fiber.getRef(References.CurrentLogAnnotations)
  if (annotations.event === "page_view") pageViewRecords.push(annotations)
})

/**
 * The beacon is part of the API the server mounts, so it is called through the
 * same handler the server serves. The limiter is in memory so the test needs no Valkey.
 */
const handler = HttpRouter.toWebHandler(
  HttpApiLive.pipe(
    Layer.provideMerge(Logger.layer([pageViewLogger])),
    Layer.provide(RateLimiterMemory),
    Layer.provide(HttpServer.layerServices),
  ),
  { disableLogger: true },
)

const send = (body: string, userAgent: string) =>
  Effect.promise(() =>
    handler.handler(
      new Request(`http://localhost${PAGE_VIEW_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": userAgent },
        body,
      }),
      Context.empty(),
    ),
  )

describe("page-view beacon over HTTP", () => {
  it.effect("a human page view answers 204 and logs one record with the route pattern", () =>
    Effect.gen(function* () {
      pageViewRecords.length = 0
      const response = yield* send(JSON.stringify(beacon), humanAgent)
      expect(response.status).toBe(204)
      expect(pageViewRecords).toHaveLength(1)
      expect(pageViewRecords[0]).toMatchObject({
        path: "/band/:bandId/songs/:songId",
        previous_path: "/band/:bandId/songs/",
        time_on_page_ms: 4200,
        visit_id: visitId,
        device_class: "desktop",
        browser_family: "Chrome",
      })
      expect(pageViewRecords[0]).not.toHaveProperty("user_agent")
    }))

  it.effect("a bot answers 204 and logs nothing", () =>
    Effect.gen(function* () {
      pageViewRecords.length = 0
      const response = yield* send(JSON.stringify(beacon), botAgent)
      expect(response.status).toBe(204)
      expect(pageViewRecords).toHaveLength(0)
    }))

  it.effect("a body the schema refuses answers 204 and logs nothing", () =>
    Effect.gen(function* () {
      pageViewRecords.length = 0
      const response = yield* send("{\"path\":\"/\"}", humanAgent)
      expect(response.status).toBe(204)
      expect(pageViewRecords).toHaveLength(0)
    }))
})
