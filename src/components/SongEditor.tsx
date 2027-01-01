import { useCallback, useState } from "react"
import { useBlocker, useRouter } from "@tanstack/react-router"
import { useStore } from "@tanstack/react-form"
import { ToggleButton } from "react-aria-components"
import { songs, charts, type ChartInfo, type SongInfo, type SongUpdateData } from "~/api/client"
import { type MusicalKey } from "gigbag.js/charts/key"
import { exportChords } from "gigbag.js/charts/lyrics"
import { songFromScore } from "./song-from-score"
import { SongCharts } from "./SongCharts"
import { useChartDrafts } from "./use-chart-drafts"
import { blankName } from "./chart-draft"
import { SongForm, useSongForm, type SongFormApi } from "./SongForm"
import { formatDuration } from "./duration"
import { errorMessage } from "./form"
import { LeaveDialog } from "./LeaveDialog"
import { confirmAndRemoveSong } from "./remove-song"
import { button } from "./ui/button"

/**
 * The page of one saved song: charts, details form and danger zone. A new song
 * is saved when it is added, so this is also where it is first written.
 *
 * The page has one edit mode. `editing` enables the details form, opens one
 * chart's editor at a time, and shows the edit bar; edits to the details and
 * to every chart wait for the bar's Save, which stores them all and returns
 * to reading. Adding or deleting a chart is not an edit: it happens at once.
 * On a narrow screen the read-only details collapse to a one-line summary
 * under the title. The caller holds the mode, so the URL can carry it.
 */
