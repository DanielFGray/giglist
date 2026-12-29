import { useState } from "react"
import { charts, type ChartInfo } from "~/api/client"
import { SubmitButton, TextAreaField, errorMessage } from "./form"
import { button } from "./ui/button"
import { HANGING_CARD } from "./ui/card"

/** Plain lyrics, matched to the song's score and written as a chart with its chords. */
export function MatchLyrics({
  songId,
  onDone,
  onCancel,
}: {
  songId: string
  onDone: (chart: ChartInfo) => Promise<void>
  onCancel: () => void
}) {
  const [lyrics, setLyrics] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setPending(true)
    setError(null)
    try {
      await onDone(await charts.matchLyrics({ song_id: songId, lyrics }))
    } catch (e) {
      setError(errorMessage(e))
      setPending(false)
    }
  }
  return (
    <form data-pwid="lyrics-form" onSubmit={submit} className={`${HANGING_CARD} space-y-3`}>
      <TextAreaField
        label="Lyrics, with section headings if you have them"
        pwid="lyrics-form-text"
        value={lyrics}
        onChange={setLyrics}
        rows={12}
        monospace
        placeholder={"[Verse 1]\nAmazing grace, how sweet the sound"}
      />
      <p className="text-sm text-zinc-500">
        Each line is matched to bars of the score, and the score's chords go over the words. The first match is a guess
        for you to check by ear.
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <SubmitButton
          pwid="lyrics-form-submit"
          disabled={pending || lyrics.trim() === ""}
          pending={pending}
          label="Match to score"
          pendingLabel="Matching…"
        />
        <button type="button" onClick={onCancel} className={button({ size: "lg" })}>
          Cancel
        </button>
      </div>
    </form>
  )
}
