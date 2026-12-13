---
name: perihelion-backend
description: Read first for ANY change to Perihelion's backend mechanics (scoring, calibration, discovery, drift, stats, series, awards, covers, data, weekly scan). Defines the shared goal, the preference-model contract, file ownership, rules and the definition of done that every mechanic agent follows.
---
# Perihelion backend: the overarching guide

**Outstanding work lives in `.claude/BACKEND_PLAN.md`** (ids A–E, I). Read it first,
pick the next open item, and in the same commit update that item's status there
and your mechanic's SKILL.md.

## Goal
Perihelion is one reader's sci-fi release radar. The backend's job is to
**predict how much this reader will enjoy a book, know how sure it is, and
spend the reader's attention where it teaches or delights the most.**
Every mechanic serves that one goal through one shared preference model.
Scope is backend and logic only: `web/lib/**`, `scripts/**`, `data/**` schema,
and the minimum handler wiring in `web/components/book-radar-workspace.tsx`.
No visual or CSS changes.

## Principles (non-negotiable)
1. **One model.** All taste lives in the Bayesian preference model in
   `web/lib/model/` (mirrored in `scripts/perihelion/model.py`). No mechanic
   keeps its own private notion of taste, and nothing nudges `tag_weights`
   any more except the sliders (which edit the prior).
2. **Every signal is a likelihood**, never a hand-picked step. New signals get
   a likelihood and a noise level in `posterior.ts`, justified in a comment.
3. **Uncertainty is first-class.** Use the posterior covariance for ranking,
   exploration, calibration and display. Report predicted stars with an sd and
   P(≥4★), not uncalibrated points.
4. **Grounded, not decorative.** Each method cites its source (author, year,
   venue) in a comment; each constant says what it means and why that value.
   Prefer a known method (Bradley–Terry, Thompson sampling, MMR, BALD, Kalman,
   Gamma–Poisson) over an invented heuristic. Say honestly where data is too
   thin for a method to matter.
5. **Deterministic and replayable.** Same data → same output. Randomness only
   from seeded PRNGs (`mulberry32(fnv1a(key))`), seeded per ISO week where a
   choice should hold for a week. Taste is a pure function of prior + events.
6. **Parity.** Anything the weekly Python scan also computes (features,
   posterior, predictions) is identical in TS and Python, enforced by
   `data/fixtures/model_golden.json` tested from both sides.
7. **Pure functions in `web/lib`**, tested with Vitest; React components only
   call them. Python in `scripts/perihelion/`, tested with pytest.

## The model contract (web/lib/model)
- `math.ts`: linear algebra, `normCdf`, `truncatedMoments`, `mulberry32`, `gaussian`, `fnv1a`, `cholesky`.
- `features.ts`: `buildFeatureSpace(taste, books)`, `featureVector(book, space, authors, taste, awardBoostOf, readSeries)`,
  `definingTags(book, author, known)` (own tags in order, then author tags; fixes B1), `findAuthor` (uses `aliases`), `wordMatch`.
  Features: `bias`, `tag:<key>`, `theme:<key>` (active child themes, prior mean 0; plan F), `tier:core|watchlist`, `honor:won|nominated`, `pedigree`, `imprint`, `series:continuation`, `emb:i`.
- `posterior.ts`: `buildModel({books, authors, taste, awardBoostOf, legacyPairs?, until?, today?}) → {post, vectors, observations, featuresOf, sideVector}`;
  `replayModel(inputs, visit?)` (buildModel with a hook before each event: drift timelines, prequential evaluation);
  `predict(post, x) → {utility, utilityVar, rating, sd, pLike}`; `contributions(post, x)`; `tagWeightView(post, taste)`;
  `sliderWeights(taste)` (tag_weights minus legacy non-`tune` deltas = the prior the sliders mean);
  `deriveObservations`, `applyObservation`, `updateLinear` (ADF), `drift`, `savePosterior`.
  `Posterior` carries `ratingMean`, `ratingSum`, `ratingCount` (causal r̄); hand-built fixtures must set all three.
  Units: utility in stars relative to the reader's mean rating r̄ (prior 3.8, 3 pseudo-ratings).
