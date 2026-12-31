/**
 * Fills a migrated database with made-up users, bands, songs, charts, setlists
 * and gigs. The named rows below are the edge cases a page has to survive; the
 * generated bands are the bulk, and `scale` multiplies them.
 *
 * It writes as the table owner, so row-level security does not apply. The same
 * scale gives the same data on every run, apart from ids and gig dates, which
 * are counted from today.
 */
import { createHash } from "node:crypto"
import { exporter, importer, Settings } from "@coderline/alphatab"
import { Effect, Random, Schema as S } from "effect"
import { anchorText, parseDoc } from "gigbag.js/charts/doc"
import { MUSICAL_KEYS, type MusicalKey } from "gigbag.js/charts/key"
import { importPasted } from "gigbag.js/charts/lyrics"
import { formatScoreLink } from "gigbag.js/charts/score-link"
import { sql } from "kysely"
import { rebalance } from "../src/components/position"
import { ownerDb } from "../src/server/db"
import { IdRow } from "../src/server/rows"
import * as words from "./content"

/** Every seeded user signs in with this, the password the dev login URL uses. */
export const SEED_PASSWORD = "TestUserPassword"

/**
 * Triggers that queue mail for a new row. The seed's addresses are made up, and
 * a stage's worker would try to deliver to them.
 */
const MAIL_TRIGGERS = [
  ["app_public.user_emails", "_500_audit_added"],
  ["app_public.user_emails", "_900_send_verification_email"],
  ["app_public.band_invitations", "_500_send_email"],
] as const

const setMailTriggers = (state: "enable" | "disable") =>
  Effect.forEach(MAIL_TRIGGERS, ([table, trigger]) =>
    ownerDb.exec((k) => ({
      compile: () => sql`alter table ${sql.table(table)} ${sql.raw(state)} trigger ${sql.id(trigger)}`.compile(k),
    })),
  )

const uuid = () => crypto.randomUUID()
const daysFromToday = (days: number) => sql<Date>`current_date + ${days}::int`
const hoursAgo = (hours: number) => sql<Date>`now() - make_interval(hours => ${hours}::int)`

const createUser = (username: string, name: string | null, verified = true) =>
  ownerDb
    .one(IdRow, (k) =>
      k
        .selectFrom(
          sql<{ id: string }>`app_private.really_create_user(
            username => ${username}::citext,
            email => ${`${username}@example.com`},
            email_is_verified => ${verified},
            name => ${name},
            avatar_url => null,
            password => ${SEED_PASSWORD}::text
          )`.as("u"),
        )
        .select("u.id"),
    )
    .pipe(Effect.map((row) => row.id))

type BandSeed = {
  readonly slug: string
  readonly name: string
  readonly owner: string
  readonly members?: ReadonlyArray<string>
  readonly isPublic?: boolean
  readonly description?: string
  readonly theme?: string
}

const createBand = Effect.fnUntraced(function* (band: BandSeed) {
  const id = uuid()
  const shown = band.isPublic ?? false
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.bands").values({
      id,
      slug: band.slug,
      name: band.name,
      description: band.description ?? null,
      page_theme: band.theme ?? null,
      is_public: shown,
      show_members_publicly: shown,
      show_gig_dates_publicly: shown,
      show_songs_publicly: shown,
    }),
  )
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.band_memberships").values([
      { band_id: id, user_id: band.owner, is_owner: true },
      ...(band.members ?? []).map((user_id) => ({ band_id: id, user_id, is_owner: false })),
    ]),
  )
  return id
})

type SongSeed = {
  readonly title: string
  readonly artist?: string | null
  readonly key?: MusicalKey | null
  readonly tempo_bpm?: number | null
  readonly duration_seconds?: number | null
  readonly capo?: number | null
  readonly notes?: string | null
}

