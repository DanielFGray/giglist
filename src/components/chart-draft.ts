import type { ChartInfo, ChartRevisionData } from "~/api/client"
import { composeChanges } from "gigbag.js/charts/changes"
import { parseDoc, serializeDoc, type ChartDoc, type Edit } from "gigbag.js/charts/doc"

/**
 * The unsaved edits to one lyrics chart. A draft keeps the revision it started
 * from, so a chart saved by someone else meanwhile makes the save fail with a
 * conflict instead of storing a change set built on other text. A new chart has
 * no revision yet: its first save creates it.
 */
export type ChartDraft = {
  /** The revision this draft started from; null for a chart that does not exist yet. */
  readonly revisionId: string | null
  readonly source: string
  readonly steps: ReadonlyArray<Edit>
  /** Chords typed over a word that no chip had. They stay on the chips while the draft lives. */
  readonly extra: ReadonlyArray<string>
}

/** One empty verse: the editor edits lines, so a new chart starts with a line to write on. It is written the way a stored chart is, as a section directive over a blank line. */
export const BLANK_CHART = "{start_of_verse: Verse 1}\n "

/** A draft with no edits yet, on the chart's current revision. */
export const startDraft = (chart: ChartInfo & { source: string }): ChartDraft => ({
  revisionId: chart.revision_id,
  source: chart.source,
  steps: [],
  extra: [],
})

/** A blank chart that exists only in the page until its draft is saved. */
export const startNewDraft = (): ChartDraft => ({
  revisionId: null,
  source: BLANK_CHART,
  steps: [],
  extra: [],
})

export const draftDoc = (draft: ChartDraft): ChartDoc => draft.steps.at(-1)?.doc ?? parseDoc(draft.source)

export const draftChanged = (draft: ChartDraft | undefined): boolean => (draft?.steps.length ?? 0) > 0

/** Whether a draft holds anything Save must store: a new chart, or an edit to a saved one. */
export const draftPending = (draft: ChartDraft): boolean => draft.revisionId === null || draftChanged(draft)

/** The revision a draft saves: its text, and every step's changes composed into one set (docs/adr/0001). */
export const draftRevision = (draft: ChartDraft & { readonly revisionId: string }): ChartRevisionData => ({
  parent_id: draft.revisionId,
  source: serializeDoc(draftDoc(draft)),
  changes: draft.steps.reduce<Array<{ from: number; to: number; insert: number }>>((all, step) => composeChanges(all, step.changes), []),
})

/** "Chords", then "Chords 2" and so on, so a song's charts stay tellable apart. */
export const blankName = (list: ReadonlyArray<ChartInfo>): string =>
  list.some((chart) => chart.name === "Chords") ? `Chords ${list.length + 1}` : "Chords"
