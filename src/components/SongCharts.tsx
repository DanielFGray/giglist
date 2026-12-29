import { Suspense, lazy, useEffect, useRef, useState } from "react"
import { ToggleButton } from "react-aria-components"
import { charts, type ChartInfo } from "~/api/client"
import { exportChords, hasLyricsChart } from "gigbag.js/charts/lyrics"
import { serializeDoc } from "gigbag.js/charts/doc"
import type { NumeralDisplay } from "gigbag.js/charts/numeral"
import type { MusicalKey } from "gigbag.js/charts/key"
import type { ScoreMeta } from "gigbag.js/charts/score-meta"
import { AddScore } from "./AddScore"
import { AlignPanel } from "./AlignPanel"
import { MatchLyrics } from "./MatchLyrics"
import { ChartEditor } from "./ChartEditor"
import { DraftNotice } from "./DraftNotice"
import { draftDoc, draftPending, startDraft } from "./chart-draft"
import { NEW_CHART, type ChartEditing } from "./use-chart-drafts"
import { LyricsChart } from "./LyricsChart"
import { ChartViewToggle, chartsInView, type ChartView } from "./ChartViewToggle"
import { CHORD_DIAGRAMS, NUMERAL_DISPLAY, SHOW_CHORDS_ABOVE } from "./chart-view"
import type { ChordDiagrams } from "./ChordShapes"
import { useStoredSetting } from "./stored-setting"
import { MarkedChart } from "./MarkedChart"
import { ReadChartFile } from "./ReadChartFile"
import { SettingsPanel } from "./SettingsPanel"
import { SelectField, SubmitButton, TextAreaField, TextField, errorMessage } from "./form"
import { HANGING_CARD } from "./ui/card"
import { keyOptions } from "./key-options"

const numeralDisplayOptions: ReadonlyArray<{ value: NumeralDisplay; label: string }> = [
  { value: "both", label: "Names & numerals" },
  { value: "names", label: "Names only" },
  { value: "numerals", label: "Numerals only" },
]

const diagramOptions: ReadonlyArray<{ value: ChordDiagrams; label: string }> = [
  { value: "guitar", label: "Guitar" },
  { value: "staff", label: "Staff" },
  { value: "piano", label: "Piano" },
  { value: "off", label: "Off" },
]

// alphaTab is large and only score charts need it, so it loads on demand.
const ScoreViewer = lazy(() => import("./ScoreViewer").then((m) => ({ default: m.ScoreViewer })))

/**
 * The charts of one song. Every chart is drawn in `shownKey`, the key the
 * player needs; a chart written in another key is moved there on screen and
 * stays stored as it was written. In the page's edit mode (`editing`) one
 * lyrics chart has its editor open, and charts are added and deleted here.
 */
