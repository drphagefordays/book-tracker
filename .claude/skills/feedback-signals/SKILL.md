---
name: feedback-signals
description: Use when changing what a rating, calibration triage answer, boost, dismiss, DNF, author move, catalog log or slider does to Perihelion's taste profile.
---
# Feedback signals → taste

## Where
Handlers in `web/components/book-radar-workspace.tsx`: `nudgeTaste`, `handleBoost`, `handleDismiss`, `handleCalTriage`, `handleCalMatchup`, `handleRateBook`, `handleLogBook`, `handleDnfChange`, `handleMoveAuthor`, `handleAddAuthor`. Constants in `web/lib/scoring.ts` (`ratingTasteDelta`, `DNF_TASTE_DELTA`). Email commands: `scripts/build_feeds.py apply_feedback_command`.

## How it works now
`nudgeTaste(tags, delta)` adds a fixed delta to the first 3 tags given, clamps to [0.2, 2.0], rounds to 0.01, logs a FeedbackEntry with exact `deltas`.

| Signal | Delta | Tags |
| --- | --- | --- |
| Rating r | (r−3)·0.04 (net of previous rating) | matched_tags[0:3] |
| Triage must / radar / pass | +0.06 / 0 / −0.04 | matched_tags[0:3] |
| Boost on/off | ±0.04 (+8 score) | matched_tags[0:3] |
| Dismiss | −0.03 (−30 score) | matched_tags[0:3] |
| DNF / un-DNF | −0.02 / +0.02 | matched_tags[0:3] |
| A/B pick | winner +0.07, loser-only −0.03 | archetype tags |
| Author → core / watch / muted | +0.08 / +0.02 / −0.08 | author tags[0:3] |
| Catalog log with rating | rating delta | input tags[0:3] |
Python email commands: +0.08 / +0.03 / −0.08 on ALL author tags, no deltas (B5).

## Known bugs
- B1: matched_tags is alphabetical → wrong tags nudged on 15/28 books. Use the book's own tag order (most defining first), then author tags.
- B9: dismiss double-counts (score −30 and taste).
- B10: neutral fixed at 3★; should centre on the reader's own mean rating.
- Fixed steps + clamping make the result order-dependent and lossy.

## Planned direction (Phase 2)
Each signal becomes a likelihood on w with its own noise (Hu, Koren & Volinsky 2008 confidence idea): rating Gaussian on r − r̄ (1×; ordinal probit later), triage ordinal probit (1.5×), boost/dismiss binary probit (2×), DNF negative probit weaker the later you quit (3×), A/B Thurstone–Mosteller on x_a − x_b (1×), author moves pseudo-observations (2×), sliders = override layer, not evidence. Store each as an event; taste = replay.

## Test
Unit-test each handler's event and resulting weights; undo must restore exactly.
