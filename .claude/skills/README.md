# Perihelion mechanic skills

Start with `perihelion-backend/SKILL.md` (shared goal, model contract, ownership, definition of done). Each mechanic has a matching agent in `.claude/agents/<mechanic>-polisher.md`; `integrator` wires their work together.

One skill per backend mechanic. Load only the one you are changing.
Each skill lists: where it lives, how it works now (with its math), invariants,
known bugs (B-numbers from the backend overhaul plan, Dec 2026), the planned
direction, and how to test it.

Rule: a PR that changes a mechanic updates its SKILL.md in the same PR, so the
skill always describes `main`.

| Skill | Mechanic |
| --- | --- |
| data-layer | JSON stores, local profiles, GitHub sync, schema, ids, Python↔TS parity |
| preference-model | Match score, book features, the planned Bayesian model |
| feedback-signals | Ratings, triage, boost, dismiss, DNF, author moves → taste |
| calibration-deck | Card selection, A/B matchups, uncertainty, rounds |
| discovery | Similarity, Constellation, candidate generation, ranking, exploration |
| wildcard | Weekly wildcard pick |
| taste-drift | Drift frames, movers, slider history |
| series-follows | Series detection, follows, release-date alerts |
| reading-stats | Pace, time to finish, queue, year recap, reading time |
| awards-honors | Award catalog, honor scoring, detection, alerts |
| covers | Cover matching rules and sources |
| scanner-feeds | Weekly scan, build_feeds.py, digest, ICS, RSS, email commands, scan brief |
| weekly-enrichment | Embeddings, Claude enrichment, candidate generation |

Shared facts: app in `web/` (Next 16 static export to repo root, deployed by
GitHub Pages); data in `data/*.json`; user state in browser localStorage
(`perihelion_local_state_v1`, per-profile keys); Python scripts in `scripts/`.
The 2,275-line `web/components/book-radar-workspace.tsx` holds the event
handlers (nudgeTaste, handleRateBook, …); prefer moving logic into `web/lib`.
