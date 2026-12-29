import { expect, test } from "@playwright/test"
import { BASE_URL } from "./baseUrl"

test("a page view names route patterns, not the band or user in a URL", async ({ page }) => {
  const sent: Array<string> = []
  await page.exposeFunction("recordBeacon", (body: string) => sent.push(body))
  // Playwright cannot read the body of a Blob beacon, so it is read in the page.
  await page.addInitScript(() => {
    const { recordBeacon } = window as unknown as { recordBeacon: (body: string) => void }
    navigator.sendBeacon = (_url, data) => {
      void (data as Blob).text().then(recordBeacon)
      return true
    }
  })

  // A full page load from another page of this site, as a link opened in a new tab is.
  await page.goto("/b/secret-band", { referer: `${BASE_URL}/u/secret_user` })
  // The tracker starts at hydration, so hide the page until a record is sent.
  await expect.poll(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")))
    return sent.length
  }).toBe(1)

  expect(JSON.parse(sent[0]!)).toMatchObject({ path: "/b/:slug", previous_path: "" })
  expect(sent[0]).not.toContain("secret")
})
