# Deploy GigList

GigList runs on the homelab cluster that `~/build/server-ansible` manages, at
<https://giglist.dfg.rocks>. Traefik is the public edge, and `cartridge.json` routes the whole
host to the `giglist-api` Nomad job. That one process serves the API, `/healthz`, the graphile-worker
runner, and the built browser app from `dist/` (`src/server/pages.ts`). Only `NODE_ENV=production`
serves the app; development serves it from Vite.

Live setlist events stay in one API process's memory (`services/liveHub.ts`), so keep
`giglist-api` at one instance.

## Release

A push to `main` on `cynic` is the release. The image carries the API and the built pages,
so one release ships both from one commit. From a clean checkout of `main` (a git
worktree works; it needs this checkout's `.env` and an installed `node_modules`):

```sh
ops login            # once every 2 hours
ops secret check     # fails when a secret the cartridge names is unset
ops promote develop  # merges develop, commits the current migration, runs scripts/verify,
                     # builds the image and signs off the tree; prints the push command
git push cynic main  # the push deploys the signed-off tree
```

Then fast-forward `develop` to `main`, so the committed migration and the emptied
`migrations/current` reach it: `git merge --ff-only main` on `develop`. The dev database
already records the migration as committed.

Configuration is in `cartridge.json`: plain values under `environment`, and database,
Valkey and OpenBao secrets under `secrets`. Set a new OpenBao key with `ops secret set <key>`.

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

The image's `dist/` is the browser app built from the same commit. The API process serves it:

- A path with a file under `dist/` gets that file. `/` and any other path a browser requests as
  HTML get `index.html`, so the client router can take the path.
- A missing file, a missing `/assets/` file or an `/api` path gets 404.
- Files under `/assets/` are hashed and cached for a year. `index.html` and the other files are
  revalidated on every request.

The server reads `dist/index.html` when it starts, and stops if the build is missing.

## Security headers

The five headers are one copy, the `responseHeaders` on the route in `cartridge.json`. The
route covers the whole host, so the pages and the API send the same headers: HSTS for one year,
`nosniff`, a strict referrer policy, a Permissions Policy that turns off camera, microphone,
geolocation and payment, and a Content Security Policy. The policy allows the app's scripts and
same-origin API, inline theme styles, HTTPS images, alphaTab's workers and sound fonts, and the
YouTube, Spotify, Vimeo, TikTok and Instagram player frames. It also limits parent frames to the
same origin and blocks plugins.

`script-src` names the hash of the inline script in `index.html`. A change to that script needs a
new hash in `cartridge.json`. `src/server/csp.test.ts` fails when they differ.

## Email

The worker sends mail through `MAIL_PROVIDER`: `cloudflare` in production, `ses`, or
`development`. Development uses Nodemailer and Ethereal: it saves the account in
`worker/.ethereal` (or `ETHEREAL_ACCOUNT_FILE`) and logs a preview URL for each mail.

For Cloudflare, set `EMAIL_FROM` and `CLOUDFLARE_EMAIL_API_TOKEN`. Enable the sender's domain
for Email Sending and give the token `Email Sending: Edit`
([Cloudflare's SMTP setup](https://developers.cloudflare.com/email-service/get-started/send-emails/)).
For SES, the worker uses the AWS SDK credential chain and `AWS_REGION`.

`VITE_ROOT_URL` is the public origin in email links. The cartridge sets it to the production host
on every stage, so a staged copy's links name the production host. The cartridge cannot name a
staged URL yet; roamancer has the gap on file. The browser calls the API on its own origin. `worker/worker.ts` provides the `Mailer`
layer once. A provider failure rejects the job, so Graphile Worker retries it. Run the
worker's tests with `bun run test:unit`.

## Rate limits

The API limits sign-up, login, email-sending and invitation endpoints by client address or
signed-in user, with counts in the shared Valkey (keys `giglist:rl:*`). Traefik sets
`X-Real-IP` to the client's address and replaces any value the client sent. The API's port
must therefore be reachable only through Traefik. If Valkey is down, sign-up and the
endpoints that send email refuse requests, and login keeps working.

## Backups

The cluster backs up every database: `restic-backups-postgres` on cynic writes a nightly
`pg_dumpall` to R2. `server-ansible/nixos/backup-operations.md` explains how to restore
giglist from it.

## Check a release

```sh
bun run check:production https://giglist.dfg.rocks
```

The check reads only. It probes the API as a signed-out visitor (`/api/auth/me`), the five headers, the page and
its script, alphaTab's files, and 404s for the testing API, unknown `/api` paths and missing assets. It changes
no account and sends no mail.

`GET /healthz` is the platform's health check (`healthCheck` in `cartridge.json`). Traefik routes
the whole host to the API, so the same path answers at the public address too. It returns 200 `{status, commit}` only when
both database connections can run a query and the worker runs, and 503 with `failed` naming
`database` or `worker` after a failed query, a two-second timeout, or a stopped worker. `commit`
is the commit the deploy runs, which the platform sets as `GIT_COMMIT`, or `unknown` when it
is unset. The API sends traces and logs over OTLP to OpenObserve. Nothing alerts on a 503 or a failed job yet.
