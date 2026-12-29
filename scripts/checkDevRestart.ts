#!/usr/bin/env bun
/**
 * The development loop's schema-rebuild check.
 *
 * A migration that recreates a function with a different result type leaves the
 * running API holding a cached plan that no longer matches, and a request that
 * uses it answers 500 with `[0A000] cached plan must not change result type`.
 * graphile-migrate's `afterCurrent` hook restarts the API (and the worker in it)
 * after `current.sql` runs, so no request meets the stale plan.
 *
 * This runs against the test suites' scratch database (`giglist_dev_test`, which
 * it rebuilds) and a copy of `migrations/`, so it never touches the development
 * database or the checked-in `current.sql`. It starts a real
 * `graphile-migrate watch` and edits `current.sql` under it, so the path tested
 * is the one `bun run db:watch` takes. A restart is proved by the API's new
 * database connections (the driver clears a stale plan after one failed
 * request, so recovery alone is not proof); `/healthz` then reports the worker
 * and both pools, and the warmed page answers 200. Run it alone, with no other
 * suite running on this machine: the hook restarts any `bun --watch` API started
 * from this checkout, including a development server or a suite's, and `ops dev
 * db reset` rebuilds a database on the shared cluster. The API runs under `bun
 * --watch`, as `bun run dev` runs it.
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
const publicBandUrl = `${baseUrl}/api/public/bands/${bandSlug}`
const graphileMigrate = join(repo, "node_modules/graphile-migrate/dist/cli.js")
const config = join(repo, ".gmrc.cjs")

// This check is the development loop, so the hook must run: an inherited
// NODE_ENV=test would make scripts/devRestart.ts skip.
const env = {
  ...process.env,
  NODE_ENV: "development",
  DATABASE_URL: withDatabase(process.env.DATABASE_URL, database),
  AUTH_DATABASE_URL: withDatabase(process.env.AUTH_DATABASE_URL, database),
}

const work = mkdtempSync(join(tmpdir(), "setlist-dev-restart-"))
const migrations = join(work, "migrations")
const currentSql = join(migrations, "current/1-current.sql")
const apiLog = join(work, "api.log")
const watcherLog = join(work, "migrate.log")
let api: ReturnType<typeof spawn> | undefined
let watcher: ReturnType<typeof spawn> | undefined

try {
  buildDatabase()
  prepareMigrations()
  // The watcher builds the schema from the committed migrations and the blank
  // current.sql; later it is the process that sees the edit.
  watcher = startWatcher()
  await waitForSchema()
  api = startApi()
  await waitForHealth()
  await seedBand()
  await expectStatus("before the rebuild", 200)
  const backends = await apiBackends()
  if (backends.length === 0) {
    throw new Error("the API holds no connection to the test database, so a restart cannot be observed")
  }
  writeCurrentMigration()
  await waitForApplied()
  await waitForRestart(backends)
  await expectStatus("after the rebuild", 200)
  console.log("ok: the watcher applied the edit, the API restarted with new database connections, /healthz is healthy, and the warmed page answers again")
} finally {
  stop(api)
  stop(watcher)
  rmSync(work, { recursive: true, force: true })
}

/**
 * The database the check owns, built from the cartridge like the test suites'
 * scratch database: `ops` creates it with the roles and extensions, then
 * `afterReset.sql` grants what the migrations expect.
 */
function buildDatabase() {
  run("ops", ["dev", "db", "reset", database], { label: "ops dev db reset" })
  psql(
    [
      "-v", "ON_ERROR_STOP=1",
      "-v", `DATABASE_NAME=${database}`,
      "-v", `DATABASE_OWNER=${process.env.DATABASE_OWNER ?? ""}`,
      "-v", `DATABASE_AUTHENTICATOR=${process.env.DATABASE_AUTHENTICATOR ?? ""}`,
      "-f", join(repo, "migrations/afterReset.sql"),
    ],
    "psql afterReset.sql",
  )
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
 * `graphile-migrate watch`, as `bun run db:watch` runs it: the process that
 * watches `current.sql` and applies an edit when the file changes.
 */
function startWatcher() {
  const out = openSync(watcherLog, "w")
  const child = spawn("bun", [graphileMigrate, "watch", "--config", config], {
    cwd: work,
    env,
    stdio: ["ignore", out, out],
    // Its own process group, so the watcher and the hook commands it runs stop.
    detached: true,
  })
  closeSync(out)
  return child
}

function startApi() {
  const out = openSync(apiLog, "w")
  const child = spawn("bun", ["--watch", "src/server/main.ts"], {
    cwd: repo,
    env: {
      ...env,
      PORT: port,
      RATE_LIMIT: "off",
      PLACES_URL: "",
      MAIL_PROVIDER: "capture",
    },
    stdio: ["ignore", out, out],
    // Its own process group, so the watcher and the process it runs both stop.
    detached: true,
  })
  closeSync(out)
  return child
}

function stop(child: ReturnType<typeof spawn> | undefined) {
  if (child?.pid === undefined) return
  try {
    process.kill(-child.pid, "SIGTERM")
  } catch {
    // Already gone.
  }
}

/** The watcher has run the committed migrations and evaluated current.sql. */
async function waitForSchema() {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (query(["-Atc", "select count(*) from graphile_migrate.current"])?.trim() === "1") return
    await sleep(200)
  }
  throw new Error(`graphile-migrate did not evaluate current.sql:\n${tail(watcherLog)}`)
}

