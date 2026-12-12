---
name: feedback-signals
description: Use when changing what a rating, calibration triage answer, boost, dismiss, DNF, author move, catalog log or slider does to Perihelion's taste profile.
---
# Feedback signals → events → model

## Where
- `web/lib/signals.ts`: one pure function per user action,
  `(state: {booksData, authorsData, tasteData}, args, todayIso) → {state, entry, undo?}`.
- `web/lib/scoring.ts`: `scoreBooks` (model score), `ModelScoredBook`, `breakdownFromContributions`,
  `hasFreshHonor`, `DEFAULT_EMAIL_THRESHOLD`, `computeDiscoveryFocus(taste, model?)`, date helpers,
  `legacyScoreBook` (old points score, evaluation only).
- Likelihoods and noise live in `web/lib/model/posterior.ts` (preference-model owns them).
- Sliders: `recordTune` in `web/lib/taste-history.ts` (edits the prior; the only thing that changes `tag_weights`).
- Handlers in `web/components/book-radar-workspace.tsx` call these and commit `{state}` (`applySignal`); toast Undo restores `undo`.
- `ratingPull(model, x, rating)` (signals.ts): per-tag change of the posterior mean (slider scale) a rating would make, the exact `applyObservation` on a copy; the rate prompt's "Taste pull" preview.

## How it works
Each action sets book/author state and prepends one `FeedbackEntry` (with `book_id`, or `pair` for A/B).
No action touches `tag_weights`. The model rebuilds taste by replaying book state + log (`deriveObservations`):
state is the answer, the log gives dates and tells triage from boost/dismiss.

| Function | State | Log action | Likelihood |
| --- | --- | --- | --- |
| recordBoost | user_signal liked ↔ null | boost / unboost | probit u>0.2, sd 1.2 |
| recordDismiss | dismissed | dismiss | probit u<−0.1, sd 1.2 |
| recordTriage | liked / seen / dismissed | calibrate-must/radar/pass | ordinal probit, sd 0.9 |
| recordAlreadyRead | read, read_date, signal ?? seen | mark-read | none until rated |
| recordMatchup | — | matchup + pair {a,b,winner} | Thurstone–Mosteller, sd 0.8 |
| recordDnf | reading_status, dnf_date, current_page (page arg, clamped) | dnf / un-dnf | probit u<0, sd 1.2+1.2·progress (0.3 if no pages) |
| recordRating | rating (half stars, replaces; ≤0 clears) | rate / unrate (same-day re-rate replaces entry) | Gaussian r−r̄, sd 0.7 |
| recordLog | new/updated catalogue book | catalog | as rating |
| recordAddAuthor | author, tags = args.tags ?? [] (B7) | author-add | none |
| recordMoveAuthor | tier + affinity (5/4/1) | author-move | none: tier is a feature |

Invariants: `undo` is the exact input state object; no-ops (unknown id, same status/rating/tier,
author already present) return `{state, entry: null}`; dates only from `todayIso`.

Scoring: `match_score = round(100·pLike)`; `matched_tags = definingTags` (B1);
`triggers_email = !muted && !dismissed && (core || score ≥ email_threshold || honor detected ≤7 days)`;
breakdown = sequential attribution of the score over groups (bias+tier, tag+emb, honor+pedigree, imprint,
series→affinityBonus; launch and feedback 0), integer parts summing to match_score. Dismissed books
get no −30 (B9); callers filter them.

Email threshold: `DEFAULT_EMAIL_THRESHOLD` = 73 (= 100·Φ(0.5/0.8), ≈4.25★ once certain); data/taste.json
stores 73. On shipped data the prior gives 53–85; 85 never fired for non-core books, 73 fires for 3 watchlist books.

## Known issues
- `deriveObservations` treats a liked book as triage "must" whenever any calibrate-must is in its log,
  even if a later boost/unboost happened (preference-model).
- Python email commands still nudge all author tags (B5, scanner-feeds).

## Test
`cd web && npx vitest run lib/signals.test.ts lib/scoring.test.ts`: each action's state, entry and undo; `ratingPull` equals the rebuilt model's change;
predictions move the right way (5★/boost/must up, 1★/dismiss/pass down, DNF less than 1★ and less when late);
B1, B7, B9 regressions; threshold numbers pinned.
