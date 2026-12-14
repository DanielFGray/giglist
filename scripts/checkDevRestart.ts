#!/usr/bin/env bun
/**
 * The development loop's schema-rebuild check.
 *
 * A migration that recreates a function with a different result type leaves the
 * running API holding a cached plan that no longer matches, and every request
 * that uses it answers 500 with `[0A000] cached plan must not change result
 * type` until the process restarts. graphile-migrate's `afterCurrent` hook
 * restarts the API (and the worker in it) after `current.sql` runs, so the next
 * request works.
 *
 * This runs against the test suites' scratch database (`giglist_dev_test`, which
 * it rebuilds) and a copy of `migrations/`, so it never touches the development
 * database or the checked-in `current.sql`. Run it alone: the hook restarts any
 * `bun --watch` API started from this checkout, including a development server
 * or a suite's, and `ops dev db reset` rebuilds the database the other suites
 * use. The API runs under `bun --watch`, as `bun run dev` runs it.
 */
import { spawn, spawnSync } from "node:child_process"
import { closeSync, cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const repo = join(import.meta.dir, "..")
const database = "giglist_dev_test"
const port = "3998"
const baseUrl = `http://127.0.0.1:${port}`
const bandSlug = "dev-restart-check"
const graphileMigrate = join(repo, "node_modules/graphile-migrate/dist/cli.js")
const config = join(repo, ".gmrc.cjs")

const env = {
  ...process.env,
  DATABASE_URL: withDatabase(process.env.DATABASE_URL, database),
  AUTH_DATABASE_URL: withDatabase(process.env.AUTH_DATABASE_URL, database),
}

const work = mkdtempSync(join(tmpdir(), "setlist-dev-restart-"))
const migrations = join(work, "migrations")
const currentSql = join(migrations, "current/1-current.sql")
const log = join(work, "api.log")
let api: ReturnType<typeof spawn> | undefined

try {
  buildDatabase()
  prepareMigrations()
  // Committed migrations plus the blank current.sql, before any server runs.
  migrate()
  api = startApi()
  await waitForHealth()
  await seedBand()
  await expectStatus("before the rebuild", 200)
  writeCurrentMigration()
  migrate()
  await waitForRestart()
  await expectStatus("after the rebuild", 200)
  console.log("ok: the API and worker restarted after the schema rebuild and the request works")
} finally {
  stopApi()
  rmSync(work, { recursive: true, force: true })
}

/**
 * The database the check owns, built from the cartridge like the test suites'
 * scratch database: `ops` creates it with the roles and extensions, then
 * `afterReset.sql` grants what the migrations expect.
 */
function buildDatabase() {
  run("ops", ["dev", "db", "reset", database])
  psql([
    "-v", "ON_ERROR_STOP=1",
    "-v", `DATABASE_NAME=${database}`,
    "-v", `DATABASE_OWNER=${process.env.DATABASE_OWNER ?? ""}`,
    "-v", `DATABASE_AUTHENTICATOR=${process.env.DATABASE_AUTHENTICATOR ?? ""}`,
    "-f", join(repo, "migrations/afterReset.sql"),
  ])
}

/** A copy of the migrations folder, so the check can write its own current.sql. */
function prepareMigrations() {
  cpSync(join(repo, "migrations/committed"), join(migrations, "committed"), { recursive: true })
  cpSync(join(repo, "migrations/afterReset.sql"), join(migrations, "afterReset.sql"))
  mkdirSync(join(migrations, "current"), { recursive: true })
  writeFileSync(currentSql, "-- Enter migration here\n")
}

/** The schema change under development: the same function, a different result type. */
function writeCurrentMigration() {
  writeFileSync(currentSql, `drop function app_public.public_band_songs(citext);
create function app_public.public_band_songs(band_slug citext)
returns table (
  id uuid,
  title text,
  artist text
) as $$
  select songs.id, songs.title, songs.artist
  from app_public.songs
  inner join app_public.bands on bands.id = songs.band_id
  where bands.slug = public_band_songs.band_slug
    and bands.is_public
    and bands.show_songs_publicly
  order by lower(songs.title) asc, songs.id asc;
$$ language sql stable security definer set search_path to pg_catalog, public, pg_temp;
grant execute on function app_public.public_band_songs(citext) to :DATABASE_VISITOR;
`)
}

/**
 * Runs `graphile-migrate watch --once`, as `bun run db:latest` does. It runs in
 * the copied migrations folder; the repository's `.gmrc.cjs` is the config, so
 * the hook under test is the one the development loop runs.
 */
function migrate() {
  run("bun", [graphileMigrate, "watch", "--once", "--config", config], { cwd: work, env })
}

function startApi() {
  const out = openSync(log, "w")
  const child = spawn("bun", ["--watch", "src/server/main.ts"], {
    cwd: repo,
    env: {
      ...env,
      PORT: port,
      RATE_LIMIT: "off",
      PLACES_URL: "",
      MAIL_PROVIDER: "capture",
      NODE_ENV: "development",
    },
    stdio: ["ignore", out, out],
    // Its own process group, so the watcher and the process it runs both stop.
    detached: true,
  })
  closeSync(out)
  return child
}

function stopApi() {
  if (api?.pid === undefined) return
  try {
    process.kill(-api.pid, "SIGTERM")
  } catch {
    // Already gone.
  }
}

async function waitForHealth() {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const response = await fetch(`${baseUrl}/healthz`).catch(() => undefined)
    if (response?.ok) return
    await sleep(200)
  }
  throw new Error("the API did not answer /healthz")
}

/** A public band with its song list on, so the page calls `public_band_songs`. */
async function seedBand() {
  const response = await fetch(`${baseUrl}/api/testing/seed-band`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: "dev_restart_check",
      password: "TestUserPassword",
      bandName: "Dev Restart Check",
      bandSlug,
    }),
  })
  if (!response.ok) throw new Error(`seed-band answered ${response.status}: ${await response.text()}`)
  psql(["-v", "ON_ERROR_STOP=1", "-c", `update app_public.bands set is_public = true, show_songs_publicly = true where slug = '${bandSlug}'`])
}

async function expectStatus(what: string, status: number) {
  const response = await fetch(`${baseUrl}/api/public/bands/${bandSlug}`)
  const body = await response.text()
  if (response.status !== status) {
    throw new Error(`${what}: expected ${status}, got ${response.status}: ${body}`)
  }
}

/**
 * The restart is what clears the stale plan, so the check waits for the second
 * start of both the server and the worker in the same process.
 */
async function waitForRestart() {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const text = readFileSync(log, "utf8")
    if (count(text, "Listening on") >= 2 && count(text, "Worker connected and looking for jobs") >= 2) return
    await sleep(200)
  }
  const response = await fetch(`${baseUrl}/api/public/bands/${bandSlug}`).catch(() => undefined)
  throw new Error(
    `the API did not restart after the rebuild; it answers ${response?.status ?? "nothing"}:\n${readFileSync(log, "utf8").split("\n").slice(-20).join("\n")}`,
  )
}

function count(text: string, needle: string) {
  return text.split(needle).length - 1
}

function psql(args: string[]) {
  run("psql", [env.DATABASE_URL ?? "", ...args])
}

function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repo,
    env: options.env ?? process.env,
    stdio: "inherit",
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exited with status ${result.status}`)
}

/** The same connection string on another database of the same cluster. */
function withDatabase(url: string | undefined, name: string) {
  if (!url) throw new Error("DATABASE_URL and AUTH_DATABASE_URL are required; run `ops dev db up`")
  const parsed = new URL(url)
  parsed.pathname = `/${name}`
  return parsed.toString()
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
