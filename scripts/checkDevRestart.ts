#!/usr/bin/env bun
/**
 * The development loop's restart check: the API comes back on its own after a
 * schema rebuild and after a boot that failed.
 *
 * Schema rebuild. A migration that recreates a function with a different result
 * type leaves the running API holding a cached plan that no longer matches, and
 * a request that uses it answers 500 with `[0A000] cached plan must not change
 * result type`. graphile-migrate's `afterCurrent` hook restarts the API (and the
 * worker in it) after `current.sql` runs, so no request meets the stale plan. A
 * restart is proved by the API's new database connections (the driver clears a
 * stale plan after one failed request, so recovery alone is not proof);
 * `/healthz` then reports the worker and both pools, and the warmed page
 * answers 200.
 *
 * Failed boot. A save that adds a contract group before its handler is
 * provided makes the API fail to boot with `HttpApiGroup "publicUsers" not
 * found`. The process must stay alive after that failure, because an exit ends
 * `bun --watch` with it, and the save that fixes the error must restart the
 * API with nobody rerunning `bun run dev`.
 *
 * Both run on the test suites' scratch database (`giglist_dev_test`, which the
 * check rebuilds once) and on a copy of the source in a temporary folder. The
 * copy is where the check saves its edits and where the restart hook writes,
 * so the checkout, its `current.sql` and any API watching it are untouched.
 * The API is started with the copy's `bun run dev:server`, so the command
 * tested is the one in package.json, and the schema edit goes through a real
 * `graphile-migrate watch`. Run it alone, with no other suite running on this
 * machine: `ops dev db reset` rebuilds a database on the shared cluster.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const repo = join(import.meta.dir, "..")
const database = "giglist_dev_test"
const port = "3998"
const baseUrl = `http://127.0.0.1:${port}`
const bandSlug = "dev-restart-check"
const publicBandUrl = `${baseUrl}/api/public/bands/${bandSlug}`

// This check is the development loop: an inherited NODE_ENV=test would make
// scripts/devRestart.ts skip, and NODE_ENV=production would make a failed boot
// exit.
const env = {
  ...process.env,
  NODE_ENV: "development",
  DATABASE_URL: withDatabase(process.env.DATABASE_URL, database),
  AUTH_DATABASE_URL: withDatabase(process.env.AUTH_DATABASE_URL, database),
}

const work = mkdtempSync(join(tmpdir(), "setlist-dev-restart-"))
const currentSql = join(work, "migrations/current/1-current.sql")
const runtimeFile = join(work, "src/server/runtime.ts")
const missingGroup = "publicUsers"
const missingHandler = "PublicUsersApiGroupLive,"

/** A started process, the output it has written, and its exit code once it ends. */
interface Running {
  readonly child: ChildProcess
  output: string
  exit: number | null | undefined
}

let api: Running | undefined
let watcher: Running | undefined

const cleanUp = () => {
  stop(api)
  stop(watcher)
  rmSync(work, { recursive: true, force: true })
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    cleanUp()
    process.exit(1)
  })
}