const createSongs = Effect.fnUntraced(function* (bandId: string, createdBy: string, songs: ReadonlyArray<SongSeed>) {
  const rows = songs.map((song) => ({
    id: uuid(),
    band_id: bandId,
    created_by: createdBy,
    title: song.title,
    artist: song.artist ?? null,
    key: song.key ?? null,
    tempo_bpm: song.tempo_bpm ?? null,
    duration_seconds: song.duration_seconds ?? null,
    capo: song.capo ?? null,
    notes: song.notes ?? null,
  }))
  yield* ownerDb.exec((k) => k.insertInto("app_public.songs").values(rows))
  return rows.map((row) => row.id)
})

/** `value` most of the time, and nothing for one row in `gap`: real catalogs have holes. */
const sometimes = <A>(value: Effect.Effect<A>, gap = 5) =>
  Effect.gen(function* () {
    return (yield* Random.nextIntBetween(1, gap)) === 1 ? null : yield* value
  })

const generatedSong = Effect.gen(function* () {
  const title = `${yield* Random.choice(words.TITLE_OPENINGS)} ${yield* Random.choice(words.TITLE_ENDINGS)}`
  const artist = `The ${yield* Random.choice(words.BAND_ADJECTIVES)} ${yield* Random.choice(words.BAND_NOUNS)}`
  return {
    title,
    artist: yield* sometimes(Effect.succeed(artist), 3),
    key: yield* sometimes(Random.choice(MUSICAL_KEYS)),
    tempo_bpm: yield* sometimes(Random.nextIntBetween(62, 184)),
    duration_seconds: yield* sometimes(Random.nextIntBetween(110, 420)),
    capo: yield* sometimes(Random.nextIntBetween(0, 5), 2),
    notes: (yield* Random.nextIntBetween(1, 6)) === 1 ? yield* Random.choice(words.SONG_NOTES) : null,
  } satisfies SongSeed
})

const generatedSongs = (count: number) => Effect.forEach(Array.from({ length: count }), () => generatedSong)

type EntrySeed = {
  readonly song: string
  readonly key?: MusicalKey
  readonly tempo?: number
  readonly notes?: string
}

const createSetlist = Effect.fnUntraced(function* (
  bandId: string,
  createdBy: string,
  name: string,
  status: "draft" | "rehearsal" | "final",
  entries: ReadonlyArray<EntrySeed>,
) {
  const id = uuid()
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.setlists").values({ id, band_id: bandId, name, status, created_by: createdBy }),
  )
  if (entries.length === 0) return id
  const keys = rebalance(entries.length)
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.setlist_entries").values(
      entries.map((entry, at) => ({
        setlist_id: id,
        song_id: entry.song,
        position_key: keys[at]!,
        key_override: entry.key ?? null,
        tempo_override: entry.tempo ?? null,
        notes_override: entry.notes ?? null,
      })),
    ),
  )
  return id
})

type GigSeed = {
  /** Days from today; null for a gig with no date yet. */
  readonly in: number | null
  readonly place?: (typeof words.VENUES)[number]
  readonly notes?: string
  readonly setlists?: ReadonlyArray<string>
}

const createGig = Effect.fnUntraced(function* (bandId: string, createdBy: string, gig: GigSeed) {
  const id = uuid()
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.gigs").values({
      id,
      band_id: bandId,
      created_by: createdBy,
      gig_date: gig.in === null ? null : daysFromToday(gig.in),
      venue: gig.place?.venue ?? null,
      address: gig.place?.address ?? null,
      latitude: gig.place?.location?.latitude ?? null,
      longitude: gig.place?.location?.longitude ?? null,
      load_in_time: gig.in === null ? null : "18:00",
      performance_time: gig.in === null ? null : "20:30",
      notes: gig.notes ?? null,
    }),
  )
  const sets = gig.setlists ?? []
  if (sets.length === 0) return
  const keys = rebalance(sets.length)
  yield* ownerDb.exec((k) =>
    k
      .insertInto("app_public.gig_setlists")
      .values(sets.map((setlist_id, at) => ({ band_id: bandId, gig_id: id, setlist_id, position_key: keys[at]! }))),
  )
})

type LyricsSeed = {
  readonly source: string
  readonly name?: string
  readonly key?: MusicalKey | null
  readonly draft?: "generated" | "unchecked"
  /** The text of the revision before this one. */
  readonly earlier?: string
}

