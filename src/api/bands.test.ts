import { Schema as S } from "effect"
import { describe, expect, it } from "vitest"
import { BandName, BandSlug, CreateBandPayload } from "./bands"

const decodeSlug = S.decodeUnknownExit(BandSlug)
const decodeName = S.decodeUnknownExit(BandName)
const decodePayload = S.decodeUnknownExit(CreateBandPayload)

describe("CreateBandPayload validation", () => {
  it("accepts URL-safe band slugs without dots", () => {
    for (const slug of ["the-band", "u2", "182", "side_project", "A-1_b"]) {
      expect(decodeSlug(slug)._tag).toBe("Success")
    }
  })

  it("rejects empty, dotted, malformed, or overly long band slugs", () => {
    for (const slug of ["", "mr.big", "a..b", "-leading", "_leading", "a/b", "has space", "a".repeat(65)]) {
      expect(decodeSlug(slug)._tag).toBe("Failure")
    }
  })

  it("rejects empty or whitespace-only band names and accepts normal names", () => {
    expect(decodeName("")._tag).toBe("Failure")
    expect(decodeName("   \t\n  ")._tag).toBe("Failure")
    expect(decodeName("The Band")._tag).toBe("Success")
    expect(decodeName("a".repeat(121))._tag).toBe("Failure")
  })

  it("validates the full CreateBandPayload", () => {
    expect(decodePayload({ slug: "the-band", name: "The Band" })._tag).toBe("Success")
    expect(decodePayload({ slug: "", name: "🎸🎸" })._tag).toBe("Failure")
    expect(decodePayload({ slug: "mr.big", name: "Mr. Big" })._tag).toBe("Failure")
  })
})
