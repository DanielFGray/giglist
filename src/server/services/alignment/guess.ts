/**
 * The first guess at which bars each chart line goes with. One search places
 * every line at once, scoring each candidate run of bars on what the score
 * says: section names, the vocal melody's notes and rests, and chord patterns
 * that repeat. Lines go in order; bars no line takes (an intro, a solo) cost
 * little when nobody sings in them.
 */
import { syllables, type ChartLineRef } from "./lines"
import type { ScoreTimeline } from "./timeline"

/** 1-based, inclusive positions in playing order. */
export type BarRange = readonly [from: number, to: number]

/**
 * The most a guess takes on. It runs on the server's own thread and its time
 * grows with lines times bars; at both limits it stays well under a second
 * (alignment.test.ts). A long song has about 150 lines and 300 bars.
 */
export const MAX_LINES = 200
export const MAX_BARS = 600

/** A score section: the bars from one section marker to the next, and the kind its marker names. */
type Section = { readonly kind: string | null; readonly from: number; readonly to: number }

/** "Verse 2" and "verse" are the same kind of section. */
const kind = (name: string) => name.toLowerCase().replace(/[^a-z]+/g, " ").trim()

function scoreSections(timeline: ScoreTimeline): Array<Section> {
  const starts = timeline.bars.flatMap((bar, i) => (bar.section !== null || i === 0 ? [i + 1] : []))
  return starts.map((from, k) => {
    const name = timeline.bars[from - 1]!.section
    return { kind: name === null ? null : kind(name), from, to: (starts[k + 1] ?? timeline.bars.length + 1) - 1 }
  })
}

/** Sections whose names say nobody sings in them. */
const UNSUNG = /^(intro|outro|solo|interlude|instrumental|break|coda)\b/

/** Melody notes starting in each bar, indexed by position. */
function notesPerBar(timeline: ScoreTimeline): Array<number> {
  const counts = Array.from({ length: timeline.bars.length + 1 }, () => 0)
  let bar = 0
  for (const tick of timeline.melody) {
    while (bar + 1 < timeline.bars.length && timeline.bars[bar + 1]!.tick <= tick) bar++
    counts[bar + 1]!++
  }
  return counts
}

/** Positions that begin a four-bar chord pattern heard more than once. */
function patternStarts(timeline: ScoreTimeline): Set<number> {
  const named = timeline.bars.map((bar) =>
    timeline.chords
      .filter((c) => c.tick >= bar.tick && c.tick < bar.tick + bar.ticks)
      .map((c) => c.name)
      .join(" "),
  )
  const seen = new Map<string, Array<number>>()
  for (let i = 0; i + 4 <= named.length; i++) {
    const key = named.slice(i, i + 4).join("|")
    if (key === "|||") continue
    seen.set(key, [...(seen.get(key) ?? []), i + 1])
  }
  return new Set([...seen.values()].filter((at) => at.length > 1).flat())
}

/**
 * The guessed bar ranges of each line, in the order of `lines`; empty for a
 * line that found no bars. A chorus the chart writes once also gets the later
 * sections of its name that no line took.
 */
