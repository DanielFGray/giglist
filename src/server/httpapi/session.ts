import { Effect, Layer, Option, Redacted, Schema as S } from "effect"
import { sql } from "kysely"
import { runnerOn } from "@danielfgray/stompbox/db"
import { OwnerPool } from "@danielfgray/stompbox/visitor"
import { nodeEnv } from "../config"
import type { DB } from "../../../generated/DB.js"
import { CurrentSession, SessionMiddleware, type SessionData } from "../../api/session"

const noSession: SessionData = { sessionId: "", userId: null }

/** Matches PostgreSQL `uuid` syntax (8-4-4-4-12 hex digits, case-insensitive). */
const SESSION_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Whether a cookie value is a syntactically valid session UUID before querying Postgres. */
export const isSessionToken = (token: string): boolean => SESSION_TOKEN_PATTERN.test(token)

export const SessionMiddlewareLive = Layer.effect(
  SessionMiddleware,
  Effect.gen(function* () {
    // The pool is taken when the layer builds, so the middleware's effect does
    // not require a database service per request.
    const owner = yield* OwnerPool
    const ownerDb = runnerOn<DB, never>(Effect.succeed(owner))
    // v4 middleware runs as a wrapper: it receives the inner handler effect and
    // the decoded credential, and must provide the session it declares.
    return {
      session: (effect, { credential }) => {
        const token = Redacted.value(credential)
        if (!token || !isSessionToken(token)) {
          return Effect.provideService(effect, CurrentSession, noSession)
        }

        // One statement: `candidate` is the session only while it is live,
        // and `refreshed` slides its window only when it is over an hour
        // old, so an accepted session writes at most once an hour. The
        // 30-day interval matches `maxAge` in sessionCookiePolicy below; keep
        // them equal.
        return ownerDb
          .maybe(S.Struct({ uuid: S.String, user_id: S.String }), (k) =>
            k
              .with("candidate", (qb) =>
                qb
                  .selectFrom("app_private.sessions")
                  .select(["uuid", "user_id", "last_active"])
                  .where("uuid", "=", token)
                  .where("last_active", ">", sql<Date>`now() - interval '30 days'`),
              )
              .with("refreshed", (qb) =>
                qb
                  .updateTable("app_private.sessions")
                  .set({ last_active: sql<Date>`now()` })
                  .where("uuid", "=", token)
                  .where("last_active", "<", sql<Date>`now() - interval '1 hour'`)
                  .where("last_active", ">", sql<Date>`now() - interval '30 days'`)
                  .returning("uuid"),
              )
              .selectFrom("candidate")
              .select(["uuid", "user_id"]),
          )
          .pipe(
            Effect.map(
              Option.match({
                onNone: () => noSession,
                onSome: (row): SessionData => ({ sessionId: row.uuid, userId: row.user_id }),
              }),
            ),
            // Let unexpected database errors propagate rather than masking outages as signed-out requests.
            Effect.orDie,
            Effect.flatMap((session) => Effect.provideService(effect, CurrentSession, session)),
          )
      },
    }
  }),
)

/**
 * The session cookie's browser attributes, stated once for every write and
 * clear. `maxAge` is the 30-day window the middleware above accepts.
 */
export const sessionCookiePolicy = Effect.gen(function* () {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: (yield* nodeEnv) === "production",
    path: "/",
    maxAge: "30 days",
  } as const
})
