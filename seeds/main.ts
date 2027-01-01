// @entrypoint: `bun run seed`, the seed command for a freshly migrated database.
import { Config, Effect, Schema as S } from "effect"
import { BunRuntime } from "@effect/platform-bun"
import { OwnerPool } from "@danielfgray/stompbox/visitor"
import { hasUsers, seed, SEED_PASSWORD, SeedScale } from "./seed"

class SeedRefused extends S.TaggedError<SeedRefused, { readonly brand: unique symbol }>()("SeedRefused", {
  message: S.String,
}) {}

const main = Effect.gen(function* () {
  const scale = yield* Config.schema(SeedScale, "SEED_SCALE").pipe(Config.withDefault(1))
  // The accounts it makes have a password anyone can read here, so it only fills an empty database.
  if (yield* hasUsers) {
    return yield* new SeedRefused({
      message: "The database already has users. Seed an empty one: bun run db:reset && bun run seed",
    })
  }
  yield* seed(scale)
  yield* Effect.log(`Seeded at scale ${scale}. Sign in as demo, maria or sam with the password ${SEED_PASSWORD}.`)
})

main.pipe(Effect.provide(OwnerPool.layer), BunRuntime.runMain)