export function SongEditor({
  bandId,
  song,
  songCharts,
  shownKey,
  onShownKeyChange,
  editing,
  onEditingChange,
}: {
  bandId: string
  song: SongInfo
  songCharts: ReadonlyArray<ChartInfo>
  shownKey: MusicalKey | null
  onShownKeyChange: (key: MusicalKey | null) => void
  editing: boolean
  onEditingChange: (editing: boolean) => void
}) {
  const router = useRouter()
  const [deleteError, setDeleteError] = useState<string | null>(null)
  // Hiding the details gives the charts the whole width. Editing needs the form, so it always shows them.
  const [detailsHidden, setDetailsHidden] = useState(false)
  const showDetails = editing || !detailsHidden
  // Wide lets the page use the whole window; `main` in the root layout reads the marker below.
  const [wide, setWide] = useState(false)

  const drafts = useChartDrafts(songCharts, (source) =>
    // A draft holds a stored chart's form; the create endpoint takes pasted text, so the chart is exported as if copied out.
    charts.createLyrics({ song_id: song.id, name: blankName(songCharts), written_key: song.key, pasted: exportChords(source, song.key) }),
  )
  const [detailsError, setDetailsError] = useState<string | null>(null)
  /** True while the Discard button's prompt is open. */
  const [discarding, setDiscarding] = useState(false)

  /** Leaves edit mode. The drafts left are dropped; the form keeps what it holds, which after a save is the saved song. */
  const leave = () => {
    drafts.clear()
    setDetailsError(null)
    onEditingChange(false)
  }

  const form = useSongForm(song, save)
  // What a navigation or a reload would drop: the details form's edits and every pending chart draft.
  const detailsDirty = useStore(form.store, (state) => state.isDirty)
  const unsaved = detailsDirty || drafts.changed > 0
  const shouldBlock = useCallback(
    ({ current, next }: { current: { pathname: string }; next: { pathname: string } }) =>
      unsaved && current.pathname !== next.pathname,
    [unsaved],
  )
  // A search-only change stays on the page (leaving edit mode is one), so only a route change is held.
  const blocker = useBlocker({ shouldBlockFn: shouldBlock, withResolver: true, enableBeforeUnload: unsaved })

  /**
   * Stores the details, when changed, then every pending chart. A chart that
   * fails keeps its draft and its error. True when all of it saved.
   */
  async function persist(details: SongUpdateData): Promise<boolean> {
    setDetailsError(null)
    if (form.state.isDirty) {
      try {
        await songs.update(song.id, details)
      } catch (e) {
        setDetailsError(errorMessage(e))
        return false
      }
      // The saved values become the form's defaults, so the form reads as unchanged.
      form.reset(form.state.values)
    }
    const saved = await drafts.save()
    await router.invalidate()
    return saved
  }

  /** The edit bar's Save: stores everything, then leaves edit mode when all of it saved. */
  async function save(details: SongUpdateData) {
    if (!(await persist(details))) return
    // A held navigation goes on to where the player was going; otherwise the page returns to reading.
    if (blocker.status === "blocked") {
      drafts.clear()
      blocker.proceed()
    } else leave()
  }

  /** The prompt's Save on a held navigation: a working save lets it go, and a failing one shows its errors. */
  const saveHeld = async () => {
    await form.handleSubmit()
    // Nothing saved (an invalid field, say): the navigation stays held, so let it go and show the error.
    if (blocker.status === "blocked") blocker.reset()
  }

  /** The Discard button, once its prompt said to drop the edits. */
  const discard = () => {
    form.reset()
    leave()
  }

  const edit = (chartId: string | null) => {
    drafts.editing.open(chartId)
    onEditingChange(true)
  }

  const remove = async () => {
    setDeleteError(null)
    try {
      if (!(await confirmAndRemoveSong(song))) return
      // Not `invalidate`: that reloads this route, whose song is gone. Dropping the cache makes the
      // list load afresh, so it never shows the old row.
      router.clearCache()
      // Unsaved edits have no song left to go to, so they do not hold the page. Replaced, so Back cannot reopen the song.
      await router.navigate({ to: "/band/$bandId/songs", params: { bandId }, replace: true, ignoreBlocker: true })
    } catch (e) {
      setDeleteError(errorMessage(e))
    }
  }

  const summary = songSummary(song)
  return (
    // Desktop: charts beside a sticky info sidebar. Mobile: a compact header, with the fields behind Edit.
    <div data-wide={wide ? "" : undefined} className={`flex flex-col gap-4 lg:grid ${showDetails ? "lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-x-8" : ""}`}>
      <header className="lg:col-span-full lg:mb-2 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-2xl font-bold tracking-tight">{song.title}</h1>
          <div className="flex shrink-0 gap-2">
            <ToggleButton
              data-pwid="song-wide"
              isSelected={wide}
              onChange={setWide}
              className="max-lg:hidden px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-sm text-zinc-300 cursor-pointer outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-[var(--color-amber-accent)] data-[selected]:bg-[var(--color-surface-raised)]"
            >
              {wide ? "Fit width" : "Full width"}
            </ToggleButton>
            {!editing && (
              <button
                type="button"
                data-pwid="song-edit"
                onClick={() => edit(null)}
                className="px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-sm text-zinc-300 cursor-pointer"
              >
                Edit
              </button>
            )}
            {!editing && (
              <button
                type="button"
                data-pwid={showDetails ? "song-details-hide" : "song-details-show"}
                onClick={() => setDetailsHidden(showDetails)}
                className="px-3 py-1.5 rounded-md border border-[var(--color-border-subtle)] text-sm text-zinc-300 cursor-pointer"
              >
                {showDetails ? "Hide details" : "Details"}
              </button>
            )}
          </div>
        </div>
        {summary && (
          <p data-pwid="song-summary" className="text-sm text-zinc-400 lg:hidden">
            {summary}
          </p>
        )}
        {song.notes && <p className="text-sm text-zinc-500 line-clamp-2 lg:hidden">{song.notes}</p>}
      </header>

      <div className="space-y-6 min-w-0 max-lg:order-2 lg:row-start-2">
        <SongCharts
          songId={song.id}
          songKey={song.key}
          tempo={song.tempo_bpm}
          shownKey={shownKey}
          onShownKeyChange={onShownKeyChange}
          list={songCharts}
          onChanged={() => router.invalidate()}
          editing={editing ? drafts.editing : null}
          onEdit={edit}
          onScoreRead={(meta) => {
            // A score fills in an untitled song's details; like any edit to them, they wait for Save.
            const next = songFromScore(form.state.values, meta)
            if (next) {
              form.setFieldValue("title", next.title)
              form.setFieldValue("artist", next.artist)
              form.setFieldValue("tempo_bpm", next.tempo_bpm)
            }
          }}
        />
      </div>

      {showDetails && (
        // A sticky box can slide anywhere inside its parent. This cell ends with the
        // charts' row, which keeps the sidebar from sliding down under the edit bar.
        <div className="max-lg:order-1 lg:row-start-2 lg:col-start-2">
          <aside className="space-y-6 lg:sticky lg:top-4">
            <SongForm form={form} pwid="song-edit-form" readOnly={!editing} error={detailsError} />

            {editing && (
              <div className="rounded-lg border border-red-500/20 p-4 space-y-2">
                <h2 className="text-sm font-semibold text-zinc-300">Danger zone</h2>
                <button
                  data-pwid="song-delete"
                  type="button"
                  onClick={remove}
                  className="px-4 py-2 rounded-md border border-red-500/20 text-sm text-red-400 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Delete song
                </button>
                {deleteError && (
                  <div data-pwid="song-delete-error" className="text-sm text-red-400">{deleteError}</div>
                )}
              </div>
            )}
          </aside>
        </div>
      )}

      {editing && (
        <EditBar
          form={form}
          changedCharts={drafts.changed}
          canUndo={drafts.canUndo}
          onUndo={drafts.undo}
          onDone={leave}
          onDiscard={() => (unsaved ? setDiscarding(true) : discard())}
        />
      )}

      {discarding && (
        <LeaveDialog
          message="This song's unsaved changes will be lost."
          onSave={() => {
            setDiscarding(false)
            void form.handleSubmit()
          }}
          onDiscard={() => {
            setDiscarding(false)
            discard()
          }}
          onKeep={() => setDiscarding(false)}
        />
      )}
      {blocker.status === "blocked" && (
        <LeaveDialog
          message="This page has unsaved changes, which will be lost if you leave."
          onSave={saveHeld}
          onDiscard={blocker.proceed}
          onKeep={blocker.reset}
        />
      )}
    </div>
  )
}

