/**
 * The words the seed builds its data from. Every name, title and lyric is made
 * up for this project.
 */

export const FIRST_NAMES = [
  "Ada", "Bruno", "Chidi", "Dana", "Elif", "Femi", "Gus", "Hana", "Ines", "Jo",
  "Kofi", "Lena", "Mika", "Nico", "Oona", "Priya", "Quinn", "Rafa", "Sana", "Theo",
]

export const LAST_NAMES = [
  "Abara", "Berg", "Castillo", "Duarte", "Eze", "Fischer", "Garcia", "Haddad",
  "Ivanov", "Jensen", "Kaur", "Lindqvist", "Moreau", "Nakamura", "Okafor", "Petrov",
]

export const BAND_ADJECTIVES = [
  "Velvet", "Paper", "Midnight", "Rusty", "Electric", "Quiet", "Copper", "Lucky",
  "Northern", "Crooked", "Golden", "Static",
]

export const BAND_NOUNS = [
  "Harbours", "Foxes", "Antennas", "Lanterns", "Commuters", "Sparrows", "Radiators",
  "Orchards", "Satellites", "Undertow",
]

export const TITLE_OPENINGS = [
  "Leaving", "Waiting for", "Under", "Call Me from", "Back to", "Dancing on", "Last Night in",
  "Nothing but", "Letters to", "Slow", "Half of", "After",
]

export const TITLE_ENDINGS = [
  "the Ferry", "Sunday", "the Overpass", "July", "Room 9", "the Low Tide", "Your Kitchen",
  "the Night Bus", "Paper Moons", "the Allotment", "Neon", "the Long Way Home",
]

export const VENUES = [
  { venue: "The Crooked Billet", address: "14 Wharf Lane", location: { latitude: 53.4794, longitude: -2.2453 } },
  { venue: "Lantern Hall", address: "2 Station Approach", location: { latitude: 51.4545, longitude: -2.5879 } },
  { venue: "Basement at Rook's", address: "88 Lower Mill Street", location: null },
  { venue: "Harbour Arts Centre", address: null, location: null },
  { venue: "Maya & Sam's wedding, in the marquee behind the barn (ask for the generator)", address: null, location: null },
]

export const SONG_NOTES = [
  "Count in from the hi-hat.",
  "Drop D.",
  "Watch the singer for the last chorus — it may go round again.",
  "Intro x4, then verse.\nBridge is half time.\nEnd cold on the 1.",
  "Harmony on the second chorus only",
]

/** Charts as a player would paste them: chords over lyrics, in `key`. */
export const PASTED_CHARTS = [
  {
    key: "G",
    text: `[Verse 1]
G              D
Lights go down along the quay
Em              C
Nobody is waiting up for me
G                D
I kept the ticket in my coat
C                      G
And all the words I never wrote

[Chorus]
C        G
Carry me over
D            Em
Slow on the water
C        G       D
Carry me home`,
  },
  {
    key: "Am",
    text: `[Intro]
Am  F  C  G

[Verse]
Am                F
The kettle's on, the radio's low
C                  G
There's somewhere else I ought to go
Am               F            E7
But every door just lets the winter in

[Bridge]
Dm7        Am     E7/G#   Am
Wait, wait a little longer`,
  },
  {
    key: "E",
    text: `[Verse 1]
E                A
Three flights up and the stairwell hums
B7                  E
Somebody's practising on kitchen drums

[Chorus]
A             E
All night, all night
F#m          B7
Turning the pages
A             E    B7  E
All night, all right`,
  },
  {
    key: "Bb",
    text: `[Verse]
Bbmaj7          Gm7
Paper moons above the bar
Cm7                F7sus4   F7
You never told me who you are`,
  },
  {
    key: "F#m",
    text: `[Riff]
e|-----------------|-----------------|
B|-----------------|-----------------|
G|-----------------|-----------------|
D|-----4-----4-----|-----2-----2-----|
A|---4-----4-------|---2-----2-------|
E|-2-----2---------|-0-----0---------|

[Verse]
F#m           D           A        E
Static on the line again, I can't hear you`,
  },
]

export const PHRASE = `{start_of_textblock: Intro riff}
:8 0.6 2.6 3.6 2.6 0.6 2.6 3.6 2.6 |
{end_of_textblock}`

/** A guitar score in alphaTex with two marked sections of four bars each. */
export const scoreTex = (title: string) => {
  const bar = (section: string) => `${section} :4 3.2 5.2 7.2 5.2 |`
  return [
    `\\title "${title}"`,
    `\\tempo 112`,
    `.`,
    `\\track ("Lead Gtr" "Lead Gtr")`,
    `\\staff {score tabs}`,
    bar('\\section "Verse" "Verse"'),
    bar(""),
    bar(""),
    bar(""),
    bar('\\section "Chorus" "Chorus"'),
    bar(""),
    bar(""),
    bar(""),
  ].join("\n")
}
