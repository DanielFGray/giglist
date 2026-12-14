import { test, expect, getPw } from "./helpers"

/**
 * A page's `load` event waits for every stylesheet the document pulls in, and
 * for every frame in it, including content from a host the app does not serve.
 * A font host that answers slowly then makes the page slow to load, and the
 * suite's `page.goto` waits on `load` by default, so a slow third party reads
 * as a broken app.
 */
test.describe("page load", () => {
  test.describe.configure({ timeout: 45000 })

  test("settings loads while a third-party font host stalls", async ({
    page,
    testing,
  }) => {
    const stalled: string[] = []
    // A handler that neither continues, fulfils nor aborts leaves the request
    // pending for the life of the page: a font host that never answers. It
    // covers every frame, including the theme preview.
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => {
      stalled.push(route.request().url())
    })
    // Hold one image of the app's own for a few seconds, so `load` cannot fire
    // until the settings form has fetched its data and mounted the theme
    // preview frame: the order in which that frame would hold `load` open on a
    // slow machine.
    await page.addInitScript(() => {
      addEventListener("DOMContentLoaded", () => {
        const held = new Image()
        held.src = "/held-for-load-test.png"
        document.body.append(held)
      })
    })
    await page.route("**/held-for-load-test.png", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 6000))
      await route.abort()
    })

    await testing.login({ username: "test_load_fonts" })
    // The stall never ends, so any finite budget proves the point; a generous
    // one keeps a slow host from failing the test for the wrong reason.
    await page.goto("/settings", { waitUntil: "load", timeout: 20000 }).catch((error) => {
      throw new Error(`load waited on third-party requests: ${stalled.join(", ") || "(none seen)"}\n${error}`)
    })
    await expect(getPw(page, "settings-page")).toBeVisible({ timeout: 5000 })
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
    expect(loaded.sans.length).toBeGreaterThan(0)
    expect(loaded.mono.length).toBeGreaterThan(0)
    expect([...loaded.sans, ...loaded.mono].filter((status) => status !== "loaded")).toEqual([])
  })
})
