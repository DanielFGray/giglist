/**
 * The file `scripts/devRestart.ts` rewrites, so `bun --watch` restarts the API.
 *
 * graphile-migrate rebuilds the schema when `migrations/current` changes, and a
 * recreated type or function gets new ids. The running process keeps pooled
 * connections whose prepared statements name the old ones, so the next request
 * that uses one answers 500 `[0A000] cached plan must not change result type`.
 * The driver clears that plan after the failure, so the loop loses one request
 * per connection that cached it; the API restart this file triggers prevents
 * that. Bun restarts on a write to any module the entry point loaded, so the
 * hook writes this file's own bytes back: the process restarts and the tree
 * stays clean.
 */
export {}
