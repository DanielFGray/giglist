import { test, expect, getPw } from "./helpers"

/**
 * A page's `load` event waits for every stylesheet the document pulls in,
 * including one from a host the app does not serve. A font host that answers
 * slowly then makes the whole app slow to load, and the suite's `page.goto`
 * waits on `load` by default, so a slow third party reads as a broken app.
 */
test.describe("page load", () => {
  test.describe.configure({ timeout: 30000 })

  test("settings loads while a third-party font host stalls", async ({
    page,
    testing,
  }) => {
    const stalled: string[] = []
    // A handler that neither continues, fulfils nor aborts leaves the request
    // pending for the life of the page: a font host that never answers.
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => {
      // Only the app's own document counts. A band theme renders in a child
      // iframe after `load` and may ask Google for its display fonts, which is
      // the theme's business, not the app's page load.
      if (route.request().frame() === page.mainFrame()) {
        stalled.push(route.request().url())
      }
    })

    await testing.login({ username: "test_load_fonts" })
    await page.goto("/settings", { waitUntil: "load", timeout: 5000 })
    await expect(getPw(page, "settings-page")).toBeVisible({ timeout: 5000 })

    expect(stalled).toEqual([])
  })

  test("loads both text fonts from faces the app ships", async ({
    page,
    testing,
  }) => {
    await testing.login({ username: "test_load_faces" })
    await page.goto("/settings")
    await expect(getPw(page, "settings-page")).toBeVisible({ timeout: 5000 })

    const loaded = await page.evaluate(async () => {
      const facesOf = (prefix: string) =>
        [...document.fonts].filter((face) =>
          face.family.replace(/["']/g, "").startsWith(prefix),
        )
      const sans = facesOf("DM Sans")
      const mono = facesOf("JetBrains Mono")
      // Fetch every face, so the check does not depend on which of them the
      // settings page happens to draw text with. A missing file rejects here.
      await Promise.all([...sans, ...mono].map((face) => face.load()))
      const status = (faces: FontFace[]) => faces.map((face) => face.status)
      return { sans: status(sans), mono: status(mono) }
    })

    // Each family is split into unicode-range subsets; every one is served.
    expect(loaded.sans).toContain("loaded")
    expect(loaded.mono).toContain("loaded")
  })
})
