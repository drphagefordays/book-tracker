/*
 * Generates scripts/tests/fixtures/series_ts.json: detectSeries / seriesIndex /
 * seriesStatus from web/lib/series.ts on fixed catalogues, so the Python
 * mirror in scripts/perihelion/scan_brief.py (detect_series, series_index,
 * series_status; used by series_watch, plan H4) can be checked against the
 * TS code (test_series_parity.py).
 *
 * Regenerate after any change to web/lib/series.ts:
 *   cd web && npx vite-node ../scripts/tests/fixtures/gen_series_ts.ts
 */
import fs from "node:fs"
import path from "node:path"
import { detectSeries, seriesIndex, seriesStatus } from "../../../web/lib/series"
import type { BookRecord } from "../../../web/lib/types"

const root = path.resolve(__dirname, "../../..")
const read = (p: string) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"))

let n = 0
function book(p: Partial<BookRecord>): BookRecord {
  n++
  return { id: p.id ?? `b${n}`, author: "Adrian Tchaikovsky", title: p.title ?? `Title ${n}`, release_date: "2020-01-01", ...p } as BookRecord
}

// The positive and negative blurbs of web/lib/series.test.ts, plus explicit,
// sequel and finale cases. One catalogue, so "sequel to <title>" can resolve.
const blurbs: BookRecord[] = [
  book({ synopsis: "Book 5 in the Tyrant Philosophers series." }),
  book({ synopsis: "Book 5 and finale of the acclaimed Tyrant Philosophers quintet, updated from Feb 1." }),
  book({ synopsis: "Book 5 in Ian McDonald's hard-science corporate-feudal Luna universe, blending politics." }),
  book({ synopsis: "Book 10 in Adrian Tchaikovsky's Terrible Worlds speculative novella line, published by Solaris." }),
  book({ synopsis: "Volume 4 of the Quantum Evolution series, tackling time travel." }),
  book({ synopsis: "Book 2 of the Bomb Light series following Polostan." }),
  book({ synopsis: "Opening volume of the Doomsong Saga, a Mediterranean-inspired epic." }),
  book({ synopsis: "The third book in the Expanse series sees Holden pushed to the edge." }),
  book({ synopsis: "In the twelfth novel of the Culture series, a Mind goes rogue." }),
  book({ synopsis: "Book Two of the Sun Eater picks up after the battle of Aptucca." }),
  book({ synopsis: "Book III of the Imperial Radch trilogy." }),
  book({ synopsis: "Book 2.5 in the Murderbot Diaries series." }),
  book({ synopsis: "A gripping thriller.", title: "Children of Memory (Children of Time #3)" }),
  book({ synopsis: "A gripping thriller.", title: "Leviathan Wakes (The Expanse, Book 1)" }),
  book({ synopsis: "A Culture Novel. The Minds are at war again." }),
  book({ synopsis: "Kicks off a new Wayfarers trilogy set among the stars." }),
  book({ synopsis: "The final book in the Sunflower Cycle sees the Eriophora arrive." }),
  book({ synopsis: "The first contact with an alien species goes badly wrong." }),
  book({ synopsis: "Hugo-winning author Robert Charles Wilson's first novel in a decade: a leap forward." }),
  book({ synopsis: "His third novel in English, after two in Spanish." }),
  book({ synopsis: "A Hugo Award-winning Novel of first contact." }),
  book({ synopsis: "A New York Times bestselling Novel." }),
  book({ synopsis: "A standalone science fiction novel from Becky Chambers released in October 2026." }),
  book({ synopsis: "Part One of Three: the voyage begins." }),
  book({ synopsis: "A #1 New York Times bestseller returns with a standalone thriller." }),
  book({ synopsis: "Short fiction collection gathering eleven hard-SF works, anchored by the novelette Game Theory." }),
  book({ synopsis: "Direct sequel to The Freeze-Frame Revolution, returning to the Eriophora." }),
  book({ series: "Luna", series_number: 4, synopsis: "Book 5 in the Moon series." }),
  book({ series: "The Expanse", synopsis: "Book 3 of the Expanse series." }),
  book({ series: "Luna", synopsis: "Book 3 of the Expanse series." }),
  book({ series_number: 7, synopsis: "Book 3 of the Expanse series." }),
  book({ series: "Tyrant Philosophers", series_number: 5, synopsis: "Book 5 and finale of the acclaimed Tyrant Philosophers quintet." }),
  book({ synopsis: "The second novella in The Captive's War space opera saga following The Faith of Beasts." }),
  book({ id: "polostan", title: "Polostan", synopsis: "Book 1 of the Bomb Light series." }),
  book({ id: "fission", title: "Fission", synopsis: "The sequel to Polostan, set in 1950s Los Alamos." }),
  book({ synopsis: "Inaugural novel of the Hollow Moon cycle — an Ann Leckie classic." }),
  book({ synopsis: "Begins the brand-new Starless Sea duology from a Clarke winner." }),
  book({ synopsis: "Book #3 of the Iron Roads saga." }),
  book({ synopsis: "Vol. 2 in the Glass Circuit sequence. Concluding volume." }),
  book({ title: "Cold Orbit (Drift, Vol. 2)", synopsis: "The concluding volume." }),
  book({ synopsis: "The 4th entry in the Hidden Worlds series." }),
  book({ synopsis: "The last book in the Dust trilogy." }),
  book({ synopsis: "The second book of the Wandering Stars." }),
  book({ synopsis: "Second book of Ember Tide is out." }),
]