export function SongCharts({
  songId,
  songKey,
  tempo,
  shownKey,
  onShownKeyChange,
  list,
  onChanged,
  onScoreRead,
  editing,
  onEdit,
}: {
  songId: string
  songKey: MusicalKey | null
  /** The song's tempo, which phrases in its charts play at. */
  tempo: number | null
  shownKey: MusicalKey | null
  onShownKeyChange: (key: MusicalKey | null) => void
  list: ReadonlyArray<ChartInfo>
  onChanged: () => Promise<void>
  /** Called with a new score's title, artist and tempo, before `onChanged`. */
  onScoreRead: (meta: ScoreMeta) => void
  /** The page's edit mode, or null while reading. */
  editing: ChartEditing | null
  /** Starts the page's edit mode with this chart's editor open. */
  onEdit: (chartId: string) => void
}) {
  const [adding, setAdding] = useState(false)
  // With both a chord sheet and a score, the page shows one of them, so a long song is not one long page.
  const [view, setView] = useState<ChartView>("chords")
  const [addingScore, setAddingScore] = useState(false)
  const [addingLyrics, setAddingLyrics] = useState(false)
  // The chart whose lines are being checked against the score.
  const [matching, setMatching] = useState<string | null>(null)
  const [numeralDisplay, setNumeralDisplay] = useStoredSetting(NUMERAL_DISPLAY)
  const [diagrams, setDiagrams] = useStoredSetting(CHORD_DIAGRAMS)
  const [showChordsAbove, setShowChordsAbove] = useStoredSetting(SHOW_CHORDS_ABOVE)
  // A new chart is a draft until Save, so it is shown as a card like a saved one, under its draft id.
  const newDraft = editing?.drafts[NEW_CHART]
  const draftChart: ChartInfo | null = newDraft
    ? {
        id: NEW_CHART,
        song_id: songId,
        kind: "lyrics",
        name: "New chart",
        written_key: songKey,
        draft: null,
        revision_id: "",
        source: serializeDoc(draftDoc(newDraft)),
        created_at: new Date(),
      }
    : null
  const startBlank = () => {
    editing?.openNew()
    setView("chords")
  }
  const keyChoices = keyOptions.map((o) => (o.value === "" ? { value: o.value, label: "As written" } : o))
  const hasLyricsWithKey = list.some((chart) => chart.kind === "lyrics" && chart.written_key)
  const hasLyrics = hasLyricsChart(list)
  const scoreCharts = list.filter((chart) => chart.kind === "score")
  return (
    <section data-pwid="song-charts" className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">Charts</h2>
        {(hasLyrics || hasLyricsWithKey) && (
          <SettingsPanel pwid="chart-settings" title="Chart settings">
            {hasLyrics && (
              <>
                <SelectField
                  label="Chord diagrams"
                  pwid="chart-diagrams"
                  value={diagrams}
                  onChange={(v) => v && setDiagrams(v)}
                  options={diagramOptions}
                />
                <label className="flex items-center gap-2 text-sm text-zinc-300">
                  <input
                    data-pwid="chart-show-chords-above"
                    type="checkbox"
                    checked={showChordsAbove}
                    disabled={diagrams === "off"}
                    onChange={(e) => setShowChordsAbove(e.target.checked)}
                  />
                  Show chords above the chart
                </label>
              </>
            )}
            {hasLyricsWithKey && (
              <>
                <SelectField
                  label="Show in key"
                  pwid="chart-shown-key"
                  value={shownKey ?? ""}
                  onChange={(key) => onShownKeyChange(key === "" ? null : key)}
                  options={keyChoices}
                />
                <SelectField
                  label="Chord display"
                  pwid="chart-numeral-display"
                  value={numeralDisplay}
                  onChange={(v) => v && setNumeralDisplay(v)}
                  options={numeralDisplayOptions}
                />
              </>
            )}
          </SettingsPanel>
        )}
      </div>
      {/* Edit mode keeps the toggle too: a score drawn under the chart editor would put a second alphaTab render on the page. */}
      <ChartViewToggle list={list} view={view} onChange={setView} />
      {list.length === 0 && !adding && !addingScore && !newDraft && (
        <p data-pwid="charts-empty" className="text-sm text-zinc-500">
          {editing
            ? `No charts yet. Write one, paste chords over lyrics, read them from a PDF or a photo, or upload a Guitar Pro file${songKey ? `; this song is in ${songKey}` : ""}.`
            : "No charts yet. Press Edit to write, paste or upload one."}
        </p>
      )}
      {chartsInView(list, view).map((chart) => (
        <ChartCard
          key={chart.id}
          chart={chart}
          editing={editing}
          onEdit={() => onEdit(chart.id)}
          shownKey={shownKey}
          tempo={tempo}
          onChanged={onChanged}
          numeralDisplay={numeralDisplay}
          diagrams={diagrams}
          showChordsAbove={showChordsAbove}
          scoreCharts={scoreCharts}
          matching={matching === chart.id}
          onMatching={(on) => setMatching(on ? chart.id : null)}
        />
      ))}
      {editing && draftChart && (
        <ChartCard
          key={NEW_CHART}
          chart={draftChart}
          editing={editing}
          onEdit={() => editing.open(NEW_CHART)}
          shownKey={shownKey}
          tempo={tempo}
          onChanged={onChanged}
          numeralDisplay={numeralDisplay}
          diagrams={diagrams}
          showChordsAbove={showChordsAbove}
          scoreCharts={scoreCharts}
          matching={false}
          onMatching={() => {}}
        />
      )}
      {!editing ? null : addingLyrics ? (
        <MatchLyrics
          songId={songId}
          onDone={async (chart) => {
            await onChanged()
            setAddingLyrics(false)
            setView("chords")
            // The guesses are shown at once, to be checked.
            setMatching(chart.id)
          }}
          onCancel={() => setAddingLyrics(false)}
        />
      ) : adding ? (
        <AddLyricsChart
          songId={songId}
          defaultKey={songKey}
          onDone={async () => {
            setAdding(false)
            await onChanged()
          }}
          onCancel={() => setAdding(false)}
        />
      ) : addingScore ? (
        <AddScore
          songId={songId}
          onScoreRead={onScoreRead}
          onDone={async () => {
            setAddingScore(false)
            await onChanged()
          }}
          onCancel={() => setAddingScore(false)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            data-pwid="chart-blank"
            type="button"
            onClick={startBlank}
            className="px-4 py-2 rounded-md bg-[var(--color-amber-accent)] text-zinc-950 text-sm font-semibold cursor-pointer"
          >
            Write a chart
          </button>
          <button
            data-pwid="chart-add"
            type="button"
            onClick={() => setAdding(true)}
            className="px-4 py-2 rounded-md border border-[var(--color-border-subtle)] text-sm text-zinc-300 cursor-pointer"
          >
            Paste or read a chart
          </button>
          <button
            data-pwid="score-add"
            type="button"
            onClick={() => setAddingScore(true)}
            className="px-4 py-2 rounded-md border border-[var(--color-border-subtle)] text-sm text-zinc-300 cursor-pointer"
          >
            Add a score
          </button>
          {scoreCharts.length > 0 && (
            <button
              data-pwid="lyrics-add"
              type="button"
              onClick={() => setAddingLyrics(true)}
              className="px-4 py-2 rounded-md border border-[var(--color-border-subtle)] text-sm text-zinc-300 cursor-pointer"
            >
              Paste lyrics
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function ChartCard({
  chart,
  editing,
  onEdit,
  shownKey,
  tempo,
  onChanged,
  numeralDisplay,
  diagrams,
  showChordsAbove,
  scoreCharts,
  matching,
  onMatching,
}: {
  chart: ChartInfo
  editing: ChartEditing | null
  onEdit: () => void
  shownKey: MusicalKey | null
  tempo: number | null
  onChanged: () => Promise<void>
  numeralDisplay: NumeralDisplay
  diagrams: ChordDiagrams
  showChordsAbove: boolean
  /** The song's score charts: a score link draws from one, and the editor's picker offers them. */
  scoreCharts: ReadonlyArray<ChartInfo>
  /** True while this chart's lines are checked against the score, in place of its editor and marks. */
  matching: boolean
  onMatching: (on: boolean) => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [annotating, setAnnotating] = useState(false)
  const [copied, setCopied] = useState(false)
  const isNew = chart.id === NEW_CHART
  const draft = editing?.drafts[chart.id]
  const card = useRef<HTMLElement>(null)
  // On a phone the details form opens above the charts, so a chosen chart's editor would start a screen or more below.
  const chosen = editing?.picked === chart.id
  useEffect(() => {
    if (chosen) card.current?.scrollIntoView({ block: "start" })
  }, [chosen])
  const lyrics = chart.source === null ? null : { ...chart, source: chart.source }
  const copy = async (source: string) => {
    setError(null)
    try {
      await navigator.clipboard.writeText(exportChords(source, shownKey))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  const remove = async () => {
    // A new chart exists only as a draft, so discarding it is dropping that draft.
    if (isNew) {
      editing?.forget(chart.id)
      return
    }
    if (!window.confirm(`Delete the chart "${chart.name}"?`)) return
    setError(null)
    try {
      await charts.remove(chart.id)
      editing?.forget(chart.id)
      await onChanged()
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  const approve = async () => {
    setError(null)
    try {
      await charts.approve(chart.id)
      await onChanged()
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  const shownError = error ?? editing?.errors[chart.id]
  // Charts come oldest first: a later upload replaces the score.
  const score = scoreCharts.at(-1)
  // Unsaved edits would be written on text that a tap may change.
  const matchable = lyrics !== null && score !== undefined && !isNew && !(draft && draftPending(draft))
  return (
    <article
      ref={card}
      data-pwid="chart"
      className={`${HANGING_CARD} bg-[var(--color-surface-raised)] space-y-3 scroll-mt-[calc(var(--stick-top)+1rem)]`}
    >
      <header className="flex items-center justify-between gap-4">
        <h3 data-pwid="chart-name" className="font-medium">
          {chart.name}
          <span className="ml-2 text-xs text-zinc-500">
            {chart.kind === "score" ? "score" : chart.written_key ? `written in ${chart.written_key}` : "no key set"}
          </span>
          {draft && draftPending(draft) && (
            <span data-pwid="chart-unsaved" className="ml-2 text-xs text-[var(--color-amber-accent)]">
              unsaved
            </span>
          )}
        </h3>
        <div className="flex gap-2">
          {chart.draft && (
            <button
              data-pwid="chart-approve"
              type="button"
              onClick={() => void approve()}
              className="px-3 py-1.5 rounded-md bg-[var(--color-amber-accent)] text-zinc-950 text-xs font-semibold cursor-pointer"
            >
              Looks right
            </button>
          )}
          {lyrics && !editing && (
            <button
              data-pwid="chart-copy"
              type="button"
              onClick={() => void copy(lyrics.source)}
              title={`Copy the chords over lyrics${shownKey ? `, in ${shownKey}` : ""}`}
              className="px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-xs text-zinc-300 cursor-pointer"
            >
              {copied ? "Copied" : "Copy"}
            </button>
          )}
          {lyrics && !editing && (
            <button
              data-pwid="chart-edit"
              type="button"
              onClick={onEdit}
              className="px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-xs text-zinc-300 cursor-pointer"
            >
              Edit
            </button>
          )}
          {lyrics && !editing && (
            <ToggleButton
              data-pwid="chart-annotate"
              isSelected={annotating}
              onChange={setAnnotating}
              className="px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-xs text-zinc-300 cursor-pointer outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-[var(--color-amber-accent)] data-[selected]:bg-[var(--color-amber-accent)] data-[selected]:text-zinc-950"
            >
              Annotate
            </ToggleButton>
          )}
          {matchable && (
            <ToggleButton
              data-pwid="chart-match"
              isSelected={matching}
              onChange={onMatching}
              className="px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-xs text-zinc-300 cursor-pointer outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-[var(--color-amber-accent)] data-[selected]:bg-[var(--color-amber-accent)] data-[selected]:text-zinc-950"
            >
              Match to score
            </ToggleButton>
          )}
          {lyrics && editing && editing.active !== chart.id && (
            <button
              data-pwid="chart-open"
              type="button"
              onClick={() => editing.open(chart.id)}
              className="px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-xs text-zinc-300 cursor-pointer"
            >
              Edit this chart
            </button>
          )}
          {editing && (
            <button
              data-pwid="chart-delete"
              type="button"
              onClick={remove}
              className="px-3 py-1.5 rounded-md border border-red-500/20 text-xs text-red-400 cursor-pointer"
            >
              {isNew ? "Discard" : "Delete"}
            </button>
          )}
        </div>
      </header>
      <DraftNotice draft={chart.draft} />
      {matching && matchable ? (
        <>
          <AlignPanel chart={chart} scoreRevisionId={score.revision_id} onChanged={onChanged} />
          <LyricsChart
            source={lyrics.source}
            shownKey={shownKey}
            tempo={tempo}
            numeralDisplay={numeralDisplay}
            scoreCharts={scoreCharts}
          />
        </>
      ) : lyrics && editing && editing.active === chart.id ? (
        <ChartEditor
          writtenKey={chart.written_key}
          draft={draft ?? startDraft(lyrics)}
          onDraftChange={(update) => editing.update(lyrics, update)}
          tempo={tempo}
          scoreCharts={scoreCharts}
        />
      ) : lyrics && editing ? (
        // Another chart's editor is open: this one shows as it will save, without marks, which belong to saved revisions. A click opens its editor.
        <div data-pwid="chart-preview" onClick={() => editing.open(chart.id)} className="cursor-pointer">
          <LyricsChart
            source={draft ? serializeDoc(draftDoc(draft)) : lyrics.source}
            shownKey={shownKey}
            tempo={tempo}
            numeralDisplay={numeralDisplay}
            scoreCharts={scoreCharts}
          />
        </div>
      ) : lyrics ? (
        <MarkedChart
          chart={lyrics}
          shownKey={shownKey}
          tempo={tempo}
          annotating={annotating}
          numeralDisplay={numeralDisplay}
          diagrams={diagrams}
          showChordsAbove={showChordsAbove}
          scoreCharts={scoreCharts}
        />
      ) : (
        <Suspense fallback={<p className="text-sm text-zinc-500">Loading the score…</p>}>
          <ScoreViewer key={chart.revision_id} revisionId={chart.revision_id} compact={editing !== null} />
        </Suspense>
      )}
      {shownError && <div data-pwid="chart-error" className="text-sm text-red-400">{shownError}</div>}
    </article>
  )
}

function AddLyricsChart({
  songId,
  defaultKey,
  onDone,
  onCancel,
}: {
  songId: string
  defaultKey: MusicalKey | null
  onDone: () => Promise<void>
  onCancel: () => void
}) {
  const [name, setName] = useState("Chords")
  const [writtenKey, setWrittenKey] = useState<MusicalKey | null>(defaultKey)
  const [pasted, setPasted] = useState("")
  // The file the text was read from, shown beside it so the player can check the reading.
  const [original, setOriginal] = useState<{ url: string; pdf: boolean } | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => () => {
    if (original) URL.revokeObjectURL(original.url)
  }, [original])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setPending(true)
    setError(null)
    try {
      await charts.createLyrics({ song_id: songId, name, written_key: writtenKey, pasted })
      await onDone()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setPending(false)
    }
  }

  return (
    <form
      data-pwid="chart-form"
      onSubmit={submit}
      className={`${HANGING_CARD} space-y-3`}
    >
      <TextField label="Name" pwid="chart-form-name" value={name} onChange={setName} />
      <SelectField
        label="Written in"
        pwid="chart-form-key"
        value={writtenKey ?? ""}
        onChange={(key) => setWrittenKey(key === "" ? null : key)}
        options={keyOptions}
      />
      <ReadChartFile
        onRead={({ text, file }) => {
          setPasted(text)
          setOriginal({ url: URL.createObjectURL(file), pdf: file.type === "application/pdf" })
        }}
      />
      <div className={original ? "grid gap-3 md:grid-cols-2" : undefined}>
        <TextAreaField
          label="Chords over lyrics"
          pwid="chart-form-pasted"
          value={pasted}
          onChange={setPasted}
          rows={original ? 24 : 12}
          monospace
          placeholder={"[Verse 1]\nG         C\nAmazing grace, how sweet"}
        />
        {original && (
          <figure data-pwid="chart-form-original" className="space-y-1">
            <figcaption className="text-sm text-zinc-300">The file it was read from</figcaption>
            {original.pdf ? (
              <iframe src={original.url} title="The uploaded PDF" className="h-[36rem] w-full rounded-md bg-white" />
            ) : (
              <img src={original.url} alt="The uploaded chart" className="max-h-[36rem] w-full rounded-md object-contain bg-white" />
            )}
          </figure>
        )}
      </div>
      {error && <div data-pwid="chart-form-error" className="text-sm text-red-400">{error}</div>}
      <div className="flex gap-2">
        <SubmitButton pwid="chart-form-submit" disabled={pasted.trim() === ""} pending={pending} label="Add chart" pendingLabel="Adding…" />
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 rounded-md border border-[var(--color-border-subtle)] text-sm text-zinc-300 cursor-pointer"
        >
          Cancel
        </button>
      </div>
    </form>
  )
}
