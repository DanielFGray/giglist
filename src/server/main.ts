// @entrypoint: the server process, which launches the layer that serves the API and runs the worker.
// Imported for its side effect: scripts/devRestart.ts rewrites this module so
// `bun --watch` restarts the process after a schema rebuild.
import "./devRestart"
import { Cause, Config, Effect, Layer } from "effect";
import { BunRedis, BunRuntime } from "@effect/platform-bun";
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer";
import { ServerLive } from "./runtime";
import { nodeEnv } from "./config";
import { storeTimeout } from "./services/rateLimiter";

/**
 * The Valkey client. By default Bun's client stops after a few reconnect
 * attempts and stays closed when Valkey returns, and it holds commands while
 * it reconnects. With these options it keeps reconnecting, and a command fails
 * at once while it is not connected, so each rate-limit rule applies its
 * policy for a store that is down.
 *
 * Bun's client opens its first connection only when asked, so a new process
 * would fail its first commands while that connection opens. The connection is
 * therefore started here, and the boot waits for it at most `storeTimeout`.
 * While Valkey is down the server still starts, and the client goes on
 * connecting.
 */
const ValkeyLive = Layer.effectDiscard(
  BunRedis.BunRedis.use((redis) => redis.use((client) => client.connect())).pipe(
    Effect.timeout(storeTimeout),
    Effect.catch((error) => Effect.logWarning("Valkey is not reachable yet; the client keeps connecting", error)),
  ),
).pipe(
  Layer.provideMerge(BunRedis.layerConfig({
    url: Config.String("VALKEY_URL"),
    maxRetries: Config.succeed(1_000_000),
    enableOfflineQueue: Config.succeed(false),
  })),
);

const MainLive = ServerLive.pipe(
  Layer.provide(ValkeyLive),
  Layer.provide(Layer.unwrap(Effect.gen(function* () {
    const port = yield* Config.Port("PORT").pipe(Config.withDefault(3000));
    const hostname = yield* Config.NonEmptyString("API_HOST").pipe(Config.withDefault("127.0.0.1"));
    return BunHttpServer.layer({ port, hostname });
  }))),
);

/**
 * A failed boot parks the process in development: runMain would otherwise
 * exit on the failure, which ends `bun --watch` with it, and one out-of-step
 * edit — a contract group added to `src/api/contracts.ts` before its handler
 * is provided — left the API down until someone reran `bun run dev`, with the
 * rest of the stack up answering 502 from the Vite proxy. Parked, the watcher
 * stays watching, and the save that fixes the error restarts the process on
 * its own. The launch scope has already closed when the cause arrives, so the
 * port and the other partially-built resources are released while parked.
 * The policy is nodemon's for a crashed dev process, which waits for the next
 * file change instead of exiting, with `bun --watch` as the watcher.
 */
const parkUntilNextSave = (cause: Cause.Cause<unknown>): Effect.Effect<never> =>
  Effect.logError(
    "The API failed to start; fix the error and save a watched file, and bun --watch restarts the process",
    Cause.pretty(cause),
  ).pipe(
    Effect.andThen(
      Effect.sync(() => {
        // A fiber parked on `Effect.never` suspends without holding the event
        // loop; this timer is what keeps the process, and so the watcher, alive.
        setInterval(() => {}, 2_147_483_647)
      }),
    ),
    Effect.andThen(Effect.never),
  );

BunRuntime.runMain(
  Layer.launch(MainLive).pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        // Production runs without a watcher, so a failed boot there exits
        // for the platform's process supervisor to restart.
        if ((yield* nodeEnv) === "production") return yield* Effect.failCause(cause)
        return yield* parkUntilNextSave(cause)
      }),
    ),
  ),
);
