---
name: taste-drift
description: Use when changing Perihelion's taste-drift timeline (historical subgenre weights, biggest movers, slider tune history).
---
# Taste drift

Replays the one preference model (`web/lib/model/`) to show the reader's subgenre
weights, with ± sd, at past dates, and names the subgenres that moved by more than
their uncertainty. No private taste state: a frame is a pure function of prior +
dated events (perihelion-backend principle 5). Owned file: `web/lib/taste-history.ts` only.

## Where (file:function)
- `web/lib/taste-history.ts`
  - `driftFrames(input: ModelInputs | TasteData, todayIso, maxFrames = 24): DriftFrame[]`: the timeline.
  - `frameEnds(first, today, todayIso, maxFrames)` (private): period end days.
  - `priorTaste(taste, tunes, day)` (private): slider weights in force at the end of `day`.
  - `biggestMovers(from, to, n = 3, zMin = MOVER_Z): DriftMover[]`, `MOVER_Z = 1`.
  - `recordTune(history, tag, label, change, todayIso)`: logs a slider drag as a `tune` entry.
  - `isTune(e)`, `hasDeltas(e)`: what counts as a prior-changing entry.
  - Types `DriftFrame {date, label, weights, sd, axes, events}` (`axes`: every `themeDistribution` axis key →
    `{weight, sd}`, parents and active children), `DriftMover {tag, from, to, change, z}`.
- `web/lib/taste-history.test.ts`: 14 tests (driftFrames 8, driftFrames H7 3, biggestMovers 2, recordTune 1).
- Model pieces used (preference-model owns them, `web/lib/model/posterior.ts`):
  `buildModel`/`replayModel`, `deriveObservations` (sorted by date, then kind), `applyObservation`,
  `drift`, `DRIFT_PER_DAY`, `priorFor`, `sliderWeights`, `referenceTagWeight`, `tagWeightView`,
  `TAG_SCALE = 0.5`, `PRIOR_SD.tag = 0.25`, `RATING_PRIOR_MEAN`.
- `web/lib/model/asof.ts:sliderTasteAt`: a reimplementation of `priorTaste` for evaluation
  (asof.ts cannot import this module: taste-history imports the model). Both round to 6 dp; a test
  checks a frame's prior equals `sliderTasteAt` at its date. Keep the two in step.
- Also used: `web/lib/themes.ts:themeDistribution` (discovery owns) for `frame.axes`; `web/lib/honors.ts:awardInfo`
  for the bare-`TasteData` `awardBoostOf`; `LEGACY_PAIRS` from `web/lib/model/archetypes.ts`.
