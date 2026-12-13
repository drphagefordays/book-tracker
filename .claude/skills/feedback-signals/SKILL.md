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
  `legacyScoreBook` (old points score, evaluation only), and the display helpers (G1/D1):
  `formatPrediction(prediction)` → "4.2★ ± 0.6" (one decimal, JS Math.round, stars clamped to
  [`STARS_MIN`, `STARS_MAX`] = [0.5, 5], sd ≥ 0, "—" without a prediction), `describePrediction` (aria text),
  `thresholdStars(thresholdPct, sd)` (the rating where P(≥4★) reaches the email threshold; dossier gauge tick).
  `BookPrediction` lives in `types.ts` (re-exported here) so `ScoredBook.prediction?` can carry it.
- Likelihoods and noise live in `web/lib/model/posterior.ts` (preference-model owns them).
- Sliders: `recordTune` in `web/lib/taste-history.ts` (edits the prior; the only thing that changes `tag_weights`).
- Handlers in `web/components/book-radar-workspace.tsx` call these and commit `{state}` (`applySignal`); toast Undo restores `undo`.
- `ratingPull(model, x, rating)` (signals.ts): per-tag change of the posterior mean (slider scale) a rating would make, the exact `applyObservation` on a copy; the rate prompt's "Taste pull" preview.

## How it works
Each action sets book/author state and prepends one `FeedbackEntry` (with `book_id`, or `pair` for A/B).
No action touches `tag_weights`. The model rebuilds taste by replaying book state + log (`deriveObservations`):
state is the answer, the log gives dates and tells triage from boost/dismiss.

| Function | State | Log action | Likelihood (NOISE / pairNoiseSd in posterior.ts) |
| --- | --- | --- | --- |
| recordBoost | user_signal liked ↔ null | boost / unboost | probit u>0.2, sd 1.2 |
| recordDismiss | dismissed | dismiss | probit u<−0.1, sd 1.2 |
| recordTriage | liked / seen / dismissed | calibrate-must/radar/pass | ordinal probit, sd 1.0 |
| recordAlreadyRead | read, read_date, signal ?? seen | mark-read | none until rated |
| recordMatchup | — | matchup + pair {a,b,winner} | Thurstone–Mosteller, sd pairNoiseSd(k) = √(0.8²+k·0.53²): 0.8/0.96/1.10 for k=0/1/2 book sides |
| recordDnf | reading_status, dnf_date (null when leaving DNF), current_page (page arg, clamped) | dnf / un-dnf | probit u<0, sd 1.2+1.2·progress (0.3 if no pages) |
| recordRating | rating (half stars, replaces; ≤0 clears to **null**) | rate / unrate (same-day re-rate replaces entry) | Gaussian r−r̄, sd 0.8 |
| recordLog | new/updated catalogue book; rating only via `logRating` (status read, >0, half stars); tags exactly as picked, deduped | catalog | as rating, only for read books |
| recordAddAuthor | author, tags = args.tags ?? [] (B7) | author-add, `to` tier | none |
| recordThemeDecision(state, args, today, themesData) | — (log only) | theme-accept/reject/rename/merge + `theme` record | none: changes the feature space (child theme prior mean 0); returns `reason` on no-ops |
| recordMoveAuthor | tier + affinity (5/4/1) | author-move, `from`/`to` tiers (I3); note "Moved X from a to b" unchanged | none: tier is a feature |

Invariants:
- `undo` is the exact input state object; no-ops (unknown id, same status/rating/tier,
  author already present, clearing an unrated book) return `{state, entry: null}`; dates only from `todayIso`.
- **Resets write `null`, never `undefined`** (A3): `rating: null`, `dnf_date: null`. JSON drops undefined
  keys and `mergeBook` takes the remote value when the local one is undefined, so only null survives
  sync as "cleared". The model (TS `(b.rating ?? 0) > 0`, Python `b.get("rating") or 0`) reads null as absent.
