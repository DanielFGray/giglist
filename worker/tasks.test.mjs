import { describe, expect, test } from "vitest"
import { getTasks } from "graphile-worker"

/**
 * graphile-worker treats every file in worker/tasks as a task candidate, so
 * that directory holds task modules only and the tests for them live in
 * worker/. A file there that no handler can load logs "Failed to load task"
 * at every server start.
 */
describe("worker/tasks", () => {
  test("loads the task directory without warnings", async () => {
    const logged = []
    const logger = {
      scope: () => logger,
      debug: () => {},
      info: () => {},
      warn: (message) => logged.push(message),
      error: (message) => logged.push(message),
    }
    const { tasks } = await getTasks({ logger }, new URL("./tasks", import.meta.url).pathname)

    expect(Object.keys(tasks).length).toBeGreaterThan(0)
    expect(logged).toEqual([])
  })
})
