---
name: calibration-deck
description: Use when changing Perihelion's calibration deck (which triage cards or A/B matchups are dealt, uncertainty/certainty meter, rounds, freezing, stopping).
---
# Calibration deck

## Where
- `web/lib/taste-uncertainty.ts` — evidence counts, posterior variance, expected bits, greedy batch.
- `web/components/calibration-deck.tsx` — UI + `TASTE_MATCHUPS` (4 fixed archetype pairs).
- Workspace: `tagEvidence`, `triagePicks`, `matchupPicks`, `calFrozenIds`, `calFrozenMatchups`, `calRoundSeed`, `handleCalTriage`, `handleCalMatchup`, `handleCalAlreadyRead`.

## How it works now
- Per tag: n = count of responses touching it; σ²(n) = 0.16/(1+n) (σ₀ = σₑ = 0.4).
- Card value = Σ over its probed tags of ½ln(1+σ²/σₑ²), in bits. Probed tags = matched_tags[0:3] (alphabetical, B1).
- Round of 3 chosen greedily, counting chosen tags as observed. Ties: higher match score (triage), rotation (matchups).
- Round is frozen at first answer so cards don't reshuffle.
- Certainty = mean over tags of 1 − σ/σ₀.

## Known bugs / limits
- The variance never influences how far an answer moves a weight → not a real posterior.
- B8: 'Radar' (zero nudge) counts as evidence; contradicting answers shrink σ like agreeing ones.
- B4: 4 fixed pairs, answered pairs not excluded, each repeat +0.07 → runaway to clamp.
- Tags are treated as independent; book features beyond 3 tags ignored.

## Planned direction (Phase 3, needs preference-model)
- Value = information gain on w: ½ln(1 + xᵀΣx/σ²); BALD for probit answers (Houlsby et al. 2011).
- Greedy batch with fantasised rank-one Σ updates; log-det submodular → (1−1/e) bound (Krause & Guestrin 2005).
- Generated matchups: pairs from catalogue/archetypes maximising IG of x_a − x_b; never repeat.
- Read-book duels ('which did you enjoy more?') to put ratings on one scale (Bradley–Terry / Thurstone).
- Stop when best expected gain < ~0.05 bits and say so.
- Certainty = 1 − (det Σ / det Σ₀)^(1/d).

## Test
Deterministic picks for fixed Σ; a repeated identical answer must yield diminishing change.
