import { describe, expect, it } from "@effect/vitest"
import { routePattern } from "./usePageViews"

describe("routePattern", () => {
  it("names each parameter instead of its value", () => {
    expect(routePattern("/band/$bandId/songs/$songId")).toBe("/band/:bandId/songs/:songId")
  })

  it("leaves a static route unchanged", () => {
    expect(routePattern("/band/new")).toBe("/band/new")
  })
})
