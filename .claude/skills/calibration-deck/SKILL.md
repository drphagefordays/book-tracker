---
name: calibration-deck
description: Use when changing Perihelion's calibration deck (which triage cards or A/B matchups are dealt, uncertainty/certainty meter, rounds, freezing, stopping).
---
# Calibration deck

## Where
- `web/lib/calibration.ts` — all deck logic, on top of the Bayesian model (`web/lib/model/`). Tests: `web/lib/calibration.test.ts`.
- `ARCHETYPES` / `LEGACY_PAIRS` live in `web/lib/model/archetypes.ts` (the model defaults `legacyPairs` to them; model.py mirrors them) and are re-exported from `calibration.ts`.
- `web/components/calibration-deck.tsx` — UI; `TasteMatchup` = `Matchup` (id, a, b, optional kind/prompt); non-archetype cards show `prompt`. Probe chips scale sd by the prior tag sd (`PRIOR_SD.tag / TAG_SCALE`).
- Workspace: `triagePicks` (`pickTriageRound(model, books, 3, {tiebreak: match_score, readChance})`, `readChance = readChanceOf(booksData.books, feedback_history, todayIso)`; frozen triage cards re-described with `triageProbe(model, x, readChance(b))`), `matchupPicks` (`pickMatchups(model, non-muted books, ARCHETYPES, answeredPairKeys(log), 3)`), a fresh round is `[]` when `shouldStop(round).stop`; frozen rounds keep ids (`calFrozenIds`) or the `Matchup` objects (`calFrozenMatchups`) and re-describe them with `describeProbe` (+ `matchupVector`); frozen matchups should use `matchupProbe(model, m)` (right noise) — see Wiring below. Meter = `certainty(model)`. End-of-round deltas = learned weights (tagWeightView) now minus at round start (`calBaseline`). Answers go through `recordTriage` / `recordAlreadyRead` / `recordMatchup` with `pairRecord(m, side)`.

