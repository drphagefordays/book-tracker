/*
 * Generates data/fixtures/backlist_cases.json (plan B7): what web/lib/backlist.ts
 * and the "have you read it?" information in web/lib/calibration.ts compute on
 * fixed inputs, replayed by web/lib/backlist.test.ts and by
 * scripts/tests/test_backlist.py against the Python mirror
 * (scripts/perihelion/enrich/backlist.py: could_have_read, read_chance,
 * card_bits; schema.is_backlist).
 *
 * Regenerate after changing either side's rules:
 *   cd web && npx vite-node ../scripts/tests/fixtures/gen_backlist_cases.ts
 */
import fs from "node:fs"
import path from "node:path"
import { backlistLabel, couldHaveRead, isBacklist } from "../../../web/lib/backlist"
import { alreadyReadChance, triageCardBits } from "../../../web/lib/calibration"
import type { BookRecord, FeedbackEntry } from "../../../web/lib/types"

const root = path.resolve(__dirname, "../../..")
const TODAY = "2026-12-13"

const bk = (id: string, release_date: string, origin?: "backlist"): BookRecord =>
  ({ id, author: "A", title: id, release_date, ...(origin ? { origin } : {}) }) as BookRecord

const books: BookRecord[] = [
  bk("bl-1", "2026-03", "backlist"),
  bk("bl-2", "2026", "backlist"),
  bk("released", "2026-11-03"),
  bk("today", TODAY),
  bk("upcoming", "2027-02-16"),
  bk("partial-past", "2026-10"),
  bk("tba", ""),
]

const entry = (action: string, book_id?: string): FeedbackEntry =>
  ({ date: "2026-12-10", action, target: book_id ?? "x", ...(book_id ? { book_id } : {}) }) as FeedbackEntry

const histories: { name: string; history: FeedbackEntry[] }[] = [
  { name: "none", history: [] },
  { name: "one read", history: [entry("mark-read", "bl-1")] },
  {
    name: "mixed",
    history: [
      entry("mark-read", "bl-1"),
      entry("calibrate-pass", "bl-2"),
      entry("calibrate-must", "released"),
      entry("calibrate-radar", "upcoming"), // not eligible: upcoming
      entry("mark-read"), // no book id
      entry("boost", "bl-2"), // not a deck answer
    ],
  },
  { name: "many unread", history: Array.from({ length: 8 }, () => entry("calibrate-pass", "bl-2")) },
]

const out = {
  _about: "web/lib/backlist.ts + calibration.ts read-chance cases (plan B7); regenerate with gen_backlist_cases.ts",
  today: TODAY,
  books: books.map((b) => ({
    book: b,
    is_backlist: isBacklist(b),
    could_have_read: couldHaveRead(b, TODAY),
    could_have_read_no_today: couldHaveRead(b, null),
    label: backlistLabel(b),
  })),
  read_chance: histories.map((h) => ({ name: h.name, history: h.history, expected: alreadyReadChance(books, h.history, TODAY) })),
  card_bits: [
    [0, 0.3, 0],
    [0, 0.3, 0.25],
    [0.4, 0.1, 0.5],
    [-0.6, 0.6, 1],
    [0.1, 0, 0.25],
    [0.2, 0.05, 0.2],
  ].map(([m, v, rho]) => ({ m, v, rho, expected: triageCardBits(m, v, rho) })),
}

fs.writeFileSync(path.join(root, "data/fixtures/backlist_cases.json"), JSON.stringify(out, null, 1) + "\n")
console.log(`wrote ${out.books.length} books, ${out.read_chance.length} histories, ${out.card_bits.length} bit cases`)
