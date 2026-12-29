#!/usr/bin/env bun
/**
 * checkLinkedDeps — the pin guard for the local checks.
 *
 * A github: dependency can be linked by hand: `ln -s ~/build/gigbag
 * node_modules/gigbag.js` makes typecheck, lint and the suites read the kit's
 * working copy whatever bun.lock pins, so they pass against code the pin does
 * not have. On 2026-11-14 the lock pinned v0.1.0 while this app needed the
 * kit's charts and player modules (first in v0.3.0), and only the pre-push
 * verify, which installs into a fresh tree, caught it. The kit is now gigbag,
 * installed as `gigbag.js`; `@danielfgray/stompbox` is the other github: pin
 * and the same hazard.
 *
 * For every dependency whose spec is `github:owner/repo#ref`, this inspects
 * the installed package. A real install is the pin, so there is nothing to
 * check. A symlink is resolved: if it is not its own git checkout, that
 * fails; if its HEAD is not the commit bun.lock resolved the spec to, that
 * fails, saying which side is ahead; uncommitted changes in the checkout
 * warn, because the link exists precisely to develop the dependency against
 * this app and the tree is dirty while that work is under way. The commands
 * that would otherwise pass against the link run this first (see
 * package.json); `bun run dev` does not: the link is the development
 * workflow.
 *
 * The pinned ref's existence on the remote is not checked here: bun.lock
 * records the resolved commit and a sha512 integrity hash, so an unfetchable
 * pin fails at the next fresh install, which scripts/verify does on every
 * push, and a network call would make this neither cheap nor local.
 */
import { spawnSync } from "node:child_process"
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"

export type Finding = {
  /** The installed package's name, as node_modules names it. */
  package: string
  message: string
}

export type Report = {
  failures: Finding[]
  warnings: Finding[]
  /** One line per linked package verified at its pin, for the pass output. */
  verified: string[]
}

/** A linked checkout's verdict: pass is clean at the pin, warning is dirty at it. */
type Outcome = { kind: "pass"; verified: string } | { kind: "warn"; finding: Finding } | { kind: "fail"; finding: Finding }

const GITHUB_SPEC = /^github:([^#]+)#(.+)$/

/** The git plumbing the check needs from the linked checkout. */
type Checkout = {
  head: string
  dirty: boolean
}

const git = (dir: string, args: string[]): { stdout: string; ok: boolean } => {
  const run = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" })
  return { stdout: run.stdout.trim(), ok: run.status === 0 }
}

const checkout = (path: string): Checkout | null => {
  const head = git(path, ["rev-parse", "HEAD"])
  if (!head.ok || head.stdout === "") return null
  const dirty = git(path, ["status", "--porcelain"]).stdout !== ""
  return { head: head.stdout, dirty }
}

/**
 * The commit bun.lock resolved `owner/repo` to, or null when the lock does not
 * say. The lock names each github resolution more than once (the patch key and
 * the package's resolution) with the same commit, so the first match is the pin.
 */
const pinnedSha = (lock: string, repo: string): string | null => {
  const escaped = repo.replace(/[\\/]/g, "\\$&")
  const match = lock.match(new RegExp(`@github:${escaped}#([0-9a-f]{7,40})`))
  return match === null ? null : match[1]
}

const pinnedAt = (spec: string, pin: string): string => `${spec} (${pin.slice(0, 7)})`

const checkPackage = (name: string, spec: string, repo: string, lock: string, root: string): Outcome => {
  const installed = join(root, "node_modules", name)
  const stat = lstatSync(installed, { throwIfNoEntry: false })
  if (stat === undefined || !stat.isSymbolicLink()) return { kind: "pass", verified: "" }

  const pin = pinnedSha(lock, repo)
  if (pin === null) {
    return {
      kind: "fail",
      finding: {
        package: name,
        message: `is linked, but bun.lock does not record the commit github:${repo} resolves to, so the link cannot be checked against the pin.`,
      },
    }
  }

  let target: string
  try {
    target = realpathSync(installed)
  } catch {
    return {
      kind: "fail",
      finding: {
        package: name,
        message: `is a link to ${readlinkSync(installed)}, which does not exist.`,
      },
    }
  }

  const state = checkout(target)
  if (state === null) {
    return {
      kind: "fail",
      finding: {
        package: name,
        message: `is linked to ${target}, which is not a git checkout with commits: the local checks ran against whatever is there, not the pin ${pinnedAt(spec, pin)}.`,
      },
    }
  }

  if (!state.head.startsWith(pin)) {
    const ahead = git(target, ["merge-base", "--is-ancestor", pin, state.head]).ok
    const behind = !ahead && git(target, ["merge-base", "--is-ancestor", state.head, pin]).ok
    const direction = ahead
      ? "is ahead of"
      : behind
        ? "is behind"
        : "and"
    const relation = ahead || behind
      ? `whose HEAD ${state.head.slice(0, 7)} ${direction} the pin ${pinnedAt(spec, pin)}`
      : `whose HEAD ${state.head.slice(0, 7)} ${direction} the pin ${pinnedAt(spec, pin)} have diverged`
    return {
      kind: "fail",
      finding: {
        package: name,
        message: `is linked to ${target}, ${relation}: the local checks ran against the linked copy, not the pin, and a fresh install (scripts/verify, another checkout) installs the pin, which may not have what this code uses. Bump the pin in package.json, or remove the link and run bun install.`,
      },
    }
  }

  if (state.dirty) {
    return {
      kind: "warn",
      finding: {
        package: name,
        message: `is linked at the pin ${pinnedAt(spec, pin)}, but the linked checkout has uncommitted changes, which the local checks ran against and the pin does not have.`,
      },
    }
  }
  return { kind: "pass", verified: `${name} linked at ${pinnedAt(spec, pin)}: ok` }
}

export const checkLinkedDeps = (root: string): Report => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const report: Report = { failures: [], warnings: [], verified: [] }

  const githubDeps = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies }).filter(([, spec]) =>
    GITHUB_SPEC.test(spec),
  )
  if (githubDeps.length === 0) return report

  const lockPath = join(root, "bun.lock")
  const lock = existsSync(lockPath) ? readFileSync(lockPath, "utf8") : ""

  for (const [name, spec] of githubDeps) {
    const repo = GITHUB_SPEC.exec(spec)?.[1] ?? ""
    const outcome = checkPackage(name, spec, repo, lock, resolve(root))
    if (outcome.kind === "fail") report.failures.push(outcome.finding)
    if (outcome.kind === "warn") report.warnings.push(outcome.finding)
    if (outcome.kind === "pass" && outcome.verified !== "") report.verified.push(outcome.verified)
  }
  return report
}

const print = (report: Report): number => {
  for (const verified of report.verified) console.log(verified)
  for (const warning of report.warnings) console.error(`${warning.package} ${warning.message}`)
  for (const failure of report.failures) console.error(`${failure.package} ${failure.message}`)
  return report.failures.length === 0 ? 0 : 1
}

if (import.meta.main) {
  process.exit(print(checkLinkedDeps(join(import.meta.dir, ".."))))
}