const createLyricsChart = Effect.fnUntraced(function* (songId: string, createdBy: string, chart: LyricsSeed) {
  const chartId = uuid()
  const revisionId = uuid()
  const earlierId = chart.earlier === undefined ? null : uuid()
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.charts").values({
      id: chartId,
      song_id: songId,
      kind: "lyrics",
      name: chart.name ?? "Chords",
      written_key: chart.key ?? null,
      draft: chart.draft ?? null,
      created_by: createdBy,
    }),
  )
  // The newest revision is the latest `created_at`, and now() is one instant in a transaction.
  if (earlierId !== null) {
    yield* ownerDb.exec((k) =>
      k.insertInto("app_public.chart_revisions").values({
        id: earlierId,
        chart_id: chartId,
        source: chart.earlier!,
        created_by: createdBy,
        created_at: hoursAgo(24),
      }),
    )
  }
  yield* ownerDb.exec((k) =>
    k
      .insertInto("app_public.chart_revisions")
      .values({ id: revisionId, chart_id: chartId, parent_id: earlierId, source: chart.source, created_by: createdBy }),
  )
  return { chartId, revisionId, earlierId }
})

const createScoreChart = Effect.fnUntraced(function* (songId: string, createdBy: string, title: string) {
  const reader = new importer.AlphaTexImporter()
  reader.initFromString(words.scoreTex(title), new Settings())
  const bytes = Buffer.from(new exporter.Gp7Exporter().export(reader.readScore(), new Settings()))
  const chartId = uuid()
  const revisionId = uuid()
  yield* ownerDb.exec((k) =>
    k
      .insertInto("app_public.charts")
      .values({ id: chartId, song_id: songId, kind: "score", name: "Guitar", written_key: null, created_by: createdBy }),
  )
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.chart_revisions").values({
      id: revisionId,
      chart_id: chartId,
      file_key: "guitar.gp",
      file_sha256: createHash("sha256").update(bytes).digest(),
      created_by: createdBy,
    }),
  )
  yield* ownerDb.exec((k) => k.insertInto("app_public.score_files").values({ revision_id: revisionId, bytes }))
  return { chartId, revisionId }
})

/** The stored text of one of the pasted charts. */
const chartText = (index: number) => {
  const chart = words.PASTED_CHARTS[index % words.PASTED_CHARTS.length]!
  return { source: importPasted(chart.text, chart.key), key: chart.key as MusicalKey }
}

/** The range `quote` takes in a chart's anchor text, which is what a mark attaches to. */
const rangeOf = (source: string, quote: string) => {
  const start = anchorText(parseDoc(source)).indexOf(quote)
  if (start < 0) throw new Error(`The seed chart has no "${quote}" to mark`)
  return { range_start: start, range_end: start + quote.length }
}

type MarkSeed = {
  readonly user: string
  readonly revision: string
  readonly source: string
  readonly on: string
  /** Where the mark sits from its words, in em. */
  readonly at?: { readonly dx: number; readonly dy: number }
  readonly side?: "inline" | "margin"
  readonly shared?: boolean
  readonly text?: string
}

const ink = {
  kind: "ink",
  strokes: [[[0, 0, 0.5], [0.6, 0.2, 0.7], [1.2, 0, 0.5]]],
  width: 1.2,
  height: 0.2,
} as const

const createMarks = (marks: ReadonlyArray<MarkSeed>) =>
  ownerDb.exec((k) =>
    k.insertInto("app_public.marks").values(
      marks.map((mark) => ({
        user_id: mark.user,
        revision_id: mark.revision,
        scope: JSON.stringify({ kind: "chart" }),
        ...rangeOf(mark.source, mark.on),
        side: mark.side ?? "inline",
        dx: mark.at?.dx ?? 0,
        dy: mark.at?.dy ?? 0,
        scale: 1,
        body: JSON.stringify(mark.text === undefined ? ink : { kind: "text", text: mark.text }),
        visibility: mark.shared ? ("band" as const) : ("private" as const),
      })),
    ),
  )

type People = {
  readonly demo: string
  readonly maria: string
  readonly sam: string
  readonly longName: string
  readonly crowd: ReadonlyArray<string>
}

