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
| Pick + description (owned) | `web/lib/wildcard.ts`: `pickWildcard`, `describe` (private), `isWildcardEligible`, `wildcardLearningValue`, `WildcardPick<B>`, constants `TIE_EPS`, `UNSURE_FRACTION`, `OUTSIDE_MIN_PULL`, `MIN_BOOKS` |
| Private helpers | `quantile` (Hyndman–Fan type 7), `vectorOf` (`model.vectors.get(id) ?? model.featuresOf(book)`), `weekKey` (`mulberry32(fnv1a("wildcard:<week>:<id>"))()`), `isMuted` (`tier === "muted"`), `humanise` (`-` → space) |
| Tests (owned) | `web/lib/wildcard.test.ts` (17 tests) |
| Model inputs used | `lib/model`: `predict`, `baldBits` (active.ts), `NOISE.signal` = 1.2, `BOOST_ABOVE` = 0.2, `DISMISS_BELOW` = −0.1, `post.mean/cov/priorVariance/space` (posterior.ts) |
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
4. **Unexpected**: candidates = `isWildcardEligible(b)` and `m < median`.
   `isWildcardEligible`: not `reading_status` read/reading/dnf, not `rating > 0`,
   not `user_signal === "dismissed"`, not `is_cataloged`, not muted.
5. **Relevant**: `quality = P(u > bar) = Φ((m − bar)/√v)`; if `v ≤ 1e-12`, `m > bar ? 1 : 0`.
   Probability of improvement (Kushner 1964, J. Basic Eng. 86(1)) with the incumbent at
   your top quartile; optimism under uncertainty (Auer et al. 2002). Since m < median ≤ bar,
   quality < ½ always.
6. **Choose** among candidates not in `skipped`: `best = max quality`; tied = quality ≥
   best − `TIE_EPS` (0.01: below what the ADF posterior with hand-set prior sds can
   resolve); sort tied by `weekKey(week, id)` then id; take the first. This also rotates the
   pick across weeks when nothing has been learned.
7. **All candidates skipped**: round-robin, smallest `skipped.lastIndexOf(id)` first (ties by
   id), so "Another" never dead-ends.
8. **`onlyId`** (kept pick): returns that book if it is in `books`, eligible and not in
   `skipped`, **ignoring the median** (so a pick holds all week even if taste moved it up);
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
- `reasons` (in order): "Award winner" if any own honor `result === "won"`, else "Award nominee"
  if any honor; "Award-winning author" if `book.awards` non-empty; "`<imprint>` imprint" if
  `x[index.imprint] > 0`; "The radar is unsure about `<labelOf(tag)>`" if `unsureAbout`.
- `utility` = m, `utilitySd` = √v, `median`, `bar`, `quality`, `learningBits`.

`wildcardLearningValue(model, book)` = `baldBits(μᵀx − cut, max(0, xᵀΣx), NOISE.signal)` with
`cut = (BOOST_ABOVE + DISMISS_BELOW)/2 = 0.05`: BALD (Houlsby et al. 2011) of one keep/dismiss
probit answer, the two cuts merged so the closed form applies. 0 when v = 0.

### What the card does with it (`wildcard-card.tsx`)
- `kept = pickWildcard(model, books, week, skips, pickId, labelOf) ?? pickWildcard(model, books, week, skips, undefined, labelOf)`;
  `labelOf = t => taste.tag_weights[t]?.label ?? t`. A new pick id is written back to storage.
- "Another" appends the current id to `skips` and clears `pickId`. "Open dossier" calls `onOpen`.
- Shows only `alignment` ("fit ±0.xx"), the first two `outside` tags, and `reasons`. `quality`,
  `utility`, `utilitySd`, `median`, `bar`, `learningBits` are computed but not displayed.

## Invariants (tested unless noted)
- A fresh pick always has `m < median` (hence never top quartile, `quality < 0.5`), even if its v is huge.
- Same model + books + week + skips → same pick (no clock, no unseeded randomness).
- Exact ties rotate across weeks and are stable within a week.
- Never returns read / reading / dnf / rated / dismissed / cataloged / muted books, also via `onlyId`.
- Each skip moves to a not-yet-skipped book; once all are skipped, least-recently-skipped first.
- `alignment ∈ [−1, 1]`; every `outside` key is a tag in the space.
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
nothing eligible below median), `wildcardLearningValue` ordering and zero at v = 0. Tests use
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
- `learningBits` (~0.07–0.12 bits here) models a keep/dismiss answer the card does not collect.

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
- **"Award-winning author"** fires on any `book.awards` string, even one the award catalogue
  doesn't know (pedigree feature 0); "Award nominee" covers longlists too.
- **Python parity**: none today. Anything that makes the scan compute the pick (C8) must mirror
  `quantile`, `weekKey` (fnv1a + mulberry32 exactly), `TIE_EPS`, and the round-robin, and add a
  shared fixture.
- Changing `NOISE.signal`, `BOOST_ABOVE` or `DISMISS_BELOW` in posterior.ts changes
  `learningBits` silently; changing `TAG_SCALE` should change `OUTSIDE_MIN_PULL` (0.05 × TAG_SCALE).
- Don't add a private taste notion (e.g. cosine to sliders): perihelion-backend principle 1.

## Open items (BACKEND_PLAN.md)
- **C8** (scanner-feeds + wildcard, todo): digest shows the week's wildcard; needs a Python mirror
  of `pickWildcard` or the app writing the week's pick on sync.
- **G1** (todo): if the card ever shows a prediction, use `formatPrediction` (stars ± sd), not points.
- **F2/F6** (todo): child-theme features `theme:<key>` will enter x; decide whether `alignment`,
  `outside` and `unsureAbout` read them (today they read `space.tags` only).
- **F5** (todo): discovery's "frontier" slot overlaps the wildcard's job (uncertain, off-orbit);
  keep the two from showing the same book in one week.
- **A8a** (done PR #19): stale 0.7★ noise comment fixed (now 0.8★, `NOISE.rating`).
- Not in the plan: the wildcard response is not logged as its own signal (keep/skip arrives only
  as an ordinary boost/dismiss from the dossier; "Another" records nothing).