async function waitForHealth() {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await healthy()) return
    await sleep(200)
  }
  throw new Error("the API did not answer a healthy /healthz")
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
  psql(
    ["-v", "ON_ERROR_STOP=1", "-c", `update app_public.bands set is_public = true, show_songs_publicly = true where slug = '${bandSlug}'`],
    "psql update the band",
  )
}

async function expectStatus(what: string, status: number) {
  const response = await fetch(publicBandUrl)
  const body = await response.text()
  if (response.status !== status) throw new Error(`${what}: expected ${status}, got ${response.status}: ${body}`)
}

/** The watcher has applied the edit: the function now returns the new column. */
async function waitForApplied() {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const result = query(["-Atc", "select pg_get_function_result('app_public.public_band_songs(citext)'::regprocedure)"])
    if (result?.includes("id uuid")) return
    await sleep(200)
  }
  throw new Error(`the watcher did not apply the edit to current.sql:\n${tail(watcherLog)}`)
}

/**
 * The stale plan is what the hook clears, but recovery alone does not prove it:
 * @effect/sql-pg 4.2.0 evicts a plan that answered `0A000` and the next request
 * re-parses it (src/PgConnection: isStalePreparedStatement, the error-phase
 * ReadyForQuery branch), so a request fails once and then works without any
 * restart. A restart closes the API's connections, so new backend pids on the
 * test database are the proof that the hook ran; `/healthz` then says the new
 * process has its worker and both pools ready.
 */
async function waitForRestart(before: Array<string>) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await healthy()) {
      const after = await apiBackends()
      if (after.length > 0 && !after.some((pid) => before.includes(pid))) return
    }
    await sleep(200)
  }
  const page = await fetch(publicBandUrl).catch(() => undefined)
  throw new Error(
    `the API did not restart after the rebuild; the page answers ${page?.status ?? "nothing"} and its connections are ${(await apiBackends()).join(", ") || "gone"}:\n${tail(apiLog)}`,
  )
}

/** The backend pids the API's login holds on the test database. */
async function apiBackends() {
  const result = query([
    "-Atc",
    `select pid from pg_stat_activity where datname = '${database}' and usename = '${apiUser()}'`,
  ])
  return result === null ? [] : result.split("\n").map((pid) => pid.trim()).filter(Boolean)
}

function apiUser() {
  return decodeURIComponent(new URL(env.AUTH_DATABASE_URL).username)
}

/** `/healthz` answers 200 `{status: "ok"}` only while the worker and both pools work. */
async function healthy() {
  const response = await fetch(`${baseUrl}/healthz`).catch(() => undefined)
  if (!response?.ok) return false
  const body = (await response.json().catch(() => undefined)) as { status?: string } | undefined
  return body?.status === "ok"
}

function query(args: string[]): string | null {
  const result = spawnSync("psql", [env.DATABASE_URL, "-v", "ON_ERROR_STOP=1", ...args], {
    env: process.env,
    encoding: "utf8",
  })
  return result.status === 0 ? result.stdout : null
}

function psql(args: string[], label: string) {
  run("psql", [env.DATABASE_URL, ...args], { label })
}

function tail(file: string) {
  return readFileSync(file, "utf8").split("\n").slice(-20).join("\n")
}

/**
 * `label` names the step in an error; the arguments are never printed, because
 * a psql step carries the database URL and its password.
 */
function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; label?: string } = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repo,
    env: options.env ?? process.env,
    stdio: "inherit",
  })
  const step = options.label ?? command
  if (result.error) throw new Error(`${step}: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`${step} exited with status ${result.status}`)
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
