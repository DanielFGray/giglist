import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Stream } from "effect"
import { LiveHub, type LiveEventData } from "./liveHub"

const CLIENT_A = "11111111-1111-4111-8111-111111111111"
const CLIENT_B = "22222222-2222-4222-8222-222222222222"
const viewer = (client: string, username: string) => ({ client, username, mode: "viewing" as const, at: null })

const names = (event: LiveEventData | undefined) => (event?.kind === "presence" ? event.viewers.map((v) => v.username) : null)

// Each test gets its own hub, so no test sees another's viewers. The tests use
// the real clock: the hub's ping runs in real time.
describe("live hub", () => {
  it.live("a connection starts from the list of who is here, itself included", () =>
    Effect.gen(function* () {
      const hub = yield* LiveHub
      const stream = yield* hub.watch("s1", { userId: "u1", viewer: viewer(CLIENT_A, "ann") })
      const first = yield* stream.pipe(Stream.take(1), Stream.runCollect)
      expect(names(first[0])).toEqual(["ann"])
    }).pipe(Effect.provide(LiveHub.layer)))

  it.live("hears a write committed after it joins, before its stream is read", () =>
    Effect.gen(function* () {
      const hub = yield* LiveHub
      const stream = yield* hub.watch("s-joined", { userId: "u1", viewer: viewer(CLIENT_A, "ann") })
      // The response headers are sent before the server pulls the body stream.
      yield* hub.changed("s-joined", "bob")
      const seen = yield* stream.pipe(Stream.take(2), Stream.runCollect)
      expect(names(seen[0])).toEqual(["ann"])
      expect(seen[1]).toEqual({ kind: "changed", by: "bob" })
    }).pipe(Effect.provide(LiveHub.layer)))

  it.live("a reconnecting stream with the same client id keeps the viewer and the room alive", () =>
    Effect.gen(function* () {
      const hub = yield* LiveHub
      const observerStream = yield* hub.watch("s-reconnect", { userId: "u3", viewer: viewer(CLIENT_B, "cat") })

      const firstJoined = yield* Deferred.make<void>()
      const first = yield* Effect.forkChild(
        Effect.gen(function* () {
          const stream = yield* hub.watch("s-reconnect", { userId: "u1", viewer: viewer(CLIENT_A, "ann") })
          yield* Deferred.succeed(firstJoined, undefined)
          yield* stream.pipe(Stream.runDrain)
        }).pipe(Effect.scoped),
      )
      yield* Deferred.await(firstJoined)

      const replacementJoined = yield* Deferred.make<void>()
      const replacement = yield* Effect.forkChild(
        Effect.gen(function* () {
          const stream = yield* hub.watch("s-reconnect", { userId: "u1", viewer: viewer(CLIENT_A, "ann") })
          yield* Deferred.succeed(replacementJoined, undefined)
          return yield* stream.pipe(
            Stream.filter((event) => event.kind !== "ping"),
            Stream.take(2),
            Stream.runCollect,
          )
        }).pipe(Effect.scoped),
      )
      yield* Deferred.await(replacementJoined)

      // The old connection leaves after its replacement took the client id.
      yield* Fiber.interrupt(first)
      yield* hub.changed("s-reconnect", "bob")

      const replacementEvents = yield* Fiber.join(replacement)
      expect(names(replacementEvents[0])).toEqual(["cat", "ann"])
      expect(replacementEvents[1]).toEqual({ kind: "changed", by: "bob" })

      const presence = yield* observerStream.pipe(
        Stream.filter((event) => event.kind === "presence"),
        Stream.take(4),
        Stream.runCollect,
      )
      expect(presence.map(names)).toEqual([["cat"], ["cat", "ann"], ["cat", "ann"], ["cat"]])
    }).pipe(Effect.provide(LiveHub.layer)))

  it.live("others hear when someone joins, reports where they are, writes, and leaves", () =>
    Effect.gen(function* () {
      const hub = yield* LiveHub
      const annStream = yield* hub.watch("s2", { userId: "u1", viewer: viewer(CLIENT_A, "ann") })
      const bobJoined = yield* Deferred.make<void>()
      const bob = yield* Effect.forkChild(
        Effect.gen(function* () {
          const stream = yield* hub.watch("s2", { userId: "u2", viewer: viewer(CLIENT_B, "bob") })
          yield* Deferred.succeed(bobJoined, undefined)
          yield* stream.pipe(Stream.runDrain)
        }).pipe(Effect.scoped),
      )
      yield* Deferred.await(bobJoined)
      yield* hub.report("s2", "u2", { client: CLIENT_B, mode: "performing", at: 3 })
      yield* hub.changed("s2", "bob")
      yield* Fiber.interrupt(bob)
      const seen = yield* annStream.pipe(
        Stream.filter((e) => e.kind !== "ping"),
        Stream.take(5),
        Stream.runCollect,
      )
      expect(names(seen[0])).toEqual(["ann"])
      expect(names(seen[1])).toEqual(["ann", "bob"])
      const moved = seen[2]
      expect(moved?.kind === "presence" && moved.viewers.find((v) => v.username === "bob")).toMatchObject({ mode: "performing", at: 3 })
      expect(seen[3]).toEqual({ kind: "changed", by: "bob" })
      expect(names(seen[4])).toEqual(["ann"])
    }).pipe(Effect.provide(LiveHub.layer)))

  it.live("only the owner of a connection can report for it", () =>
    Effect.gen(function* () {
      const hub = yield* LiveHub
      const stream = yield* hub.watch("s3", { userId: "u1", viewer: viewer(CLIENT_A, "ann") })
      const other = yield* hub.report("s3", "u2", { client: CLIENT_A, mode: "performing", at: 1 })
      const unknown = yield* hub.report("s3", "u1", { client: CLIENT_B, mode: "performing", at: 1 })
      const own = yield* hub.report("s3", "u1", { client: CLIENT_A, mode: "performing", at: 1 })
      const seen = yield* stream.pipe(Stream.take(2), Stream.runCollect)
      expect({ other, unknown, own }).toEqual({ other: false, unknown: false, own: true })
      expect(seen).toHaveLength(2)
    }).pipe(Effect.provide(LiveHub.layer)))

  it.live("a write to a room nobody watches goes nowhere", () =>
    Effect.gen(function* () {
      const hub = yield* LiveHub
      yield* hub.changed("nobody", "ann")
    }).pipe(Effect.provide(LiveHub.layer)))
})
