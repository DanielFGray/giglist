import { describe, expect, it } from "vitest"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const repoFile = (name: string) => fileURLToPath(new URL(`../../${name}`, import.meta.url))

/** The script-src of the Content-Security-Policy the cartridge sends on every response. */
const shippedScriptSrc = () => {
  const cartridge = JSON.parse(readFileSync(repoFile("cartridge.json"), "utf8"))
  const route = cartridge.services[0].routes[0]
  const csp = route.responseHeaders.find((header: { name: string }) => header.name === "Content-Security-Policy")
  return csp.value.match(/script-src [^;]*/)[0]
}

describe("shipped Content-Security-Policy", () => {
  it("names the hash of the inline script in the built index.html", () => {
    // The test reads the bytes the browser receives, so a build step that rewrites the inline
    // script fails here. `bun run client:build` writes dist/ first; scripts/verify runs it.
    const built = repoFile("dist/index.html")
    if (!existsSync(built)) throw new Error("dist/index.html is missing: run bun run client:build")
    const inlineScripts = [...readFileSync(built, "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)]
    expect(inlineScripts).toHaveLength(1)
    const hash = createHash("sha256").update(inlineScripts[0][1]).digest("base64")
    expect(shippedScriptSrc()).toContain(`'sha256-${hash}'`)
  })
})
