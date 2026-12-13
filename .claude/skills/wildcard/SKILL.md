---
name: wildcard
description: Use when changing Perihelion's weekly wildcard (the one well-regarded book just outside the reader's usual taste).
---
# Weekly wildcard

One book a week from just outside the reader's orbit that the model thinks
could still turn out to be a favourite. Pure TS, read from the one preference
model (`web/lib/model`); no taste of its own. Read
`.claude/skills/perihelion-backend/SKILL.md` and `.claude/BACKEND_PLAN.md` first.

## Where
| What | Pointer |
| --- | --- |
| Pick + description (owned) | `web/lib/wildcard.ts`: `pickWildcard`, `describe` (private), `isWildcardEligible`, `wildcardRegard`, `catalogHonor`, `hasCatalogPedigree`, `WildcardPick<B>`, `Regard`, constants `TIE_EPS`, `UNSURE_FRACTION`, `OUTSIDE_MIN_PULL`, `MIN_BOOKS` |
| Private helpers | `quantile` (Hyndman–Fan type 7), `vectorOf` (`model.vectors.get(id) ?? model.featuresOf(book)`), `weekKey` (`mulberry32(fnv1a("wildcard:<week>:<id>"))()`), `isMuted` (`tier === "muted"`), `humanise` (`-` → space) |
| Tests (owned) | `web/lib/wildcard.test.ts` (24 tests) |
| Model inputs used | `lib/model`: `predict`, `wordMatch` (features.ts), `post.mean/cov/priorVariance/space` (posterior.ts) |
| Award catalogue | `AWARD_CATALOG_ENTRIES` from `web/lib/honors.ts` (= `data/award_catalog.json`: `key`, `short`, `boost`, `label`, `default_stage`) |
| UI caller (integrator owns) | `web/components/wildcard-card.tsx` `WildcardCard`; mounted in `book-radar-workspace.tsx` (~l.1491) with `books={everyScoredBook}` (all scored books, dismissed + muted included), `model={model}` (the one `buildModel`), `taste`, `todayIso` |
| Week key | `isoWeek(todayIso)` from `web/lib/similarity.ts` → `"YYYY-Www"` |
| Persistence | localStorage `perihelion_wildcard_v1` = `{week, pickId, skips[]}`, reset when the week changes (card only, not synced) |

No Python mirror exists; nothing in `scripts/` or the digest mentions the wildcard (see C8).

## How it works
Signature: `pickWildcard(model, books, week, skipped = [], onlyId?, labelOf = humanise) → WildcardPick<B> | null`.

Serendipity = unexpected AND relevant (Kaminskas & Bridge 2016, ACM TiiS 7(1)):
1. **Catalogue** = `books` with `tier !== "muted"`. Fewer than `MIN_BOOKS` = 3 → `null`
   (a median and a q75 of < 3 values mean nothing).
2. For every book: `x = vectorOf(model, b)`, `p = predict(post, x)`; `m = p.utility`
   (stars relative to r̄), `v = p.utilityVar = xᵀΣx` (epistemic only, no rating noise:
   the question is whether the book *is* top-quartile for you; the 0.8★ rating noise is
   the same for every book and would only flatten differences in model uncertainty;
   UCB/Thompson likewise use the posterior of the mean).
3. `median`, `bar` = 50th / 75th percentile of m over the catalogue (read books included:
   they are part of the orbit). Type-7 linear interpolation.
4. **Unexpected**: below = `isWildcardEligible(b)` and `m < median`.
   `isWildcardEligible`: not `reading_status` read/reading/dnf, not `rating > 0`,
   not `user_signal === "dismissed"`, not `is_cataloged`, not muted.
