import { useState } from "react"
import { charts, type ChartInfo } from "~/api/client"
import { serializeDoc } from "gigbag.js/charts/doc"
import { draftChanged, draftDoc, draftPending, draftRevision, startDraft, startNewDraft, type ChartDraft } from "./chart-draft"
import { errorMessage } from "./form"

/** The id of a new chart's draft, before the chart exists and has one of its own. */
export const NEW_CHART = "\u0000new"

/**
 * The song page's edit mode, as the charts take part in it: which chart's
 * editor is open, the unsaved drafts the page saves, and the errors its last
 * save left on charts. A new chart is a draft like any other, under NEW_CHART,
 * until its first save creates it.
 */
export type ChartEditing = {
  readonly active: string | null
  /** The chart the player chose to edit, which the page scrolls to; null while the first chart is open by default. */
  readonly picked: string | null
  readonly drafts: Readonly<Record<string, ChartDraft>>
  readonly errors: Readonly<Record<string, string>>
  readonly open: (chartId: string | null) => void
  /** Opens a blank chart's draft, or the one already written. */
  readonly openNew: () => void
  readonly update: (chart: ChartInfo & { source: string }, update: (draft: ChartDraft) => ChartDraft) => void
  /** Drops a deleted chart's draft. */
  readonly forget: (chartId: string) => void
}

/**
 * The drafts of a song's lyrics charts while the page is in edit mode. With no
 * chart picked, the first lyrics chart's editor is the open one. `create` makes
 * a new chart from a draft's text when Save stores one.
 */
export function useChartDrafts(list: ReadonlyArray<ChartInfo>, create: (source: string) => Promise<unknown>) {
  const [picked, setPicked] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Readonly<Record<string, ChartDraft>>>({})
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({})
  const active = picked ?? list.find((chart) => chart.kind === "lyrics")?.id ?? null

  const editing: ChartEditing = {
    active,
    picked,
    drafts,
    errors,
    open: setPicked,
    openNew: () => {
      setDrafts((all) => (all[NEW_CHART] ? all : { ...all, [NEW_CHART]: startNewDraft() }))
      setPicked(NEW_CHART)
    },
    update: (chart, update) => setDrafts((all) => ({ ...all, [chart.id]: update(all[chart.id] ?? startDraft(chart)) })),
    forget: (chartId) => {
      setDrafts((all) => withoutKeys(all, (id) => id === chartId))
      setErrors((all) => withoutKeys(all, (id) => id === chartId))
      if (picked === chartId) setPicked(null)
    },
  }

  /**
   * Saves every pending draft: a new chart is created, a changed one gets one
   * revision. A chart that saves drops its draft; one that fails keeps it,
   * with its error. True when all saved.
   */
  const save = async (): Promise<boolean> => {
    setErrors({})
    const pending = Object.entries(drafts).filter(([, draft]) => draftPending(draft))
    const results = await Promise.allSettled(
      pending.map(([id, draft]) => {
        const revisionId = draft.revisionId
        return revisionId === null ? create(serializeDoc(draftDoc(draft))) : charts.saveRevision(id, draftRevision({ ...draft, revisionId }))
      }),
    )
    const failed = Object.fromEntries(
      pending.flatMap(([id], i) => {
        const result = results[i]!
        return result.status === "rejected" ? [[id, errorMessage(result.reason)]] : []
      }),
    )
    setDrafts((all) => withoutKeys(all, (id) => !(id in failed)))
    setErrors(failed)
    return Object.keys(failed).length === 0
  }

  return {
    editing,
    changed: Object.values(drafts).filter(draftPending).length,
    canUndo: active !== null && draftChanged(drafts[active]),
    /** Takes back the open chart's last step. */
    undo: () => {
      if (active) setDrafts((all) => (all[active] ? { ...all, [active]: { ...all[active], steps: all[active].steps.slice(0, -1) } } : all))
    },
    save,
    /** Drops every draft and error, and the pick. */
    clear: () => {
      setDrafts({})
      setErrors({})
      setPicked(null)
    },
  }
}

const withoutKeys = <T>(all: Readonly<Record<string, T>>, drop: (key: string) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => !drop(key)))