- `active.ts`: `gaussianInfoBits`, `baldBits`, `fantasize`, `greedyBatch` (BALD under fantasised updates).
- `evaluate.ts`: `prequential(inputs, {baseline, resamples, seed, k})` (Dawid 1984), `constantBaseline`, log-loss/Brier/RMSE/nDCG@10 with bootstrap CIs. Any change to scoring must not lose to the baseline here.
- `awardBoostOf = (key) => awardInfo(key).boost` from `lib/honors.ts`.

## How the app uses it (book-radar-workspace.tsx)
- One `modelInputs` memo (`{books, authors, taste, awardBoostOf, legacyPairs: LEGACY_PAIRS, today}`) and one
  `model = buildModel(modelInputs)` per state change. `scoreBooks(..., model)` scores every book;
  `learnedTaste` = taste with `tag_weights` replaced by `tagWeightView` (display only: radar, focus chips, themes).
- Handlers call `lib/signals.ts` (`record*`) and commit `{state, entry}`; undo restores `undo`. Sliders call
  `recordTune` and are the only writer of `tag_weights`.
- Calibration: `pickTriageRound` / `pickMatchups` (+ `answeredPairKeys`), probes by `describeProbe`, meter by
  `certainty(model)`, fresh rounds suppressed by `shouldStop`; frozen rounds keep ids (triage) or `Matchup` objects.
- Display (G1/D1): every score shown is `formatPrediction(book.prediction)` ("4.2★ ± 0.6"); `match_score` is internal.
- Themes (I10): radar axes `themeDistribution(model, model.themes ?? [], 8, {taste})`; candidate panel → `recordThemeDecision` + Undo.
- Backlist books (B7, `origin: "backlist"`, lib/backlist.ts): `releaseBooks` (no backlist) feeds honor alerts, launch day, the beacon and the SIGNALS count; the stage shows `stageBooks` (`onReleaseRadar`, all under the Backlist filter); the manifest filter has a `backlist` value, "Upcoming" excludes them, date sort puts them after releases and rows read `releaseLabel` ("Backlist · 2026"); palette, dossier and deck status show the label; triage uses `readChanceOf` (calibration).
- Wildcard `pickWildcard(model, …)`, drift `driftFrames(modelInputs, today)`, rate preview `ratingPull(model, x, r)`.
- Sync: `syncToGitHub` with `model: savePosterior(model.post)` and `discovery_focus = computeDiscoveryFocus(taste, model)`;
  load: `parseSnapshot` + `mergeProfileData` with the build's data.

## Weekly scan outputs the app reads
- `api/upcoming.json`, `api/digest-latest.json`: per book `match_score`, `breakdown` (not `score_breakdown`), `prediction`.
- `data/scan-brief.md` / `api/scan-brief.json` (scanner-feeds `scan_brief.py`): data gaps, information-ranked
  look-for list, award season, stale dates, series watch, for the external LLM scanner.
- Enrichment (`scripts/enrich.py`): `books[].tag_probs`, `embedding`, `llm_profile`; `data/embedding_basis.json`
  (`id`), `data/taste_query.json` (`basis_id`, `embedding`), `data/candidates.json` (`books[].rank`).
  `lib/data.ts` loads the last three optionally; `lib/discovery-hints.ts` turns them into tie-breakers only
  (candidate rank, then taste-query cosine when `basis_id` matches), used by `rankForYou({hints})` and the list sort.
- Events: book state (rating, user_signal, reading_status dnf) + `taste.feedback_history`
  (dates, calibrate-* vs boost/dismiss, `pair` records for A/B picks; new entries set `book_id`).
- `match_score` becomes `round(100 · pLike)`; `ScoredBook` gains `prediction`.

