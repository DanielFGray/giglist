import { describe, expect, it } from "vitest"
import { limits } from "./rateLimit"

describe("rateLimit rules", () => {
  it("defines a per-user fail-closed rate limit for readChartFile OCR endpoint", () => {
    expect(limits.readChartFile).toEqual({
      by: "user",
      limit: 15,
      window: "10 minutes",
      whenStoreDown: "deny",
    })
  })
})
