import { songs, type SongInfo } from "~/api/client"

/**
 * The one confirm-and-remove for a song, used by the catalog's row and by the
 * editor's danger zone: deleting cascades to the song's charts and score files,
 * so both places ask the same question — the song's title and that its charts
 * go with it — and neither can delete without an answer.
 *
 * Resolves false when the prompt is dismissed, true once the song is gone. A
 * failed delete rejects, so the caller shows the error where it renders one.
 */
export const confirmAndRemoveSong = async (song: SongInfo): Promise<boolean> => {
  if (!window.confirm(`Delete "${song.title}" and all its charts?`)) return false
  await songs.remove(song.id)
  return true
}