## Ownership (edit only what your mechanic owns)
| Mechanic skill | Owns |
| --- | --- |
| preference-model | `web/lib/model/**`, `scripts/perihelion/model.py`, `data/fixtures/model_golden.json` |
| data-layer | `web/lib/data.ts`, `web/lib/sync.ts`, `web/lib/merge.ts`, `web/lib/schema.ts`, `web/lib/backlist.ts` (origin helpers, B7) |
| feedback-signals | `web/lib/signals.ts` (event-recording helpers), `web/lib/scoring.ts` |
| calibration-deck | `web/lib/calibration.ts` |
| discovery | `web/lib/discovery.ts`, `web/lib/discovery-hints.ts`, `web/lib/similarity.ts` |
| wildcard | `web/lib/wildcard.ts` |
| taste-drift | `web/lib/taste-history.ts` |
| series-follows | `web/lib/follows.ts`, `web/lib/series.ts` |
| reading-stats | `web/lib/reading-stats.ts`, `web/lib/reading-time.ts` |
| awards-honors | `web/lib/honors.ts`, `scripts/award_catalog.py`, `data/award_catalog.json`, `scripts/fetch_awards.py` |
| covers | `web/lib/covers.ts`, `scripts/fetch_covers.py` |
| scanner-feeds | `scripts/build_feeds.py`, `scripts/perihelion/scan_brief.py`, `scripts/perihelion/feeds.py` |
| weekly-enrichment | `scripts/perihelion/enrich/**`, `scripts/enrich.py` |
| themes | `data/themes.json` (F1), theme candidate logic once built; coordinates with preference-model (features), weekly-enrichment (candidates), discovery (view) |
| integrator | `web/components/book-radar-workspace.tsx`, `web/lib/types.ts`, `.github/workflows/test.yml`, wiring across owners |

Need a change in a file you don't own? Don't make it. Put it in your final
report under **Wiring needed** with the exact call or type to add. New types
go in your own file and are exported from there.

## Known bugs from the Dec 2026 review (owner)
All are fixed and wired into the app as of the integration pass (Dec 2026); kept for reference.
B1 alphabetical matched_tags (feedback-signals; `definingTags` exists) ·
B2 stale local books hide scanner updates (data-layer) · B3 GitHub Sync lost
updates (data-layer) · B4 A/B runaway (calibration-deck; the model already
gives diminishing returns) · B5 Python feedback commands diverge (scanner-feeds)
· B6 disliked tags raise score (preference-model; solved by the model) · B7
invented author tags (feedback-signals + scanner-feeds) · B8 Radar counted as
evidence (calibration-deck) · B9 dismiss double count (feedback-signals) · B10
neutral fixed at 3★ (solved by r̄ in the model).

## Environment facts
- The cloud sandbox cannot reach openlibrary.org, Wikidata, itunes, Hugging
  Face or api.anthropic.com. Scripts that call them must run on David's
  machine; test them with fixtures and mocks, never live calls.
- Python scripts stay zero-dependency at import time. Optional extras
  (`anthropic`, `sentence-transformers`, `numpy`) are imported lazily with a
  clear message and a fallback.
- Data on main: ~28 books, 28 authors, 11 subgenres, no ratings yet. Real
  signals live in the browser. Design for 0 → 1,000 events.
- `data/taste.json` `email_threshold` is 73 (`DEFAULT_EMAIL_THRESHOLD` = 100·Φ(0.5/0.8)).
- CI (`.github/workflows/test.yml`) runs vitest, typecheck, eslint and pytest on every push and PR; it never pushes.

## Definition of done (every agent)
1. Read this file and your mechanic's SKILL.md before planning.
2. Implement in the files you own; pure functions; cite sources in comments.
3. Tests: `cd web && npx vitest run <your tests>`; Python: `python3 -m pytest scripts/tests -q`.
4. Checks: `cd web && npx next typegen && npx tsc --noEmit && npx eslint <your files>`; the integrator also runs
   `NODE_ENV=production npx next build` (Turbopack root is the repo root so `data/*.json` can be imported).
5. Update your mechanic's SKILL.md to describe the new state (where / how / invariants / tests / Pitfalls). Remove fixed bugs from its list. Update the item's status in `.claude/BACKEND_PLAN.md`.
6. Final report: what changed, tests run with results, **Wiring needed** (exact), open questions. No commits; the integrator commits.
