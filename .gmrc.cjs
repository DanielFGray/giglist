// graphile-migrate settings. A JavaScript file, because the owner role differs per instance
// (dev, staged, live). cartridge.json names it with a database role entry: the platform sets
// it in the migrate task, and `ops dev db up` writes the dev role name to .env.
const path = require("node:path");
const databaseOwner = process.env.DATABASE_OWNER;
if (!databaseOwner) throw new Error("DATABASE_OWNER is not set; run `ops dev db up`");

// graphile-migrate runs a command action through the shell. Single quotes keep
// the whole path literal, so a checkout under a path with $ or a space still
// names the file.
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

module.exports = {
  databaseOwner,
  pgSettings: {
    search_path: "app_public,app_private,app_hidden,public",
  },
  placeholders: {
    ":DATABASE_AUTHENTICATOR": "!ENV",
    ":DATABASE_VISITOR": "!ENV",
  },
  afterReset: [
    // graphile-migrate recreates the shadow database empty; ops rebuilds it from the cartridge.
    { _: "command", shadow: true, command: 'ops dev db reset "$GM_DBNAME"' },
    // The ! runs it on the root database connection.
    "!afterReset.sql",
  ],
  afterCurrent: [
    // A rebuilt schema gives recreated types and functions new ids, and the
    // running API keeps prepared statements that name the old ones: the first
    // request that used one answers 500. devRestart rewrites the module `bun
    // --watch` reloads, which restarts the API and the worker it runs. It does
    // nothing for a cluster and database the API does not connect to.
    {
      _: "command",
      shadow: false,
      command: `bun ${shellQuote(path.join(__dirname, "scripts", "devRestart.ts"))}`,
    },
  ],
};