const createPeople = Effect.fnUntraced(function* (scale: number) {
  const demo = yield* createUser("demo", "Demo Player")
  yield* ownerDb.exec((k) =>
    k
      .updateTable("app_public.users")
      .set({ is_public: true, bio: "Rhythm guitar, **loud** backing vocals.\n\nOwns too many capos." })
      .where("id", "=", demo),
  )
  const maria = yield* createUser("maria", "María José Fernández-Ðặng")
  const sam = yield* createUser("sam", null)
  // The longest username the database accepts.
  const longName = yield* createUser("bartholomew".padEnd(64, "_w"), "Bartholomew ".repeat(8).trim())
  // No band, and an address nobody has verified.
  yield* createUser("newcomer", "New Comer")
  yield* createUser("unverified", "Una Verified", false)
  const crowd = yield* Effect.forEach(Array.from({ length: 6 * scale }, (_, i) => i), (i) =>
    Effect.gen(function* () {
      const first = yield* Random.choice(words.FIRST_NAMES)
      const last = yield* Random.choice(words.LAST_NAMES)
      return yield* createUser(`${first.toLowerCase()}_${i + 1}`, `${first} ${last}`)
    }),
  )
  return { demo, maria, sam, longName, crowd } satisfies People
})

/** The band with every edge case of a song, chart, setlist and gig. Its name sorts first, so `demo` lands on it. */
const createMainBand = Effect.fnUntraced(function* (people: People, scale: number) {
  const { demo, maria, sam, longName } = people
  const theme = yield* Effect.promise(() =>
    Bun.file(new URL("../src/components/themes/poster.html", import.meta.url)).text(),
  )
  const band = yield* createBand({
    slug: "night-shift",
    name: "Night Shift",
    owner: demo,
    members: [maria, sam, longName],
    isPublic: true,
    theme,
    description: "Four people, one van.\n\n**Booking:** ask at the merch table.",
  })

  const songs = yield* createSongs(band, demo, [
    { title: "Carry Me Over", artist: "Night Shift", key: "G", tempo_bpm: 96, duration_seconds: 228, capo: 0 },
    { title: "Winter Kettle", artist: "Night Shift", key: "Am", tempo_bpm: 78, duration_seconds: 251 },
    { title: "Three Flights Up", key: "E", tempo_bpm: 132, duration_seconds: 189, capo: 2 },
    { title: "Paper Moons", key: "Bb", tempo_bpm: 110 },
    { title: "Static Line", key: "F#m", tempo_bpm: 112, duration_seconds: 204 },
    // Nothing but a title.
    { title: "Untitled jam" },
    // Every limit of the columns.
    {
      title: "The Extremely Long Song Title ".repeat(20).slice(0, 500),
      artist: "An Artist With A Great Many Names ".repeat(20).slice(0, 500),
      tempo_bpm: 999,
      duration_seconds: 86400,
      capo: 12,
      notes: "Play the second verse again. ".repeat(400).slice(0, 10000),
    },
    { title: "A", tempo_bpm: 1, duration_seconds: 1 },
    { title: "Ærø — Déjà Vu / 夜の歌 🎸", artist: "Þórunn & the Ünlaut", key: "Db" },
    { title: "שיר לילה", artist: "فرقة الليل", key: "Dm" },
    { title: `<b>"Quotes" & 'tags'</b> {not a directive} [not a chord]`, artist: "100% \\ backslash" },
    // Two songs with one name.
    { title: "Home", artist: "Night Shift", key: "C" },
    { title: "Home", artist: "A cover", key: "F" },
    ...(yield* generatedSongs(30 * scale)),
  ])
  const [carry, kettle, flights, moons, staticLine, untitled, longSong] = songs as [
    string, string, string, string, string, string, string,
  ]

  const opener = yield* createSetlist(band, demo, "Friday opener", "final", [
    { song: carry },
    { song: kettle, key: "Bm", tempo: 84, notes: "Capo 2 tonight. Skip the bridge." },
    { song: flights },
    // The same song again, as an encore.
    { song: carry, key: "A" },
  ])
  const second = yield* createSetlist(band, maria, "Second set", "rehearsal", [
    { song: moons },
    { song: staticLine },
    { song: untitled },
    { song: longSong },
  ])
  yield* createSetlist(band, demo, "Ideas", "draft", [])
  const everything = yield* createSetlist(
    band,
    sam,
    "Absolutely everything we have ever played, in no particular order ".repeat(4).slice(0, 200),
    "draft",
    songs.map((song) => ({ song })),
  )

  const [billet, hall, basement, arts, wedding] = words.VENUES
  yield* createGig(band, demo, { in: -200, place: billet, setlists: [opener] })
  yield* createGig(band, demo, { in: -14, place: hall, setlists: [opener, second], notes: "Paid in cash." })
  yield* createGig(band, demo, { in: 0, place: billet, setlists: [opener, second], notes: "Tonight." })
  yield* createGig(band, maria, { in: 10, place: basement, setlists: [everything] })
  yield* createGig(band, maria, { in: 45 })
  yield* createGig(band, demo, { in: null, place: arts, setlists: [second] })
  yield* createGig(band, demo, { in: 400, place: wedding, notes: "Ask about parking. ".repeat(260).slice(0, 5000) })

  // Lyrics charts: a marked one, an edited one, two on one song, one with a phrase, one emptied.
  const carryText = chartText(0)
  const carryChart = yield* createLyricsChart(carry, demo, carryText)
  yield* createMarks([
    { user: demo, revision: carryChart.revisionId, source: carryText.source, on: "quay", at: { dx: 0, dy: 1 } },
    { user: demo, revision: carryChart.revisionId, source: carryText.source, on: "coat", at: { dx: 4, dy: 0 }, text: "breathe" },
    {
      user: maria,
      revision: carryChart.revisionId,
      source: carryText.source,
      on: "Carry me",
      side: "margin",
      shared: true,
      text: "everyone sings",
    },
  ])
  yield* createLyricsChart(carry, maria, { ...carryText, name: "Maria's harmony" })

  const kettleText = chartText(1)
  const dropped = "[Am]But every door ju[F]st lets the w[E7]inter in"
  const withOutro = `${kettleText.source}\n{start_of_verse: Outro}\nLet the winter in\n{end_of_verse}`
  const kettleChart = yield* createLyricsChart(kettle, demo, {
    key: kettleText.key,
    source: withOutro.replace(dropped, "[Am]Stay"),
    earlier: withOutro,
  })
  // Its words are gone from the newest revision, so this mark belongs in the tray.
  yield* createMarks([
    { user: demo, revision: kettleChart.earlierId!, source: withOutro, on: "But every door", text: "slow down here" },
  ])

  const flightsText = chartText(2)
  yield* createLyricsChart(flights, demo, { ...flightsText, source: `${words.PHRASE}\n${flightsText.source}` })
  yield* createLyricsChart(moons, sam, { ...chartText(3), draft: "unchecked" })
  yield* createLyricsChart(untitled, demo, { source: "" })
  // A chart far longer than a screen.
  yield* createLyricsChart(longSong, demo, {
    key: "G",
    source: Array.from({ length: 40 }, () => carryText.source).join("\n\n"),
  })

  // A score, the chart drafted from it, and a chart that draws its chorus.
  const score = yield* createScoreChart(staticLine, demo, "Static Line")
  const staticText = chartText(4)
  const link = formatScoreLink({ chartId: score.chartId, track: "Lead Gtr", range: { section: "Chorus" } })
  const staticSource = `${staticText.source}\n{score: ${link}}`
  const staticChart = yield* createLyricsChart(staticLine, demo, {
    key: staticText.key,
    source: staticSource,
    draft: "generated",
  })
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.chart_alignments").values({
      revision_id: staticChart.revisionId,
      score_revision_id: score.revisionId,
      lines: JSON.stringify([{ ...rangeOfLine(staticSource, "[F#m]Static on the [D]line again, [A]I can't h[E]ear you"), bars: [[1, 4]], guess: true }]),
    }),
  )

  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.stamps").values([
      { user_id: demo, name: "half-time", body: JSON.stringify({ kind: "text", text: "½ time" }) },
      { user_id: demo, name: "squiggle", body: JSON.stringify(ink) },
    ]),
  )

  // Waiting on an answer from someone with no account yet.
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.band_invitations").values({ band_id: band, email: "drummer@example.com", code: "seedcode" }),
  )
})