/**
 * The bar at the bottom of the window in edit mode, so Save is in reach
 * anywhere in a long chart. With nothing changed, Save reads Done and just
 * leaves edit mode; Save submits the details form, whose submit saves the page.
 */
function EditBar({
  form,
  changedCharts,
  canUndo,
  onUndo,
  onDone,
  onDiscard,
}: {
  form: SongFormApi
  changedCharts: number
  canUndo: boolean
  onUndo: () => void
  onDone: () => void
  onDiscard: () => void
}) {
  const details = useStore(form.store, (state) => state.isDirty)
  const saving = useStore(form.store, (state) => state.isSubmitting)
  const valid = useStore(form.store, (state) => state.canSubmit)
  const unsaved = details || changedCharts > 0
  return (
    <div
      data-pwid="edit-bar"
      className="sticky bottom-0 z-20 order-3 -mx-4 flex flex-wrap items-center gap-2 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-3 lg:col-span-full lg:row-start-3"
    >
      <button
        data-pwid="editor-save"
        type="button"
        onClick={() => (unsaved ? void form.handleSubmit() : onDone())}
        disabled={saving || !valid}
        className="px-4 py-2 rounded-md bg-[var(--color-amber-accent)] text-zinc-950 text-sm font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {saving ? "Saving…" : unsaved ? "Save changes" : "Done"}
      </button>
      <button data-pwid="editor-undo" type="button" onClick={onUndo} disabled={!canUndo} className={button()}>
        Undo
      </button>
      {unsaved && (
        <button data-pwid="editor-cancel" type="button" onClick={onDiscard} className={button()}>
          Discard changes
        </button>
      )}
      {unsaved && (
        <span data-pwid="edit-unsaved" className="text-sm text-zinc-400">
          {unsavedLabel(details, changedCharts)}
        </span>
      )}
    </div>
  )
}

/** "Details and 2 charts unsaved", for the edit bar. */
function unsavedLabel(details: boolean, chartCount: number): string {
  const chartsPart = chartCount === 0 ? null : chartCount === 1 ? "1 chart" : `${chartCount} charts`
  const parts = [details ? "Details" : null, chartsPart].filter((part) => part !== null)
  return `${parts.join(" and ")} unsaved`
}

/** The one-line form of a song's facts, for the mobile header: "Artist · G · 120 BPM · capo 2 · 3:45". */
function songSummary(song: SongInfo): string {
  return [
    song.artist,
    song.key,
    song.tempo_bpm !== null ? `${song.tempo_bpm} BPM` : null,
    song.capo ? `capo ${song.capo}` : null,
    song.duration_seconds !== null ? formatDuration(song.duration_seconds) : null,
  ]
    .filter((part) => part !== null && part !== "")
    .join(" · ")
}
