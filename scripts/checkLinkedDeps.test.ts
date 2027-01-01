import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { checkLinkedDeps } from "./checkLinkedDeps"

/**
 * The pin guard's behavior, through its only interface: a fixture root whose
 * node_modules holds what a linked github: dependency looks like — a real
 * install, a symlink into a real git checkout at or off the pin, or a broken
 * link. The fixture git repos are real so the ancestry and dirty checks run
 * against real git, as they do for the linked kit this guard exists for.
 *
 * The fixtures shell out to git several times per test, so they take the
 * suite's default 5 s wait budget away from the machine's busy moments.
 */
vi.setConfig({ testTimeout: 30_000 })
const NAME = "gigbag.js"
const REPO = "DanielFGray/gigbag"

const scratch: string[] = []

const git = (dir: string, args: string[]): string => {
  const run = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" })
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`)
  return run.stdout.trim()
}

/** A real git checkout with two commits; returns their full shas. */
const kit = (): { dir: string; first: string; second: string } => {
  const dir = mkdtempSync(join(tmpdir(), "giglist-kit-"))
  scratch.push(dir)
  git(dir, ["init", "-q", "-b", "main"])
  git(dir, ["config", "user.name", "fixture"])
  git(dir, ["config", "user.email", "fixture@example.com"])
  writeFileSync(join(dir, "index.js"), "export const one = 1\n")
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-qm", "one"])
  const first = git(dir, ["rev-parse", "HEAD"])
  writeFileSync(join(dir, "index.js"), "export const two = 2\n")
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-qm", "two"])
  const second = git(dir, ["rev-parse", "HEAD"])
  return { dir, first, second }
}

/** A root whose package.json pins the fixture repo and whose bun.lock resolves it to `pin`. */
const root = (pin: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "giglist-root-"))
  scratch.push(dir)
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "giglist", dependencies: { [NAME]: `github:${REPO}#v0.4.4` } }),
  )
  writeFileSync(
    join(dir, "bun.lock"),
    `"packages": { "${NAME}": ["${NAME}@github:${REPO}#${pin}", "sha512-x"] }\n`,
  )
  mkdirSync(join(dir, "node_modules"))
  return dir
}

const link = (rootDir: string, target: string): void => {
  symlinkSync(target, join(rootDir, "node_modules", NAME))
}

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("checkLinkedDeps", () => {
  test("a real install is the pin, so there is nothing to report", () => {
    const dir = root("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    mkdirSync(join(dir, "node_modules", NAME))
    const report = checkLinkedDeps(dir)
    expect(report.failures).toEqual([])
    expect(report.warnings).toEqual([])
    expect(report.verified).toEqual([])
  })

  test("a link at the pin verifies", () => {
    const source = kit()
    // The link's HEAD is the checkout's second commit, so the pin is that commit.
    const dir = root(source.second.slice(0, 7))
    link(dir, source.dir)
    const report = checkLinkedDeps(dir)
    expect(report.failures).toEqual([])
    expect(report.warnings).toEqual([])
    expect(report.verified).toEqual([`${NAME} linked at github:${REPO}#v0.4.4 (${source.second.slice(0, 7)}): ok`])
  })

  test("a link ahead of the pin fails, naming the direction", () => {
    const source = kit()
    const dir = root(source.first.slice(0, 7))
    link(dir, source.dir)
    // The checkout's HEAD (second) has a commit the pin (first) does not.
    const report = checkLinkedDeps(dir)
    expect(report.failures).toHaveLength(1)
    expect(report.failures[0]?.package).toBe(NAME)
    expect(report.failures[0]?.message).toContain("is ahead of the pin")
    expect(report.warnings).toEqual([])
  })

  test("a link behind the pin fails, naming the direction", () => {
    const source = kit()
    // The checkout stands at the older commit, as a link left behind after a
    // pin bump does; the pin (second) has what the link (first) does not.
    git(source.dir, ["checkout", "-q", source.first])
    const dir = root(source.second.slice(0, 7))
    link(dir, source.dir)
    const report = checkLinkedDeps(dir)
    expect(report.failures).toHaveLength(1)
    expect(report.failures[0]?.package).toBe(NAME)
    expect(report.failures[0]?.message).toContain("is behind the pin")
  })

  test("a dirty link at the pin warns instead of failing", () => {
    const source = kit()
    const dir = root(source.second.slice(0, 7))
    link(dir, source.dir)
    writeFileSync(join(source.dir, "index.js"), "export const draft = true\n")
    const report = checkLinkedDeps(dir)
    expect(report.failures).toEqual([])
    expect(report.warnings).toHaveLength(1)
    expect(report.warnings[0]?.message).toContain("uncommitted changes")
    expect(report.verified).toEqual([])
  })

  test("a link to a plain directory fails", () => {
    const source = mkdtempSync(join(tmpdir(), "giglist-plain-"))
    scratch.push(source)
    const dir = root("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    link(dir, source)
    const report = checkLinkedDeps(dir)
    expect(report.failures).toHaveLength(1)
    expect(report.failures[0]?.message).toContain("not a git checkout")
  })

  test("a dangling link fails", () => {
    const dir = root("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    link(dir, join(dir, "nowhere"))
    const report = checkLinkedDeps(dir)
    expect(report.failures).toHaveLength(1)
    expect(report.failures[0]?.message).toContain("does not exist")
  })

  test("a pin the lock does not resolve fails", () => {
    const source = kit()
    // A lock that resolves the repo to a tag name instead of a commit cannot
    // be checked against a checkout.
    const dir = root("v0.4.4")
    link(dir, source.dir)
    const report = checkLinkedDeps(dir)
    expect(report.failures).toHaveLength(1)
    expect(report.failures[0]?.message).toContain("does not record the commit")
  })
})
