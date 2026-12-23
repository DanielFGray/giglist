/**
 * Corrections by ear: the score plays and the person taps as each line starts.
 * A tap moves only its own line, and the end of the line before it so the two agree.
 */
import type { BarRange } from "./guess"
import type { ScoreTimeline } from "./timeline"

/** One line's place as taps see it: its ranges, and whether they are still the app's guess. */
export type Placed = { readonly bars: ReadonlyArray<BarRange>; readonly guess: boolean }

export type Tap = {
  /** The line's index among the chart's matchable lines. */
  readonly line: number
  /** The song time of the tap, in ms at the score's own tempo. */
  readonly ms: number
  /** Adds bars where the line is sung again, and leaves the ones it has. */
  readonly add: boolean
}

/** A tap this close before a bar line means the next bar, and this close after it, its downbeat. */
const SLACK_MS = 150

export function applyTaps(
  lines: ReadonlyArray<Placed>,
  taps: ReadonlyArray<Tap>,
  timeline: ScoreTimeline,
): Array<Placed> {
  const n = timeline.bars.length
  const barAt = (ms: number) =>
    Math.max(
      1,
      timeline.bars.findLastIndex((bar) => bar.ms <= ms) + 1,
    )
  const startOf = (ms: number) => barAt(ms + SLACK_MS)
  /** The last bar that sounds before the line tapped at `ms`: that bar too, when the tap is inside it. */
  const lastBefore = (ms: number) => barAt(ms - SLACK_MS - 1)

  const length = typicalLength(lines)
  const result = [...lines]
  const ordered = [...taps].sort((a, b) => a.ms - b.ms)
  for (const [k, tap] of ordered.entries()) {
    const from = startOf(tap.ms)
    const next = ordered[k + 1]
    const following = result[tap.line + 1]?.bars.find((r) => r[0] >= from)
    const old = result[tap.line]?.bars[0]
    const nextIsFollowing = next !== undefined && next.line === tap.line + 1
    const to = Math.min(
      n,
      Math.max(
        from,
        nextIsFollowing
          ? lastBefore(next.ms)
          : following
            ? // Without its next line's tap, this one reaches that line where it already is.
              Math.max(from, following[0] - 1)
            : from + (old ? old[1] - old[0] : length - 1),
      ),
    )
    const range: BarRange = [from, to]
    if (tap.add) {
      const { bars } = result[tap.line]!
      const has = bars.some((r) => r[0] <= range[0] && range[1] <= r[1])
      result[tap.line] = { bars: has ? bars : [...bars, range], guess: false }
      continue
    }
    result[tap.line] = { bars: [range], guess: false }
    const previous = result[tap.line - 1]
    if (!previous) continue
    const midBar = tap.ms - timeline.bars[from - 1]!.ms > SLACK_MS
    const limit = midBar ? from : from - 1
    // The line before follows the move when the two were next to each other; a solo between them stays.
    const reaches = (r: BarRange) => r[0] <= from && (r[1] > limit || (old !== undefined && r[1] >= old[0] - 1))
    result[tap.line - 1] = {
      ...previous,
      bars: previous.bars.map((r): BarRange => (reaches(r) ? [r[0], Math.max(r[0], limit)] : r)),
    }
  }
  return result
}

/** The median length of the lines' first ranges, for a last line with nothing to end it. */
function typicalLength(lines: ReadonlyArray<Placed>): number {
  const lengths = lines.flatMap((l) => (l.bars[0] ? [l.bars[0][1] - l.bars[0][0] + 1] : [])).sort((a, b) => a - b)
  return lengths[Math.floor(lengths.length / 2)] ?? 2
}
