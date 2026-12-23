/**
 * Puts the score's chords over a chart's words, from the alignment. The result
 * depends only on the words, the alignment and the score, so a correction
 * writes the whole chart again and unchanged lines come out unchanged. A chord's
 * time only picks its column; it is stored nowhere.
 */
import { composeChanges, type Change } from "gigbag.js/charts/changes"
import { placeChord, removeChord, type ChartDoc, type DocLine } from "gigbag.js/charts/doc"
import { isChordName } from "gigbag.js/charts/lyrics"
import type { BarRange } from "./guess"
import type { ChartLineRef } from "./lines"
import type { ScoreTimeline } from "./timeline"

type Chord = { readonly column: number; readonly chord: string }

export function placeScoreChords(
  doc: ChartDoc,
  lines: ReadonlyArray<ChartLineRef>,
  bars: ReadonlyArray<ReadonlyArray<BarRange>>,
  timeline: ScoreTimeline,
): { doc: ChartDoc; changes: Array<Change> } {
  let result = { doc, changes: [] as Array<Change> }
  const apply = (edit: { doc: ChartDoc; changes: Array<Change> }) => {
    result = { doc: edit.doc, changes: composeChanges(result.changes, edit.changes) }
  }
  let previous: { chord: string; block: number } | null = null
  for (const [i, ref] of lines.entries()) {
    const old = result.doc[ref.index] as Extract<DocLine, { kind: "lyrics" }>
    // A line of chords alone is the player's own: it has no words to place a chord on.
    if (old.text.trim() === "") continue
    for (let c = old.chords.length - 1; c >= 0; c--) apply(removeChord(result.doc, ref.index, c))
    const range = bars[i]![0]
    if (!range) continue
    const last: string | null = previous && previous.block === ref.block ? previous.chord : null
    const placed = lineChords(old.text, window(range, bars[i - 1]?.[0], bars[i + 1]?.[0], timeline), timeline, last)
    for (const { column, chord } of placed) apply(placeChord(result.doc, ref.index, column, chord))
    const sounding: string | null = placed.at(-1)?.chord ?? last
    previous = sounding === null ? null : { chord: sounding, block: ref.block }
  }
  return result
}

/** The ticks a line sounds in. A bar it shares with a neighbor is split where the singer rests. */
function window(range: BarRange, before: BarRange | undefined, after: BarRange | undefined, timeline: ScoreTimeline) {
  const bar = (position: number) => timeline.bars[position - 1]!
  const first = bar(range[0])
  const last = bar(range[1])
  return {
    start: before && before[1] === range[0] && before[0] < range[1] ? split(range[0], timeline) : first.tick,
    end: after && after[0] === range[1] && after[1] > range[0] ? split(range[1], timeline) : last.tick + last.ticks,
  }
}

/** Where the second of two lines in a bar begins: after the longest rest in it, else halfway. */
function split(position: number, timeline: ScoreTimeline): number {
  const { tick, ticks } = timeline.bars[position - 1]!
  const notes = timeline.melody.filter((t) => t >= tick && t < tick + ticks)
  let at = tick + ticks / 2
  let longest = 0
  for (let i = 1; i < notes.length; i++) {
    const rest = notes[i]! - notes[i - 1]!
    if (rest > longest) {
      longest = rest
      at = notes[i]!
    }
  }
  return at
}

/** The chords of one line: the one sounding as it starts, then each change, without repeating `last`. */
function lineChords(
  words: string,
  { start, end }: { start: number; end: number },
  timeline: ScoreTimeline,
  last: string | null,
): Array<Chord> {
  const sounding = timeline.chords.findLast((c) => c.tick <= start)
  const changes = timeline.chords.filter((c) => c.tick > start && c.tick < end)
  const notes = timeline.melody.filter((t) => t >= start && t < end)
  // The share of the line sung before a tick: by the melody's notes when there are any, else by time.
  const share = (tick: number) =>
    notes.length > 0 ? notes.filter((t) => t < tick).length / notes.length : (tick - start) / (end - start)
  const out: Array<Chord> = []
  let current = last
  for (const { tick, name } of sounding ? [sounding, ...changes] : changes) {
    if (name === current || !isChordName(name)) continue
    current = name
    const column = columnAt(words, share(Math.max(tick, start)))
    // Two chords cannot share a character: the later one moves right, and is dropped at the end of the line.
    const free = Math.max(column, (out.at(-1)?.column ?? -1) + 1)
    if (free < words.length) out.push({ column: free, chord: name })
  }
  return out
}

/** The character a share of the way along the words, moved to a word's start when one is next to it. */
function columnAt(words: string, share: number): number {
  const column = Math.min(words.length - 1, Math.round(share * words.length))
  for (const near of [column, column - 1, column + 1, column - 2]) {
    if (near >= 0 && /\S/.test(words[near] ?? "") && (near === 0 || /\s/.test(words[near - 1]!))) return near
  }
  return column
}
