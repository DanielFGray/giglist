import { importer, midi, Settings, type model } from "@coderline/alphatab"
import type { MusicalKey } from "gigbag.js/charts/key"
import { TICKS_PER_QUARTER } from "gigbag.js/charts/score-bars"
import { scoreChords } from "gigbag.js/charts/score-chart"
import { guessKey } from "gigbag.js/charts/lyrics"

/** One bar as the player hears it: repeats, endings and jumps written out (docs/adr/0014). */
export type PlayedBar = {
  readonly tick: number
  readonly ticks: number
  /** Where the bar starts, in ms from the start of the song at the score's own tempo. */
  readonly ms: number
  /** The score's section marker on this bar, or null. A marker starts a section. */
  readonly section: string | null
}

/** What matching lines to bars needs from a score, as plain data. */
export type ScoreTimeline = {
  readonly bars: ReadonlyArray<PlayedBar>
  readonly chords: ReadonlyArray<{ readonly tick: number; readonly name: string }>
  readonly key: MusicalKey | null
  /** The ticks at which the vocal melody's notes start; empty when the score has no vocal track. */
  readonly melody: ReadonlyArray<number>
}

/**
 * Reads the timeline of a Guitar Pro file. Throws when alphaTab cannot read it.
 * The work has no bound, so the server calls it only through `ScoreDrafter`.
 */
export function scoreTimeline(bytes: Uint8Array): ScoreTimeline {
  const score = importer.ScoreLoader.loadScoreFromBytes(bytes, new Settings())
  const { played, chords, key } = scoreChords(score)
  const names = chords.map((c) => ({ tick: c.at, name: c.name }))
  return {
    bars: withMs(score, played),
    chords: names,
    key: key ?? guessKey(names.map((c) => `[${c.name}]`).join(" ")),
    melody: melodyOnsets(score, played),
  }
}

type Played = ReturnType<typeof scoreChords>["played"]

/** Each played bar's start in ms, through the tempo changes alphaTab plays. */
function withMs(score: model.Score, played: Played): Array<PlayedBar> {
  const generator = new midi.MidiFileGenerator(score, null, new midi.AlphaSynthMidiFileHandler(new midi.MidiFile()))
  generator.generate()
  const slices = generator.tickLookup.masterBars
  let ms = 0
  return played.map((p, i) => {
    const ticks = p.bar.calculateDuration()
    const bar = { tick: p.at, ticks, ms: Math.round(ms), section: p.bar.section?.text.trim() || null }
    const slice = slices[i]!
    const changes = slice.tempoChanges
    for (const [k, change] of changes.entries()) {
      const from = Math.max(change.tick, slice.start)
      const to = Math.min(changes[k + 1]?.tick ?? slice.end, slice.end)
      ms += (Math.max(0, to - from) / TICKS_PER_QUARTER) * (60_000 / change.tempo)
    }
    return bar
  })
}

const VOCAL_TRACK = /vocal|voice|vox|sing|melody/i

/** The vocal track: the one with the most sung syllables, else one whose name says so. */
function vocalTrack(score: model.Score): model.Track | null {
  const syllables = (track: model.Track) =>
    track.staves
      .flatMap((s) => s.bars.flatMap((b) => b.voices.flatMap((v) => v.beats)))
      .filter((b) => b.lyrics?.some(Boolean)).length
  const sung = score.tracks
    .map((track) => ({ track, n: syllables(track) }))
    .filter((t) => t.n > 0)
    .sort((a, b) => b.n - a.n)[0]
  return sung?.track ?? score.tracks.find((t) => VOCAL_TRACK.test(t.name)) ?? null
}

/** Where the vocal track starts a note, in playing order. A note tied over starts nothing. */
function melodyOnsets(score: model.Score, played: Played): Array<number> {
  const staff = vocalTrack(score)?.staves[0]
  if (!staff) return []
  return played.flatMap((p) =>
    (staff.bars[p.bar.index]?.voices[0]?.beats ?? [])
      .filter((beat) => !beat.isRest && beat.notes.some((note) => !note.isTieDestination))
      .map((beat) => p.at + beat.playbackStart),
  )
}
