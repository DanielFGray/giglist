import { Clock, Config, Context, Effect, Layer, Option, Record, Ref, Schema as S } from "effect"
import { BunServices } from "@effect/platform-bun"
import { Path } from "effect/Path"
import { getTasks } from "graphile-worker"
import { EmailDelivery, Mailer } from "@danielfgray/stompbox/mail"
import { effectTask, promiseTask, runWorker, WorkerError } from "@danielfgray/stompbox/worker"
import { OwnerPool } from "@danielfgray/stompbox/visitor"
import { draftChartsFromScores, ScoreDrafter } from "../src/server/services/draftChart"
import { projectName } from "../package.json"
import { emailKinds, QueuedEmail } from "./email/kinds"

const EmailDeliveryLive = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Path
    const templates = yield* path.fromFileUrl(new URL("./templates", import.meta.url))
    const now = yield* Clock.currentTimeMillis
    return EmailDelivery.layer({
      kinds: emailKinds,
      templates,
      brand: {
        projectName,
        legalText: `(C) ${new Date(now).getUTCFullYear()} ${projectName}`,
      },
    })
  }),
).pipe(
  Layer.provide(Mailer.layerConfig({ defaultFrom: "GigList <noreply@localhost>" })),
  Layer.provide(BunServices.layer),
)

/**
 * The graphile-worker runner, inside the server process. Building the layer
 * builds EmailDelivery first, so a mail provider or template that cannot start
 * fails this layer and stops the server before it binds. The runner itself
 * starts in the background: the server binds without waiting for
 * graphile-worker's own migrations, and keeps serving when the runner cannot
 * start. `isRunning` reports both cases to `/healthz`.
 *
 * The runner stops when the layer's scope closes, before the RateLimiter and
 * the database pools are released.
 */
export class Worker extends Context.Service<Worker>()("giglist/worker", {
  make: Effect.gen(function* () {
    const running = yield* Ref.make<Effect.Effect<boolean>>(Effect.succeed(false))
    yield* start(running).pipe(
      Effect.catch((error) => Effect.logError("The worker did not start", error)),
      Effect.forkScoped,
    )
    return { isRunning: Effect.flatten(Ref.get(running)) }
  }),
}) {
  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide(EmailDeliveryLive),
    Layer.provide(BunServices.layer),
  )
}

/**
 * Starts the runner and returns once it runs. The send_email task calls the
 * EmailDelivery that Worker.layer built, so it shares the process's Mailer.
 */
const start = Effect.fnUntraced(function* (running: Ref.Ref<Effect.Effect<boolean>>) {
  const connection = yield* Config.Redacted("DATABASE_URL")
  const delivery = yield* EmailDelivery
  const drafter = yield* ScoreDrafter
  const owner = yield* OwnerPool
  const context = yield* Effect.context()
  const path = yield* Path
  const workerDir = yield* path.fromFileUrl(new URL(".", import.meta.url))
  const loadedTasks = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => getTasks({}, path.join(workerDir, "tasks")),
      catch: (cause) => new WorkerError({ message: "Could not load worker tasks", cause }),
    }),
    (loaded) => Effect.sync(() => loaded.release()),
  )
  const taskList = {
    ...Record.map(
      Record.getSomes(Record.map(loadedTasks.tasks, Option.fromNullishOr)),
      (task) => promiseTask(context)(task),
    ),
    send_email: effectTask(context)(QueuedEmail, (job) => delivery.send(job)),
    charts__draft_from_scores: effectTask(context)(S.Unknown, draftChartsFromScores(drafter, owner)),
  }
  const runner = yield* runWorker({
    connectionString: connection,
    taskList,
    crontabFile: path.join(workerDir, "crontab"),
  })
  yield* Ref.set(running, runner.isRunning)
})
