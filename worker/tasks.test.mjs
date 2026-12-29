import { describe, expect, test } from "vitest"
import { getTasks } from "graphile-worker"

/**
 * graphile-worker collects every file it can load in worker/tasks as a task,
 * so that directory holds task modules only; the tests for them live in
 * worker/ (ts-657571). A stray file in the task directory either logs
 * "Failed to load task" when no handler can load it, or is loaded as a task
 * when it shares a task's name and extension.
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