4b. **Well-regarded gate (H10)**: candidates = below books with `wildcardRegard(b) !== null`; if none,
   candidates = all of below (fallback; the pick then has `wellRegarded: false`). `wildcardRegard`:
   `"won"` (own honor, catalogued award key, `result === "won"`) > `"shortlist"` (catalogued nomination
   whose `stage ?? catalogue default_stage` is `shortlist` or `finalist`; longlists don't count) >
   `"pedigree"` (some `book.awards` string `wordMatch`es a catalogue entry's `boost`, `short` or `label`)
   > null. A gate, not a score: the model's quality still ranks inside the pool. Why external evidence,
   not "predicted quality above a bar": below-median candidates are already "probably not for you" by
   the model, so a model-based regard test would be circular; awards are independent of the reader's
   events, but measure critical regard rather than enjoyment (Kovács & Sharkey 2014, ASQ 59(1)), hence
   gate only.
5. **Relevant**: `quality = P(u > bar) = Φ((m − bar)/√v)`; if `v ≤ 1e-12`, `m > bar ? 1 : 0`.
   Probability of improvement (Kushner 1964, J. Basic Eng. 86(1)) with the incumbent at
   your top quartile; optimism under uncertainty (Auer et al. 2002). Since m < median ≤ bar,
   quality < ½ always.
6. **Choose** among candidates (the gated pool) not in `skipped`: `best = max quality`; tied = quality ≥
   best − `TIE_EPS` (0.01: below what the ADF posterior with hand-set prior sds can
   resolve); sort tied by `weekKey(week, id)` then id; take the first. This also rotates the
   pick across weeks when nothing has been learned.
7. **All candidates skipped**: round-robin within the same pool (never spills into unregarded books while a regarded one exists), smallest `skipped.lastIndexOf(id)` first (ties by
   id), so "Another" never dead-ends.
8. **`onlyId`** (kept pick): returns that book if it is in `books`, eligible and not in
   `skipped`, **ignoring the median and the regard gate** (so a pick holds all week even if taste moved it up);
   otherwise `null`. The card then falls back to a fresh pick.
9. No candidate (and no onlyId hit) → `null`.

`describe` fills the `WildcardPick` (loop over `post.space.tags` with `x_i ≠ 0`, i = `index["tag:"+t]`, w_i = `post.mean[i]`):
- `alignment` = cos(x_tags, w_tags) ∈ [−1, 1] (‖w‖ over *all* tags, numerator/‖x‖ over the book's
  tags); 0 if either norm is 0. Tag means are already centred on the mean slider weight.
  Honors, tier, imprint, embeddings excluded (not part of an "orbit").
- `outside` = tags with `w_i·x_i ≤ −OUTSIDE_MIN_PULL` (0.025★ = one slider notch 0.05 × TAG_SCALE 0.5),
  most negative first, ties by key.
- `unsureAbout` = tag maximising share `x_i·(Σx)_i` (shares sum to v) among tags whose
  `cov[i][i] ≥ UNSURE_FRACTION·priorVariance[i]` (0.5: evidence not yet worth one prior's
  precision); `null` unless that share > 0.
- `reasons` (in order): "Award winner" if `catalogHonor` = won, else "Award nominee" if it is
  shortlist (catalogued, stage ≥ shortlist); "Award-winning author" if `hasCatalogPedigree`; "`<imprint>` imprint" if
  `x[index.imprint] > 0`; "The radar is unsure about `<labelOf(tag)>`" if `unsureAbout`.
- `utility` = m, `utilitySd` = √v, `median`, `bar`, `quality`, `regard` = `wildcardRegard(book)`,
  `wellRegarded` = `regard !== null`.

`learningBits` / `wildcardLearningValue` were removed (H10): they measured a keep/dismiss answer the
card never collects. "Another" is deliberately **not** a signal: a skip says "not this one now" (known
already, not in the mood, cover), not "I'd enjoy it less", and principle 2 would need a likelihood with a
noise level we have no data to calibrate; implicit negative feedback of this kind is notoriously
low-confidence (Hu, Koren & Volinsky 2008, ICDM; Joachims et al. 2005, SIGIR). The real answer still
arrives through the dossier's boost/dismiss, which already has its likelihood.

### What the card does with it (`wildcard-card.tsx`)
- `kept = pickWildcard(model, books, week, skips, pickId, labelOf) ?? pickWildcard(model, books, week, skips, undefined, labelOf)`;
  `labelOf = t => taste.tag_weights[t]?.label ?? t`. A new pick id is written back to storage.
- "Another" appends the current id to `skips` and clears `pickId`. "Open dossier" calls `onOpen`.
- Shows only `alignment` ("fit ±0.xx"), the first two `outside` tags, and `reasons`. `quality`,
  `utility`, `utilitySd`, `median`, `bar`, `regard`, `wellRegarded` are computed but not displayed.
  If it ever shows a prediction, use `formatPrediction(book.prediction)` (stars ± sd, G1), never points
  or `quality`.

## Invariants (tested unless noted)
- A fresh pick always has `m < median` (hence never top quartile, `quality < 0.5`), even if its v is huge.
- Same model + books + week + skips → same pick (no clock, no unseeded randomness).
- Exact ties rotate across weeks and are stable within a week.
- Never returns read / reading / dnf / rated / dismissed / cataloged / muted books, also via `onlyId`.
- Each skip moves to a not-yet-skipped book; once all are skipped, least-recently-skipped first.
- `alignment ∈ [−1, 1]`; every `outside` key is a tag in the space.
- While any eligible below-median book is regarded, fresh picks and the whole skip walk stay regarded;
  otherwise the fallback pick says `wellRegarded: false`.
- Award reasons only for catalogued awards; "Award nominee" only from shortlist/finalist (or a
  catalogue default_stage of those) up; word match, not substring ("Hugoesque" ≠ Hugo).
- Pure: no mutation of inputs (not explicitly tested).

## Test
```
cd /home/user/wt/<name>/web   # or the repo's web/
npx vitest run lib/wildcard.test.ts
npx next typegen && npx tsc --noEmit && npx eslint lib/wildcard.ts lib/wildcard.test.ts
```
Cases: real-catalogue determinism, below-median + skip walk + cycling, next-best on skip, six
exclusions (fresh and via `onlyId`), `onlyId` holds an above-median book and drops a skipped
one, reasons/unsure label, synthetic rule tests (uncertain beats certain at equal mean, never
top quartile even at v = 4, weekly tie rotation over 12 weeks, null for < 3 books and for
nothing eligible below median), H10 gate (regarded beats higher-quality unregarded, skip cycles in the
regarded pool, fallback with `wellRegarded: false`, kept unregarded pick held), catalogue-only reasons
(uncatalogued pedigree/win/nomination, longlist, default_stage, word match), `wildcardRegard` order,
real-data pick regarded across the skip walk. Tests use
fixed `TODAY = "2026-12-12"`, `WEEK = "2026-W50"` and the real `data/*.json`; the synthetic
`Posterior` must set `ratingMean`, `ratingSum`, `ratingCount`.

## Thin data (honest limits)
Probe on main (28 books, no ratings, 2026-W50): median 0.678★, bar 0.837★, but candidate
sd ≈ 0.5–0.72★. The median–bar gap (0.16★) is a quarter of one sd, so quality is driven
almost entirely by "closest below the median with the largest v": the first pick sat only
0.012★ below the median (quality 0.405). With this spread "unexpected" means "barely below
average", not "outside the orbit"; the `outside` list is often empty for such picks.
- Quantiles of ~28 values move with every added book; P differences of a point or two are
  within the approximation error of ADF and guessed prior sds (hence `TIE_EPS`).
- With no new events the posterior is fixed, so week-to-week change comes only from near-tie
  rotation; a reader who ignores the card sees similar picks.
- Gate on main (W50): 13 eligible books below the median, 9 regarded (all via author pedigree; 18 of
  28 books overall). The pick (Watts, Fold Catastrophes) is the same with or without the gate; the gate
  changes the skip walk. Book-level `awards` is inconsistent for some authors (one Tchaikovsky title has
  none while his others list Clarke): that is a data-layer/awards gap, not handled here.

## Pitfalls
- **Pass all scored books** (dismissed and muted included) so the median is over the whole
  orbit; filtering to visible books shifts median/bar. Pass `ScoredBook`s so `tier` is the
  author's *current* tier (raw `BookRecord.tier` can be stale and muted would leak in).
- **Same model as the books.** `vectorOf` silently falls back to `featuresOf` for ids absent
  from `model.vectors`; a model built over a different book list still "works" but is wrong.
- **`onlyId` ignores the median by design.** Don't "fix" it: the week's pick must not jump
  while the reader moves sliders. Eligibility and skips still apply.
- **`skipped` order matters** (oldest first): the round-robin uses `lastIndexOf`.
- **Tag features are fractional** (own tags 0.8^i, +0.35 author tags, ½ hand + ½ `tag_probs`),
  so `outside` and `alignment` are not "has tag"; a weakly tagged book can miss the 0.025★ cut.
- **Quality is P(u > bar) of utility, not P(≥4★)**: don't compare it with `match_score`/`pLike`.
- **Catalogue vs `taste.award_boosts`**: regard reads the catalogue (`boost`/`short`/`label`), the
  pedigree feature reads `award_boosts` keys. They name the same awards today; a boost key with no
  catalogue entry would score but not count as regard. Add awards to `data/award_catalog.json`.
- **`onlyId` ignores the gate**: a pick kept from before H10 (or whose honor was withdrawn) holds for the
  week with `wellRegarded: false`.
- **Python parity**: none today. Anything that makes the scan compute the pick (C8) must mirror
  `quantile`, `weekKey` (fnv1a + mulberry32 exactly), `TIE_EPS`, and the round-robin, and add a
  shared fixture.
- Changing `TAG_SCALE` should change `OUTSIDE_MIN_PULL` (0.05 × TAG_SCALE).
- Don't add a private taste notion (e.g. cosine to sliders): perihelion-backend principle 1.

## Open items (BACKEND_PLAN.md)
- **C8** (scanner-feeds + wildcard, todo): digest shows the week's wildcard; needs a Python mirror
  of `pickWildcard` (now including `wildcardRegard` and the catalogue word match) or the app writing the
  week's pick on sync.
- **H10** (done pending merge): regard gate, catalogue-only award reasons, `learningBits` dropped.
- **G1** (done): if the card ever shows a prediction, use `formatPrediction` (stars ± sd), not points.
- **F2/F6** (todo): child-theme features `theme:<key>` will enter x; decide whether `alignment`,
  `outside` and `unsureAbout` read them (today they read `space.tags` only).
- **F5** (todo): discovery's "frontier" slot overlaps the wildcard's job (uncertain, off-orbit);
  keep the two from showing the same book in one week.
- **A8a** (done PR #19): stale 0.7★ noise comment fixed (now 0.8★, `NOISE.rating`).
- By design (H10): "Another" records nothing; keep/dismiss arrives only as an ordinary boost/dismiss
  from the dossier.
