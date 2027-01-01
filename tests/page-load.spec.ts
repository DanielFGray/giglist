import type { Page } from "@playwright/test"
import { test, expect, getPw, testSlug } from "./helpers"

/**
 * A page's `load` event waits for every stylesheet the document pulls in, and
 * for every frame in it, including content from a host the app does not serve.
 * A font host that answers slowly then makes the page slow to load, and the
 * suite's `page.goto` waits on `load` by default, so a slow third party reads
 * as a broken app.
 */

/**
 * Never answers the remote font hosts, and holds one image of the app's own
 * until `release()` is called. The hold keeps `load` pending while the page
 * fetches its data and renders, so a frame mounted then would be in the DOM at
 * `load`; without it, `load` could fire before the frame mounts and the race
 * the test covers would not happen.
 */
const holdLoadWithStalledFonts = async (page: Page) => {
  const stalled: string[] = []
  // A handler that neither continues, fulfils nor aborts leaves the request
  // pending for the life of the page: a font host that never answers.
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => {
    stalled.push(route.request().url())
  })
  await page.addInitScript(() => {
    addEventListener("DOMContentLoaded", () => {
      const held = new Image()
      held.src = "/held-for-load-test.png"
      document.body.append(held)
    })
  })
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/held-for-load-test.png", async (route) => {
    await held
    await route.abort()
  })
  return { stalled, release }
}

/** Lets React commit the route loader's result before the held image is released. */
const commitLoadedPage = (page: Page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))),
  )

test.describe("page load", () => {
  test.describe.configure({ timeout: 45000 })

  test("settings loads while a third-party font host stalls", async ({
    page,
    testing,
  }) => {
    const { stalled, release } = await holdLoadWithStalledFonts(page)

    await testing.login({ username: "test_load_fonts" })
    const emails = page.waitForResponse((res) => res.url().includes("/api/auth/emails"))
    await page.goto("/settings", { waitUntil: "domcontentloaded", timeout: 20000 })
    await (await emails).finished()
    await commitLoadedPage(page)
    release()
    await page.waitForLoadState("load", { timeout: 20000 }).catch((error) => {
      throw new Error(`load waited on third-party requests: ${stalled.join(", ") || "(none seen)"}\n${error}`)
    })
    await expect(getPw(page, "settings-page")).toBeVisible({ timeout: 5000 })
  })

  test("a public band page loads while its theme's font host stalls", async ({
    page,
    testing,
  }) => {
    const { stalled, release } = await holdLoadWithStalledFonts(page)

    await testing.login({ username: "test_load_public_band" })
    const bandRes = await page.request.post("/api/my/bands", {
      data: { slug: testSlug("load-public-band"), name: "Load Band" },
    })
    expect(bandRes.ok(), await bandRes.text()).toBe(true)
    const band = (await bandRes.json()) as { id: string; slug: string }
    const publicRes = await page.request.put(`/api/my/bands/${band.id}`, { data: { is_public: true } })
    expect(publicRes.ok(), await publicRes.text()).toBe(true)

    await page.context().clearCookies()
    const profile = page.waitForResponse((res) => res.url().includes(`/api/public/bands/${band.slug}`))
    await page.goto(`/b/${band.slug}`, { waitUntil: "domcontentloaded", timeout: 20000 })
    await (await profile).finished()
    await commitLoadedPage(page)
    release()
    await page.waitForLoadState("load", { timeout: 20000 }).catch((error) => {
      throw new Error(`load waited on third-party requests: ${stalled.join(", ") || "(none seen)"}\n${error}`)
    })
    await expect(page.frameLocator('[data-pwid="public-band-page"]').locator("h1")).toHaveText("Load Band", {
      timeout: 5000,
    })
  })

  test("a public user profile loads while its theme's font host stalls", async ({
    page,
    testing,
  }) => {
    const { stalled, release } = await holdLoadWithStalledFonts(page)

    const me = await testing.login({ username: "test_load_public_user" })
    const update = await page.request.put("/api/auth/me", {
      data: { username: me.username, name: null, bio: null, avatar_url: null, is_public: true },
    })
    expect(update.ok(), await update.text()).toBe(true)

    await page.context().clearCookies()
    const profile = page.waitForResponse((res) => res.url().includes(`/api/public/users/${me.username}`))
    await page.goto(`/u/${me.username}`, { waitUntil: "domcontentloaded", timeout: 20000 })
    await (await profile).finished()
    await commitLoadedPage(page)
    release()
    await page.waitForLoadState("load", { timeout: 20000 }).catch((error) => {
      throw new Error(`load waited on third-party requests: ${stalled.join(", ") || "(none seen)"}\n${error}`)
    })
    await expect(page.frameLocator('[data-pwid="public-user-page"]').locator("body")).toContainText(
      `@${me.username}`,
      { timeout: 5000 },
    )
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
