import { Context, Effect, FileSystem, Layer, Path } from "effect"
import { HttpMiddleware, HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http"
import { fileURLToPath } from "node:url"

/**
 * Hashed bundles under `/assets/` change their name when their content changes, so a browser
 * may keep them for a year.
 */
const IMMUTABLE = "public, max-age=31536000, immutable"

/**
 * `index.html` names the hashed bundles, so the browser must ask for it on every load. The other
 * files are not hashed, so they are revalidated too.
 */
const REVALIDATE = "no-cache"

export const isApiPath = (pathname: string) => pathname === "/api" || pathname.startsWith("/api/")

const pathnameOf = (request: HttpServerRequest.HttpServerRequest) =>
  new URL(request.url, "http://localhost").pathname

/**
 * Whether `accept` lists text/html with a quality above zero. A browser asking for a page lists
 * it; `text/html;q=0` refuses it.
 */
const acceptsHtml = (accept: string | undefined) =>
  accept !== undefined &&
  accept.split(",").some((range) => {
    const [type, ...params] = range.split(";").map((part) => part.trim().toLowerCase())
    if (type !== "text/html") return false
    const quality = params.find((param) => param.startsWith("q="))
    return quality === undefined || Number(quality.slice(2)) > 0
  })

/**
 * A path whose last segment has an extension names a file, and so does anything under `/assets/`.
 * A miss on either is a 404, never the page: the page is for routes the browser asks for.
 */
const isAssetPath = (pathname: string) =>
  pathname.startsWith("/assets/") || /\.[^/]+$/.test(pathname)

/** The folder the built browser app is read from. */
export class DistRoot extends Context.Service<DistRoot, string>()("giglist/pages/DistRoot", {
  make: Effect.succeed(fileURLToPath(new URL("../../dist", import.meta.url))),
}) {
  static readonly layer = Layer.effect(this, this.make)
}

/** The built `index.html`. A missing build dies, so the process stops at startup. */
export const readIndexHtml = (distRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(distRoot, "index.html")
    return yield* fs.readFileString(file).pipe(
      Effect.catch(() => Effect.die(new Error(`${file} is missing: run bun run client:build`))),
    )
  })

/**
 * The built browser app, served from the API's port. A path with a file under `DistRoot` gets
 * that file. `/` and any other path a browser asks for as HTML get `index.html`, so the client
 * router can take the path. A missing asset, a path with an extension, or an `/api` path gets 404.
 *
 * `index.html` is read when the layer builds, so a build that is missing stops the process before
 * it listens.
 */
export const BuiltPagesLive = Layer.unwrap(
  Effect.gen(function* () {
    const distRoot = yield* DistRoot
    const indexHtml = yield* readIndexHtml(distRoot)
    const indexResponse = HttpServerResponse.text(indexHtml, {
      contentType: "text/html; charset=utf-8",
    }).pipe(HttpServerResponse.setHeader("Cache-Control", REVALIDATE))
    const assets = yield* HttpStaticServer.make({ root: distRoot, index: undefined, cacheControl: IMMUTABLE })
    const files = yield* HttpStaticServer.make({ root: distRoot, index: undefined, cacheControl: REVALIDATE })

    const respond = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const pathname = pathnameOf(request)
      if (isApiPath(pathname)) return HttpServerResponse.empty({ status: 404 })
      if (pathname === "/") return indexResponse
      const asset = isAssetPath(pathname)
      const fallback = asset || !acceptsHtml(request.headers.accept)
        ? HttpServerResponse.empty({ status: 404 })
        : indexResponse
      return yield* (asset && pathname.startsWith("/assets/") ? assets : files).pipe(
        Effect.catchReason("HttpServerError", "RouteNotFound", () => Effect.succeed(fallback)),
      )
    })

    // The router answers HEAD with the GET handler, so one route serves both.
    return HttpRouter.add("GET", "*", respond)
  }),
)

/**
 * Server-side tracing covers the `/api` paths only, in every mode. A page load fetches a dozen
 * bundles and the platform probes `/healthz` every few seconds; their spans would bury the API
 * spans.
 */
export const PagesUntraced = Layer.succeed(
  HttpMiddleware.TracerDisabledWhen,
  (request: HttpServerRequest.HttpServerRequest) => !isApiPath(pathnameOf(request)),
)
