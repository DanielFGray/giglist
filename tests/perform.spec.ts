import { readFileSync } from "node:fs"
import type { Page } from "@playwright/test"
import { test, expect, getPw, createGig } from "./helpers"

const chordSize = (page: Page) => getPw(page, "lyrics-chart").evaluate((n) => parseFloat(getComputedStyle(n).fontSize))

test.describe("performance mode", () => {
  test("steps through the gig's setlists by keyboard, buttons, list and swipe, showing each song in its own key", async ({ page, testing }) => {
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    await page.goto(`/band/${bandId}/gigs/${gigId}`)
    await getPw(page, "gig-perform").click()

    // The first song, with the setlist it is in and the song after it.
    await expect(getPw(page, "perform-title")).toHaveText("Alpha", { timeout: 10000 })
    await expect(getPw(page, "perform-section")).toHaveText("Set 1")
    await expect(getPw(page, "perform-position")).toHaveText("1 / 3")
    await expect(getPw(page, "perform-next-title")).toHaveText("Next: Beta")
    await expect(getPw(page, "perform-prev")).toBeDisabled()
    // The song list heads each setlist with its name.
    await expect(getPw(page, "perform-set-heading")).toHaveText(["Set 1", "Encore"])

    // The overlay is a modal dialog over the whole window, and takes focus.
    const stage = getPw(page, "perform")
    await expect(stage).toHaveAttribute("role", "dialog")
    await expect(stage).toHaveAccessibleName("Performance mode: Friday")
    await expect(stage).toBeFocused()
    const box = (await stage.boundingBox())!
    expect(box).toMatchObject({ x: 0, y: 0, width: 1280, height: 720 })

    // Arrow key: Beta, in the key its entry overrides to, with the player's mark and no editing tools.
    await page.keyboard.press("ArrowRight")
    await expect(getPw(page, "perform-title")).toHaveText("Beta")
    await expect(page).toHaveURL(/at=2/)
    await expect(getPw(page, "perform-meta")).toContainText("Bb")
    await expect(getPw(page, "perform-notes")).toHaveText("Watch the break")
    await expect.poll(async () => [...new Set((await getPw(page, "chart-chord").allTextContents()).filter(Boolean))].sort()).toEqual(["Bb", "Eb"])
    await expect(getPw(page, "mark")).toHaveText("tacet", { timeout: 10000 })
    await expect(getPw(page, "marks-toolbar")).toHaveCount(0)

    // A tapped chord shows its shapes; Escape then closes the shapes and stays on stage.
    const chord = getPw(page, "chart-chord").filter({ hasText: /^Bb$/ }).first()
    await chord.click()
    await expect(getPw(page, "chord-shapes")).toHaveAttribute("role", "dialog")
    await expect(getPw(page, "chord-shapes")).toHaveAttribute("aria-label", "Bb on guitar")
    await page.keyboard.press("Escape")
    await expect(getPw(page, "chord-shapes")).toHaveCount(0)
    await expect(chord).toBeFocused()
    await expect(getPw(page, "perform-title")).toHaveText("Beta")

    // The stage's own Chord diagrams setting, in its View panel: Off makes a chord text that opens nothing.
    await getPw(page, "perform-settings-open").click()
    await getPw(page, "perform-diagrams").selectOption("off")
    await getPw(page, "chart-chord").filter({ hasText: /^Bb$/ }).first().click()
    await expect(getPw(page, "chord-shapes")).toHaveCount(0)
    await getPw(page, "perform-settings-open").click()
    await getPw(page, "perform-diagrams").selectOption("guitar")
    await getPw(page, "chart-chord").filter({ hasText: /^Bb$/ }).first().click()
    await expect(getPw(page, "chord-shapes")).toBeVisible()
    await page.keyboard.press("Escape")

    // Button, then the list, then space and back.
    await getPw(page, "perform-next").click()
    await expect(getPw(page, "perform-title")).toHaveText("Gamma")
    await expect(getPw(page, "perform-section")).toHaveText("Encore")
    await expect(getPw(page, "perform-next")).toBeDisabled()
    await getPw(page, "perform-song").first().click()
    await expect(getPw(page, "perform-title")).toHaveText("Alpha")
    await expect(getPw(page, "perform-song").first()).toHaveAttribute("data-current", "true")
    await page.keyboard.press(" ")
    await expect(getPw(page, "perform-title")).toHaveText("Beta")
    await page.keyboard.press("ArrowLeft")
    await expect(getPw(page, "perform-title")).toHaveText("Alpha")

    // A sideways swipe moves on; a short or mostly vertical touch does not.
    const swipe = (dx: number, dy: number) =>
      getPw(page, "perform-scroller").evaluate((el, [dx, dy]) => {
        const touch = (x: number, y: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y })
        const fire = (type: string, x: number, y: number, ended = false) =>
          el.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: ended ? [] : [touch(x, y)], changedTouches: [touch(x, y)] }))
        fire("touchstart", 400, 300)
        fire("touchend", 400 + dx!, 300 + dy!, true)
      }, [dx, dy])
    await swipe(-20, 0)
    await expect(getPw(page, "perform-title")).toHaveText("Alpha")
    await swipe(-150, 10)
    await expect(getPw(page, "perform-title")).toHaveText("Beta")
    await swipe(150, 10)
    await expect(getPw(page, "perform-title")).toHaveText("Alpha")

    // Escape leaves.
    await page.keyboard.press("Escape")
    await expect(getPw(page, "gig-perform")).toBeVisible({ timeout: 10000 })
    await expect(getPw(page, "perform")).toHaveCount(0)
  })

  test("Escape closes the View panel without leaving the stage", async ({ page, testing }) => {
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    await page.goto(`/band/${bandId}/gigs/${gigId}/perform?at=2`)
    await expect(getPw(page, "perform-title")).toHaveText("Beta", { timeout: 10000 })

    await getPw(page, "perform-settings-open").click()
    await getPw(page, "perform-diagrams").selectOption("staff")
    await getPw(page, "perform-diagrams").focus()
    await page.keyboard.press("Escape")

    await expect(getPw(page, "perform-settings")).toBeHidden()
    await expect(getPw(page, "perform-title")).toHaveText("Beta")
    await expect(page).toHaveURL(/\/perform/)
  })

  test("a chord panel opened on stage keeps the stage palette in light mode, while a song page keeps the page palette", async ({ page, testing }) => {
    await page.addInitScript(() => localStorage.setItem("setlist-theme", "light"))
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    await page.goto(`/band/${bandId}/gigs/${gigId}/perform?at=2`)
    await expect(getPw(page, "lyrics-chart")).toBeVisible({ timeout: 10000 })
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("light"))).toBe(true)

    const panelColors = (panel: ReturnType<typeof getPw>) =>
      panel.evaluate((el) => ({
        inStage: el.closest(".stage") !== null,
        background: getComputedStyle(el.parentElement!).backgroundColor,
        color: getComputedStyle(el).color,
      }))

    await getPw(page, "chart-chord").filter({ hasText: /\S/ }).first().click()
    const stagePanel = getPw(page, "chord-shapes")
    await expect(stagePanel).toBeVisible()
    const onStage = await panelColors(stagePanel)
    expect(onStage.inStage).toBe(true)
    expect(onStage.background).toBe("rgb(22, 22, 25)")
    expect(onStage.color).not.toBe("rgb(28, 25, 23)")
    await page.keyboard.press("Escape")

    const songs = (await (await page.request.get(`/api/songs/band/${bandId}`)).json()) as Array<{ id: string; title: string }>
    const beta = songs.find((song) => song.title === "Beta")!
    await page.goto(`/band/${bandId}/songs/${beta.id}`)
    await expect(getPw(page, "lyrics-chart")).toBeVisible({ timeout: 10000 })
    await getPw(page, "chart-chord").filter({ hasText: /\S/ }).first().click()
    const songPanel = getPw(page, "chord-shapes")
    await expect(songPanel).toBeVisible()
    const onSongPage = await panelColors(songPanel)
    expect(onSongPage.inStage).toBe(false)
    expect(onSongPage.background).toBe("rgb(250, 250, 249)")
    expect(onSongPage.color).toBe("rgb(28, 25, 23)")
  })

  test("the chord panel stays open and follows its chord when the stage scrolls or auto-scrolls", async ({ page, testing }) => {
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    await page.setViewportSize({ width: 1280, height: 600 })
    await page.goto(`/band/${bandId}/gigs/${gigId}/perform?at=2`)
    await expect(getPw(page, "lyrics-chart")).toBeVisible({ timeout: 10000 })
    const scroller = getPw(page, "perform-scroller")
    await scroller.evaluate((el) => {
      const pad = document.createElement("div")
      pad.style.height = "4000px"
      el.appendChild(pad)
    })

    const chord = getPw(page, "chart-chord").filter({ hasText: /\S/ }).first()
    await chord.click()
    const panel = getPw(page, "chord-shapes")
    await expect(panel).toBeVisible()
    const gap = async () => {
      const chordBox = (await chord.boundingBox())!
      const panelBox = (await panel.boundingBox())!
      return Math.round(panelBox.y - chordBox.y)
    }
    const beforeY = (await chord.boundingBox())!.y
    const beforeGap = await gap()

    await scroller.evaluate((el) => {
      el.scrollTop += 60
    })
    await expect.poll(async () => (await chord.boundingBox())!.y).toBeLessThan(beforeY - 30)
    await expect(panel).toBeVisible()
    await expect.poll(gap).toBe(beforeGap)

    const scroll = getPw(page, "perform-scroll")
    // Start the stage's auto-scroll without a press outside the panel (which
    // would close the panel); its first ticks must keep the panel with the chord.
    await scroll.evaluate((el) => {
      const button = el as HTMLElement
      button.click()
      button.click()
      button.click()
    })
    const start = await scroller.evaluate((el) => el.scrollTop)
    await expect.poll(async () => (await scroller.evaluate((el) => el.scrollTop)) - start, { timeout: 10000 }).toBeGreaterThan(10)
    await expect(panel).toBeVisible()
    await expect.poll(gap).toBe(beforeGap)
    await scroll.evaluate((el) => (el as HTMLElement).click())
  })

  test("a setlist's own stage page plays only its songs, and Escape goes back to it", async ({ page, testing }) => {
    await testing.login()
    const { bandId, setlistId } = await createGig(page)
    await page.goto(`/band/${bandId}/setlists/${setlistId}`)
    await getPw(page, "setlist-perform").click()
    await expect(getPw(page, "perform-title")).toHaveText("Alpha", { timeout: 10000 })
    await expect(getPw(page, "perform-position")).toHaveText("1 / 2")
    await expect(getPw(page, "perform-section")).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(getPw(page, "setlist-perform")).toBeVisible({ timeout: 10000 })
  })

  test("opens at the song number in the address, and remembers the text size", async ({ page, testing }) => {
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    await page.goto(`/band/${bandId}/gigs/${gigId}/perform?at=2`)
    await expect(getPw(page, "perform-title")).toHaveText("Beta", { timeout: 10000 })
    await expect(getPw(page, "lyrics-chart")).toBeVisible({ timeout: 10000 })

    const before = await chordSize(page)
    await getPw(page, "perform-larger").click()
    await expect.poll(() => chordSize(page)).toBeGreaterThan(before)
    const larger = await chordSize(page)
    await page.keyboard.press("-")
    await expect.poll(() => chordSize(page)).toBeLessThan(larger)
    await getPw(page, "perform-larger").click()

    await page.reload()
    await expect(getPw(page, "lyrics-chart")).toBeVisible({ timeout: 10000 })
    expect(await chordSize(page)).toBe(larger)

    // A number past the end holds at the last song.
    await page.goto(`/band/${bandId}/gigs/${gigId}/perform?at=99`)
    await expect(getPw(page, "perform-title")).toHaveText("Gamma", { timeout: 10000 })
  })

  test("a chart view setting chosen on the stage shows on the song page, and back, after each page loads", async ({ page, testing }) => {
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    const stage = `/band/${bandId}/gigs/${gigId}/perform?at=2`
    await page.goto(stage)
    await expect(getPw(page, "lyrics-chart")).toBeVisible({ timeout: 10000 })
    await getPw(page, "perform-settings-open").click()
    await getPw(page, "perform-diagrams").selectOption("staff")

    const songs = (await (await page.request.get(`/api/songs/band/${bandId}`)).json()) as Array<{ id: string; title: string }>
    const beta = songs.find((song) => song.title === "Beta")!
    await page.goto(`/band/${bandId}/songs/${beta.id}`)
    await getPw(page, "chart-settings-open").click()
    await expect(getPw(page, "chart-diagrams")).toHaveValue("staff")
    await getPw(page, "chart-diagrams").selectOption("piano")

    await page.goto(stage)
    await expect(getPw(page, "lyrics-chart")).toBeVisible({ timeout: 10000 })
    await getPw(page, "perform-settings-open").click()
    await expect(getPw(page, "perform-diagrams")).toHaveValue("piano")
  })

  test("a phone-width screen shows one song and no list; a tablet shows the list beside it", async ({ page, testing }) => {
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto(`/band/${bandId}/gigs/${gigId}/perform`)
    await expect(getPw(page, "perform-title")).toHaveText("Alpha", { timeout: 10000 })
    await expect(getPw(page, "perform-song")).toHaveCount(3)
    await expect(getPw(page, "perform-song").first()).toBeHidden()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    await page.setViewportSize({ width: 1024, height: 700 })
    await expect(getPw(page, "perform-song").first()).toBeVisible()
  })

  test("on a phone, the stage header shows the whole setlist name beside three other performers, and keeps Exit on screen", async ({ page, testing }) => {
    await testing.login()
    const { bandId, setlistId } = await createGig(page)
    const stage = `/band/${bandId}/setlists/${setlistId}/perform`
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto(stage)
    // Each open page is a performer of its own, so three more tabs stand in for three bandmates.
    for (let i = 0; i < 3; i++) await (await page.context().newPage()).goto(stage)
    await expect(getPw(page, "viewer-follow")).toHaveCount(3)

    const name = getPw(page, "perform-setlist")
    await expect(name).toHaveText("Set 1")
    await expect(name).toBeInViewport({ ratio: 1 })
    // An ellipsis leaves the text wider than its box.
    expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)

    // A folded phone's cover screen: too narrow for the row of buttons even with their labels broken over two lines.
    await page.setViewportSize({ width: 280, height: 640 })
    await expect(getPw(page, "perform-exit")).toBeInViewport({ ratio: 1 })
  })

  test("the chord strip checkbox draws the strip of chords above the chart", async ({ page, testing }) => {
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    // The second song is the one with a lyrics chart.
    await page.goto(`/band/${bandId}/gigs/${gigId}/perform?at=2`)
    await expect(getPw(page, "lyrics-chart")).toBeVisible({ timeout: 10000 })
    await expect(getPw(page, "chord-strip")).toHaveCount(0)

    await getPw(page, "perform-settings-open").click()
    await getPw(page, "perform-show-chords-above").check()
    const strip = getPw(page, "chord-strip")
    await expect(strip).toBeVisible()
    await expect(strip.locator("[data-pwid=chord-strip-entry]")).not.toHaveCount(0)
  })

  test("a song with only a score shows neither chord control", async ({ page, testing }) => {
    // Login, a gig, a score upload and a 20s wait for the viewer share one 30s budget; a loaded run exhausts it.
    test.slow()
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    // The first song has no chart; giving it a score makes it score-only.
    const entries = (await (await page.request.get(`/api/gigs/${gigId}/entries`)).json()) as Array<{ song_id: string }>
    const scoreOnly = entries[0]!.song_id
    const upload = await page.request.post(
      `/api/scores?${new URLSearchParams({ song_id: scoreOnly, name: "Four tracks", file_name: "four-tracks.gp5" })}`,
      { data: readFileSync(new URL("./fixtures/four-tracks.gp5", import.meta.url)), headers: { "content-type": "application/octet-stream" } },
    )
    expect(upload.ok(), await upload.text()).toBe(true)

    await page.goto(`/band/${bandId}/gigs/${gigId}/perform?at=1`)
    await expect(getPw(page, "score-viewer")).toBeVisible({ timeout: 20000 })
    await expect(getPw(page, "perform-diagrams")).toHaveCount(0)
    await expect(getPw(page, "perform-show-chords-above")).toHaveCount(0)
  })

  test("a draft chord chart says on stage that it is a draft", async ({ page, testing }) => {
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    // The first song has no chart; the score's upload writes it a draft.
    const entries = (await (await page.request.get(`/api/gigs/${gigId}/entries`)).json()) as Array<{ song_id: string }>
    const upload = await page.request.post(
      `/api/scores?${new URLSearchParams({ song_id: entries[0]!.song_id, name: "Sung", file_name: "amazing-grace.gp" })}`,
      { data: readFileSync(new URL("./fixtures/amazing-grace.gp", import.meta.url)), headers: { "content-type": "application/octet-stream" } },
    )
    expect(upload.ok(), await upload.text()).toBe(true)

    await page.goto(`/band/${bandId}/gigs/${gigId}/perform?at=1`)
    await expect(getPw(page, "chart-draft")).toContainText("worked out from the notes", { timeout: 10000 })
    await expect(getPw(page, "lyrics-chart")).toContainText("Amazing")
  })

  test("auto-scroll moves a long chart down and stops when switched off", async ({ page, testing }) => {
    await testing.login()
    const { bandId, gigId } = await createGig(page)
    await page.setViewportSize({ width: 1280, height: 300 })
    await page.goto(`/band/${bandId}/gigs/${gigId}/perform?at=2`)
    await expect(getPw(page, "lyrics-chart")).toBeVisible({ timeout: 10000 })
    // Make the scroll area longer than the window so there is something to scroll.
    await getPw(page, "perform-scroller").evaluate((el) => {
      const pad = document.createElement("div")
      pad.style.height = "4000px"
      el.appendChild(pad)
    })
    const top = () => getPw(page, "perform-scroller").evaluate((el) => el.scrollTop)
    await getPw(page, "perform-scroll").click()
    await getPw(page, "perform-scroll").click()
    await getPw(page, "perform-scroll").click()
    await expect.poll(top, { timeout: 10000 }).toBeGreaterThan(20)
    await getPw(page, "perform-scroll").click()
    await expect(getPw(page, "perform-scroll")).toHaveText("Scroll off")
    const stopped = await top()
    await expect.poll(top, { timeout: 1000, intervals: [100] }).toBe(stopped)
  })
})
