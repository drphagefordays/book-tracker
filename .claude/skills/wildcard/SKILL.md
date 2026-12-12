---
name: wildcard
description: Use when changing Perihelion's weekly wildcard (the one well-regarded book just outside the reader's usual taste).
---
# Weekly wildcard

## Where
- `web/lib/wildcard.ts` — `pickWildcard`, `wildcardLearningValue`, `isWildcardEligible`, `WildcardPick` (owned here). Tests: `web/lib/wildcard.test.ts`.
- `web/components/wildcard-card.tsx` renders it; localStorage `perihelion_wildcard_v1` keeps this week's pick and skips.
- Legacy `pickWildcard` in `web/lib/similarity.ts` (cosine + jitter) is still what the card calls until the integrator rewires it; then discovery can delete it.

## How it works
`pickWildcard(model, books, week, skipped = [], onlyId?, labelOf?)`, with `model` from `buildModel` (lib/model).
- Catalogue = non-muted `books`. m_b, v_b = posterior mean and variance of utility (`predict`; v excludes rating noise: we ask whether the book *is* top-quartile for you, and constant irreducible noise would only blur differences in model uncertainty).
- median, bar = 50th / 75th percentile of m over the catalogue (Hyndman–Fan type 7).
- Candidates: `isWildcardEligible` (not read / reading / dnf / rated / dismissed / cataloged / muted), m_b < median, not skipped.
- quality = P(u_b > bar) = Φ((m_b − bar)/√v_b) (probability of improvement, Kushner 1964; serendipity = unexpected + relevant, Kaminskas & Bridge 2016). Pick argmax; books within `TIE_EPS` = 0.01 of the best are tied and chosen by `mulberry32(fnv1a("wildcard:<week>:<id>"))`.
- `onlyId`: re-describes the kept pick if still eligible and not skipped (ignores the median, so the pick holds all week).
- All candidates skipped: cycles round-robin, least recently skipped first. Fewer than 3 books, or nothing eligible below the median: null.
- Fields: `alignment` = cosine(book's tag features, posterior tag means) in [−1, 1]; `outside` = tag keys with μᵢxᵢ ≤ −0.025★ (one slider notch), most negative first; `reasons` = Award winner/nominee, Award-winning author, `<imprint> imprint` (imprint feature > 0), "The radar is unsure about <label>" (tag with the largest share xᵢ(Σx)ᵢ of v_b whose posterior variance is still ≥ ½ its prior); plus `utility`, `utilitySd`, `median`, `bar`, `unsureAbout`, `learningBits`.
- `wildcardLearningValue(model, book)`: BALD bits (active.ts) of a keep/dismiss answer, boost/dismiss probit cuts merged at 0.05, noise `NOISE.signal`.

## Invariants
Never picks a book with mean ≥ median (so never top quartile). Same model + week + skips → same pick. Pure; no clock.

## Limits
With no new events the posterior doesn't change, so the pick changes between weeks only among near-ties; a reader who ignores the card sees similar picks. The answer isn't yet logged as its own signal (it arrives as an ordinary boost/dismiss).

## Test
`cd web && npx vitest run lib/wildcard.test.ts` — weekly determinism, skip order and cycling, exclusions (read/reading/dnf/dismissed/cataloged/muted), uncertain-over-certain at equal mean, never top-quartile, tie rotation, null edge cases, learning value.
