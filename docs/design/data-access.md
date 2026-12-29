# Database conventions

- Three schemas: `app_public` (user-visible), `app_hidden` (internal but accessible), `app_private` (never exposed)
- RLS on all tables, scoped via `current_user_id()` / `current_session_id()`
- Business logic lives in PG functions (register, login, invite, accept, etc.) — Effect services wrap these, they don't reimplement them
- graphile-worker handles background jobs (email, audit) triggered by PG triggers
- graphile-migrate manages migrations: `migrations/committed/` (applied) and `migrations/current/` (in-progress)

## Database connections

The app uses two pools from `@danielfgray/stompbox/visitor`, and which one a query uses decides whether RLS applies:

- `OwnerPool` — `DATABASE_URL`, the table **owner**. PostgreSQL skips RLS policies for the owner, so this pool is only for `app_private` (sessions, user creation) and tooling that must ignore policies. Query it through `ownerDb` in `src/server/db.ts`.
- `ApiPool` — `AUTH_DATABASE_URL`, the **API login** (the authenticator). Requests run here inside `Visitor.run`, which switches each transaction to the visitor role and sets `my.session_id`. The role is transaction-local, so the connection returns to the API login when the request ends. `Visitor.layer` checks the role contract when the server starts, so a database whose roles are misconfigured does not serve. The visitor role is the one `DATABASE_VISITOR` names: the host names it, so the setting is required and no name is derived. The check identifies API logins by privilege, so a host that issues short-lived credentials needs no particular login name.

A service that reads or writes user data uses `visitorDb` in `src/server/db.ts`, which requires `VisitorTransaction`. Only `withAuthContext`, a thin wrapper over `Visitor.run`, provides it per request; with no request session (the public pages) it runs as an anonymous visitor. `ownerDb` has no such guard and bypasses every policy.

`Features` is empty because the app's schema is delivered by graphile-migrate, not by stompbox's delivery runner. The startup check has no feature versions to compare against.

## Rate limits

An endpoint is limited when its contract adds `RateLimitMiddleware`, before `SessionMiddleware` so the limit can key on the signed-in user. The limit itself is a row of `rules` in `src/server/httpapi/rateLimit.ts`, found by the endpoint's name. Counts live in the shared Valkey instance (`VALKEY_URL`, keys `${VALKEY_KEY_PREFIX}rl:*`, so `giglist:rl:*`); `RATE_LIMIT=off` disables the middleware, and Playwright sets it. The caller is `X-Real-IP` (set by the edge proxy, Traefik in production; IPv6 grouped by /64, `clientIp.ts`), or the socket address in development. Each recipient address also has a cap of 5 mails per hour, checked by the worker's `send_email` task (stompbox's `EmailDelivery` with the kinds in `worker/email/kinds.ts`), the one place every email passes; security notices (`account_activity.mjml`) are exempt. The worker runs in the API process and shares its limiter (`RateLimiterValkey` in `src/server/services/rateLimiter.ts`), which `ServerLive` provides once; the API tests use `RateLimiterMemory`.
## Public pages

- Public band pages: a band has a page at `/b/:slug` only while its owner keeps `bands.is_public` on (the "Enable public profile" switch on the band page; off by default); anyone can open it, signed in or not. `bands` stays member-scoped under RLS; the page reads only through the security-definer functions `public_band`, `public_band_members`, `public_band_gig_dates` (upcoming only; venue and date) and `public_band_songs`. A slug holds only letters, digits, `-` and `_` (`bands_slug_check`, and the same rule in `CreateBandPayload`): the server answers 404 for a path whose last segment has a dot, taking it for a missing file. All four return no rows while the page is off, and each list function also returns none while the owner keeps that list hidden. Do not add a select policy on `bands` for the page: "my bands" and every later query that trusts RLS would then see every band. The look is a theme the band writes (docs/adr/0006): `bands.page_theme` is an HTML document with Tumblr-style theme tags (null means Classic), and `bands.page_options` holds the band's values for the options the theme declares with `<meta name="color:Accent" content="…">`. `src/components/band-theme.ts` fills the tags in, `src/components/themes/*.html` are the starter themes, and `BandPage.tsx` shows the result in a sandboxed iframe on `/b/:slug` and as the live preview in the band settings. The description is Markdown (docs/adr/0010): `src/components/description.ts` renders it (`{DescriptionHTML}`; `{Description}` is the source), and a YouTube, Spotify, Vimeo, TikTok or Instagram link standing alone becomes that provider's player. The frame allows scripts only for those players: it still has no forms or same-origin access, and `src/components/theme-sanitize.ts` strips the theme's own scripts, handlers and frames first. Specs read the page through the frame: `locator('[data-pwid="public-band-page"]').contentFrame()`.
- Public user profiles: a user has a page at `/u/:username` only while they keep `users.is_public` on (the "Public profile" switch in Settings; off by default, docs/adr/0011). Like a band page it is a theme the user writes (docs/adr/0012): `users.page_theme`/`page_options` mirror the band columns, `userScope` in `band-theme.ts` fills the tags (`{DisplayName}`, `{BioHTML}` for the Markdown bio, `<block:Band>` for their public bands), a null theme means the built-in default in `user-theme.html`, and profiles have no starter themes — Restore in Settings returns to the default. `UserPage.tsx` shows it in the same sanitised sandbox frame as a band page, previewed live in Settings. The page reads only through the security-definer functions `public_user` and `public_user_bands`, which return no rows while the profile is off. A member's bio never appears on a band page.

## Page views

Visitors can view public pages without signing in, so page views require no session. The beacon has no rate limit. It reports route patterns such as `/band/:bandId` to keep names and identifiers out of the log.

On a full page load, stompbox reads the previous URL from the browser. A same-site URL can contain a username or band name. Keep the stompbox patch until the client drops that path.
