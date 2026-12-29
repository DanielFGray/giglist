import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { charts, type AlignmentInfo, type AlignmentTapsData, type ChartInfo } from "~/api/client"
import { errorMessage } from "./form"
import { button } from "./ui/button"

// alphaTab is large and only score charts need it, so it loads on demand.
const ScoreViewer = lazy(() => import("./ScoreViewer").then((m) => ({ default: m.ScoreViewer })))

type Tap = AlignmentTapsData["taps"][number]

/**
 * Checks by ear which bars each line of a lyrics chart goes with: the score
 * plays, and the player taps as each line starts. Tapping moves on to the next
 * line; choosing a line first fixes just that one. Taps are sent together on
 * Save, and the chart's chords follow while nobody has vouched for it.
 */
export function AlignPanel({
  chart,
  scoreRevisionId,
  onChanged,
}: {
  chart: ChartInfo
  /** The song's newest score, which the chart is matched to. */
  scoreRevisionId: string
  onChanged: () => Promise<void>
}) {
  const [alignment, setAlignment] = useState<AlignmentInfo | null>(null)
  const [taps, setTaps] = useState<ReadonlyArray<Tap>>([])
  const [next, setNext] = useState(0)
  const [repeat, setRepeat] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The score's position, in ms at its own tempo; the viewer keeps it current.
  const clock = useRef(0)

  // A new revision (an edit, or "Looks right") or a new score changes the answer.
  useEffect(() => {
    let disposed = false
    charts
      .alignment(chart.id)
      .then((found) => !disposed && setAlignment(found))
      .catch((e) => !disposed && setError(errorMessage(e)))
    return () => {
      disposed = true
    }
  }, [chart.id, chart.revision_id, scoreRevisionId])

  const send = async (sent: ReadonlyArray<Tap>) => {
    if (!alignment) return
    setPending(true)
    setError(null)
    try {
      const result = await charts.align(chart.id, { revision_id: alignment.revision_id, taps: sent })
      setAlignment(result)
      setTaps([])
      setNext(0)
      await onChanged()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setPending(false)
    }
  }

  const tap = () => {
    setTaps((all) => [...all, { line: next, ms: Math.round(clock.current), add: repeat }])
    setNext(next + 1)
  }

  const ready = alignment?.matched && !alignment.stale
  const guesses = ready ? alignment.lines.filter((line) => line.guess).length : 0
  return (
    <section data-pwid="align-panel" className="space-y-3 border-b border-[var(--color-border-subtle)] pb-3">
      <Suspense fallback={<p className="text-sm text-zinc-500">Loading the score viewer…</p>}>
        <ScoreViewer revisionId={scoreRevisionId} compact clock={clock} />
      </Suspense>
      {alignment && !ready && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-zinc-300">
          <p data-pwid="align-unmatched">
            {alignment.stale
              ? "The score was replaced since this chart was matched."
              : "This chart is not matched to the score yet. Its words stay as they are."}
          </p>
          <button data-pwid="align-guess" type="button" disabled={pending} onClick={() => void send([])} className={button({ tone: "accent" })}>
            {pending ? "Matching…" : "Guess the bars"}
          </button>
        </div>
      )}
      {ready && (
        <>
          <p className="text-sm text-zinc-400">
            Play the score and press Tap as each line starts. To fix one line, choose it first.
            {guesses > 0 && (
              <span data-pwid="align-guesses" className="ml-1 text-amber-300">
                {guesses === 1 ? "1 line is a guess." : `${guesses} lines are guesses.`}
              </span>
            )}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              data-pwid="align-tap"
              type="button"
              disabled={pending || next >= alignment.lines.length}
              onClick={tap}
              className={button({ tone: "accent", size: "lg", focus: "ring" })}
            >
              Tap
            </button>
            <span data-pwid="align-next" className="min-w-0 basis-40 grow truncate text-sm text-zinc-200">
              {next < alignment.lines.length ? `Next: ${lineLabel(alignment.lines[next]!)}` : "Every line is tapped."}
            </span>
            <label className="flex items-center gap-2 text-sm text-zinc-300">
              <input data-pwid="align-repeat" type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} />
              The line is sung again here
            </label>
            {taps.length > 0 && (
              <>
                <button data-pwid="align-save" type="button" disabled={pending} onClick={() => void send(taps)} className={button({ tone: "accent" })}>
                  {pending ? "Saving…" : taps.length === 1 ? "Save 1 tap" : `Save ${taps.length} taps`}
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setTaps([])
                    setNext(0)
                  }}
                  className={button()}
                >
                  Forget taps
                </button>
              </>
            )}
          </div>
          <ol data-pwid="align-lines" className="max-h-64 overflow-y-auto text-sm">
            {alignment.lines.map((line, i) => (
              // The lines are one revision's, in order, and never move within it.
              <li key={i}>
                <button
                  data-pwid="align-line"
                  type="button"
                  aria-current={i === next ? "true" : undefined}
                  onClick={() => setNext(i)}
                  className="flex w-full cursor-pointer items-baseline gap-3 rounded-md px-2 py-1 text-left aria-[current=true]:bg-[var(--color-surface)]"
                >
                  <span className="min-w-0 flex-1 truncate text-zinc-200">{lineLabel(line)}</span>
                  <span data-pwid="align-bars" className="text-xs tabular-nums text-zinc-500">
                    {taps.some((t) => t.line === i) ? "tapped" : barsLabel(line.bars)}
                  </span>
                  {line.guess && !taps.some((t) => t.line === i) && <span className="text-xs text-amber-300">guess</span>}
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
    </section>
  )
}

function lineLabel(line: AlignmentInfo["lines"][number]): string {
  return line.words.trim() || "(chords only)"
}

/** Positions in playing order, so a repeated bar counts each time it is played. */
function barsLabel(ranges: AlignmentInfo["lines"][number]["bars"]): string {
  if (ranges.length === 0) return "no bars"
  return ranges.map(([from, to]) => (from === to ? `bar ${from}` : `bars ${from}–${to}`)).join(", ")
}
