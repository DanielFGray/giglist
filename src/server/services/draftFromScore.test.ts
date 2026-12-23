import { exporter, importer, Settings } from "@coderline/alphatab"
import { describe, expect, test } from "vitest"
import { draftFromScore } from "./draftFromScore"

/** A Guitar Pro file written from alphaTex. */
const guitarPro = (tex: string) => {
  const settings = new Settings()
  const reader = new importer.AlphaTexImporter()
  reader.initFromString(tex, settings)
  return new exporter.Gp7Exporter().export(reader.readScore(), settings)
}

/** The chords of the draft, in order. */
const chords = (tex: string) => draftFromScore(guitarPro(tex))?.source.match(/(?<=\[)[A-G][^\]]*(?=\])/g)

/** One bar holding a named chord. */
const bar = (chord: string) => `3.3{ch "${chord}"}.1`

describe("draftFromScore plays the bars as alphaTab does", () => {
  test("a second ending with no repeat close is played", () => {
    expect(chords(`. \\ro ${bar("A")} | \\ae 1 \\rc 2 ${bar("B")} | \\ae 2 ${bar("C")} | ${bar("D")}`)).toEqual(["A", "B", "A", "C", "D"])
  })

  test("a D.S. al Fine jumps back", () => {
    expect(chords(`. ${bar("A")} | \\jump Segno ${bar("B")} | \\jump Fine ${bar("C")} | \\jump DalSegnoAlFine ${bar("D")}`)).toEqual(["A", "B", "C", "D", "B", "C"])
  })
})
