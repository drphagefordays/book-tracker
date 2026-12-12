---
name: taste-drift
description: Use when changing Perihelion's taste-drift timeline (historical subgenre weights, biggest movers, slider tune history).
---
# Taste drift

## Where
- `web/lib/taste-history.ts`: `driftFrames`, `biggestMovers` (+ `MOVER_Z`), `recordTune`, `isTune`.
- `web/lib/taste-history.test.ts`: tests.
- `web/components/taste-drift.tsx`: UI (integrator-owned). Props `taste` (the learned view: `tag_weights` = tagWeightView, drawn live) and `inputs` (the workspace's `modelInputs`); frames are built with `driftFrames(inputs, today)` only once replay is opened.

## How it works
- `driftFrames(inputs: ModelInputs, todayIso, maxFrames = 24)` replays the preference model
  (`lib/model/posterior.ts`). Frame at date D = `tagWeightView` of the posterior built from
  the prior in force at D, updated with every observation dated ≤ D (`applyObservation`), and
  drifted to D (`drift`). Output per frame: `weights` and `sd` (slider scale), plus `events`
  (observations + tunes in the period).
- Prior at D = today's `tag_weights` − Σ deltas of `tune` entries dated after D. Tunes split
  the timeline into prior epochs. Each epoch that holds a frame is replayed once from the start
  with its own prior, snapshotting at its frames. A mean offset would NOT be exact: evidence
  absorbs part of a prior shift (Σ_post·Σ₀⁻¹·δ), and probit ADF steps depend on the mean.
- All frames use today's r̄ (the mean rating), so they share one star scale. With no rating
  between D and today, a frame equals `buildModel({taste: prior_D, until: D, today: D})` exactly.
- Spacing: daily ≤ 42 days, weekly ≤ 1 year, monthly beyond; ≤ maxFrames, evenly sampled,
  keeping the pre-history frame and "Now". Observations at the no-date sentinel `1970-01-01`
  are applied before the first frame and don't set the range.
- `biggestMovers(from, to, n = 3, z = 1)` keeps only |Δ| > z·√(sd₁² + sd₂²) and returns `z` for
  each mover. This is conservative because the two frames share evidence.
- `recordTune` merges same-day slider drags into one `tune` entry carrying exact `deltas`.
- Legacy `deltas` on non-tune entries are ignored. Their effect is baked into today's sliders,
  so it shows as prior across the whole timeline. Their book state replays as observations.
- A bare `TasteData` is still accepted (no catalogue: only A/B archetype picks and tunes).

## Invariants / tests
- Frame at today = `tagWeightView(buildModel({...inputs, today}).post, taste)`.
- Frame before the first event = the prior (weights = sliders, sd = 0.5).
- Frames before or after a tune use the old or new prior. Legacy deltas change nothing.
- Movers ignore noise-sized changes. 1,000 events → 24 frames in ≪ 2 s.

## Limits / open
- Legacy nudges baked into the sliders plus their replayed observations may double-count
  (preference-model's call).
- Python email commands (B5) that change tag_weights without a `tune` entry make the
  reconstructed past prior wrong.
