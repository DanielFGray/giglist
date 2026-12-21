import { describe, expect, it } from "vitest"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const repoFile = (name: string) => readFileSync(fileURLToPath(new URL(`../../${name}`, import.meta.url)), "utf8")

/** The script-src of the Content-Security-Policy the cartridge sends on every response. */
const shippedScriptSrc = () => {
  const cartridge = JSON.parse(repoFile("cartridge.json"))
  const route = cartridge.services[0].routes[0]
  const csp = route.responseHeaders.find((header: { name: string }) => header.name === "Content-Security-Policy")
  return csp.value.match(/script-src [^;]*/)[0]
}

describe("shipped Content-Security-Policy", () => {
  it("names the hash of the inline script in index.html", () => {
    // Vite copies the inline script into dist/index.html byte for byte, so the source's
    // script names the hash the browser computes from the build.
    const inline = repoFile("index.html").match(/<script>([\s\S]*?)<\/script>/)?.[1]
    expect(inline).toBeDefined()
    const hash = `sha256-${createHash("sha256").update(inline!).digest("base64")}`
    expect(shippedScriptSrc()).toContain(`'${hash}'`)
  })
})
