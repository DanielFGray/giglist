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
 * Nothing happens for a test run, nor when the migration targets another
 * cluster or database than the one the API connects to: the test setup
 * migrates the scratch database and starts no API to restart.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const restart = () => {
  if (process.env.NODE_ENV === "test") return
  const api = databaseTarget(process.env.AUTH_DATABASE_URL)
  if (api === null || api !== databaseTarget(process.env.GM_DBURL)) return
  const marker = join(import.meta.dir, "..", "src", "server", "devRestart.ts")
  writeFileSync(marker, readFileSync(marker))
}

restart()

/**
 * The cluster and database a connection string names: host, port and database.
 * The login is not part of it (the API role and the migration role differ on
 * the same database), but the port is: two clusters can serve the same
 * database name on different ports.
 */
function databaseTarget(url: string | undefined): string | null {
  if (!url) return null
  const { hostname, port, pathname } = new URL(url)
  const database = pathname.replace(/^\/+/, "")
  if (!database) return null
  return `${hostname}:${port || "5432"}/${database}`
}
