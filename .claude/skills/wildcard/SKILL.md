---
name: wildcard
description: Use when changing Perihelion's weekly wildcard (the one well-regarded book just outside the reader's usual taste).
---
# Weekly wildcard

## Where
- `web/lib/similarity.ts` `pickWildcard`, `isoWeek`, `hash01`.
- `web/components/wildcard-card.tsx` — localStorage `perihelion_wildcard_v1` (skips, this week's pick).

## How it works now
- alignment a = cosine(bookVector, tasteVector).
- target = 20th percentile of a over all books.
- Candidates: not read / reading / dnf / dismissed / cataloged / skipped.
- score = quality × exp(−½((a−target)/0.25)²) × jitter, quality = 1 + min(1, (awardScore+imprintScore)/20), jitter = 0.85 + 0.3·hash(week:id).
- `outside` = book tags with below-mean weight; reasons from honors/pedigree/imprint.

## Limits
20th percentile, width 0.25 and ±15% jitter are arbitrary; quality reuses score points; no use of uncertainty; the answer isn't fed back as targeted learning.

## Planned direction (Phase 4, needs preference-model)
wildcard = argmax over books with posterior mean < your median of P(u_b > your 75th-percentile utility). Wins by being uncertain and possibly great ('unexpected and relevant', Kaminskas & Bridge 2016). Seed with ISO week for weekly stability. Report the certainty gained from the answer.

## Test
Same week + same data → same pick; skip → next pick; pick never already read/dismissed.
