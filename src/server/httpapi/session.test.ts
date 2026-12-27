import { describe, expect, it } from "vitest"
import { isSessionToken } from "./session"

describe("isSessionToken", () => {
  it("accepts valid UUID session tokens", () => {
    expect(isSessionToken("550e8400-e29b-41d4-a716-446655440000")).toBe(true)
    expect(isSessionToken("550E8400-E29B-41D4-A716-446655440000")).toBe(true)
    expect(isSessionToken("00000000-0000-0000-0000-000000000000")).toBe(true)
  })

  it("rejects empty and malformed cookie values", () => {
    for (const token of [
      "",
      "not-a-uuid",
      "550e8400-e29b-41d4-a716-44665544000",
      "550e8400-e29b-41d4-a716-4466554400000",
      "550e8400-e29b-41d4-a716-44665544000g",
      " 550e8400-e29b-41d4-a716-446655440000 ",
      "550e8400e29b41d4a716446655440000",
    ]) {
      expect(isSessionToken(token)).toBe(false)
    }
  })
})