- Callers (integrator-owned):
  - `web/components/taste-drift.tsx:TasteDrift`: props `taste` (= `learnedTaste`, tag_weights from
    `tagWeightView`, drawn live) and `inputs` (= the workspace's `modelInputs`). It calls
    `driftFrames(inputs, todayIso)` only once replay is opened; movers = `biggestMovers(frames[0], frame)`
    (pre-history vs the frame on screen). Steps every 900 ms (`STEP_MS`). Prop `axes` (live
    `themeDistribution`, I10): replay keeps the axes and swaps in `frame.weights` for `feature === "tag"` axes only,
    with sd 0 and no children (it does not yet read `frame.axes`/`frame.sd`; see Open items).
  - `web/components/book-radar-workspace.tsx`: `<TasteDrift taste={learnedTaste} inputs={modelInputs} …>`;
    the slider handler `onChangeWeight` calls `recordTune(…, Math.round((val − prev)·1000)/1000, localIsoDate())`
    and writes the new `tag_weights` in the same commit.
- Python mirror of `recordTune`: `scripts/perihelion/feeds.py:_record_tune` (email `tune <subgenre> <w>`),
  tested in `scripts/tests/test_feedback_commands.py::test_tune_sets_slider_and_records_deltas_like_record_tune`.

## How it works (with the math)
**State space model.** Weights θ follow a Gaussian random walk between events:
θ_t = θ_{t−1} + w_t, w_t ~ N(0, Q·Δt), with Q = diag(σ²_prior)·`DRIFT_PER_DAY` and
`DRIFT_PER_DAY = 1/730` (after two years without evidence a weight regains one prior variance).
`drift(post, date)` is the Kalman predict step on the covariance diagonal only (Kalman 1960;
the same idea as Glicko's RD growth, Glickman 1999; temporal dynamics, Koren 2009). The mean
does not move with time; only uncertainty grows. Each observation is an ADF (assumed density
filtering) update via `applyObservation` → `updateLinear` (Gaussian for ratings, truncated/probit for
triage, boost, dismiss, DNF, pairs). Drift is additive in days, so snapshotting mid-replay is exact.

**Frame at date D** = `tagWeightView` of the posterior obtained by: prior from the slider weights in
force at D → apply every observation dated ≤ D, drifting to each event's date first → drift to D.
This equals `tagWeightView(buildModel({...inputs, taste: prior_D, until: D, today: D}).post, prior_D)`
exactly, ratings included: driftFrames starts each replay with `ratingSum = 0, ratingCount = 0` and
the running r̄ (recentred on the bias weight by `applyObservation`), so there is no look-ahead.
Checked with real data + 2 ratings: max |Δweight| = |Δsd| = 0.
Display scale: weight = w̄ + μ_tag / `TAG_SCALE`, clamped 0.2–2.0, rounded to 0.01;
sd = √Σ_tag,tag / `TAG_SCALE`, rounded to 0.001. Prior sd on the slider scale = 0.25 / 0.5 = 0.5.

**Prior epochs per tune.** Sliders are the prior. Each drag is logged as a `tune` entry with the exact
applied `deltas`, so prior_D = today's `tag_weights` − Σ deltas of tunes dated after D
(`priorTaste`, rounded to 6 dp like `sliderTasteAt` and `sliderWeights`; recordTune keeps 3 dp, so this only removes
float noise), then `priorFor` → `sliderWeights` also removes every legacy non-tune
delta. Tunes split the timeline into epochs (epoch of a frame = number of tunes after its end day).
Consecutive frames with the same epoch are replayed together; each epoch is replayed **from the start**
with its own prior. A mean offset would be wrong: with Gaussian updates the posterior mean moves by
Σ_post·Σ₀⁻¹·δ, not δ (evidence absorbs part of a prior shift), and probit ADF steps are nonlinear in
the mean. Cost: ≤ min(#tune days, maxFrames) + 1 replays; feature space and vectors are built once
(`buildModel({...inputs, until: "0000-00-00"})`, i.e. no events) since they do not depend on sliders.
A tune dated after today is clamped to today, so the last frame always uses today's prior.

**Frame spacing** (`frameEnds`), span = today − earliest dated event (observation or tune):
- ≤ 42 days: one frame per day, from the day before history to today (6 weeks keeps ≤ ~43 frames).
- ≤ 366 days: one per 7 days counted back from today, first one before history; label `Wk of <start>`.
- longer: month ends back to the one before history, plus today; label `Mon YYYY`.
- more than `maxFrames` (24: one animation of ~22 s at 900 ms) → evenly resampled by index,
  always keeping the first (pre-history) and last ("Now"). No dated events → one frame, "Now".
- `events` per frame = observations + tunes with day in (previous end, end]. Undated observations
  (`1970-01-01`, `deriveObservations`' fallback when `taste.updated_at` is missing) are applied in the
  first frame without drift but counted in no frame and don't set the range.

**Theme axes per frame.** `frame.axes` = `themeDistribution({post, vectors: base.vectors, observations ≤ D,
sliders: sliderWeights(prior_D)}, base.themes, ∞, {taste: prior_D, childrenPerParent: ∞})`, flattened to
key → {weight, sd}. Child (theme-feature) axis: weight = w̄ + (μ_p + μ_c)/TAG_SCALE, var = Σ_pp + Σ_cc + 2Σ_pc
(themes.ts). For a tag axis it equals `weights`/`sd` (same w̄ = `referenceTagWeight`). Since a child's prior mean
is 0, before evidence a child axis sits exactly at its parent. Themes come from today's `themes.json`
(a theme accepted later is shown at its parent in earlier frames, not absent).

**Legacy A/B pairs.** Winner-only matchup entries resolve against `base.legacyPairs` (= `inputs.legacyPairs ??
LEGACY_PAIRS`, buildModel's default), so "Now" equals the current model for the same inputs; `[]` resolves none.

**Movers rule.** `biggestMovers` keeps tag t iff |Δ| > z·√(sd₁² + sd₂²), Δ = to − from rounded to
0.01, z = `MOVER_Z = 1`. z = 1 ≈ "outside both ±1 sd bands" (one-sided p ≈ 0.16 under independence).
Frames share evidence, so they are positively correlated and the true sd of Δ is smaller: the rule
is conservative. z = 1.96 would almost never fire with one reader's thin data (prior sd 0.5 slider
units); this is a headline, not a hypothesis test. Sort: |Δ| desc, then z desc, then tag name; top n.
sd 0 on both sides → z = ∞ (always a mover if Δ ≠ 0). Tags missing from `from` have Δ = 0 (skipped).

**recordTune.** `change === 0` → history unchanged. If the newest entry is a `tune` dated today with
deltas, merge (sum per tag to 3 dp, drop tags that net to 0, target = tag or "sliders"); else prepend a
new `tune` entry. Newest-first history, same as every `FeedbackEntry` log.

**Legacy deltas.** Before the model (Dec 2026) every action nudged `tag_weights` and logged `deltas`.
They are not evidence: the book state they came from replays as observations at its logged date, and
`sliderWeights` subtracts every non-`tune` delta from the prior, so nothing is counted twice and the
nudges do not appear anywhere on the timeline. An old entry whose book state is gone carries no evidence.

**Bare `TasteData` input** (older callers): no books or authors, so only A/B entries (inline sides or
`LEGACY_PAIRS`) and tunes replay; `awardBoostOf = (k) => awardInfo(k).boost` (the app's lookup; it returns a
`taste.award_boosts` key, a string, per the `AwardBoostOf` type, and is unused without books).

## Invariants (all tested)
- Last frame: date = today, label "Now", equals `tagWeightView(buildModel({...inputs, today}).post, taste)`,
  also with a winner-only A/B entry and `legacyPairs` omitted.
- Last frame's `axes` equal `themeDistribution(buildModel({...inputs, today}))` for every axis, child themes included;
  tag axes equal `weights`; first frame's child axis = its parent.
- A frame's prior equals `asof.ts sliderTasteAt` at its date (6-dp rounding; 30 × 0.0004 tunes are kept, not rounded away).
- First frame (with dated history) is before the first event, has 0 events, weights = sliders, sd = 0.5.
- Every frame = a rebuild stopped at its date (test covers the no-ratings case; ratings also match, see above).
- Evidence shrinks sd; time without evidence widens it again.
- Frames before/after a tune use the old/new prior; the posterior jump ≤ the prior jump.
- Legacy non-tune deltas change no frame (to 1e-6).
- Spacing: daily 24 frames for Nov 19–Dec 12; weekly labels; 24 monthly frames from Feb 2024; empty → 1 frame.
- 1,000 events (10 tunes) → 24 frames, events sum to 1000, last frame = current model, < 2 s.
- Movers: noise-sized change is dropped, z reported; consecutive event-free days → no movers.
- recordTune: same-day drags merge into one entry with summed deltas.
- Deterministic: no clock, no randomness (dates come in as arguments).

## Tests and checks
```
cd /home/user/<worktree>/web
npx vitest run lib/taste-history.test.ts lib/model   # 14 tests here; lib/model includes golden.test.ts
npx next typegen && npx tsc --noEmit
npx eslint lib/taste-history.ts lib/taste-history.test.ts
python3 -m pytest scripts/tests/test_feedback_commands.py -q   # from repo root: Python _record_tune parity
```
Tests read the real `data/*.json` and fix today at 2026-12-12.

## Pitfalls
- **Features are today's, not as-of.** `base.vectors` come from today's books/authors (tiers, honors,
  `series:continuation`, embeddings). A past frame applies old events with today's features. The
  prequential evaluator uses `asof.ts` point-in-time features; the timeline does not.
- `priorTaste` and `asof.ts:sliderTasteAt` both round to 6 dp. Change both together (and the parity test).
- Tunes on a tag no longer in `tag_weights` are ignored; tune entries without a valid `date` are not tunes,
  so their deltas sit in the prior for the whole timeline.
- Writing `tag_weights` without a `tune` entry (any new code path) makes every past prior wrong.
- Clamping to 0.2–2.0 in `tagWeightView` hides movement past the ends; sd is not clamped.
- Changing `DRIFT_PER_DAY`, `TAG_SCALE`, `PRIOR_SD` or observation noise shifts every frame (preference-model
  owns them; golden fixture + Python parity).
- `frame.axes` calls `themeDistribution`, which also counts support per axis over all vectors: O(frames × axes × books).
  Fine for this catalogue; if it gets slow, compute weights/sd directly (same formulas) instead.
- `epochOf` is O(frames × tunes) and each epoch is a full replay: fine to 1,000 events; revisit for many tune days
  only if the 2 s test starts failing.
- Docstring drift: keep the header and `driftFrames` comments in step with this file.

## Open items (BACKEND_PLAN ids)
- E1: this SKILL.md rewrite (done for taste-drift when merged).
- H7: done (pending merge): legacyPairs default, header/r̄ comments, numeric→real `awardBoostOf`, 6-dp rounding, `frame.axes`.
- Wiring (integrator, I10 follow-up): `components/taste-drift.tsx` `frameAxes` should take `frame.axes[a.key]`
  (weight and sd) for every axis and child, not only `feature === "tag"` with sd 0; its comment "the frame has no sd" is stale.
- C1 event log: once taste = f(prior, events.jsonl), replace tune-delta subtraction with "prior events up to D"; undo removes an event, so the timeline follows.
- C13 multi-device fields: a merge that keeps one device's `tag_weights` but both logs breaks prior reconstruction; solved by C1.
- F2 child themes (`theme:<key>`): done via `frame.axes` (themeDistribution per frame); a theme starts at its parent (prior mean 0).
- F6 theme distribution view: frames carry every axis (`frame.axes`); a theme added mid-history shows at its parent
  before that (prior mean 0). `biggestMovers` still reads `weights` only (tags); movers over theme axes are not done.
- A7: optional point-in-time features (`asof.ts` `featuresAt`) for past frames; costs a feature rebuild per event.
- A8c/A8d (learned triage cuts, ordinal ratings): change ADF updates; frames follow automatically, re-run the equality tests.

## Thin-data limits
- On main: ~28 books, no ratings, so the timeline is mostly the prior plus tunes and A/B picks; movers
  rarely fire until a tag has several observations. Rough scale: one rating 1★ off r̄ moves a tag's
  mean by ~0.066★ = ~0.13 slider units (gain ≈ 0.25²/(aᵀΣa + 0.8²) with aᵀΣa ≈ 0.3),
  against a mover bar of ≈ √2·0.5 ≈ 0.7 from the prior frame.
- The random-walk rate (1/730 per day) is a guess, not fitted; with one reader it cannot be estimated
  (a fitted Q needs many events per tag over time). It only affects sd widening, not means.
- The z rule ignores frame correlation (conservative) and multiple comparisons across 11+ tags
  (anti-conservative); neither is corrected, and with this little data the net effect is unmeasured.
  Showing at most n = 3 movers caps the damage.