export function guessBars(
  lines: ReadonlyArray<ChartLineRef>,
  timeline: ScoreTimeline,
): Array<ReadonlyArray<BarRange>> {
  const n = timeline.bars.length
  const count = lines.length
  if (n === 0 || count === 0) return lines.map(() => [])
  const sections = scoreSections(timeline)
  const sectionAt = Array.from<Section>({ length: n + 1 })
  for (const section of sections) for (let i = section.from; i <= section.to; i++) sectionAt[i] = section
  const notes = notesPerBar(timeline)
  const sung = timeline.melody.length > 0
  const patterns = patternStarts(timeline)
  // Read once: the search asks about each line and section many thousands of times.
  const unsungSections = new Set(sections.filter((s) => UNSUNG.test(s.kind ?? "")))
  const unsung = (position: number) => unsungSections.has(sectionAt[position]!)
  const lineKinds = lines.map((line) => (line.section === null ? null : kind(line.section)))
  const wanted = lines.map((line) => Math.max(1, syllables(line.words)))
  const again = playedAgain(lines, lineKinds, sections)
  const singable = timeline.bars.filter((_, i) => !unsung(i + 1) && !again.has(sectionAt[i + 1]!)).length || n
  const expected = singable / count
  const maxLen = Math.min(n, Math.max(8, Math.ceil(2 * expected)))
  const noteSum = notes.reduce<Array<number>>((sums, x) => [...sums, (sums.at(-1) ?? 0) + x], [])
  const gap = Array.from({ length: n + 1 }, () => 0)
  // How many unsung bars there are up to each position, for a score with no melody to go by.
  const unsungSum = Array.from({ length: n + 1 }, () => 0)
  for (let i = 1; i <= n; i++) unsungSum[i] = unsungSum[i - 1]! + (unsung(i) ? 1 : 0)
  // What leaving a bar without a line costs: much when the chart should have words for it.
  for (let i = 1; i <= n; i++) {
    const skip = again.has(sectionAt[i]!) ? 0.02 : sung ? notes[i]! * 1.2 + 0.05 : unsung(i) ? 0.02 : 0.5
    gap[i] = gap[i - 1]! + skip
  }

  const cost = (line: number, from: number, to: number): number => {
    const first = lines[line - 1]?.block !== lines[line]!.block
    const length = to - from + 1
    let total: number
    if (sung) {
      const want = wanted[line]!
      const have = noteSum[to]! - noteSum[from - 1]!
      total = Math.abs(have - want) * 0.6 + (have === 0 ? 2 : 0) + 0.02 * length
      // A line starts after the singer's rest, or at least with a note.
      if (notes[from] === 0) total += 0.5
    } else {
      total = ((length - expected) / expected) ** 2 * 2
      total += 2 * (unsungSum[to]! - unsungSum[from - 1]!)
    }
    const section = sectionAt[from]!
    const name = lineKinds[line]!
    if (section.from === from) {
      if (first) total -= name !== null && section.kind === name ? 3 : 1.5
      else total -= 0.2
    }
    // A line headed one thing does not belong in a section marked another.
    if (name !== null && section.kind !== null && section.kind !== name) total += 1.5
    if (sectionAt[to] !== section) total += 2
    if (patterns.has(from)) total -= 0.3
    else if ((from - section.from) % 2 === 0) total -= 0.1
    return total
  }

  // best[line][to]: the cheapest placing of the lines through `line` with that line ending at bar `to`.
  const best = lines.map(() => Array.from({ length: n + 1 }, () => Infinity))
  const back = lines.map(() => Array.from<{ from: number; prev: number }>({ length: n + 1 }))
  for (let line = 0; line < count; line++) {
    // The cheapest previous end before `from`, with the bars between counted as skipped.
    let prefix = line === 0 ? 0 : Infinity
    let prefixAt = 0
    for (let from = 1; from <= n; from++) {
      if (line > 0) {
        const candidate = best[line - 1]![from - 1]! - gap[from - 1]!
        if (from > 1 && candidate < prefix) {
          prefix = candidate
          prefixAt = from - 1
        }
      }
      // Two lines may share a bar, at a small price.
      const shared = line === 0 ? Infinity : best[line - 1]![from]! + 0.5
      const apart = prefix + gap[from - 1]!
      const before = Math.min(apart, shared)
      if (before === Infinity) continue
      const prev = apart <= shared ? prefixAt : from
      for (let to = from; to <= Math.min(n, from + maxLen - 1); to++) {
        const total = before + cost(line, from, to)
        if (total < best[line]![to]!) {
          best[line]![to] = total
          back[line]![to] = { from, prev }
        }
      }
    }
  }

  let end = 0
  let least = Infinity
  for (let to = 1; to <= n; to++) {
    const total = best[count - 1]![to]! + gap[n]! - gap[to]!
    if (total < least) {
      least = total
      end = to
    }
  }
  const placed = Array.from({ length: count }, (): BarRange | null => null)
  for (let line = count - 1; line >= 0 && end > 0; line--) {
    const step = back[line]![end]!
    placed[line] = [step.from, end]
    end = step.prev
  }
  return addRepeats(lines, lineKinds, sections, sectionAt, placed)
}

/** The sections the score plays more often than the chart writes them, past the ones it writes. */
function playedAgain(
  lines: ReadonlyArray<ChartLineRef>,
  lineKinds: ReadonlyArray<string | null>,
  sections: ReadonlyArray<Section>,
): Set<Section> {
  const written = new Map<string, Set<number>>()
  for (const [i, line] of lines.entries()) {
    const name = lineKinds[i]!
    if (name !== null) written.set(name, (written.get(name) ?? new Set()).add(line.block))
  }
  const played = new Map<string, number>()
  return new Set(
    sections.filter((section) => {
      if (section.kind === null) return false
      const nth = (played.get(section.kind) ?? 0) + 1
      played.set(section.kind, nth)
      const blocks = written.get(section.kind)?.size
      return blocks !== undefined && nth > blocks
    }),
  )
}

/** A named section the chart writes once and the score plays again gives its lines the later bars too. */
function addRepeats(
  lines: ReadonlyArray<ChartLineRef>,
  lineKinds: ReadonlyArray<string | null>,
  sections: ReadonlyArray<Section>,
  sectionAt: ReadonlyArray<Section>,
  placed: ReadonlyArray<BarRange | null>,
): Array<ReadonlyArray<BarRange>> {
  const result = placed.map((range) => (range ? [range] : []))
  const taken = (s: Section) => placed.some((r) => r !== null && r[0] <= s.to && r[1] >= s.from)
  /** The sections in which a line headed for their kind starts. */
  const homes = new Set(
    placed.flatMap((range, i) => {
      if (!range || lines[i]!.section === null) return []
      const section = sectionAt[range[0]]!
      return section.kind === lineKinds[i] ? [section] : []
    }),
  )
  for (const free of sections) {
    if (free.kind === null || taken(free)) continue
    // The last earlier block of lines written for a section of this kind.
    const home = sections.findLast((s) => s.from < free.from && s.kind === free.kind && homes.has(s))
    if (!home) continue
    for (const [i, line] of lines.entries()) {
      const range = placed[i]
      if (!range || line.section === null || range[0] < home.from || range[0] > home.to) continue
      const offset = free.from - home.from
      if (range[0] + offset <= free.to) result[i]!.push([range[0] + offset, Math.min(range[1] + offset, free.to)])
    }
  }
  return result
}
