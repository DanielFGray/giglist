# Seed data

`bun run seed` (`seeds/main.ts`) fills a freshly migrated database with made-up
users, bands, songs, charts, marks, setlists, gigs and invitations. On a
development database:

    bun run db:reset && bun run seed

`db:reset` drops everything in the development database first.

Sign in as `demo`, `maria` or `sam` with the password `TestUserPassword`, or open
`/api/testing/login?username=demo`. `demo` owns Night Shift, the band that holds
the edge cases: empty and over-long values, every kind of chart, a mark whose
words are gone, gigs in the past, today, ahead and undated.

- **Volume.** `SEED_SCALE` (a whole number, default 1) multiplies the generated
  bands, people and songs. The named edge cases appear once at any scale.
- **Repeatable.** One scale gives the same data each run, apart from ids, and
  gig dates are counted from the day of the run.
- **Empty databases only.** The accounts have a public password, so the command
  refuses a database that has any user.
- **No mail.** The seed turns off the triggers that queue mail while it inserts,
  so it needs no worker schema and a worker sends nothing afterwards. A new
  trigger that queues mail for a seeded table belongs in `MAIL_TRIGGERS`
  (`seeds/seed.ts`).

It writes as the table owner, through `DATABASE_URL`, so row-level security does
not apply. `src/server/seed.api.test.ts` reads the result back through the API,
so a migration the seed no longer satisfies fails `bun run test:api`. A new table
or kind of row gets its seed rows in the same change.

The runtime image carries `seeds/`, so a stage can run the command after its
migrations. `cartridge.json` does not name it yet: that waits for the platform to
accept a seed command.
