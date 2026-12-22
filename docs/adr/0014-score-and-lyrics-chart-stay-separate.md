---
status: proposed
---

# A score and a lyrics chart stay separate

A song stores its score and its lyrics chart as separate charts. Each chart has its own immutable revisions and its own editing history. A score stores the uploaded Guitar Pro file; a lyrics chart stores ChordPro text. The app creates a draft lyrics chart when a song has a score and no lyrics chart. It works chords out from notes per beat and writes them only where they change. Lyrics are pasted by a person or agent. The app proposes line placement; a person plays the song and taps lines to correct it. There is no lyrics lookup service. Repeats and endings are written out in playing order. Any band member can approve a draft.

## Alignment

Each lyric line stores an alignment tuple: the score chart id, the exact score revision id, and an inclusive range of bars in playing order. The revision id makes the alignment's source explicit even after a score changes. Alignment is part of the lyrics chart revision. When a new lyrics chart revision leaves a line unchanged, it carries that line's alignment forward. An edited or moved line needs a new explicit alignment.

When the score gets a new revision, existing alignments continue to point at the revision they name. The app does not reinterpret bar numbers against the new score or move lines silently. A person can review and realign them. If the chart is still an untouched draft, replacing the score regenerates that draft and its alignments from the new score. An edited or approved chart is not regenerated. Creating a new draft never overwrites an existing chart.

## Rejected alternative: store each passage once

The 2026-11-26 rule stored each passage once, computed the chart from it, and shared one undo tree between the chart and score views. We reject it because a score seldom holds the words. Separate chart text lets a person supply and correct lyrics without requiring the score to contain them.

## Consequences

- Chart and score revisions can advance independently. Alignment records which score revision it describes.
- The score view remains available while a person edits the lyrics chart; there is no combined score-and-chart undo history.
- Score links that display a range must identify the score chart and range, as in ADR 0004. This ADR's line alignment additionally pins an exact score revision to avoid silent movement.
