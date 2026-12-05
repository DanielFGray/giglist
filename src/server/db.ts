import { Effect, Option } from "effect"
import {
  ownerDb as ownerRunner,
  RequestSession,
  Visitor,
  visitorDb as visitorRunner,
} from "@danielfgray/stompbox/visitor"
import type { DB } from "../../generated/DB.js"
import { CurrentSession } from "../api/session"

/**
 * Queries on the owner pool, `OwnerPool` (DATABASE_URL).
 *
 * PostgreSQL does not apply the app_public row-level security policies to the
 * table owner, so the owner pool is for the app_private schema (sessions, user
 * creation) and for tooling that must ignore policies. No request that carries
 * a user identity may run on it: RLS is the only thing keeping one band's songs
 * out of another band's result set. `withTransaction` runs an effect in one
 * owner transaction; every query inside it joins that transaction.
 */
export const ownerDb = ownerRunner<DB>()

/**
 * Queries on the request's transaction, as the visitor role. It requires
 * `VisitorTransaction`, which only `Visitor.run` provides, so a visitor query
 * outside a request does not compile.
 */
export const visitorDb = visitorRunner<DB>()

/**
 * Make `effect` run as the request's user.
 *
 * `Visitor.run` opens one transaction on the API pool (AUTH_DATABASE_URL) and
 * binds two transaction-local settings: the role becomes the visitor role, and
 * `my.session_id` names the request's session so `current_user_id()` resolves
 * the user for the RLS policies. The transaction is the mechanism, not an
 * implementation detail: `SET LOCAL` is undone at commit, so nothing leaks
 * into the next request that borrows the connection.
 *
 * A request outside SessionMiddleware (the public pages) runs as an anonymous
 * visitor, as does one whose cookie names no live session. The role contract
 * that makes the switch legal is checked once when `Visitor.layer` builds, so
 * a misconfigured server does not start.
 */
export const withAuthContext = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const visitor = yield* Visitor
    const session = Option.flatMap(
      yield* Effect.serviceOption(CurrentSession),
      (current) =>
        current.sessionId === "" ? Option.none() : Option.some(current.sessionId),
    )
    return yield* visitor
      .run(effect)
      .pipe(Effect.provideService(RequestSession, session))
  })
