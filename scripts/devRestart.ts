#!/usr/bin/env bun
/**
 * graphile-migrate `afterCurrent` hook: restart the API after the schema it
 * uses is rebuilt.
 *
 * The hook runs once `migrations/current` has been applied, which is when a
 * recreated type or function gets new ids. The API drops its pools when the
 * process restarts, which is what clears the prepared statements naming the old
 * ids (see `src/server/devRestart.ts` for the failure this prevents).
 *
 * Nothing happens for a test run, nor when the migrated database is not the one
 * the API connects to: the test setup migrates the scratch database and starts
 * no API to restart.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const restart = () => {
  if (process.env.NODE_ENV === "test") return
  const apiDatabase = databaseName(process.env.AUTH_DATABASE_URL)
  if (apiDatabase === null || apiDatabase !== process.env.GM_DBNAME) return
  const marker = join(import.meta.dir, "..", "src", "server", "devRestart.ts")
  writeFileSync(marker, readFileSync(marker))
}

restart()

function databaseName(url: string | undefined): string | null {
  if (!url) return null
  return new URL(url).pathname.replace(/^\/+/, "") || null
}
