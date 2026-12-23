import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { explains } from "gigbag.js/charts/changes"
import { anchorText, serializeDoc } from "gigbag.js/charts/doc"
import { importPasted } from "gigbag.js/charts/lyrics"
import { placeScoreChords } from "./chords"
import { guessBars } from "./guess"
import { chartLines, syllables } from "./lines"
import { applyTaps, type Placed } from "./taps"
import { scoreTimeline, type ScoreTimeline } from "./timeline"

const sung = scoreTimeline(
  new Uint8Array(readFileSync(new URL("../../../../tests/fixtures/amazing-grace.gp", import.meta.url))),
)

/** Bars of 4 beats at 120 bpm, with sections, one chord a bar and no vocal track. */
function plain(sections: ReadonlyArray<string | null>, chords: ReadonlyArray<string>): ScoreTimeline {
  return {
    bars: chords.map((_, i) => ({ tick: i * 3840, ticks: 3840, ms: i * 2000, section: sections[i] ?? null })),
    chords: chords.map((name, i) => ({ tick: i * 3840, name })),
    key: "C",
    melody: [],
  }
}

const matched = (lyrics: string, timeline: ScoreTimeline) => {
  const { doc, lines } = chartLines(importPasted(lyrics, timeline.key))
  const bars = guessBars(lines, timeline)
  return { doc, lines, bars }
}

describe("matching lyrics to a score's bars", () => {
  it("reads bar times in playing order from the file", () => {
    expect(sung.bars.map((b) => b.ms)).toEqual([0, 3000, 6000, 9000])
    expect(sung.melody).toHaveLength(8)
  })

  it("counts syllables roughly", () => {
    expect(syllables("Amazing grace, how sweet the sound")).toBe(8)
  })

  it("follows the vocal melody and puts the chords over the words", () => {
    const { doc, lines, bars } = matched("Amazing grace how sweet\nthe sound", sung)
    expect(bars).toEqual([[[1, 2]], [[3, 4]]])
    const out = placeScoreChords(doc, lines, bars, sung)
    expect(serializeDoc(out.doc)).toMatch(/^\{key: G\}\n\[G\]Amazing /)
    expect(explains(anchorText(doc), anchorText(out.doc), out.changes)).toBe(true)
  })

  it("matches headed lyrics to the score's sections, and a chorus written once to each time it is sung", () => {
    const timeline = plain(
      ["Intro", null, "Verse", null, "Chorus", null, "Solo", null, "Chorus", null],
      ["C", "G", "C", "F", "G", "Am", "E", "E", "G", "Am"],
    )
    const { bars } = matched("[Verse]\none two\nthree four\n\n[Chorus]\nfive six\nseven eight", timeline)
    expect(bars).toEqual([[[3, 3]], [[4, 4]], [[5, 5], [9, 9]], [[6, 6], [10, 10]]])
  })

  it("moves one tapped line and trims the line before it", () => {
    const timeline = plain([], ["C", "F", "G", "C", "F", "G", "C", "C"])
    const lines: ReadonlyArray<Placed> = [
      { bars: [[1, 3]], guess: true },
      { bars: [[4, 6]], guess: true },
      { bars: [[7, 8]], guess: true },
    ]
    // Tapped just before bar 3 starts: the line is bar 3 on, and reaches the next line.
    expect(applyTaps(lines, [{ line: 1, ms: 3900, add: false }], timeline)).toEqual([
      { bars: [[1, 2]], guess: true },
      { bars: [[3, 6]], guess: false },
      { bars: [[7, 8]], guess: true },
    ])
  })

  it("ends each tapped line where the next is tapped, sharing a bar tapped inside", () => {
    const timeline = plain([], ["C", "F", "G", "C", "F", "G"])
    const none: ReadonlyArray<Placed> = [
      { bars: [], guess: true },
      { bars: [], guess: true },
    ]
    const out = applyTaps(
      none,
      [
        { line: 0, ms: 0, add: false },
        { line: 1, ms: 5000, add: false },
      ],
      timeline,
    )
    expect(out.map((l) => l.bars)).toEqual([[[1, 3]], [[3, 4]]])
  })

  it("splits a shared bar between its two lines", () => {
    const timeline = plain([], ["C", "F", "G"])
    const two: ScoreTimeline = { ...timeline, chords: [...timeline.chords, { tick: 5760, name: "D" }] }
    const { doc, lines } = chartLines(importPasted("first line\nsecond line", "C"))
    const out = placeScoreChords(doc, lines, [[[1, 2]], [[2, 3]]], two)
    // The second line starts halfway through bar 2, where D sounds.
    expect(serializeDoc(out.doc).split("\n").slice(1)).toEqual(["[C]first [F]line", "[D]seco[G]nd line"])
  })
})
