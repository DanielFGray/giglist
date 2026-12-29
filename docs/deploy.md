# Deploy GigList

GigList runs on the cluster that the `roamancer` repository manages; its `ops` command releases
it. The public URL is `VITE_ROOT_URL` in `cartridge.json`, written `<public-url>` below. Traefik
is the public edge, and `cartridge.json` routes the whole public host to the `giglist-api` Nomad
job. That one process serves the API, `/healthz`, the graphile-worker runner, and the built
browser app from `dist/` (`src/server/pages.ts`). Only `NODE_ENV=production` serves the app;
development serves it from Vite.

Live setlist events stay in one API process's memory (`services/liveHub.ts`), so keep
`giglist-api` at one instance.

## Release

A push of `main` to the release remote, the app's repository on the cluster, is the release.
The image carries the API and the built pages, so one release ships both from one commit. If the
[static route](#cutover-of-the-static-route-once) still exists, follow that section, which wraps
this one.

From a clean checkout of `main` (a git worktree works; it needs this checkout's `.env` and an
installed `node_modules`):

```sh
ops login            # asks for the login token; the login lasts 10 hours
ops secret check     # fails when a secret the cartridge names is unset
ops promote develop  # merges develop, commits the current migration, runs scripts/verify,
                     # builds the image and signs off the tree; prints the push command
```

Then run the push command that `ops promote` printed. The control host deploys a signed-off
`main` by itself, checking every minute, and needs a live `ops login` to do so.
`ops reconcile giglist` deploys it at once and follows the job; it also retries a deploy that
failed, which the timer does not.

Then fast-forward `develop` to `main`, so the committed migration and the emptied
`migrations/current` reach it: `git merge --ff-only main` on `develop`. The dev database
already records the migration as committed.

A signed-off push of `develop` to the release remote does not release. It deploys the staged
copy, `giglist-staged`: the whole app on the tailnet, on a copy of the production databases.
A release that includes the newest `develop` commit removes that copy until the next push.

Configuration is in `cartridge.json`: plain values under `environment`, and database,
Valkey and OpenBao secrets under `secrets`. Set a new OpenBao key with `ops secret set <key>`.

## Cutover of the static route (once)

Before the release that routes the whole host, the public host had a static route on the edge
host, in `routes/sites.toml` of the `homelab-site` repository: a router for that host and the two
middlewares it names. Remove that route once, at the release.

While both routes exist, Traefik holds two routers with the same rule, the host alone, and neither
sets a priority, so which one answers a request is not defined: an `/api` request can reach the
file server, and a page can come from the old release folder. Keep that time short:

1. Delete the router and its two middlewares from `routes/sites.toml`, and commit
   `homelab-site`. Do not rebuild yet.
2. Release (see above), and wait until the new `giglist-api` deployment is healthy.
3. Run `ops rebuild <edge-host>`. It applies everything committed in `roamancer` and in
   `homelab-site`, not only this route, so check both for other commits first. It asks for the
   sudo password.
4. Run `bun run check:production <public-url>`.

A rebuild before the release has the other cost: no route serves the pages until the release is
live.

Nothing else serves the host's pages after this step. The static release folders for the host
under `/srv/www/` are no longer used and may be pruned.

## Database migrations

Production applies only `migrations/committed/`. Commit the work in `migrations/current/`
with `bun run gm commit` before a release that needs it.

The cartridge's `migrate` task runs `bun run migrate` (`graphile-migrate migrate`) before
the API starts, on every deploy. It applies the committed migrations that production's
`graphile_migrate.migrations` table does not record yet. If it fails, the deploy fails and
Nomad keeps the previous version. `.gmrc.cjs` reads `DATABASE_OWNER`, `DATABASE_VISITOR`
and `DATABASE_AUTHENTICATOR` from the environment, so the task gets the migration login
as `DATABASE_URL` and the api login's name.

Production's migration record is built only by the migrate task, from the committed files.

Never run `db:init`, `db:setup`, `db:reset` or `db:latest` against production. They
drop databases, roles and schemas.

## Pages

The image's `dist/` is the browser app built from the same commit. The API process serves it;
`src/server/pages.ts` states which paths get a file, the app page or a 404, and how each is cached.

The server reads `dist/index.html` when it starts, and stops if the build is missing.

## Security headers

`cartridge.json` is the one copy of the response headers: the `responseHeaders` of the public
route. `scripts/checkProduction.sh` reads them from there, so they are not repeated here.

`script-src` names the hash of the inline script in `index.html`. A change to that script needs a
new hash in `cartridge.json`. `src/server/csp.test.ts` checks the hash against the built
`dist/index.html`, which `scripts/verify` builds first.

The staged copy's tailnet route carries no response headers, so header verification applies to
the public host only.

## Email

The worker sends mail through stompbox's `Mailer.layerConfig` using `MAIL_PROVIDER`: `cloudflare`
in production, `capture` in tests, or `ethereal` in development. Ethereal uses Nodemailer: it saves
the account in `.ethereal` (or `ETHEREAL_ACCOUNT_FILE`) and logs a preview URL for each mail.

For Cloudflare, set `EMAIL_FROM` and `CLOUDFLARE_EMAIL_API_TOKEN`. Enable the sender's domain
for Email Sending and give the token `Email Sending: Edit`
([Cloudflare's SMTP setup](https://developers.cloudflare.com/email-service/get-started/send-emails/)).

`VITE_ROOT_URL` is the public origin in email links. Roamancer's staged copy rewrites that
entry: a root URL that names the live host becomes a route to the staged job
(`giglist-api-staged`), and Compose resolves it to the staged tailnet URL. So a staged copy's
links name the staged URL, and the live copy's links name the public host. The browser calls the
API on its own origin.

`worker/worker.ts` provides the `Mailer` layer once. A provider failure rejects the job, so
Graphile Worker retries it. Run the worker's tests with `bun run test:unit`.

### Check the staged email links

Run these on the staged copy, reached over the tailnet, after a push to `develop` deploys it:

1. Check the staged app: `bash scripts/checkProduction.sh --skip-headers <staged-url>`.
2. Sign out, and request a password reset for a test account you own. Read the link from the
   message. Its host must be the staged URL. Open it: the reset page renders, and does not answer 404.
3. For a test account that has not verified its address, request the verification email. Read
   the link from the message. Its host must be the staged URL. Open it: the verify-email page
   renders.

Neither link is checked by the script; both are checks by hand.

## Rate limits

The API limits sign-up, login, email-sending and invitation endpoints by client address or
signed-in user, with counts in the shared Valkey (keys `giglist:rl:*`). Traefik sets
`X-Real-IP` to the client's address and replaces any value the client sent. The API's port
must therefore be reachable only through Traefik. If Valkey is down, sign-up and the
endpoints that send email refuse requests, and login keeps working.

## Backups

The cluster backs up every database: `restic-backups-postgres` on the database host writes a
nightly `pg_dumpall` to R2. `nixos/backup-operations.md` in `roamancer` explains how to restore
giglist from it.

## Check a release

```sh
bun run check:production <public-url>
```

The check reads only. It probes the API as a signed-out visitor (`/api/auth/me`), the response
headers in `cartridge.json`, the page and its script, alphaTab's files, and 404s for the testing
API, unknown `/api` paths and missing assets. It changes no account and sends no mail. Pass
`--skip-headers` to check the staged copy.

`GET /healthz` is the platform's health check (`healthCheck` in `cartridge.json`). Traefik routes
the whole host to the API, so the same path answers at the public address too. It returns 200
`{status, commit}` only when both database connections can run a query and the worker runs, and
503 with `failed` naming `database` or `worker` after a failed query, a two-second timeout, or a
stopped worker. `commit` is the commit the deploy runs, which the platform sets as `GIT_COMMIT`,
or `unknown` when it is unset. The API sends traces and logs over OTLP to OpenObserve. Nothing
alerts on a 503 or a failed job yet.