const rangeOfLine = (source: string, quote: string) => {
  const { range_start, range_end } = rangeOf(source, quote)
  return { start: range_start, end: range_end }
}

/** An ordinary band: a catalog, some charts, a few setlists and gigs. */
const createGeneratedBand = Effect.fnUntraced(function* (index: number, people: People) {
  const name = `The ${yield* Random.choice(words.BAND_ADJECTIVES)} ${yield* Random.choice(words.BAND_NOUNS)}`
  const [owner, ...members] = (yield* Random.shuffle(people.crowd)).slice(0, yield* Random.nextIntBetween(2, 5)) as [
    string,
    ...Array<string>,
  ]
  // `demo` plays in every other one, so the band switcher has some bands to switch between.
  const band = yield* createBand({
    slug: `band-${index}`,
    name,
    owner,
    members: index % 2 === 0 ? [...members, people.demo] : members,
    isPublic: index % 3 === 0,
  })
  const songs = yield* createSongs(band, owner, yield* generatedSongs(yield* Random.nextIntBetween(12, 60)))
  yield* Effect.forEach(songs.filter((_, at) => at % 3 === 0), (song, at) => createLyricsChart(song, owner, chartText(at)))
  const setlists = yield* Effect.forEach(Array.from({ length: 4 }, (_, i) => i), (i) =>
    Effect.gen(function* () {
      const picked = (yield* Random.shuffle(songs)).slice(0, yield* Random.nextIntBetween(5, 12))
      return yield* createSetlist(band, owner, `Set ${i + 1}`, i < 2 ? "final" : "draft", picked.map((song) => ({ song })))
    }),
  )
  yield* Effect.forEach(Array.from({ length: yield* Random.nextIntBetween(3, 10) }), () =>
    Effect.gen(function* () {
      yield* createGig(band, owner, {
        in: yield* Random.nextIntBetween(-300, 120),
        place: yield* Random.choice(words.VENUES),
        setlists: (yield* Random.shuffle(setlists)).slice(0, yield* Random.nextIntBetween(0, 2)),
      })
    }),
  )
  return band
})