try {
  buildDatabase()
  copySource()
  // The watcher builds the schema from the committed migrations and the blank
  // current.sql; later it is the process that sees the edit.
  watcher = startWatcher()
  await until(watcher, "graphile-migrate evaluates current.sql", () =>
    query(["-Atc", "select count(*) from graphile_migrate.current"])?.trim() === "1")
  api = startApi()
  await until(api, "the API answers a healthy /healthz", healthy)

  await seedBand()
  await expectStatus("before the rebuild", 200)
  const backends = apiBackends()
  if (backends.length === 0) {
    throw new Error("the API holds no connection to the test database, so a restart cannot be observed")
  }
  writeCurrentMigration()
  await until(watcher, "the watcher applies the edit to current.sql", () =>
    query(["-Atc", "select pg_get_function_result('app_public.public_band_songs(citext)'::regprocedure)"])
      ?.includes("id uuid") === true)
  await until(api, "the API restarts with new database connections after the rebuild", async () => {
    // The connections are asked first: a health probe makes the API log the
    // request, and that output would ask again at once while nothing changed.
    const after = apiBackends()
    return after.length > 0 && !after.some((pid) => backends.includes(pid)) && (await healthy())
  })
  await expectStatus("after the rebuild", 200)
  console.log("ok: the watcher applied the edit, the API restarted with new database connections, /healthz is healthy, and the warmed page answers again")

  const wired = readFileSync(runtimeFile, "utf8")
  const unwired = wired.split("\n").filter((line) => line.trim() !== missingHandler).join("\n")
  if (unwired === wired) throw new Error(`src/server/runtime.ts no longer provides ${missingHandler} on a line of its own; update the check`)
  const beforeBreak = api.output.length
  writeFileSync(runtimeFile, unwired)
  const failedBoot = api
  await until(api, `the boot fails on the missing ${missingGroup} group and the API stops answering`, async () =>
    failedBoot.output.slice(beforeBreak).includes(missingGroup) && !(await healthy()))
  writeFileSync(runtimeFile, wired)
  await until(api, "the API answers again after the fixing save, with no manual restart", healthy)
  console.log("ok: the API process outlived the failed boot, and the fixing save restarted it")
} finally {
  cleanUp()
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

/**
 * The files the API and the watcher read, copied so the check's edits stay out
 * of the checkout: the source, the committed migrations with a blank
 * current.sql, and the installed dependencies by link.
 */
function copySource() {
  for (const entry of ["package.json", "tsconfig.json", ".gmrc.cjs", "src", "worker", "generated", "scripts"]) {
    cpSync(join(repo, entry), join(work, entry), { recursive: true })
  }
  symlinkSync(join(repo, "node_modules"), join(work, "node_modules"))
  cpSync(join(repo, "migrations/committed"), join(work, "migrations/committed"), { recursive: true })
  cpSync(join(repo, "migrations/afterReset.sql"), join(work, "migrations/afterReset.sql"))
  mkdirSync(join(work, "migrations/current"), { recursive: true })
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
 * watches `current.sql` and applies an edit when the file changes. It reads
 * the copy's config, so its hook restarts the copy's API.
 */
function startWatcher() {
  return start("bun", [join(work, "node_modules/graphile-migrate/dist/cli.js"), "watch", "--config", join(work, ".gmrc.cjs")])
}

function startApi() {
  return start("bun", ["run", "dev:server"], { PORT: port, RATE_LIMIT: "off", PLACES_URL: "", MAIL_PROVIDER: "capture" })
}

/** Starts a command in the copy, in its own process group so `stop` ends its children too. */
function start(command: string, args: string[], extra: NodeJS.ProcessEnv = {}): Running {
  const child = spawn(command, args, {
    cwd: work,
    env: { ...env, ...extra },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  })
  const running: Running = { child, output: "", exit: undefined }
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      running.output += chunk.toString()
    })
  }
  child.on("exit", (code) => {
    running.exit = code
  })
  return running
}

function stop(running: Running | undefined) {
  if (running?.child.pid === undefined) return
  try {
    process.kill(-running.child.pid, "SIGTERM")
  } catch {
    // Already gone.
  }
}

/**
 * Resolves when `reached` holds. It is asked once at the start and again each
 * time the process writes output, because every state the check waits for is
 * one the process reports: the watcher prints each migration it runs, and the
 * API logs when it listens, when its worker connects and when a health probe
 * finds the worker not yet running. The wait fails when the process exits or
 * after `limit` ms.
 */
function until(running: Running, what: string, reached: () => boolean | Promise<boolean>, limit = 60_000) {
  return new Promise<void>((resolve, reject) => {
    let asking = false
    let askAgain = false
    const finish = (error?: Error) => {
      clearTimeout(timer)
      running.child.stdout?.off("data", ask)
      running.child.stderr?.off("data", ask)
      running.child.off("exit", exited)
      if (error) reject(error)
      else resolve()
    }
    const fail = (why: string) => finish(new Error(`${why}: ${what}\n${tail(running.output)}`))
    const ask = async () => {
      if (asking) {
        askAgain = true
        return
      }
      asking = true
      try {
        do {
          askAgain = false
          if (await reached()) return finish()
        } while (askAgain)
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      } finally {
        asking = false
      }
    }
    const exited = (code: number | null) => fail(`the process exited with code ${String(code)} before`)
    const timer = setTimeout(() => fail(`no result after ${limit} ms waiting until`), limit)
    running.child.stdout?.on("data", ask)
    running.child.stderr?.on("data", ask)
    running.child.on("exit", exited)
    if (running.exit !== undefined) exited(running.exit)
    else void ask()
  })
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

/** The backend pids the API's login holds on the test database. */
function apiBackends() {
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

function tail(output: string) {
  return output.split("\n").slice(-20).join("\n")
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
