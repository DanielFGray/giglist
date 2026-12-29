import { afterAll, describe, expect, it } from "@effect/vitest"
import { Context, Effect, Exit, Layer } from "effect"
import { HttpRouter } from "effect/http"
import * as BunHttpPlatform from "@effect/platform-bun/BunHttpPlatform"
import * as BunServices from "@effect/platform-bun/BunServices"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { BuiltPagesLive, DistRoot, readIndexHtml } from "./pages"

/** The services a Bun server provides: the file system, and the platform that answers file responses. */
const BunPlatform = Layer.mergeAll(BunServices.layer, BunHttpPlatform.layer)

const HTML = "<!DOCTYPE html><html><body><div id=\"root\"></div></body></html>"

/** Every folder a test makes, removed after the suite so no fixture outlives the run. */
const fixtures: string[] = []

/** A dist folder with the shape `vite build` writes: index.html, hashed bundles, one static file. */
const makeDist = () => {
  const root = mkdtempSync(path.join(tmpdir(), "pages-test-"))
  fixtures.push(root)
  mkdirSync(path.join(root, "assets"))
  writeFileSync(path.join(root, "index.html"), HTML)
  writeFileSync(path.join(root, "assets", "index-abc123.js"), "console.log(1)")
  writeFileSync(path.join(root, "favicon.svg"), "<svg/>")
  return root
}

const handlerFor = (root: string) =>
  HttpRouter.toWebHandler(
    BuiltPagesLive.pipe(Layer.provide(Layer.succeed(DistRoot, root)), Layer.provide(BunPlatform)),
    { disableLogger: true },
  )

const get = (
  web: ReturnType<typeof handlerFor>,
  pathname: string,
  init: { method?: string; accept?: string } = {},
) =>
  web.handler(
    new Request(`http://localhost${pathname}`, {
      method: init.method ?? "GET",
      headers: init.accept === undefined ? {} : { accept: init.accept },
    }),
    Context.empty(),
  )

describe("built pages", () => {
  const root = makeDist()
  const web = handlerFor(root)

  afterAll(async () => {
    await web.dispose()
    for (const folder of fixtures) rmSync(folder, { recursive: true, force: true })
  })

  it("serves index.html for / with no-cache", async () => {
    const response = await get(web, "/", { accept: "*/*" })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/html")
    expect(response.headers.get("cache-control")).toBe("no-cache")
    expect(await response.text()).toBe(HTML)
  })

  it("serves index.html for a client route that asks for HTML", async () => {
    const response = await get(web, "/login", { accept: "text/html,application/xhtml+xml" })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(HTML)
  })

  it("answers 404 for a client route that does not ask for HTML", async () => {
    expect((await get(web, "/login", { accept: "*/*" })).status).toBe(404)
  })

  it("answers 404 for a client route whose HTML type has quality zero", async () => {
    expect((await get(web, "/login", { accept: "text/html;q=0" })).status).toBe(404)
    expect((await get(web, "/login", { accept: "text/html; q=0.0, application/json" })).status).toBe(404)
  })

  it("serves the page for HTML with a nonzero quality", async () => {
    expect((await get(web, "/login", { accept: "application/json;q=0.9, text/html;q=0.8" })).status).toBe(200)
  })

  it("serves hashed bundles as immutable", async () => {
    const response = await get(web, "/assets/index-abc123.js", { accept: "*/*" })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
  })

  it("serves other built files revalidated", async () => {
    const response = await get(web, "/favicon.svg", { accept: "*/*" })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-cache")
  })

  it("answers 404 for a missing asset even when HTML is accepted", async () => {
    expect((await get(web, "/assets/missing.js", { accept: "text/html" })).status).toBe(404)
  })

  it("answers 404 for a missing file outside /assets even when HTML is accepted", async () => {
    expect((await get(web, "/alphatab/missing.js", { accept: "text/html" })).status).toBe(404)
    expect((await get(web, "/missing.png", { accept: "text/html" })).status).toBe(404)
  })

  it("answers 404 for an unknown /api path even when HTML is accepted", async () => {
    expect((await get(web, "/api/does-not-exist", { accept: "text/html" })).status).toBe(404)
  })

  it("answers HEAD like GET", async () => {
    expect((await get(web, "/", { method: "HEAD", accept: "*/*" })).status).toBe(200)
  })

  it.effect("dies when index.html is missing", () =>
    Effect.gen(function* () {
      const empty = mkdtempSync(path.join(tmpdir(), "pages-empty-"))
      fixtures.push(empty)
      const exit = yield* Effect.exit(readIndexHtml(empty))
      expect(Exit.isFailure(exit)).toBe(true)
    }).pipe(Effect.provide(BunServices.layer)))
})
