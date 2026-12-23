import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { pageViewRoute } from "@danielfgray/stompbox/pageviews/server"
import { HttpApiBuilder } from "effect/http-api"
import { Features } from "@danielfgray/stompbox/delivery"
import { ApiPool, OwnerPool, Visitor } from "@danielfgray/stompbox/visitor"
import { GigListApi } from "../api/contracts"
import { PAGE_VIEW_PATH } from "../api/pageViews"
import { AuthApiGroupLive } from "./httpapi/auth"
import { BandsApiGroupLive } from "./httpapi/bands"
import { PublicBandsApiGroupLive } from "./httpapi/publicBands"
import { PublicUsersApiGroupLive } from "./httpapi/publicUsers"
import { SongsApiGroupLive } from "./httpapi/songs"
import { SetlistsApiGroupLive } from "./httpapi/setlists"
import { GigsApiGroupLive } from "./httpapi/gigs"
import { ChartsApiGroupLive } from "./httpapi/charts"
import { ScoresApiGroupLive } from "./httpapi/scores"
import { MarksApiGroupLive } from "./httpapi/marks"
import { StampsApiGroupLive } from "./httpapi/stamps"
import { FeedbackApiGroupLive } from "./httpapi/feedback"
import { LiveHub } from "./services/liveHub"
import { ChartReader } from "./services/chartReader"
import { Auth } from "./services/auth"
import { Bands } from "./services/bands"
import { PublicUsers } from "./services/publicUsers"
import { Songs } from "./services/songs"
import { Marks } from "./services/marks"
import { Alignments } from "./services/alignments"
import { Charts } from "./services/charts"
import { ScoreDrafter } from "./services/draftChart"
import { Setlists } from "./services/setlists"
import { Gigs } from "./services/gigs"
import { SessionMiddlewareLive } from "./httpapi/session"
import { RateLimitMiddlewareLive } from "./httpapi/rateLimit"
import { FailureBoundaryLayer } from "@danielfgray/stompbox/http/server"
import { FailureBoundary } from "../api/failure-boundary"
import { toHttpError } from "./dbErrors"
import { HealthLive } from "./httpapi/health"
import { RequestSpanHeaders, TracingLayer } from "./tracing"
import { nodeEnv } from "./config"
import { BuiltPagesLive, DistRoot, PagesUntraced } from "./pages"
import { RateLimiterValkey } from "./services/rateLimiter"
import { Worker } from "../../worker/worker"

const ApiLive = HttpApiBuilder.layer(GigListApi).pipe(
  Layer.provide(
    Layer.mergeAll(
      AuthApiGroupLive,
      BandsApiGroupLive,
      PublicBandsApiGroupLive,
      PublicUsersApiGroupLive,
      SongsApiGroupLive,
      SetlistsApiGroupLive,
      GigsApiGroupLive,
      ChartsApiGroupLive,
      ScoresApiGroupLive,
      MarksApiGroupLive,
      StampsApiGroupLive,
      FeedbackApiGroupLive,
    ),
  ),
  Layer.provide(SessionMiddlewareLive),
  Layer.provide(RateLimitMiddlewareLive),
  Layer.provide(FailureBoundaryLayer.make(FailureBoundary, toHttpError)),
)

// Adapted from postgres.garden's conditional testing import. Production never
// loads the module that can create users and expose account secrets.
const TestingLive = Layer.unwrap(
  Effect.gen(function* () {
    const mode = yield* nodeEnv
    if (mode === "production") return Layer.empty
    const { TestingHttpApiLive } = yield* Effect.promise(() => import("./httpapi/testing"))
    return TestingHttpApiLive
  }),
)

/**
 * The services the handlers use, and the database pools they share. Each service
 * layer provides the services its own `make` needs, so this list stays flat;
 * layers are memoized by reference, so a service that several layers
 * provide (LiveHub, Bands, Auth) is still one instance per process.
 *
 * Building `Visitor` checks the role contract on the API pool and refuses to
 * start when the database's roles do not meet it. User traffic runs on the API
 * pool as the visitor role, which is what makes the RLS policies apply at all.
 * The owner pool is reachable only through the services that need app_private.
 *
 * `Features` is empty because setlist delivers its own schema with
 * graphile-migrate; stompbox's delivery runner would be a second migrator for
 * the same tables. The empty list is what the startup check compares against.
 */
const DatabaseLive = Visitor.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(ApiPool.layer, OwnerPool.layer, Layer.succeed(Features, [])),
  ),
)

export const AppLayer = Layer.mergeAll(
  DatabaseLive,
  LiveHub.layer,
  ChartReader.layer,
  Auth.layer,
  Bands.layer,
  PublicUsers.layer,
  Songs.layer,
  Marks.layer,
  Charts.layer,
  Alignments.layer,
  ScoreDrafter.layer,
  Setlists.layer,
  Gigs.layer,
)

/**
 * Every API route, with AppLayer, and no listener. The API tests call it
 * in-process (src/server/test/apiHarness.ts), so no test starts a worker.
 */
export const HttpApiLive = Layer.mergeAll(ApiLive, TestingLive, pageViewRoute(PAGE_VIEW_PATH)).pipe(Layer.provideMerge(AppLayer))

/**
 * In production the API's port also serves the built browser app from `dist/`, so one origin
 * carries both. Development serves the pages from Vite, and tests need none.
 */
const PagesLive = Layer.unwrap(
  Effect.gen(function* () {
    const mode = yield* nodeEnv
    if (mode !== "production") return Layer.empty
    return BuiltPagesLive.pipe(Layer.provide(DistRoot.layer))
  }),
)

/**
 * The server process: it serves the API, `/healthz` and, in production, the built pages, and runs the
 * graphile-worker runner. Route handlers take their services per request, so
 * AppLayer is provided to the served layer as well; both uses share one
 * instance. The entry point provides the HTTP server and the Valkey client.
 */
export const ServerLive = HttpRouter.serve(
  // `/healthz` probes the database pools that HttpApiLive opens.
  Layer.mergeAll(HealthLive, PagesLive).pipe(Layer.provideMerge(HttpApiLive)),
).pipe(
  Layer.provide(PagesUntraced),
  // Each layer is built before the ones above it and released after them, so
  // the runner stops after the server and before the pools, the exporters and
  // the limiter its jobs use.
  Layer.provide(Worker.layer),
  Layer.provide(AppLayer),
  // Merged rather than provided: telemetry services are references with
  // defaults, so they are not requirements of the server layer. Merging keeps
  // the exporters, and the request span headers, in every handler's context.
  // The worker is built under this layer too, so its jobs trace through the
  // same exporter.
  Layer.provideMerge(Layer.mergeAll(TracingLayer, RequestSpanHeaders)),
  // One limiter for the API middleware and the worker's mail cap.
  Layer.provide(RateLimiterValkey),
)
