---
name: taste-drift
description: Use when changing Perihelion's taste-drift timeline (historical subgenre weights, biggest movers, slider tune history).
---
# Taste drift

## Where
- `web/lib/taste-history.ts` — `driftFrames`, `biggestMovers`, `recordTune`.
- `web/components/taste-drift.tsx` — UI.

## How it works now
- Each FeedbackEntry may carry exact applied `deltas`. Weights at a past date = today's weights − Σ deltas after it.
- Frames: daily ≤42 days of history, weekly ≤1 year, monthly beyond; max 24 frames, evenly sampled.
- Slider drags on the same day merge into one 'tune' entry.
- Movers: largest |change| between two frames.

## Limits
- Entries without deltas (old entries; Python email commands, B5) are invisible → history is wrong, not flat.
- Rounding to 0.01 per step accumulates.
- Movers ignore uncertainty: a 0.04 change on a barely known tag looks like a real shift.

## Planned direction (Phase 2)
- Drift = replay of the event log stopped at each frame date (exact, no deltas needed).
- Model drift explicitly: random walk Σ += q·Δt·I before each event (Kalman; Glicko RD growth; Koren 2009 temporal dynamics); q so an unrefreshed tag loses half its certainty in ~1 year.
- Show μ ± 1 sd bands; 'movers' only where the change exceeds its sd.

## Test
Replay at today = current posterior; replay before first event = prior.