## How it works
- Questions are the model's own likelihoods. A triage card is ordinal probit (`TRIAGE_CUTS`, `NOISE.triage`). An A/B pick is a pairwise probit on x_a − x_b with noise `pairNoiseSd(k)`, k = sides that are catalogue books (archetype pairs 0.8★, catalogue and duel pairs √(0.8² + 2·0.28) ≈ 1.10★: each book adds its own residual appeal, `BOOK_RESIDUAL`). Each candidate carries its noise (`Candidate.s`); `questionBits`/`describeProbe` take an optional `s`; `matchupNoise(model, m)` and `matchupProbe(model, m)` give it for a dealt card.
- Value = mutual information I(answer; w), computed exactly by 20-node Gauss–Hermite over u ~ N(aᵀμ, aᵀΣa) (`ordinalInfoBits`). With one cut it is BALD (Houlsby et al. 2011) without the closed-form approximation.
- Rounds: greedy under fantasised updates. The (1 − 1/e) bound of Krause & Guestrin (2005) holds for exact MI with observations conditionally independent given w; under the ADF/Gaussian fantasy used here it holds only approximately. After each pick Σ becomes its expectation over the answers, Σ − κ·Σa(Σa)ᵀ with κ = Var(E[z|y])/S⁴ (`expectedShrink`, the model's ADF step averaged). μ is unchanged. Each step is O(N·d).
- Ties: within 1e-6 bits, then caller `tiebreak` (higher first), then id (triage). For matchups, archetype > catalogue > duel, then id.
- `pickTriageRound(model, books, k=3, {tiebreak, exclude})`: the pool is `isTriageCandidate` books (no signal, no reading_status, no rating, not catalogued).
- `pickMatchups(model, books, archetypes=ARCHETYPES, answered, k=3, {topN=24, exclude})`. Pools:
  - every pair of distinct archetype sides (28);
  - pairs among the topN most uncertain unread, non-dismissed books ("which next?");
  - **duels**: pairs among the topN most uncertain read or rated books ("which did you enjoy more?"), only where the ratings leave the order open: equal ratings or at least one side read but unrated (`duelAllowed`; the pool is pre-filtered by `duelPool` so the topN cut is not wasted). The model drops answers between two books with different ratings (they would re-observe both books' residuals), so dealing them would waste the reader's attention.

  Pairs in `answered` (`answeredPairKeys(feedback_history)`, which also resolves legacy winner-only entries) are never dealt. No side appears twice in one round.
- `pairKey` is order-independent: `book:<id>` or `arch:<title>`. `Matchup.id = "pair:" + key`. Log answers as `{action:"matchup", target: winner.title, book_id?, pair: pairRecord(m, side)}`.
- `describeProbe(model, x, kind)`: up to 4 tags with |x_i| ≥ 0.1, each with its posterior sd in slider units (as `tagWeightView`), least certain first. `bits` is the current MI. Pick probes carry the marginal round bits. `matchupVector` rebuilds x_a − x_b for frozen cards.
- `certainty(model)` = 1 − (det Σ_T / det Σ₀,T)^(1/(2d)) over tag features. This is the geometric-mean sd shrink and is clamped to [0,1].
- `shouldStop(round)`: stop when the best card is below `STOP_BITS = 0.03` bits (≈2 % sd shrink, invisible under the 0.8★ rating noise), or when the round is empty. It returns a reason string. On the prior-only catalogue the best card is worth ~0.19 bits (triage) and ~0.21 bits (matchup, a catalogue pair).

- **"Have you read it?" cards (B7)**: a triage card about a book that `couldHaveRead` (lib/backlist.ts: `origin: "backlist"`, or a full release date ≤ today) can come back as "Already read" → rate prompt. With R (read) independent of w, I = ρ·I_rating + (1−ρ)·I_triage (`triageCardBits`; `ratingInfoBits(v)` = ½log₂(1 + v/0.8²)); the fantasy shrink is the same mixture (ρ/(v+0.8²) + (1−ρ)κ_triage). ρ = `alreadyReadChance(books, history, today)`: Beta(`READ_PRIOR` 1, 3) posterior mean from deck answers on eligible books (`mark-read` vs `calibrate-*`); `readChanceOf` returns ρ for eligible books, 0 otherwise. Without `readChance` every card is plain triage (old behaviour). Backlist books are ordinary catalogue books for matchups: unread ones join catalogue pairs, read ones duels. The weekly backlist sweep (weekly-enrichment `backlist.py`) ranks which books to add by the same quantity (Python mirror, parity fixture `data/fixtures/backlist_cases.json`).

## Invariants
- No taste state here: everything is derived from `buildModel` (pure, deterministic, no clock).
- B4 is fixed: answered pairs are excluded, matchups are generated rather than drawn from 4 fixed pairs, and each pick is a probit with diminishing effect.
- B8 is fixed: Radar is the middle interval of the likelihood, so it pulls the mean toward the band and shrinks variance. Contradicting answers pull apart instead of counting as agreement.
- A round of 1,000 books takes well under 200 ms (tested).

## Known limits
- R ⟂ w is optimistic: readers read what they expect to like, so "Already read" answers are themselves weak taste evidence the model does not use; ρ only matters once it is large.
- The topN cap is a heuristic: Var(u_a − u_b) ≤ (σ_a + σ_b)². A good pair whose books both have moderate variance could be missed.
- Duels treat "enjoyed more" as the same utility comparison as "rather read". There is no separate noise level for recall (only the book-residual term).
- Frozen matchup cards are re-described by the workspace with `describeProbe(model, matchupVector(model, m), "pair")`, i.e. archetype noise, until it switches to `matchupProbe(model, m)` (integrator wiring).
- Data is thin (~28 books, no ratings), so early rounds are driven mostly by the prior covariance.

## Pitfalls (do not break)
- Score a pair with the noise the model will apply (`pairNoiseSd` of its book sides), or catalogue/duel cards are overvalued against archetypes.
- Never deal a duel the model will drop (two rated books with different ratings).
- `LEGACY_PAIRS` titles/tags resolve old log entries: never edit them.

## Test
- `cd web && npx vitest run lib/backlist.test.ts`: TS side of the backlist parity fixture, read-chance prior and updates, mixture bits, backlist books preferred for triage, frozen `triageProbe` = pick bits, spreading/stopping with backlist books, backlist books in catalogue pairs and duels.
`cd web && npx vitest run lib/calibration.test.ts` covers:
- quadrature vs a dense reference;
- BALD agreement;
- deterministic picks and tiebreaks;
- round spreading;
- B4 (no repeats, diminishing bits) and B8;
- describeProbe vs tagWeightView;
- pair noise per kind (`matchupNoise`, `matchupProbe`), book-side noise lowers bits;
- duel eligibility (ties and unrated read books only);
- certainty;
- stopping;
- performance at 1,000 books.
