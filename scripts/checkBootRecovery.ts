#!/usr/bin/env bun
/**
 * The development loop's boot-failure check.
 *
 * An edit that adds a contract group to `src/api/contracts.ts` before its
 * handler is provided in `src/server/runtime.ts` makes the API fail to boot
 * with `HttpApiGroup "publicUsers" not found`. runMain used to exit on that
 * failure, which ended `bun --watch` with it, so the API stayed down until
 * someone reran `bun run dev`, answering 502 from the Vite proxy while the
 * client and the migration watcher stayed up. The entry point now parks the
 * process on a failed boot, and the watcher restarts it on the next save of
 * a watched file.
 *
 * This starts the API under `bun --watch`, as `bun run dev` runs it, against
 * the test suites' scratch database. It then holds the out-of-step edit —
 * `PublicUsersApiGroupLive` removed from the api layer — long enough to prove
 * the process parks instead of exiting, then restores the file and proves
 * `/healthz` answers again with no manual restart. `src/server/runtime.ts` is
 * restored in a finally even when the check fails, and the check refuses to
 * run over local changes to it. Run it alone, with no other suite running from
 * this checkout: the edit restarts any `bun --watch` API started from it,
 * including a development server or a suite's.
 */
import { spawn, spawnSync } from "node:child_process"
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const repo = join(import.meta.dir, "..")
const database = "giglist_dev_test"
const port = "3997"
const baseUrl = `http://127.0.0.1:${port}`
const runtimeFile = join(repo, "src/server/runtime.ts")
const provideLine = "PublicUsersApiGroupLive,"

// The scratch database the test suites rebuild, so the check never touches
// the development database. DATABASE_URL and AUTH_DATABASE_URL come from .env,
// which bun loads for this script; the API child inherits the overridden
// names, and .env does not override variables that are already set.
const env = {
  ...process.env,
  // This check is the development loop, so the park policy must be the one
  // it tests: an inherited NODE_ENV=production would make a failed boot exit.
  NODE_ENV: "development",
  DATABASE_URL: withDatabase(process.env.DATABASE_URL, database),
  AUTH_DATABASE_URL: withDatabase(process.env.AUTH_DATABASE_URL, database),
}

const work = mkdtempSync(join(tmpdir(), "setlist-boot-recovery-"))
const apiLog = join(work, "api.log")
let api: ReturnType<typeof spawn> | undefined
let apiExit: number | null = null
let original: Buffer | undefined

try {
  original = readRuntimeFileUnmodified()
  buildDatabase()
  api = startApi()
  api.on("exit", (code) => {
    apiExit = code
  })
  await waitForHealth("a healthy API")
  breakBoot(original)
  await waitForParked()
  repairBoot(original)
  await waitForHealth("the API again, after the fix, with no manual restart")
  if (apiExit !== null) {
    throw new Error(`the API process exited with code ${String(apiExit)} during the check:\n${tail(apiLog)}`)
  }
  console.log("ok: the failed boot parked the process, the watcher stayed up, and the fixing save restarted the API on its own")
} finally {
  if (original !== undefined) repairBoot(original)
  stop(api)
  rmSync(work, { recursive: true, force: true })
}

/** The file as it is committed, so the check never overwrites local work. */
function readRuntimeFileUnmodified() {
  const original = readFileSync(runtimeFile)
  const committed = spawnSync("git", ["show", "HEAD:src/server/runtime.ts"], {
    cwd: repo,
    encoding: "utf8",
  })
  if (committed.status !== 0 || committed.stdout !== original.toString()) {
    throw new Error(
      "src/server/runtime.ts has local changes. The check rewrites that file; commit or stash them first.",
    )
  }
  if (original.toString().split("\n").filter((line) => line.trim() === provideLine).length !== 1) {
    throw new Error(`src/server/runtime.ts does not provide ${provideLine} exactly once; update the check`)
  }
  return original
}

