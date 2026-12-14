import { test, expect } from "./helpers"

/**
 * index.html declares both icons, so a browser picks the SVG and never
 * blind-requests /favicon.ico; Safari and other fetchers that ignore SVG
 * icons still find a real file at /favicon.ico instead of a 404.
 *
 * Headless Chromium fetches no favicon, declared or not, so the test reads
 * the served HTML: it must declare both icon links, and each must resolve.
 */
test.describe("favicon", () => {
  test("every icon the page declares resolves", async ({ request }) => {
    const html = await (await request.get("/login")).text()
    const hrefs = [...html.matchAll(/<link rel="icon" href="([^"]+)"/g)].map((match) => match[1])
    expect(hrefs, "index.html declares no icon links").toEqual(["/favicon.ico", "/favicon.svg"])
    for (const href of hrefs) {
      const response = await request.get(href)
      expect(response.ok(), `${href}: ${response.status()}`).toBe(true)
    }
  })
})
