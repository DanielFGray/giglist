/**
 * Where the suite's own built client listens on `vite preview`. It is not a
 * port that development or another project uses, so Playwright never takes
 * another server for it. Both the client server and BASE_URL below read it,
 * so the two cannot drift apart.
 */
export const CLIENT_PORT = 3921

/**
 * Browser-facing URL for the test suite: the built client on `vite preview`,
 * which Playwright drives, and whose proxy forwards /api to the Effect API
 * server. Kept in one place so config, helpers and specs cannot drift apart.
 *
 * VITE_ROOT_URL is deliberately not honored, although every checkout's .env
 * sets it: generateEnvFile derives it from the development client port, so it
 * is the development origin (localhost:3001). Bun loads .env, so an override
 * here would point the whole suite at whatever dev server is running — this
 * checkout's or another's — and with PLAYWRIGHT_NO_WEBSERVER=1 it would test
 * that server silently, the cross-checkout reuse this port exists to refuse.
 * A run tests this checkout or it does not run.
 */
export const BASE_URL = `http://localhost:${CLIENT_PORT}`