- **No phantom ratings** (A1): a log stores a rating only for `reading_status: "read"` and rating > 0,
  snapped by `normalizeRating`. A new book logged without one has no `rating` key; re-logging an existing
  book never clears its rating (clearing is `recordRating(…, 0)`). The drawer
  (`components/drawers.tsx` LogBookDrawer) starts at rating 0 and no tags and resets the rating to 0.
- Tags are never invented: empty picks stay empty on a new book (existing books keep their tags).
- The header table in `signals.ts` copies NOISE / pairNoiseSd; change it when posterior.ts changes.

Scoring: `match_score = round(100·pLike)`; `matched_tags = definingTags` (B1);
`triggers_email = !muted && !dismissed && origin !== "backlist" (B7) && (core || score ≥ email_threshold || honor detected ≤7 days)`;
breakdown = sequential attribution of the score over groups (bias+tier, tag+emb, honor+pedigree, imprint,
series→affinityBonus; launch and feedback 0), integer parts summing to match_score. Dismissed books
get no −30 (B9); callers filter them.

Display (G1): the reader never sees `match_score`; every score shown in the app goes through
`formatPrediction(book.prediction)`. `match_score` stays for sorting, lanes and the email threshold.
Python mirror `feeds.format_prediction`; both sides test `data/fixtures/format_prediction.json` (add a case
there, never only on one side).

Email threshold: `DEFAULT_EMAIL_THRESHOLD` = 73 (= 100·Φ(0.5/0.8), ≈4.25★ once certain); data/taste.json
stores 73. On shipped data the prior gives 53–85; 85 never fired for non-core books, 73 fires for 3 watchlist books.

## Pitfalls
- Never write `field: undefined` to reset a user field: it disappears in JSON and the remote value
  comes back on the next merge. Use null (types allow `rating?: number | null`, `dnf_date?: string | null`).
- Code reading `b.rating` / `b.dnf_date` must handle null (`?? 0`, `?? undefined`), not only undefined.
- The author-move note format is parsed by `model/asof.ts` for entries without `from`; keep it exactly
  "Moved <name> from <tier> to <tier>".
- A rating is the model's strongest signal (sd 0.8★, one per book): any new path that stores one must go
  through `normalizeRating` and only for a finished book.

## Known issues
- `deriveObservations` treats a liked book as triage "must" whenever any calibrate-must is in its log,
  even if a later boost/unboost happened (preference-model).
- Python email commands still nudge all author tags (B5, scanner-feeds).
- A rated book re-logged as "reading" (a re-read) keeps its rating and it still counts; intended, since the
  reader gave it (open question whether a re-read should be a fresh observation).

## Open items (.claude/BACKEND_PLAN.md)
- A1, A3 (signals side), A8a (signals header), I3: done (pending merge). A3's data-layer half
  (schema/sync push null, merge test) and I4 (schema keeps `from`/`to`) belong to data-layer.
- C1 (event log as source of truth) is shared with data-layer + integrator.

## Test
- `recordThemeDecision (F4)` in `lib/signals.test.ts`: entry, undo, no prediction mean moves on accept, no-op reasons, merge entries. Breakdown: `theme` contributions go to `tagScore` (scoring.ts, mirrored in feeds.py).
`cd web && npx vitest run lib/signals.test.ts lib/scoring.test.ts`: each action's state, entry and undo; `ratingPull` equals the rebuilt model's change;
predictions move the right way (5★/boost/must up, 1★/dismiss/pass down, DNF less than 1★ and less when late);
B1, B7, B9 regressions; threshold numbers pinned;
A1 (to-read/reading logs give no rating observation and no prediction change; 4.3 → 4.5; ≤0/NaN → none; no tags invented;
re-log keeps rating); A3 (clear → `rating: null`, leave DNF → `dnf_date: null`, both survive JSON + `mergeBook` against a
remote value, null gives no observation); I3 (`from`/`to` on author-move, `to` on author-add, note unchanged, `authorsAsOf`
undoes a move from the fields alone).
