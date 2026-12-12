---
name: preference-model
description: Use when changing how Perihelion scores or ranks a book for the reader (match score, ScoreBreakdown, tag weights, features, triggers_email) or when building the planned Bayesian preference model.
---
# Preference model (Bayesian, one reader)

## Where
- `web/lib/model/` — `math.ts` (erfc/erfcx fit, robust `truncatedMoments`, PRNG), `features.ts`
  (feature space, `featureVector`, `definingTags`), `posterior.ts` (prior, `deriveObservations`,
  `updateLinear`, `replayModel`/`buildModel`, `predict`, `tagWeightView`, `savePosterior`),
  `active.ts` (BALD, greedy batches), `evaluate.ts` (prequential evaluation).
- `scripts/perihelion/model.py` — line-for-line snake_case mirror (no active/evaluate). Award
  boost lookup isolated in `award_boost_of()` (reads `scripts/award_catalog.py`).
  `predict_saved()` scores with the posterior the app saves in `taste.model`.
- `data/fixtures/model_golden.json` — parity fixture; written by `lib/model/golden.test.ts`.
- `legacyScoreBook` (old additive score) remains in `web/lib/scoring.ts` for evaluation only; the app and the scan score with the model.

## How it works
- u_b = wᵀx_b in stars relative to r̄; w ~ N(μ₀, Σ₀). Predicted stars r̄ + μᵀx,
  sd = √(xᵀΣx + 0.8²), pLike = P(rating ≥ 3.75).
- Prior: tag means = 0.5·(slider − mean slider); sliders = `sliderWeights(taste)` =
  tag_weights minus every non-`tune` entry's legacy `deltas` (old event nudges would
  otherwise count twice). Non-tag means/sds in `PRIOR_MEAN`/`PRIOR_SD` (justified in comments).
- r̄ is causal: shrunk mean (3.8, 3 pseudo-ratings) of ratings replayed so far; when it moves
  the bias weight moves the other way, so predictions are unchanged and replay state after
  event k == replay of events 1…k.
- Signals (noise sd, stars): rating Gaussian 0.8; triage ordinal probit 1.0 with cuts −0.25/0.35;
  boost >0.2 and dismiss <−0.1 at 1.2; DNF <0 at 1.2+1.2·progress (0.3 if pages unknown);
  A/B pair probit on x_a − x_b at 0.8. Drift Σ += prior var/730 per day.
- `deriveObservations` rules: book state is authoritative, log gives dates. One observation per
  book; an outcome (rating, else DNF) supersedes triage/boost/dismiss. liked → newer of
  `calibrate-must` vs `boost`; dismissed → newer of `calibrate-pass` vs `dismiss` (same day:
  lower index in the newest-first log is newer). `seen` on an unread book → radar. Legacy
  `matchup` entries are matched to `legacyPairs` via the adjacent `matchup-soften` (loser).
- Numerics: Mills ratio via erfcx (no underflow), asymptotic series past 10 sds, two-sided tails
  computed relative to φ(a); symmetric rank-one downdate, vz ≥ 1e-6·v keeps Σ PD, diag floor,
  non-finite inputs skipped; NaN/null features become 0.
- `prequential(inp, {baseline, resamples, seed, k})` (Dawid 1984): predicts each rating before
  applying it; log-loss, Brier (P≥4★), RMSE, nDCG@10 (gain 2^r−1) with seeded percentile
  bootstrap 95% CIs and paired model − baseline CIs. `constantBaseline()` is the floor to beat.

## Invariants
- Same inputs → same numbers in TS and Python (≤1e-9; currently ~1e-17). Change both files,
  then `cd web && UPDATE_GOLDEN=1 npx vitest run lib/model/golden.test.ts` and rerun pytest.
- No current date anywhere in the model or tests; callers pass `today`.
- String ordering uses code units, not `localeCompare` (Python parity).

## Tests
- `cd web && npx vitest run lib/model` (model, golden, evaluate).
- `python3 -m pytest scripts/tests/test_model_parity.py -q`.

## Open / not yet wired
- The workspace is wired: it builds the model per state change, scores with `scoreBooks`, records
  events with `book_id`/`pair` (radar answers included) and never nudges `tag_weights`. Still to do:
  confirm on real browser data that the model beats `legacyScoreBook` in `prequential` (CI excluding 0).
- DNF threshold (u < 0) and progress-noise direction are judgment calls with no data yet.