// Series lifecycle catalogue for seriesStatus: a finished trilogy (size from
// the noun), a quintet whose finale is announced, a finale by cue, an open series.
const lifecycle: BookRecord[] = [
  book({ id: "t1", series: "Radch", series_number: 1, release_date: "2013-10-01", synopsis: "Book 1 of the Radch trilogy." }),
  book({ id: "t2", series: "Radch", series_number: 2, release_date: "2014-10-07" }),
  book({ id: "t3", series: "Radch", series_number: 3, release_date: "2015-10-06", reading_status: "read" }),
  book({ id: "q4", series: "Tyrant Philosophers", series_number: 4, release_date: "2025-02-01", reading_status: "read" }),
  book({ id: "q5", series: "Tyrant Philosophers", series_number: 5, release_date: "2027-02", synopsis: "Book 5 and finale of the acclaimed Tyrant Philosophers quintet." }),
  book({ id: "f2", series: "Sunflower", series_number: 2, release_date: "2026-06-01" }),
  book({ id: "f3", series: "Sunflower", series_number: 3, release_date: "2026-09-01", synopsis: "The final book in the Sunflower Cycle." }),
  book({ id: "o1", series: "Open Road", series_number: 1, release_date: "2025-01-01" }),
  book({ id: "o2", synopsis: "Book 2 of the Open Road series.", release_date: "2026-01-01" }),
  book({ id: "d1", synopsis: "Book 1 in the Lantern series.", release_date: "2026-03-01" }),
  book({ id: "d3", title: "Lantern Three (Lantern #3)", release_date: "2027-05-01" }),
  book({ id: "u1", series: "Undated", series_number: 1, release_date: "soon", synopsis: "Book 1 of the Undated duology." }),
]

const golden = read("data/fixtures/model_golden.json").inputs
const cases = [
  { name: "data", today: "2026-12-13", books: read("data/books.json").books as BookRecord[] },
  { name: "golden", today: golden.today as string, books: golden.books as BookRecord[] },
  { name: "blurbs", today: "2026-12-13", books: blurbs },
  { name: "lifecycle", today: "2026-12-13", books: lifecycle },
]

const out = cases.map(({ name, today, books }) => {
  const index = seriesIndex(books)
  return {
    name,
    today,
    books,
    detect: Object.fromEntries(books.map((b) => [b.id, detectSeries(b, { books }) ?? null])),
    index: index.map((g) => ({ key: g.key, name: g.name, books: g.books.map((b) => b.id) })),
    status: Object.fromEntries(
      index.map((g) => {
        const s = seriesStatus(g.key, books, today)
        return [g.key, { ...s, next: s.next ? { ...s.next, book: s.next.book.id } : undefined }]
      }),
    ),
  }
})

const file = path.join(root, "scripts/tests/fixtures/series_ts.json")
fs.writeFileSync(file, JSON.stringify({ generated_by: "scripts/tests/fixtures/gen_series_ts.ts", cases: out }, null, 2) + "\n")
console.log(`wrote ${file}`)
