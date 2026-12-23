import { readFileSync } from "node:fs"
import { test, expect, getPw, testSlug } from "./helpers"

// Four bars of 3 seconds each in G, with a vocal track.
const score = readFileSync(new URL("./fixtures/amazing-grace.gp", import.meta.url))

test("pasted lyrics get the score's chords, and a tap along moves a guessed line", async ({ page, testing }) => {
  await testing.login()
  const band = await page.request.post("/api/my/bands", { data: { slug: testSlug("match"), name: "Test: match" } })
  expect(band.ok(), await band.text()).toBe(true)
  const bandId = (await band.json()).id as string
  const created = await page.request.post("/api/songs", {
    data: { band_id: bandId, title: "Grace", artist: null, key: "G", tempo_bpm: null, duration_seconds: null, capo: null, notes: null },
  })
  expect(created.ok(), await created.text()).toBe(true)
  const songId = (await created.json()).id as string
  const uploaded = await page.request.post(
    `/api/scores?${new URLSearchParams({ song_id: songId, name: "Tab", file_name: "amazing-grace.gp" })}`,
    { data: score, headers: { "content-type": "application/octet-stream" } },
  )
  expect(uploaded.status()).toBe(201)

  await page.goto(`/band/${bandId}/songs/${songId}`)
  await getPw(page, "song-edit").click()
  await getPw(page, "lyrics-add").click()
  await getPw(page, "lyrics-form-text").fill("[Verse 1]\nAmazing grace how sweet\nthe sound")
  await getPw(page, "lyrics-form-submit").click()

  // The guess is shown for checking, over a chart that now holds the pasted words and the score's chords.
  const lines = getPw(page, "align-line")
  await expect(lines).toHaveCount(2, { timeout: 30000 })
  await expect(getPw(page, "align-guesses")).toHaveText("2 lines are guesses.")
  const chart = getPw(page, "lyrics-chart")
  await expect(chart).toContainText("Amazing")
  await expect(chart).toContainText("G")

  // Seek to where the second line starts, say so, and save.
  await expect(getPw(page, "score-viewer")).toHaveAttribute("data-rendered", "true", { timeout: 30000 })
  await lines.nth(1).click()
  await expect(getPw(page, "align-next")).toHaveText("Next: the sound")
  await getPw(page, "score-progress").fill("9000")
  await expect(getPw(page, "score-time")).toContainText("0:09 /")
  await getPw(page, "align-tap").click()
  await getPw(page, "align-save").click()

  await expect(getPw(page, "align-guesses")).toHaveText("1 line is a guess.")
  await expect(getPw(page, "align-bars")).toHaveText(["bars 1–3", "bar 4"])

  // The match is stored with the chart.
  await page.reload()
  await getPw(page, "chart-match").click()
  await expect(getPw(page, "align-bars")).toHaveText(["bars 1–3", "bar 4"])
  await expect(getPw(page, "chart-draft")).toBeVisible()
})
