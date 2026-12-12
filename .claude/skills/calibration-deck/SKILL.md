---
name: calibration-deck
description: Use when changing Perihelion's calibration deck (which triage cards or A/B matchups are dealt, uncertainty/certainty meter, rounds, freezing, stopping).
---
# Calibration deck

## Where
- `web/lib/calibration.ts` — all deck logic, on top of the Bayesian model (`web/lib/model/`). Tests: `web/lib/calibration.test.ts`.
- `web/components/calibration-deck.tsx` — UI; `TasteMatchup` = `Matchup` (id, a, b, optional kind/prompt); non-archetype cards show `prompt`. Probe chips scale sd by the prior tag sd (`PRIOR_SD.tag / TAG_SCALE`).
- Workspace: `triagePicks` (`pickTriageRound(model, books, 3, {tiebreak: match_score})`), `matchupPicks` (`pickMatchups(model, non-muted books, ARCHETYPES, answeredPairKeys(log), 3)`), a fresh round is `[]` when `shouldStop(round).stop`; frozen rounds keep ids (`calFrozenIds`) or the `Matchup` objects (`calFrozenMatchups`) and re-describe them with `describeProbe` (+ `matchupVector`). Meter = `certainty(model)`. End-of-round deltas = learned weights (tagWeightView) now minus at round start (`calBaseline`). Answers go through `recordTriage` / `recordAlreadyRead` / `recordMatchup` with `pairRecord(m, side)`.

## How it works
- Questions are the model's own likelihoods. A triage card is ordinal probit (`TRIAGE_CUTS`, `NOISE.triage`). An A/B pick is a pairwise probit on x_a − x_b (`NOISE.pair`).
- Value = mutual information I(answer; w), computed exactly by 20-node Gauss–Hermite over u ~ N(aᵀμ, aᵀΣa) (`ordinalInfoBits`). With one cut it is BALD (Houlsby et al. 2011) without the closed-form approximation.
- Rounds: greedy under fantasised updates (Krause & Guestrin 2005). After each pick Σ becomes its expectation over the answers, Σ − κ·Σa(Σa)ᵀ with κ = Var(E[z|y])/S⁴ (`expectedShrink`, the model's ADF step averaged). μ is unchanged. Each step is O(N·d).
- Ties: within 1e-6 bits, then caller `tiebreak` (higher first), then id (triage). For matchups, archetype > catalogue > duel, then id.
- `pickTriageRound(model, books, k=3, {tiebreak, exclude})`: the pool is `isTriageCandidate` books (no signal, no reading_status, no rating, not catalogued).
- `pickMatchups(model, books, archetypes=ARCHETYPES, answered, k=3, {topN=24, exclude})`. Pools:
  - every pair of distinct archetype sides (28);
  - pairs among the topN most uncertain unread, non-dismissed books ("which next?");
  - **duels**: pairs among the topN most uncertain read or rated books ("which did you enjoy more?").

  Pairs in `answered` (`answeredPairKeys(feedback_history)`, which also resolves legacy winner-only entries) are never dealt. No side appears twice in one round.
- `pairKey` is order-independent: `book:<id>` or `arch:<title>`. `Matchup.id = "pair:" + key`. Log answers as `{action:"matchup", target: winner.title, book_id?, pair: pairRecord(m, side)}`.
- `describeProbe(model, x, kind)`: up to 4 tags with |x_i| ≥ 0.1, each with its posterior sd in slider units (as `tagWeightView`), least certain first. `bits` is the current MI. Pick probes carry the marginal round bits. `matchupVector` rebuilds x_a − x_b for frozen cards.
- `certainty(model)` = 1 − (det Σ_T / det Σ₀,T)^(1/(2d)) over tag features. This is the geometric-mean sd shrink and is clamped to [0,1].
- `shouldStop(round)`: stop when the best card is below `STOP_BITS = 0.03` bits (≈2 % sd shrink, invisible under the 0.7★ rating noise), or when the round is empty. It returns a reason string. On the prior-only catalogue the best card is worth ~0.23 bits (triage) and ~0.31 bits (matchup).

## Invariants
- No taste state here: everything is derived from `buildModel` (pure, deterministic, no clock).
- B4 is fixed: answered pairs are excluded, matchups are generated rather than drawn from 4 fixed pairs, and each pick is a probit with diminishing effect.
- B8 is fixed: Radar is the middle interval of the likelihood, so it pulls the mean toward the band and shrinks variance. Contradicting answers pull apart instead of counting as agreement.
- A round of 1,000 books takes well under 200 ms (tested).

## Known limits
- The topN cap is a heuristic: Var(u_a − u_b) ≤ (σ_a + σ_b)². A good pair whose books both have moderate variance could be missed.
- Duels treat "enjoyed more" as the same utility comparison as "rather read". There is no separate noise level for recall.
- Data is thin (~28 books, no ratings), so early rounds are driven mostly by the prior covariance.

## Test
`cd web && npx vitest run lib/calibration.test.ts` covers:
- quadrature vs a dense reference;
- BALD agreement;
- deterministic picks and tiebreaks;
- round spreading;
- B4 (no repeats, diminishing bits) and B8;
- describeProbe vs tagWeightView;
- certainty;
- stopping;
- performance at 1,000 books.