/** The out-of-step edit: the contract group exists, its handler is not wired. */
function breakBoot(original: Buffer) {
  const broken = original.toString().split("\n").filter((line) => line.trim() !== provideLine).join("\n")
  writeFileSync(runtimeFile, broken)
}

/** The save that fixes the error, by the developer's own hand in real use. */
function repairBoot(original: Buffer) {
  if (readFileSync(runtimeFile).equals(original)) return
  writeFileSync(runtimeFile, original)
}

/**
 * The scratch database as the db suite builds it: `ops` recreates it with the
 * roles and extensions, `afterReset.sql` grants what the migrations expect,
 * and the committed migrations build the schema, including the worker's.
 */
function buildDatabase() {
  run("ops", ["dev", "db", "reset", database], { label: "ops dev db reset" })
  const vars = [
    "-v", "ON_ERROR_STOP=1",
    "-v", `DATABASE_NAME=${database}`,
    "-v", `DATABASE_OWNER=${process.env.DATABASE_OWNER ?? ""}`,
    "-v", `DATABASE_AUTHENTICATOR=${process.env.DATABASE_AUTHENTICATOR ?? ""}`,
    "-v", `DATABASE_VISITOR=${process.env.DATABASE_VISITOR ?? ""}`,
  ]
  psql([...vars, "-f", join(repo, "migrations/afterReset.sql")], "psql afterReset.sql")
  const committed = readdirSync(join(repo, "migrations/committed"))
    .filter((file) => file.endsWith(".sql"))
    .sort()
  for (const file of committed) {
    psql([...vars, "-1", "-f", join(repo, "migrations/committed", file)], `psql ${file}`)
  }
}

/** The API as `bun run dev:server` runs it, on the check's own port. */
function startApi() {
  const out = openSync(apiLog, "w")
  const child = spawn("bun", ["--watch", "src/server/main.ts"], {
    cwd: repo,
    env: { ...env, PORT: port, RATE_LIMIT: "off", PLACES_URL: "", MAIL_PROVIDER: "capture" },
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

/**
 * The broken state the fix exists for: the health endpoint is down, the boot
 * error is in the log with the park message, and — what the fix changed — the
 * process is still alive, so the watcher is still watching.
 */
async function waitForParked() {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (apiExit !== null) {
      throw new Error(`the API process exited with code ${String(apiExit)} instead of parking:\n${tail(apiLog)}`)
    }
    const log = readFileSync(apiLog, "utf8")
    if (log.includes("The API failed to start") && log.includes("publicUsers") && !(await healthy())) return
    await sleep(200)
  }
  throw new Error(`the broken boot did not reach the parked state:\n${tail(apiLog)}`)
}

async function waitForHealth(what: string) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await healthy()) return
    await sleep(200)
  }
  throw new Error(`the API did not answer a healthy /healthz (${what}):\n${tail(apiLog)}`)
}

/** `/healthz` answers 200 `{status: "ok"}` only while the worker and both pools work. */
async function healthy() {
  const response = await fetch(`${baseUrl}/healthz`).catch(() => undefined)
  if (!response?.ok) return false
  const body = (await response.json().catch(() => undefined)) as { status?: string } | undefined
  return body?.status === "ok"
}

/**
 * `label` names the step in an error; the arguments are never printed, because
 * a psql step carries the database URL and its password.
 */
function run(command: string, args: string[], options: { label?: string } = {}) {
  const result = spawnSync(command, args, {
    cwd: repo,
    env: process.env,
    stdio: "inherit",
  })
  const step = options.label ?? command
  if (result.error) throw new Error(`${step}: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`${step} exited with status ${result.status}`)
}

function psql(args: string[], label: string) {
  run("psql", [env.DATABASE_URL, ...args], { label })
}

function tail(file: string) {
  return readFileSync(file, "utf8").split("\n").slice(-20).join("\n")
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
