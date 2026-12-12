/*
 * The four hand-written A/B archetype pairs (moved here from calibration.ts
 * so the model can default to them without importing the deck, which
 * imports the model). Legacy A/B log entries name only the winner and are
 * resolved against these pairs (deriveObservations' `legacyPairs`), so the
 * titles and tags must never change. Mirrored as LEGACY_PAIRS in
 * scripts/perihelion/model.py; scripts/tests/fixtures/score_books_ts.json
 * carries a dump of LEGACY_PAIRS so pytest checks the two are equal.
 *
 * calibration.ts re-exports ARCHETYPES and LEGACY_PAIRS (import them from there in UI code).
 */
import type { ArchetypePair } from "./posterior"

export interface ArchetypeSide {
  title: string
  /** Who writes it, for the card. */
  sub: string
  tags: string[]
}

export interface ArchetypeMatchup {
  id: string
  a: ArchetypeSide
  b: ArchetypeSide
}

export const ARCHETYPES: ArchetypeMatchup[] = [
  {
    id: "vs-1",
    a: { title: "Deep-Time Megastructures", sub: "Reynolds · Baxter · Egan", tags: ["hard-sf", "cosmology", "space-opera"] },
    b: { title: "Imperial Diplomatic Intrigue", sub: "Martine · Leckie · Older", tags: ["political-imperial-sf", "space-opera"] },
  },
  {
    id: "vs-2",
    a: { title: "Radical Alien Cognition", sub: "Tchaikovsky · Watts · Nayler", tags: ["alien-biology-uplift", "first-contact", "hard-sf"] },
    b: { title: "Humanist Found-Family SF", sub: "Chambers · Wells · Scalzi", tags: ["cozy-humanist-sf", "first-contact"] },
  },
  {
    id: "vs-3",
    a: { title: "Climate & Planetary Systems", sub: "Robinson · Bacigalupi · McDonald", tags: ["climate-sf", "near-future-tech"] },
    b: { title: "Post-Human AI & Infosec", sub: "Stephenson · Doctorow · Hamilton", tags: ["post-human-ai", "near-future-tech"] },
  },
  {
    id: "vs-4",
    a: { title: "Widescreen Space Opera", sub: "Hamilton · Corey · Ruocchio", tags: ["space-opera", "cosmology"] },
    b: { title: "Hard Engineering & Ideas", sub: "Weir · Chiang · Stephenson", tags: ["hard-sf", "speculative-history"] },
  },
]

/** ARCHETYPES in the shape buildModel's `legacyPairs` expects (its default when omitted). */
export const LEGACY_PAIRS: ArchetypePair[] = ARCHETYPES.map((m) => ({
  a: { title: m.a.title, tags: m.a.tags.slice() },
  b: { title: m.b.title, tags: m.b.tags.slice() },
}))
