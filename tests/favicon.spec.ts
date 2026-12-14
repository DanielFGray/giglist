import { test, expect } from "./helpers"

/**
 * index.html declares both icons, so a browser picks the SVG and never
 * blind-requests /favicon.ico; Safari and other fetchers that ignore SVG
 * icons still find a real file at /favicon.ico instead of a 404.
 */
test.describe("favicon", () => {
  test("a page load requests no missing favicon", async ({ page }) => {
    const failed: string[] = []
    page.on("response", (response) => {
      if (new URL(response.url()).pathname.startsWith("/favicon") && response.status() >= 400) {
        failed.push(`${response.status()} ${response.url()}`)
      }
    })
    await page.goto("/login")
    await expect(page).toHaveURL(/\/login/)
    expect(failed, failed.join(", ")).toEqual([])
  })

  test("both icon files resolve and the page declares them", async ({ request }) => {
    const ico = await request.get("/favicon.ico")
    expect(ico.ok(), "/favicon.ico").toBe(true)
    const svg = await request.get("/favicon.svg")
    expect(svg.ok(), "/favicon.svg").toBe(true)

    const html = await (await request.get("/login")).text()
    expect(html).toMatch(/<link rel="icon" href="\/favicon\.ico"/)
    expect(html).toMatch(/<link rel="icon" href="\/favicon\.svg"/)
  })
})
