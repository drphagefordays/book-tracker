---
name: preference-model
description: Use when changing how Perihelion scores or ranks a book for the reader (match score, ScoreBreakdown, tag weights, features, triggers_email) or when building the planned Bayesian preference model.
---
# Preference model (Bayesian, one reader)

## Where
- `web/lib/model/`
  - `math.ts`: erfc/erfcx fit, robust `truncatedMoments`, PRNG, `fnv1a`.
  - `features.ts`: feature space, `featureVector`, `definingTags`, `finishedSeries(books, before?)`.
  - `posterior.ts`: prior (`sliderWeights`, `referenceTagWeight`, `BASE_TAGS`), noise (`NOISE`,
    `RATING_INCONSISTENCY`, `BOOK_RESIDUAL`, `pairNoiseSd`), `deriveObservations`, `updateLinear`,
    `replayModel`/`buildModel`, `predict`, `tagWeightView`, `fingerprint`/`fingerprintText`, `savePosterior`.
  - `themes.ts`: open theme vocabulary (plan F): `resolveThemes`, `themeDecisionEntry`, `coOccurrenceParent` (see the themes skill).
  - `archetypes.ts`: `ARCHETYPES` (the deck's four A/B pairs) and `LEGACY_PAIRS`. Re-exported by `lib/calibration.ts`.
  - `asof.ts`: point-in-time views for evaluation (`sliderTasteAt`, `tasteAsOf`, `authorsAsOf`, `honorsAsOf`,
    `candidateAsOf`, `pointInTimeFeatures`, `unreplayableTierMoves`).
  - `active.ts`: BALD and greedy batches.
  - `evaluate.ts`: `prequential` (causal by default), `constantBaseline`, `calibratedScoreBaseline`, `formatReport`,
    `reliabilityTable` / `wilsonInterval` / `expectedCalibrationError` / `formatReliability` (A8e).
- `web/scripts/evaluate-model.ts`: CLI, `cd web && npm run evaluate -- [export.json | data-dir] [--json] [--resamples N] [--seed S] [--non-causal]`.
  It reads an app profile export (`{authorsData, tasteData, booksData}`, validated by `parseSnapshot`) or a
  data dir (default `data/`). It compares the model with `legacyScoreBook` (recalibrated online) and with
  the constant baseline, and prints each metric with its bootstrap CI and the paired model − baseline CI.
- `scripts/perihelion/model.py`: line-for-line snake_case mirror (no active/evaluate/asof).
  - It also holds `LEGACY_PAIRS`, `BASE_TAGS`, `pair_noise_sd`, `book_sides_of`, `fingerprint(model)` and `fingerprint_text`.
  - `award_boost_of()` reads `scripts/award_catalog.py`.
  - `predict_saved()` scores with the posterior the app saves in `taste.model`.
- `data/fixtures/model_golden.json`: parity fixture, written by `lib/model/golden.test.ts`.
- `legacyScoreBook` (old additive score) remains in `web/lib/scoring.ts` for evaluation only.

## How it works
- u_b = wᵀx_b in stars relative to r̄; w ~ N(μ₀, Σ₀). Predicted stars r̄ + μᵀx,
  sd = √(xᵀΣx + 0.8²), pLike = P(rating ≥ 3.75).
- Prior: tag mean = 0.5·(slider − w_ref). Sliders come from `sliderWeights(taste)`: tag_weights minus every
  non-`tune` entry's legacy `deltas`. w_ref = `referenceTagWeight`, the mean slider over the base vocabulary
  `BASE_TAGS` present (1.0 if none is). Custom themes never move w_ref, so adding or removing one leaves every
  other tag's prior unchanged. Tuning a base slider still recentres the others, as before. Non-tag
  means and sds are in `PRIOR_MEAN`/`PRIOR_SD`.
- r̄ is causal: the shrunk mean (3.8, 3 pseudo-ratings) of the ratings replayed so far. When it moves, the
  bias weight moves the other way.
- Child themes (plan F2): `ModelInputs.themes` (data/themes.json) resolved with the taste log; each active child theme with
  `feature: "theme"` is a feature `theme:<key>` right after the tags, value = clamped `theme_probs` (max over merged keys),
  prior mean 0, `PRIOR_SD.theme` 0.15 (hierarchical shrinkage, Gelman & Hill 2007). The book keeps its `tag:<parent>`.
  Adding one changes no posterior mean until a book carrying it is observed. `themeView(post)` = δ/TAG_SCALE ± sd.
  Migrated custom themes (tag_weights keys outside BASE_TAGS) stay `tag:` features. Group `theme` → breakdown `tagScore`.
- Signals (noise sd, stars):

  | Signal | Likelihood |
  | --- | --- |
  | rating | Gaussian, 0.8 |
  | triage | ordinal probit, 1.0, cuts −0.25 / 0.35 |
  | boost | > 0.2, at 1.2 |
  | dismiss | < −0.1, at 1.2 |
  | DNF | < 0, at 1.2 + 1.2·progress (progress 0.3 if pages unknown) |
  | A/B pair | probit on x_a − x_b, at `pairNoiseSd(k)` = √(0.8² + k·BOOK_RESIDUAL²) |

  - For a pair, k is the number of sides whose `book_id` is in the catalogue: 0.8 / 0.96 / 1.10★.
  - Rating noise 0.8² splits into `RATING_INCONSISTENCY` 0.6² (re-rating, Amatriain et al. 2009) plus
    `BOOK_RESIDUAL`² 0.28 (the book's own appeal).
  - Drift: Σ += prior var/730 per day.
- `deriveObservations` rules: book state is authoritative and the log gives dates. One observation per book;
  an outcome (rating, else DNF) supersedes triage/boost/dismiss. liked → the newer of `calibrate-must` and
  `boost`; dismissed → the newer of `calibrate-pass` and `dismiss`. `seen` on an unread book → radar.
  - **A `pair` between two rated books whose ratings differ is dropped.** The ratings already order the
    pair, and the answer would re-observe both residuals. It is kept for equal ratings or an unrated side.
  - Legacy winner-only `matchup` entries resolve against `legacyPairs`, which defaults to `LEGACY_PAIRS` in TS
    and Python. Pass `[]` for none. The adjacent `matchup-soften` names the loser.
- Fingerprint: `fingerprint(model)` is the FNV-1a hex of `fingerprintText`, compact JSON of:
  - feature names, sliders in millionths, every observation, and the legacy pairs.

  `replayModel` stores it on `post.fingerprint`, and `savePosterior` writes it. Python `fingerprint(model)` is
  byte-identical, so the scan can compare it with `taste.model.fingerprint`. Integers only, so JS and
  Python print identically.
- Prequential (`evaluate.ts`, Dawid 1984) predicts each rating before applying it. Each prediction gets
  log-loss, Brier, RMSE and nDCG@10, with seeded bootstrap CIs and paired CIs against a baseline.
  - Reliability (A8e): `EvalReport.reliability` (and `baselineReliability` when the baseline gives P(≥4★)) bins
    P(≥4★) into 5 equal-width bins (DeGroot & Fienberg 1983) with the observed like rate and a 95% Wilson
    interval (Wilson 1927; Brown, Cai & DasGupta 2001), plus ECE (Naeini et al. 2015). The CLI prints both
    tables after the metric tables and `--json` includes `reliability` / `baseline_reliability` (empty bins: null).
  - **Causal by default**: features and prior are as of each rating's date (`replayModel(..., {featuresAt})`
    plus one replay per tune epoch).
    - series:continuation counts only books with read_date before the date.
    - Later `author-move` (needs `from`/`to` fields, or the "from X to Y" note) and `author-add` are undone.
    - Honors announced or detected later are hidden.
    - Later `tune` deltas are undone.
  - Baselines get a `BaselineContext` (book as a fresh candidate, roster and taste as of the date), called in date order.
  - `causal: false` gives the old leaky mode.
- `buildModel` (the app and the scan) still uses today's features and prior. That is right for scoring today's books.

## Invariants
- Same inputs give the same numbers in TS and Python (≤1e-9; currently ~1e-16), fingerprint included.
  Change both files, then run `cd web && UPDATE_GOLDEN=1 npx vitest run lib/model/golden.test.ts`, then
  `npx vite-node ../scripts/tests/fixtures/gen_score_books_ts.ts`, then pytest.
- No current date anywhere in the model or tests; callers pass `today`.
- String ordering uses code units, not `localeCompare` (Python parity).

## Pitfalls (do not break)
- Do not apply a pair with plain `NOISE.pair` when a side is a book. Use `pairNoiseSd(bookSidesOf(...))`.
  The calibration deck must score with the same noise (`matchupNoise`).
- Do not count a book's residual twice. That means one outcome per book, no duels between differently-rated
  books, and pre-read reactions superseded by the rating.
- Do not centre tag priors on the mean of *all* tags. Use `referenceTagWeight` (BASE_TAGS), or adding a
  theme re-scores every book.
- `LEGACY_PAIRS` titles and tags are data in users' logs: never edit them. If you must, also change
  model.py and regenerate `score_books_ts.json` (pytest compares them).
- The fingerprint canon must stay integers and strings only (no floats in JSON), and it must keep the same
  field order in both languages. Bump `"perihelion-model-v1"` when the canon changes.
- Keep `prequential` causal: anything new read from state (book, author, taste) needs an as-of version in
  `asof.ts`, or a note in Known limits.
- `Model.sliders`/`legacyPairs` are optional only so that hand-built test models compile. `replayModel` always sets them.

## Tests
- `lib/model/themes.test.ts`: zero-change invariant, candidates inert, learning a deviation, merged keys, migration, replay order.
  Golden `themed` section + `test_model_parity.py` theme tests (resolution, features, posterior, theme_view, decision entries).
- `cd web && npx vitest run lib/model`: model, golden, evaluate, `residual.test.ts` (pair noise, duel drop,
  legacy default, tag reference, fingerprint), `asof.test.ts` (causal features, prior epochs, baselines),
  `evaluate-cli.test.ts` (CLI on a synthetic export, also run as a subprocess). `evaluate.test.ts` also covers
  the Wilson closed form, binning/ECE, a calibrated vs an overconfident forecaster, and that tables cover every scored rating.
- `python3 -m pytest scripts/tests/test_model_parity.py -q`. It includes pair noise, the duel drop,
  `LEGACY_PAIRS` == TS dump, custom-theme invariance, and fingerprint parity.

## Known limits / open
- The workspace still needs to confirm, on real data, that the model beats `legacyScoreBook`
  (`npm run evaluate -- export.json`, CI excluding 0).
- Causal evaluation cannot see the history of tags, book tags, tag_probs, embeddings or the tag vocabulary.
  Legacy tier moves logged as bare `core`/`watchlist`/`muted` actions, or without from/to, cannot be undone;
  they are counted and reported.
- The duel-drop rule uses today's ratings, even for answers given before both ratings existed. It only
  removes evidence.
- The fingerprint does not cover book/author content (tags, tiers, honors), only evidence and prior.
- DNF threshold (u < 0), the progress-noise direction, and the 0.6★ / 0.53★ split are literature-based
  judgment calls with no reader data yet.

## Correlated tag prior (J14, Dec 13)
- Prior covariance is no longer diagonal: `priorCovariance(space, variance, vectors)` (TS) / `prior_covariance` (py) adds the tag-tag block σ_gσ_h·κ·O_gh, O = cosine of tag columns over the catalogue's feature vectors augmented with √m pseudo-books (κ=0.5, m=2). PSD by construction. Any hand-built prior (taste-history frames) must use it too. `post.priorTagLogDet` is the reference for `calibration.certainty`. Consequence: the catalogue (not only events) shapes the prior, so logging a to-read book moves predictions by ~1e-5.
- J7: `author:<key>` feature (key = roster id via findAuthor, else author_id, else slug(name)) for authors with ≥ AUTHOR_FEATURE_MIN_BOOKS=2 catalogue books; PRIOR_SD.author = 0.3, mean 0; `buildFeatureSpace(taste, books, themes, authors)`. Mirrored in model.py.
