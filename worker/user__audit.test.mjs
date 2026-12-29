import { describe, expect, test } from "vitest"
import audit from "./tasks/user__audit.mjs"

const USER_ID = "11111111-1111-1111-1111-111111111111"

/**
 * Runs the task against a user row and the user's verified email rows, and
 * returns the jobs it queued. Each line the task logs is pushed to `logged`
 * as [level, message].
 */
const run = async ({ user, emails }, logged = []) => {
  const jobs = []
  const record = (level) => (message) => logged.push([level, message])
  await audit(
    {
      type: "change_password",
      user_id: USER_ID,
      current_user_id: USER_ID,
    },
    {
      addJob: async (name, payload) => {
        jobs.push({ name, payload })
      },
      withPgClient: async (fn) =>
        fn({
          query: async (sql) => ({
            rows: sql.includes("from app_public.users") ? (user ? [user] : []) : emails,
          }),
        }),
      job: { created_at: new Date("2026-12-29T00:00:02.000Z") },
      logger: { error: record("error"), warn: record("warn"), info: record("info") },
    },
  )
  return jobs
}

describe("user__audit", () => {
  const user = {
    id: USER_ID,
    created_at: new Date("2026-12-29T00:00:00.000Z"),
  }

  test("logs and sends nothing when the user has no verified email", async () => {
    const logged = []
    const jobs = await run({ user, emails: [] }, logged)

    expect(jobs).toEqual([])
    expect(logged).toEqual([
      [
        "error",
        `User '${USER_ID}' has no verified email address. (Tried to audit: You changed your password.)`,
      ],
    ])
  })

  test("emails the user's verified addresses when there are some", async () => {
    const jobs = await run({
      user,
      emails: [
        { id: "1", email: "first@example.invalid" },
        { id: "2", email: "second@example.invalid" },
      ],
    })

    expect(jobs).toHaveLength(1)
    expect(jobs[0].name).toBe("send_email")
    expect(jobs[0].payload).toMatchObject({
      options: {
        to: ["first@example.invalid", "second@example.invalid"],
        subject: "[GigList] You changed your password",
      },
      template: "account_activity.mjml",
      variables: { actionDescription: "You changed your password." },
    })
  })
})
