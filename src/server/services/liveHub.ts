import { Context, Effect, Layer, PubSub, Ref, Stream } from "effect"
import type { Schema as S } from "effect"
import type { LiveEvent, LiveViewer } from "../../api/setlists"

export type LiveEventData = S.Schema.Type<typeof LiveEvent>
export type Viewer = S.Schema.Type<typeof LiveViewer>

/** How often an idle connection hears something, so a client can tell a dead one from a quiet one. */
const PING_EVERY = "20 seconds"

/**
 * A write to a setlist or a gig, read inside its transaction: what it returns,
 * the rooms that show what it changed, and the username of who wrote it.
 */
export interface Written<A> {
  readonly result: A
  readonly rooms: ReadonlyArray<string>
  readonly by: string | null
}

type ViewerEntry = {
  readonly userId: string
  viewer: Viewer
  /** Which connection opened the entry, so a reconnecting page's old stream cannot remove the new one. */
  readonly stream: symbol
}

type Room = {
  readonly events: PubSub.PubSub<LiveEventData>
  readonly viewers: Map<string, ViewerEntry>
}

/**
 * Who has each room open, and the channel that tells them it changed. A room is
 * a setlist or a gig, named by its id; a write to a setlist is announced to the
 * setlist and to every gig that plays it.
 *
 * It lives in this process's memory. Two server processes would not see each
 * other's viewers or writes; running more than one needs the same events sent
 * through the database (LISTEN/NOTIFY) instead.
 */
export class LiveHub extends Context.Service<LiveHub>()("giglist/liveHub", {
  make: Effect.gen(function* () {
    const rooms = yield* Ref.make(new Map<string, Room>())

    const presence = (room: Room): LiveEventData => ({
      kind: "presence",
      viewers: [...room.viewers.values()].map((v) => v.viewer),
    })

    const announce = (room: Room) => PubSub.publish(room.events, presence(room))

    const ensureRoom = (roomId: string): Effect.Effect<Room> =>
      Effect.gen(function* () {
        const map = yield* Ref.get(rooms)
        const existing = map.get(roomId)
        if (existing) return existing
        const events = yield* PubSub.sliding<LiveEventData>(64)
        const room = { events, viewers: new Map() }
        map.set(roomId, room)
        return room
      })

    /** Tells everyone watching `roomId` that `by` wrote it. */
    const changed = Effect.fn("LiveHub.changed")(function* (roomId: string, by: string | null) {
      const room = (yield* Ref.get(rooms)).get(roomId)
      if (room) yield* PubSub.publish(room.events, { kind: "changed", by })
    })

    /**
     * The events of one connection. The viewer joins now, before the HTTP
     * response's body is pulled, and leaves when the stream ends, however it
     * ends. Subscribing before announcing means every event published from the
     * join onward is buffered for this connection, including the initial
     * presence: a loaded server sends response headers before pulling the body,
     * so a lazy subscription could miss a write committed in between.
     */
    const watch = Effect.fn("LiveHub.watch")(function* (
      roomId: string,
      { userId, viewer }: { userId: string; viewer: Viewer },
    ) {
      const room = yield* ensureRoom(roomId)
      const subscription = yield* PubSub.subscribe(room.events)
      const stream = Symbol()
      room.viewers.set(viewer.client, { userId, viewer, stream })
      yield* announce(room)
      const live = Stream.merge(
        Stream.fromSubscription(subscription),
        Stream.tick(PING_EVERY).pipe(Stream.map((): LiveEventData => ({ kind: "ping" }))),
      )
      const leave = Effect.gen(function* () {
        // A reconnected stream with the same client id owns the entry now.
        if (room.viewers.get(viewer.client)?.stream !== stream) return
        room.viewers.delete(viewer.client)
        if (room.viewers.size === 0) {
          const map = yield* Ref.get(rooms)
          if (map.get(roomId) === room) map.delete(roomId)
          return
        }
        yield* announce(room)
      })
      // The request scope closes when the body ends, or when the response fails
      // before the body ever runs; leaving twice is harmless.
      yield* Effect.addFinalizer(() => leave)
      return live.pipe(Stream.ensuring(leave))
    })

    /** Updates what a connection is doing; false when `userId` has no connection `client` in this room. */
    const report = Effect.fn("LiveHub.report")(function* (
      roomId: string,
      userId: string,
      update: Pick<Viewer, "client" | "mode" | "at">,
    ) {
      const room = (yield* Ref.get(rooms)).get(roomId)
      const entry = room?.viewers.get(update.client)
      if (!room || !entry || entry.userId !== userId) return false
      entry.viewer = { ...entry.viewer, mode: update.mode, at: update.at }
      yield* announce(room)
      return true
    })

    /** Tells every room of a committed write who wrote it, and gives back the write's result. */
    const afterWrite = Effect.fn("LiveHub.afterWrite")(function* <A>(written: Written<A>) {
      yield* Effect.forEach(written.rooms, (roomId) => changed(roomId, written.by), { discard: true })
      return written.result
    })

    return { changed, watch, report, afterWrite }
  }),
}) {
  static readonly layer = Layer.effect(this, this.make)
}

/**
 * Runs a write, then tells its rooms who wrote and answers with its result.
 * Apply it outside the write's transaction, so a viewer that reloads on the
 * event reads the committed rows.
 */
export const announced = <A, E, R>(write: Effect.Effect<Written<A>, E, R>) =>
  write.pipe(Effect.flatMap((written) => LiveHub.use((hub) => hub.afterWrite(written))))
