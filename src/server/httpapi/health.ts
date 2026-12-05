import { Config, Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { sql } from "kysely"
import { runnerOn } from "@danielfgray/stompbox/db"
import { ApiPool, OwnerPool } from "@danielfgray/stompbox/visitor"
import type { DB } from "../../../generated/DB.js"
import { Worker } from "../../../worker/worker"

/**
 * The platform health contract: `GET /healthz` answers 200 `{status, commit}`
 * when the app can serve, and 503 `{status, commit, failed}` naming each
 * dependency that cannot answer. The route is public, so error detail goes to
 * the log, not the body. `commit` is `GIT_COMMIT`, which the platform sets in
 * every release.
 */
export const HealthLive = Layer.unwrap(
  Effect.gen(function* () {
    const commit = yield* Config.String("GIT_COMMIT").pipe(Config.withDefault("unknown"))
    const worker = yield* Worker
    const api = yield* ApiPool
    const owner = yield* OwnerPool
    // The API pool is the authenticator, so one `select 1` proves the login
    // that every request needs is reachable. It runs outside `Visitor.run`:
    // the health check names a dependency, not a request. Both pools are taken
    // when the layer builds, so the route requires no database service.
    const authenticator = runnerOn<DB, never>(Effect.succeed(api))
    const ownerQueries = runnerOn<DB, never>(Effect.succeed(owner))
    const check = Effect.all(
      [
        ownerQueries.exec((k) => k.selectNoFrom(sql<number>`1`.as("ok"))),
        authenticator.exec((k) => k.selectNoFrom(sql<number>`1`.as("ok"))),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.asVoid)
    return HttpRouter.add(
      "GET",
      "/healthz",
      Effect.gen(function* () {
        return yield* healthResponse(check, yield* worker.isRunning, commit)
      }),
    )
  }),
)

export const healthResponse = <E>(
  databaseCheck: Effect.Effect<void, E, never>,
  workerRunning: boolean,
  commit: string,
) =>
  databaseCheck.pipe(
    Effect.timeout("2 seconds"),
    Effect.matchEffect({
      onSuccess: () =>
        workerRunning
          ? HttpServerResponse.json({ status: "ok", commit }, { headers: { "cache-control": "no-store" } })
          : Effect.logError("Worker readiness check failed").pipe(
              Effect.andThen(
                HttpServerResponse.json(
                  { status: "error", commit, failed: ["worker"] },
                  { status: 503, headers: { "cache-control": "no-store" } },
                ),
              ),
            ),
      onFailure: (error) =>
        Effect.logError("Database readiness check failed", error).pipe(
          Effect.andThen(
            HttpServerResponse.json(
              {
                status: "error",
                commit,
                failed: workerRunning ? ["database"] : ["database", "worker"],
              },
              { status: 503, headers: { "cache-control": "no-store" } },
            ),
          ),
        ),
    }),
  )
