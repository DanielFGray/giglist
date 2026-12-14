/**
 * The file `scripts/devRestart.ts` rewrites, so `bun --watch` restarts the API.
 *
 * graphile-migrate rebuilds the schema when `migrations/current` changes, and a
 * recreated type or function gets new ids. The running process keeps pooled
 * connections whose prepared statements name the old ones, so requests answer
 * `[0A000] cached plan must not change result type` until it restarts. Bun
 * restarts on a write to any module the entry point loaded, so the hook writes
 * this file's own bytes back: the restart happens and the tree stays clean.
 */
export {}
