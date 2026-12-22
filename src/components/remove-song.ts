import { songs, type SongInfo } from "~/api/client"

/**
 * Every UI path that deletes a song goes through here, because the delete
 * cascades to the song's charts and score files.
 *
 * Resolves false when the prompt is dismissed. A failed delete rejects, so the
 * caller shows the error where it renders one.
 */
export const confirmAndRemoveSong = async (song: SongInfo): Promise<boolean> => {
  if (!window.confirm(`Delete "${song.title}" and all its charts?`)) return false
  await songs.remove(song.id)
  return true
}