const fill = Effect.fnUntraced(function* (scale: number) {
  const people = yield* createPeople(scale)
  yield* createMainBand(people, scale)
  // A band with nothing in it, and one with the longest name and address a page will meet.
  yield* createBand({ slug: "unwritten", name: "Unwritten", owner: people.demo, isPublic: true })
  yield* createBand({
    slug: "the-orchestra-".padEnd(64, "long-"),
    name: "The Extraordinarily Verbose Community Ukulele Orchestra and Friends ".repeat(3).trim(),
    owner: people.maria,
    members: [people.demo],
  })
  const bands = yield* Effect.forEach(Array.from({ length: 3 * scale }, (_, i) => i + 1), (index) =>
    createGeneratedBand(index, people),
  )
  // `demo` plays in the even-numbered bands only, so the first one can invite them.
  yield* ownerDb.exec((k) =>
    k.insertInto("app_public.band_invitations").values({ band_id: bands[0]!, user_id: people.demo }),
  )
})

/** Seeds the database in one transaction: all of it lands, or none of it. */
export const seed = (scale: number) =>
  ownerDb
    .withTransaction(
      setMailTriggers("disable").pipe(Effect.andThen(fill(scale)), Effect.andThen(setMailTriggers("enable"))),
    )
    .pipe(Random.withSeed("giglist"), Effect.asVoid)

/** Whether any account exists, which a freshly migrated database has none of. */
export const hasUsers = ownerDb
  .all(IdRow, (k) => k.selectFrom("app_public.users").select("id").limit(1))
  .pipe(Effect.map((rows) => rows.length > 0))

export const SeedScale = S.Int.check(S.isGreaterThanOrEqualTo(1))
