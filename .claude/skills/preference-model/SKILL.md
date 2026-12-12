---
name: preference-model
description: Use when changing how Perihelion scores or ranks a book for the reader (match score, ScoreBreakdown, tag weights, features, triggers_email) or when building the planned Bayesian preference model.
---
# Preference model (match score)

## Where
- `web/lib/scoring.ts` `scoreBook()`; mirror `scripts/build_feeds.py` `score_book()` (keep identical).
- `web/lib/similarity.ts` `bookVector()` (tag features used by similarity, not by the score).
- `data/taste.json`: `tag_weights` (0.2–2.0), `tier_base_scores`, `award_boosts`, `imprint_boosts`, `launch_week_boost`, `email_threshold`.

## How it works now (additive points, clamped 0–100)
score = tierBase (core 62 / watchlist 46 / discovered 34)
      + 3·max(0, affinity−3)
      + min(24, 5·Σ weight over matched tags)   // book tags ∪ author tags
      + max(author-pedigree award boost, honorScore)
      + max imprint boost
      + launch-week 6 (0–7 days out)
      + feedback (+8 liked, −30 dismissed)
muted → 0. triggers_email = core OR score ≥ 85.
`matched_tags` = matched tags sorted alphabetically.

## Weaknesses (measured on shipped data, 28 books)
- Tier spans 28 points; tag term saturates at 24 for 11/28 books → ranking ≈ author tier.
- B6: every matched tag adds points (weights all positive) → disliked tags raise the score; more tags = higher score.
- B1: `matched_tags` is alphabetical, but nudges take its first 3 (see feedback-signals).
- Award matching is substring-based; honors use max, discarding extra evidence.
- Score is uncalibrated: 85 means nothing testable.

## Planned direction (Phase 2)
Bayesian linear utility, one user, content features (Matchbox-style, Stern et al. 2009):
- x_b ≈ 25–40 dims: decayed own tags, author tags ×0.35, honor/award indicators, imprint, series continuation, optional 16-d PCA of a synopsis embedding.
- u_b = wᵀx_b, w ~ N(μ₀, Σ₀) with μ₀ seeded from current tag_weights.
- Likelihoods per signal (see feedback-signals); assumed-density filtering (Minka 2001; TrueSkill) = rank-one updates, replayed from the event log.
- Random-walk drift Σ += q·Δt·I (see taste-drift).
- Output: expected stars = mean rating + μᵀx, sd = √(xᵀΣx + σ²); P(≥4★) for badges/email. Core-author alerts stay as an explicit rule.
- Inference only in TS; Python computes μᵀx from the posterior the app saves.
- Must beat the old score on prequential log-loss / nDCG@10 with bootstrap CIs before switching.

## Test
Golden vectors shared by Vitest and pytest (Phase 0). Check TS/Python parity on every change.
