---
status: proposed
---

# A score and a lyrics chart stay separate, matched line to bars

A song keeps its score and its lyrics chart as two charts, each stored as docs/adr/0002 says, each with its own revisions and its own undo: the notation editor's undo does not reach the chart. The one new stored fact is the **alignment**: which bars of the score each line of the lyrics chart goes with. Draft charts and the alignment are built; the command an agent uses to add lyrics is not.

## What a player gets

- A song with a score and no lyrics chart gets a **draft chart** at once, worked out from the score (docs/adr/0007). It is marked draft until someone edits or approves it. Songs that already have a score and no chart get one too, from a job that is safe to run twice.
- Chords are found per beat and written only where they change. A chord has its own time: it goes where that time falls, inside a word if need be, and never splits or changes a note. The time places the chord and is not stored.
- A chart reads in playing order: repeated sections and endings are written out. A short repeat inside a section may say `x4`. The score keeps its own repeats.
- A person or an agent pastes the lyrics. There is no lyrics lookup service. The app proposes which bars each line goes with; a person plays the score and taps the lines to correct it.
- Matching a chart that already exists to a score adds only the alignment. Where the chart's words differ from the score's words, the chart's words stay, and the score is not rewritten.
- Marks stay on the characters of the chart (docs/adr/0001). Matching does not move them.

## Alignment: the stored form

One row for each lyrics revision that has an alignment, in a new table `app_public.chart_alignments`:

| Column | Holds |
|---|---|
| `revision_id` | primary key; the lyrics chart revision the line ranges count in |
| `score_revision_id` | the score revision the bar numbers count in |
| `lines` | JSON: `[{ "start": 0, "end": 24, "bars": [[1, 4], [17, 20]], "guess": true }, …]` |

- `start` and `end` are a range of the revision's anchor text (the text marks count in) that covers one lyric line, chord-only lines included. Two lines with the same words have different ranges.
- `bars` is one or more inclusive ranges of **playing-order positions**, counted from 1: the bars in the order alphaTab plays them, which is what a player hears while tapping: the list `tickLookup.masterBars` of its `MidiFileGenerator`. Repeats, endings and jumps such as D.S. and coda are followed as alphaTab follows them, and each pass of a bar has its own position. These are not the written bar numbers that a score link uses (docs/adr/0004). A change to that order, such as from an alphaTab upgrade, must convert the stored rows. `chartFromScore` in gigbag lays the draft chart out in this order through a patch (`patches/`): gigbag as released drops a second ending that has no repeat close and does not follow jumps. Carry the patch forward on a gigbag upgrade until gigbag does this itself.
- A line has more than one range when the chart writes it once and the song plays it again.
- A range holds every bar the line sounds in. A line often starts inside a bar, so two neighbouring lines may share that bar.
- A line with no entry is unmatched. That is allowed.
- `guess` is true while the app's own guess places the line, and false once a person has tapped it. The page says which lines are guesses.
- Both revisions belong to charts of the same song. Deleting either revision deletes the row. If an older revision of the chart has a row for another score, that row is then the newest, and the chart is matched to that score again. This is intended: the row was made against a score that still exists, and it is carried forward and checked for staleness like any other.

The row names revisions only, because a revision already names its chart. A lyrics revision has one row, so a chart is matched to one score at a time. The row is updated in place. A tap correction changes no words. It makes a chart revision only when it moves chords, which it does only on an `unchecked` chart (see Placing and correcting).

## Placing and correcting

One server service (`src/server/services/alignments.ts`) matches lyrics to a score; the page and the agent command call it.

- **First guess**: lines are laid on the score in order, using section names, chord patterns that repeat, and the notes of a vocal track when the score has one.
- **Taps**: the score plays and a person taps as a line starts. A tap moves that line, and the end of the line before it. Other lines stay.
- **Chords**: the chords of an `unchecked` chart are computed from its words, the alignment and the score, so a correction places them again. A chart that a person wrote, edited or approved keeps its text, and so does a `generated` one: matching it changes the alignment only.
- **Lines with chords and no words** (an intro or a solo) are not written for pasted lyrics.

## When the lyrics chart gets a new revision

Nothing is written. A reader takes the row of the newest revision that has one and carries each range forward to the current revision the way a mark is carried (docs/adr/0001, `follow` in gigbag). The next correction writes a row for the current revision. After a paste-over, lines next to the changed one can become unmatched too.

- A range that is kept or changed stays matched, so adding a chord or fixing a word keeps the line's bars. A moved line takes its bars with it.
- A range that is orphaned (deleted, or uncertain after a paste-over) leaves the line unmatched. The app never guesses.
- An entry belongs to the line that holds the start of its range. Two entries on one line join their bars. A new line, or the second part of a split line, is unmatched.

## When the score gets a new revision

The row keeps naming the revision it was made against. docs/adr/0001 and 0004 treat a re-uploaded file as a new revision of the same score chart, and docs/adr/0008 makes each notation edit one. Neither path is built: an upload today makes a new score chart.

- **A notation edit**: the alignment also applies to a later revision when every revision in between came from the editor (it records `changes`) and has the same playing-order list of bars as the one before it. A wrong note can then be fixed without matching again. Nothing new is stored. The comparison cannot see one save that removes a bar and adds another.
- **A replaced file** (a revision with no recorded `changes`): the alignment is stale, even when the new file has the same number of bars.

A stale alignment is not used with the newer score. The chart reads as before, and the app asks to match it again.

Until the re-upload path exists, any new score upload to the song counts as replacing its score: a second score, or a new one after a delete. The delete removes the alignment rows.

## Draft charts

`app_public.charts` gets one column, `draft`:

| `draft` | Meaning | A replaced score file |
|---|---|---|
| `generated` | the app wrote it from the score, and nobody changed it | writes it again, from the newest upload |
| `unchecked` | a person pasted lyrics for the app to match, or an agent added them, and nobody has checked the result | leaves it |
| null | a person wrote, edited or approved it | leaves it |

A save by a person, or "Looks right", sets null. A mark is not an edit. Writing a generated chart again adds a revision, with its alignment, to the same chart, so marks on it follow (docs/adr/0001). This stored chart is not the same thing as the unsaved edits that the editor holds in the page (`chart-draft.ts`), which the database never sees.

Lyrics pasted onto a `generated` chart replace its text in a new revision: its words, if any, came from the score. Lyrics never replace the words of any other chart.

## Provisional rules

The coordinator chose these, and the operator has not confirmed them: an untouched draft is written again when its score is replaced; an edited or approved chart never is; an existing chart is never overwritten; any band member approves. These are choices of this record, also unconfirmed: a notation edit that moves no bar keeps the alignment; the `unchecked` state; a paste on the page setting it; taps moving the chords of an `unchecked` chart; no stored time for a chord; lyrics replacing the words of a generated chart; more than one bar range for a line; `x4` for a short repeat; a mark not counting as an edit; and an older alignment row applying again after a score is deleted.

## Rejected alternative: store each passage once

The rule of 2026-11-26 stored each passage once, computed the chart from it, and gave the chart and the score one undo tree. We reject it because a score seldom holds the words: of the 54 scores loaded for one band, 2 held words, 5 named chords and 18 named sections.

## Consequences

- No time is stored for a single chord. The chart places it at a character; the alignment places only the line in the score.
- giglist and `chartFromScore` have to take positions from that one list. The patched `chartFromScore` uses it; gigbag does not export it yet.
- A score link (docs/adr/0004) still draws the latest revision of its score. An alignment names one revision. The two can disagree after a score is replaced.
