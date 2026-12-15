# Perihelion backend plan: the master checklist

This is the single source of truth for outstanding backend work. It merges
the Dec 2026 overhaul plan (https://claude.ai/artifact/Ueq1XGkfwMhLzo3g1ZFamT),
the post-#17 audit (bugs A1–A8), the audit of how new upcoming books are
found (B1–B6), and the parts of the overhaul plan that were skipped (C1–C13).

**Any session picking this up:** read this file, then
`.claude/skills/perihelion-backend/SKILL.md`, then the SKILL.md of the
mechanic you touch. Take the first item that isn't `done` and has no unmet
dependency, do it, run the checks, update its status here and its mechanic's
SKILL.md in the same commit, and open or update a PR. Project rule: merge
PRs once CI is green, without waiting for review.

Status: `todo` · `doing (branch)` · `done (commit/PR)` · `decision` (David must choose) · `blocked (why)`.
Owner is the mechanic whose files change (see the ownership table in
perihelion-backend/SKILL.md); `.claude/agents/<owner>-polisher.md` is the agent to assign.

## How to run a batch with agents
1. One git worktree per agent: `git worktree add -b wt-<name> /home/user/wt/<name> HEAD`,
   then `ln -s <repo>/web/node_modules /home/user/wt/<name>/web/node_modules`
   (Agent `isolation: "worktree"` has been refused before).
2. Brief the `<mechanic>-polisher` agent with the item ids below, the worktree path,
   "do not commit", and the definition of done from perihelion-backend/SKILL.md.
3. Commit each worktree to its branch, merge into the working branch, apply every
   **Wiring needed** item (integrator), run the full checks, update this file.
4. Checks: `cd web && npx vitest run && npx next typegen && npx tsc --noEmit && npx eslint . && NODE_ENV=production npx next build`;
   `python3 -m pytest scripts/tests -q`. Fixture regeneration: golden
   `cd web && UPDATE_GOLDEN=1 npx vitest run lib/model/golden.test.ts`; Python↔TS scoring
   `cd web && npx vite-node ../scripts/tests/fixtures/gen_score_books_ts.ts`.

---

## A. Bugs from the post-#17 audit

| id | item | owner | status |
| --- | --- | --- | --- |
| A1 | **Phantom ratings from "Log a book".** The drawer always submits rating 4.5 and tags hard-sf + space-opera, for any status; `recordLog` stores the rating, and the model takes any rating > 0 as its strongest signal. Fix: drawer starts with no tags and no rating; `recordLog` keeps a rating only when status is `read`, passes it through `normalizeRating`, never invents tags. Test: logging a to-read book creates no rating observation. | feedback-signals (+ integrator for `components/drawers.tsx`) | done (PR #19) |
| A2 | **Email reply commands ignored by the scan.** `feeds.scan_model` uses the saved posterior when its event count ≥ the replay's; Python replayed without legacy A/B pairs, and `tune` is not an event. Part 1 (done, ed49ec9): `fingerprint(model)` in TS + Python, saved by `savePosterior`; `LEGACY_PAIRS` in model.py, default in both `build_model`s. Part 2: `scan_model` treats the saved posterior as stale when its `fingerprint` differs from the replay's (or is missing); also stale when `data/embedding_basis.json` `id` changed since the save. Tests: `tune` and `dismiss` replies change the scan's scores. | preference-model ✓ / scanner-feeds | done (PR #19) |
| A3 | **Cleared ratings come back.** Clearing writes `rating: undefined`, and `mergeBook` then takes the remote value. Fix: clearing writes `null` (rating, `dnf_date`, any user field reset); schema and types accept null; `mergeBook` keeps a local null; `deriveObservations` treats null as absent (already does). Test: clear → load with remote rating → stays cleared; sync pushes null. | feedback-signals + data-layer | done (PR #19) |
| A4 | **Old email threshold survives.** Saved browser taste with `email_threshold: 85` (points scale) wins the merge; nothing migrates it. Fix: schema v2 migration in `schema.ts` (and the Python mirror, B4) maps a v1 taste's threshold to 73 (P(≥4★) scale), records a `threshold-migrated` log note; bump `CURRENT_SCHEMA_VERSION`, write v2 on sync. | data-layer | done (PR #19); open: v1 thresholds other than 73 are all reset (old value kept in the log note) |
| A5 | **Duels double-count.** Done (ed49ec9): `BOOK_RESIDUAL ≈ 0.53★`, `pairNoiseSd(k)`, pairs of two differently rated books dropped, deck deals duels only between equal ratings or unrated read books. Wiring left: workspace uses `matchupProbe(model, m)` (I1). | preference-model + calibration-deck | done (#18, wired in #19) |
| A6 | **Actions during a sync are lost.** `handleCommitGitHub` merges a snapshot taken at click, then `setState(merged)`. Fix: keep refs to the latest state; after the await, set `mergeProfileData(latestLocal, merged)` (local user fields win, catalog from merged, logs unioned) and persist that. Test the pure part: an action between snapshot and result survives. | integrator (+ data-layer helper) | done (PR #19) |
| A7 | **Evaluation not causal / never run.** Done (ed49ec9): features as of the event date (`asof.ts`), per-tune-epoch replays, `npm run evaluate -- <export.json | data-dir>` with legacy and constant baselines and bootstrap CIs. Left: run it on David's real export once ratings exist and record the result here (Phase 2 gate: model must not lose to legacy on log-loss and nDCG). | preference-model | done (#18); gate run = todo (needs David's export with ≥20 ratings: `cd web && npm run evaluate -- export.json`) |
| A8a | Stale noise comments (0.7/0.9) — done in model/calibration (ed49ec9); left: `web/lib/wildcard.ts` line ~27 says 0.7★, `web/lib/signals.ts` header table says triage 0.9 / rating 0.7. | wildcard, feedback-signals | done (PR #19) |
| A8b | Adding a theme shifted every tag's prior. Done (ed49ec9): prior centred on the mean over fixed `BASE_TAGS`. | preference-model | done (#18) |
| A8c | **Learned triage thresholds** (plan: ordinal probit with 2 learned cut points; today fixed −0.25 / 0.35). Method: treat cuts as extra Gaussian parameters updated by ADF (Chu & Ghahramani 2005, "Gaussian processes for ordinal regression"), or empirical-Bayes refit from triage answers that later got ratings. Mirror in Python, regenerate golden. | preference-model | todo |
| A8d | **Ordinal rating likelihood** (ratings are half stars in 0.5–5; the Gaussian ignores bounds, so heavy 5★ raters hit a ceiling). Replace with an ordered probit on the half-star scale (McCullagh 1980) via ADF interval updates (`updateLinear` already supports intervals). Only after A7's gate shows the Gaussian model is otherwise sound. | preference-model | todo |
| A8e | **Calibration of P(≥4★) is untested.** Add a reliability table (binned predicted vs observed, with Wilson intervals) to `evaluate.ts` and the CLI output; record the result here after the first real run. | preference-model | done (weekly run 2026-12-13): `reliabilityTable` (5 bins, Wilson 95%), `expectedCalibrationError`, `formatReliability`; CLI prints model + legacy tables, `--json` carries them. Result on real data still pending (A7 gate needs David's export with ≥20 ratings) |

## B. Finding new upcoming books

Today every new title comes from the external Tuesday LLM scanner
("Antigravity"), which reads `data/scan-brief.md` and edits `data/books.json`.
The repo code adds no books itself.

| id | item | owner | status |
| --- | --- | --- | --- |
| B1 | **Brief "look for" ranks by appeal, not information alone.** Today: info gain of one *rating*; at the prior every subgenre ties at 0.154 bits and the tiebreak (fewest books) drops David's top three subgenres. Fix: rank subgenre and author probes by a Thompson draw from the posterior seeded by ISO week (Russo et al. 2018; explore/exploit in one rule), use the triage noise (upcoming books get triage, not ratings) for the bits shown as context, show P(like) and sd. List all subgenres (11). Test: with the shipped prior, hard-sf/space-opera rank above cozy most weeks; deterministic per week. | scanner-feeds | done (PR #19) |
| B2 | **Hand new names to the scanner.** Brief gains "New authors to check" (untracked authors from `data/candidates.json`, with provenance) and "Announced, not tracked" (from `data/forthcoming.json`, B3). | scanner-feeds | done (PR #19) |
| B3 | **Forthcoming sweep from Open Library.** `scripts/perihelion/enrich/forthcoming.py` + `enrich.py` step: for core + watchlist + candidate authors, query Open Library search (`search.json?author=…&sort=new`) and edition data; keep editions with publish dates from today−30d to +18 months; dedupe against the catalogue by ISBN-13 → OL work → slug (mirror `merge.ts bookMatchKeys`); write `data/forthcoming.json` `{schema_version, generated, source, authors_checked, books:[{title, author, author_id, release_date, isbn13?, ol_work, source_url, matched_existing_id?}]}`. Never writes books.json (the scanner verifies). Polite rate limit + User-Agent without personal data; `--no-network`; tests with recorded fixtures (the sandbox can't reach openlibrary.org). Be honest in comments that OL's coverage of forthcoming titles is partial. | weekly-enrichment | done (PR #19) (run on David's machine: `python3 scripts/enrich.py --forthcoming-only`) |
| B4 | **Validate and de-duplicate scanner writes in Python.** `scripts/perihelion/schema.py`: the same checks and migrations as `web/lib/schema.ts` (golden cases shared via a fixture), plus ISBN/OL/slug dedupe. `build_feeds.py` runs it first and fails loudly (non-zero exit, listed problems) before anything is written; `python3 scripts/perihelion/schema.py --check data/` for the scanner to run before committing. | data-layer (module) + scanner-feeds (wiring) | done (PR #19) |
| B5 | **Series watch adds backlist noise.** "Catalogue lacks #1–#9" only when the reader is engaged with the series (read a book in it); otherwise show only the next instalment. | scanner-feeds | done (PR #19) |
| B6 | **Measure recall.** `scripts/recall_check.py`: compare tracked upcoming books against a reference forthcoming list (a CSV/JSON David drops in `data/reference/`, or a fetched ISFDB/Locus forthcoming list on David's machine), restricted to tracked + candidate authors; write `api/recall.json` (recall with a Wilson interval, the misses). Run monthly; the brief shows the last result. | scanner-feeds | done (PR #19) (needs a reference list in data/reference/ each month) |
| B7 | **Backlist for calibration** (David 2026-12-13: "consider adding books from the last year to the calibration … to get the algorithm working faster"). `scripts/perihelion/enrich/backlist.py` + `enrich.py` step 0 / `--backlist`: SF books first published in the 365 days before `--today` from tracked authors (OL search, shared with B3), Wikidata award ballots (P166/P1411, P585 ≥ last year, SF awards, novel categories) and OL's science-fiction subject feed (≥2 editions and ≥10 reading-log entries or ≥3 ratings); deduped against books.json (ISBN → OL → Wikidata → slug); ≤40 a run and ≤80 unanswered; ranked by trust × expected bits (ρ·rating + (1−ρ)·triage, greedy under fantasised updates). Records carry `origin: "backlist"` (new optional catalog field, no schema bump), `status: "Backlist"`. App/feeds: never upcoming (stage, Upcoming filter, beacon, launch day, award/follow alerts, email triggers, ICS/RSS/digest/upcoming.json, release-date ledger, brief gaps/stale/award season, recall); shown in calibration (preferred "have you read it?" cards via `readChanceOf`), manifest (Backlist filter, "Backlist · <year>"), search, reading log, discovery. TS/Python parity fixture `data/fixtures/backlist_cases.json`. **The real fetch must run on David's machine** (sandbox has no OL/Wikidata): `python3 scripts/enrich.py --backlist`, then the normal weekly `python3 scripts/enrich.py --only-new` profiles the new books. | weekly-enrichment (+ calibration-deck, data-layer, scanner-feeds, integrator) | done (pending merge) |

## C. Skipped or partly done from the overhaul plan

| id | item | owner | status |
| --- | --- | --- | --- |
| C1 | **Event log as the source of truth.** Plan Phase 1: catalog / `data/user/events.jsonl` / derived `state.json`; taste = f(prior, events); undo removes an event; sync appends events (retry on sha conflict) instead of merging whole files. Today book state is authoritative and the log supplies dates. Do after A3/A4/A6; needs a migration and round-trip test (plan gate: replaying the log reproduces today's state). | data-layer + feedback-signals + integrator | todo |
| C2 | Python schema validation = B4. | data-layer | done (PR #19) (= B4) |
| C3 | **Series from Wikidata** (P179 series, P1545 ordinal) and Open Library in the scanner, so `series`/`series_number` don't rely on Claude's self-reported confidence. Mirror `series.ts` cue detection or drop it once the data is reliable. | series-follows + weekly-enrichment | todo |
| C4 | **Award shortlist page parsers** for the main awards during announcement season (Hugo, Nebula, Clarke, BSFA, Locus, Kitschies, PKD), recorded like `fetch_awards.py --add` with a source URL; fixture-tested. | awards-honors | todo |
| C5 | **Publisher catalogue sweep** (Tor, Orbit, Gollancz, DAW, Solaris, Angry Robot) for 0–18 months out, after B3 shows what Open Library misses (use B6's recall to decide). | weekly-enrichment | todo |
| C6 | **Author expansion by Wikidata P737 ("influenced by")** as extra PPR edges in `candidates.py`, weighted like `similar_to`. | weekly-enrichment | todo |
| C7 | **Automatic tag repair**: score each book against each subgenre description in embedding space and flag hand tags that disagree (report in the brief; never auto-edit). | weekly-enrichment (+ scanner-feeds for the brief) | todo |
| C8 | **Digest adds the week's wildcard and the highest-information calibration card.** Needs a Python mirror of `pickWildcard` (or the app writes the week's pick on sync). | scanner-feeds + wildcard | todo |
| C9 | **Refusal fallbacks** for enrichment calls: `betas=["server-side-fallback-2026-07-01"]`, `fallbacks="default"` on `claude-opus-5-5` requests; handle a final `refusal` as today. | weekly-enrichment | done (PR #19) (SDK params unverified live; check on David's machine) |
| C10 | **Award ballots: non-tracked nominees** into `award_catalog.json`/the PPR graph so candidates reach books David doesn't track. | awards-honors + weekly-enrichment | todo |
| C11 | **Show discovery and enrichment in the app**: `rankForYou` / `buildList` / `exploreSlots` lists and `llm_profile` descriptions are computed but not shown. This is UI work. | integrator | todo (UI; D1 decided) |
| C12 | Learned triage thresholds = A8c. | preference-model | todo |
| C13 | **Multi-device user fields**: "local wins when defined" lets an older device overwrite a newer one. Per-field last-writer-wins with timestamps (Shapiro et al. 2011), or solved by C1. | data-layer | todo (prefer C1) |

## D. Decisions for David
| id | question | status |
| --- | --- | --- |
| D1 | Show predicted stars ± sd instead of the 0–100 match score? **Decided 2026-12-12: stars ± sd** (e.g. "4.2★ ± 0.6"). Implementation = item G1 (done, pending merge). | decided |
| D2 | UCSD Goodreads item-item similarity? **Decided 2026-12-12: no.** Don't build it. | decided (no) |
| D3 | UI changes for C11. | superseded by D1 and F |

## E. Skills and agents (keep this easy next time)
| id | item | status |
| --- | --- | --- |
| E1 | Every mechanic SKILL.md describes the code as it is, with file pointers, invariants, tests, a **Pitfalls** list and "Open items" linking ids in this file. Done for preference-model and calibration-deck (ed49ec9). Left: data-layer, feedback-signals, scanner-feeds, weekly-enrichment (with their items), discovery, wildcard, taste-drift, series-follows, reading-stats, awards-honors, covers. | done: all 13 mechanic skills + themes (#18, #19, open-themes PR) |
| E2 | perihelion-backend/SKILL.md points to this file and requires every change to update its item status here and its SKILL.md in the same commit. | done |

## F. Open, evolving themes in discovery (requested 2026-12-12)

David: discovery should nudge new authors and new kinds of books, and let new
thematic elements join over time; the theme distribution view is good but too
fixed, and there are many closely related but distinct themes. Design:

- **Hierarchical vocabulary.** The 11 base subgenres stay as parents. Finer
  themes (e.g. generation ships, solarpunk, military SF, biopunk, cli-fi
  migration) are children with a `parent`. A child is a new model feature
  with prior mean 0 and a small sd, while the book keeps its parent feature,
  so its utility starts at the parent's and learns only the deviation
  (hierarchical shrinkage: Gelman & Hill 2007; tree-structured priors for
  sparse categories). Adding a theme then changes no prediction until there
  is evidence: the property that lets the vocabulary grow safely.
- **Where themes come from.** Enrichment asks Claude for free-text themes per
  book (with confidence) besides tag_probs; themes are embedded and clustered;
  a cluster becomes a *candidate* theme when it has ≥ k books (k = 3), high
  cohesion, and is distinct from every existing theme (nearest-centroid cosine
  below a threshold). Candidates go in the scan brief and the app; David
  accepts, renames, merges or rejects (app action and email reply `theme`).
- **Discovery nudges.** New themes and new authors have high posterior
  variance, so Thompson sampling (explore slots, brief look-for) and BALD
  (calibration cards) already favour them; add an explicit novelty slot in
  the brief and lists ("frontier": best P(like) × uncertainty among themes
  with < 3 rated books) and "because you liked <parent>" explanations.
- **The distribution view grows.** Show the top themes by posterior mass ×
  support (parents with their strongest children), not a fixed 8 axes; new
  themes appear when accepted, with ± sd from the posterior.

| id | item | owner | status |
| --- | --- | --- | --- |
| F1 | `data/themes.json` schema `{key, label, parent, description, aliases[], status: candidate|active|retired, added, support, centroid_basis_id?}` + TS/Python loaders, schema validation, migration of `taste.tag_weights` custom themes (theme_add) into it. | data-layer | done (pending merge) |
| F2 | Model: child-theme features (`theme:<key>`), parent kept in x, prior mean 0, sd 0.15 (half the tag sd: a child moves at most about ±0.3★ from its parent before evidence), `tagWeightView`-like `themeView`; golden fixture + Python parity. | preference-model | done (pending merge) |
| F3 | Enrichment: Claude returns `themes: [{label, confidence}]` per book (structured output; prompt version bump); theme embedding + clustering → candidate themes with support/cohesion/distinctness; book `theme_probs` for active themes. | weekly-enrichment | done (pending merge) |
| F4 | Accept/reject/rename/merge actions: `recordThemeDecision` in signals.ts, email reply `theme accept|reject|rename|merge …` in feeds.py; parity tests. | feedback-signals + scanner-feeds | done (pending merge) |
| F5 | Discovery: frontier slot (themes and authors with little evidence, ranked by Thompson draw), explanations naming parent→child, and candidates/brief sections for candidate themes. | discovery + scanner-feeds | done (pending merge) |
| F6 | Theme distribution view: data function `themeDistribution(model, themes, n)` (parents + strongest children, posterior mean ± sd, support) and the radar/visual reading it instead of fixed `tag_weights` axes. UI change (D1 already moves the score display). | discovery (data) + integrator (UI) | data function `themeDistribution` (web/lib/themes.ts): done (pending merge); app passes `themes.json` into the model (open-themes PR); radar reading `themeDistribution` and theme accept/reject/rename/merge actions in the app: done (pending merge, I10) |
| F7 | New skill `.claude/skills/themes/SKILL.md` + agent `.claude/agents/themes-polisher.md`; ownership row in perihelion-backend. | integrator | done (PR #19) |

## G. Display decided by David
| id | item | owner | status |
| --- | --- | --- | --- |
| G1 | Show predicted stars ± sd ("4.2★ ± 0.6") wherever the 0–100 match score shows (dossier, cards, horizon, digest/RSS/email text). Keep `match_score` = 100·P(≥4★) as the internal threshold for email and sorting ties; add a formatting helper `formatPrediction(prediction)` in scoring.ts and the Python mirror for feeds. | feedback-signals (helper) + scanner-feeds + integrator (UI) | done (pending merge): `formatPrediction` / `describePrediction` / `thresholdStars` in scoring.ts, Python `feeds.format_prediction`, shared fixture `data/fixtures/format_prediction.json` (vitest + pytest); app shows stars ± sd on cards, chips, horizon, bridge, palette, calibration deck and the dossier gauge (arc in stars, ± sd band, email tick at `thresholdStars`); RSS/iCal/seen_books.md show "Predicted: 4.2★ ± 0.6"; digest `top_upcoming[].prediction_text` for the email |

## J. Discovery and nudges toward new genres and authors (David approved 2026-12-13)

Plan doc: https://claude.ai/artifact/CiSzac4BnULAb9deNNUr34. Approved in full
("plan and execute stepwise comprehensive implementation of all recommended
steps"). Do J1 → J15 in order, except J14/J15 come right after J5 (J6 builds on them); each phase is one PR in perihelion plus a
mirror PR in drphagefordays/emberglass (same lib files; fantasy tag set),
merged when CI is green. Gate for every phase: prequential replay
(`evaluate.ts`) must not lose to the current ranking (bootstrap CI of the
difference includes or exceeds 0) and one beyond-accuracy metric (J12) improves.
Choices made for David's open points: explore budget stays 2 of 10 (EXPLORE_SHARE);
onboarding authors start as watchlist. David: libraries stay SEPARATE (mirror by
hand into emberglass, no shared package); keep everything in the cloud where
possible (Cloudflare Worker sync; replay can run in CI with the Sync Key as a secret).

Status 2026-12-13: J0–J4, J6–J15 merged in perihelion (#30–#35) and mirrored to emberglass (#1–#3). Open: J5 (needs a synced impression store; feedback_history undo makes it unsuitable) and the personal like line ℓ = r̄ − 0.05 (waiting on David's choice).

| Id | Item | Owner | Status |
| --- | --- | --- | --- |
| J0 | Empty <75% lane: adaptive `horizonCutoff` (lib/themes.ts), both apps | themes | done (perihelion #30, emberglass #1) |
| J1 | Phase 1: stretch lane + Horizon nudges built from `buildList` (rankForYou + MMR λ=2/3 + 2 Thompson explore + 1 frontier slot) instead of `pickHorizonNudges`' hand weights (30/24/0.45/6); keep one book per author. `pickHorizonNudges` becomes a thin adapter over `frontierSlots` + `exploreSlots` returning `HorizonNudge` | discovery + integrator | done (Phase 1 PR) |
| J2 | Phase 1: replace fixed `FRONTIER_THEME_KEYS` with model frontier (`frontierElements`: themes/authors with < 3 rated books); `buildDynamicThemes` horizonKind "frontier" from that | discovery + themes | done (Phase 1 PR) |
| J3 | Phase 1: onboarding adds authors as `watchlist` (author-onboarding.tsx resolveEntry); promotion to core stays in expansion.ts (rate ≥ 4.5 or 2 reads) | feedback-signals + integrator | done (Phase 1 PR): onboarding default watchlist; core still selectable |
| J4 | Phase 1: `suggestExpansionAuthors` scored by model P(≥4★) of the author's best catalogue book / prior, not hand weights (0.9/0.55/0.5/0.45) | discovery | done (Phase 1 PR): Bayes-UCB μ+σ, anchor 0.05★ tie-break; hand weights only without a model (onboarding) |
| J5 | Phase 1 (deferred to after J12, needs a synced store): impression log for nudges (`feedback_history` entry or local log: book_id, slot kind, week, pick probability estimated from S Thompson draws) for later off-policy evaluation (Li et al. 2011) | feedback-signals + data-layer | todo |
| J6 | Phase 2: information-directed sampling for explore slots: argmin Δ(x)²/g(x), g = ½ln(1 + xᵀΣx/σ_r²) (Russo & Van Roy 2018); reuse active.ts gaussianInfoBits; Python mirror if scan uses it | discovery | done (J6/J7 PR): discovery.idsSlots (Δ²/g, g = ½ln(1+xᵀΣx/σ_r²), 64 seeded draws, fantasised batch); stretchList explore = ids |
| J7 | Phase 2: per-author feature `author:<id>` (prior mean 0, sd 0.3★, partial pooling under tier), TS + model.py + golden fixture regen | preference-model | done (J6/J7 PR): `author:<key>` features for authors with ≥ 2 catalogue books, prior sd 0.3, TS + py, golden regen |
| J8 | Phase 3: calibrated stretch rerank: target p* = (1−β)p_hist + β·(p_hist A normalised), β = 0.2, A = genre adjacency (co-tagging + award co-nomination); greedy Σ E[stars] − λ·KL(p*‖q̃) (Steck 2018) | discovery | done (J8/J12/J13 PR): `stretchTarget` (p* from rated-genre mix, adjacency = tag co-occurrence over the catalogue, β = 0.2), `calibratedOrder` greedy Σ stars − 0.5★·KL(p*‖q̃) inside `stretchList`. Award co-nomination adjacency not used yet |
| J9 | Phase 4: bridge authors (books carrying a liked tag and a frontier tag), scored by model | discovery + weekly-enrichment | done (J9–J11 PR): with a model, `suggestExpansionAuthors` labels liked = P(w>0) ≥ 0.8 with ≥ 3 rated books, frontier = < 3 rated and P(w>0) ≥ 0.2 (largest sd); score is J4's Bayes-UCB. Hand-tuned scarcity mix only without a model |
| J10 | Phase 4: embedding neighbours of 4★+ books outside the reader's top-3 genres as candidates | weekly-enrichment | done (J9–J11 PR): candidates.py `stretch_neighbours` (5-NN by embedding cosine per 4★+ book, lead genre outside the top 3, Σ (r−3)·cos) → candidates.json `stretch`; `DiscoveryHints.stretchRank` + `forStretch` break model ties in the stretch lane. Needs embeddings (David's machine) to produce rows |
| J11 | Phase 4: live scouting (live-catalog `searchBooksLiveByQuery`): dedupe vs catalogue, score with model before showing, drop books whose only tags are the query's fallback tags | discovery + integrator | done (J9–J11 PR): `discovery.screenScouted` (drop fallback-only and confident dislikes, order by μ+σ, top 5 of 12 fetched); dedupe stays in `mergeFetchedBooks` |
| J12 | Metrics in evaluate.ts: genre coverage@10, intra-list diversity, calibration KL, serendipity share (4★+ from explore/frontier), frontier hit rate with Beta(1,1) | preference-model + discovery | done (J8/J12/J13 PR): `discovery.listMetrics` (coverage, ILD, KL to target) and `evaluate.frontierOutcome` (frontier ratings, Beta(1,1) hit rate + Wilson CI, serendipity share) in `prequential` and `npm run evaluate`. Descriptive only until J5 logs what was shown |
| J13 | Stop rule: retire a frontier theme after ≥ 3 rated books when P(theme weight > 0) < 0.2 | discovery + themes | done (J8/J12/J13 PR): `discovery.retiredGenres` (≥ 3 rated, P(w>0) < 0.2); stretchList drops books whose lead genre is retired |
| J14 | (David's idea, 2026-12-13; do before J6) Correlated theme prior: Cov(w_g, w_h) = σ_g σ_h · K(g,h), K = PSD similarity of tags/child themes (synopsis-embedding centroid cosine blended with tag co-occurrence, shrunk toward I, nearest-PSD by eigenvalue clipping). Rating one theme moves its unrated neighbours (GP prior; Rasmussen & Williams 2006 ch. 2). TS posterior.ts priorFor + model.py + golden regen | preference-model | done (J14/J15 PR): priorCovariance (TS) / prior_covariance (py), κ=0.5, m=2, golden regen; certainty uses priorTagLogDet |
| J15 | Lane split by why a book is low: drop "confident dislike" (84th-percentile rating < like line), keep "unexplored but similar" (low only because sd is wide); lane order by J6 IDS | discovery + themes | done (J14/J15 PR): discovery.isConfidentDislike (84th pct of stars < like line) excluded from stretchList and horizonCutoff's pool |

## Integration wiring queue (I)
| id | item | status |
| --- | --- | --- |
| I1 | `book-radar-workspace.tsx`: use `matchupProbe(model, m)` from `@/lib/calibration` instead of `describeProbe(model, matchupVector(model, m), "pair")`. | done (PR #19) |
| I2 | `types.ts`: `SavedPosterior.fingerprint?: string`; `FeedbackEntry.from?/to?: AuthorTier`; nullable user fields (A3). | done (PR #19) |
| I3 | `signals.ts` `recordMoveAuthor` logs `from`/`to` tiers (causal evaluation reads them; note parsing is the fallback). | done (PR #19) |
| I4 | `schema.ts` keeps `model.fingerprint` and feedback `from`/`to`. | done (PR #19) |
| I5 | Optional: CI smoke test `npm run evaluate -- ../data --json`. | todo |
| I6 | Saved posterior carries `basis_id` (= data/embedding_basis.json `id`): `savePosterior`/`save_posterior`, `SavedPosterior.basis_id?`, schema keeps it; `scan_model` already checks it when present. | todo |
| I7 | Brief uses `candidates.json` author `name` (enrichment now writes it) instead of de-slugged ids. | done (weekly run 2026-12-13): rows and provenance labels use it; de-slugged id only when name is null |
| I8 | Brief lists `forthcoming.json` `gaps` (tracked books Open Library can fill with `ol_work` / ISBN). | todo |
| I9 | Feeds stamp `--today` instead of the clock (`generate_ics`/`generate_rss`, `generated_at`) so builds are byte-reproducible. | done (pending merge): `build_stamp`/`stamp_iso` (00:00 UTC of `--today`), `later_stamp` for data `updated_at`; whole-build byte test. Open: `scripts/fetch_awards.py` `updated_at` (awards-honors) still uses the clock |
| I10 | F6 UI: `taste-radar.tsx` axes from `themeDistribution(model, model.themes ?? [], 8, {taste})` (weight ± sd, children on hover, frontier marker); a candidate-theme panel calling `recordThemeDecision(...)` with undo; optionally `theme_add` creates a child theme with a parent. Pass `themes: model.themes` to `rankForYou`/`exploreSlots`/`buildList` when C11 shows them. | done (pending merge): `TasteRadar axes` from `themeDistribution` (± sd band, children on hover/focus, hollow/dashed frontier axes) in the Taste drawer and the live drift radar (replay keeps the axes, swaps frame weights); `ThemeCandidates` panel in the Taste drawer (accept/reject/rename/merge → `recordThemeDecision`, toast Undo). Open: "add child theme" action; discovery calls get `themes` when C11 shows them |

## H. Bugs and gaps found by the skill refinement (2026-12-12, not yet fixed)
| id | item | owner | status |
|---|---|---|---|
| H1 | `buildList` with `exploreK ≥ k`: `explorePositions` never uses position 0 and repeats the last slot, giving an item with no book. Clamp exploreK to k−1 and test. | discovery | done (pending merge): explore + frontier ≤ k−1, `explorePositions` returns min(e, n−1) distinct positions in [1, n−1]; also `buildList({hints})` pass-through and MMR redundancy floored at 0 |
| H2 | Follow alerts duplicate when a date moves A→B→C (A>B, B>C and A>C). Compare against the acknowledged date only. | series-follows | done (pending merge) |
| H3 | `isFollowed`/`followedSince`/`snapshotFor`, dossier and following panel call `seriesOf(book)` without `books`, so "sequel to <title>" series can't be followed. | series-follows + integrator | done (pending merge) |
| H4 | `scan_brief.series_watch` ignores finale/planned size ("look for #4" after a finished trilogy) and groups only explicit series; no pytest for `track_release_dates`/`recent_release_changes`. | scanner-feeds | done (pending merge): Python port of series.ts detection/`seriesStatus` in `scan_brief.py` with TS parity fixture (`series_ts.json`); states watch/next-announced/complete, `finale_known`, detected groups; `slip_days` None for partial dates; `test_series_parity.py`, `test_release_tracking.py` |
| H5 | `ratingCI95` clamps to [1, 5]; ratings go to 0.5★. | reading-stats | done (pending merge): clamps to `STARS_MIN`–`STARS_MAX` (0.5–5) from scoring.ts |
| H6 | DNF without `dnf_date` puts all pages on `started_date`; filled-in start dates ignore page count. | reading-stats | done (pending merge): such a DNF is spread forward from its start over D(pages) days (capped at today); D = pages ÷ median per-book pace, else median duration, else prior pace. Also: recap uses `dayOf`, `rankQueue` drops stale ranks, PaceView uses lib `median` |
| H7 | `driftFrames` defaults `legacyPairs` to `[]` while `buildModel` uses `LEGACY_PAIRS`; stale header comments on legacy deltas and r̄. | taste-drift | done (pending merge): default = buildModel's, comments fixed, bare-TasteData `awardBoostOf` = `awardInfo(k).boost`, `priorTaste` rounds 6 dp like `sliderTasteAt`, frames carry `axes` (all `themeDistribution` axes). Wiring left: `taste-drift.tsx` should read `frame.axes` for every axis |
| H8 | Orbit thumbnails show cached `urls[0]` with no `onError` (404 on ISBN miss); TS tries one ISBN, Python all; untested `valid_cover`/`looksLikeCover`. Lib + orbit + fixture done; wiring left: BookCover prop `isbns` (callers `isbns={bookIsbns(book)}`) and import `COVER_CACHE_KEY` from lib/covers. | covers + integrator | done (pending merge) |
| H9 | Honors: year-less Wikidata nominations can duplicate; stage upgrades don't re-alert; `--add` lacks validation; app Award Watch shows muted/dismissed books; a 429 aborts the whole loop. | awards-honors | done (pending merge): `same_honor` year-less merge + "updated" outcome; `honorAlertKey`/`honor_alert_key` (`\|longlist` suffix) with aliases, TS + Python golden; ledger migrates legacy longlist keys; `--add` shares CSV validation, default stage, "same" no write; `collectHonorAlerts` skips muted/dismissed, workspace uses `unseenHonorAlerts`/`seenAlertKeys`; 429 backoff (15/30/60 s, Retry-After, 3 retries, breaker 3 authors / 600 s) |
| H10 | Wildcard: "well-regarded" isn't enforced; "award-winning author" shows for uncatalogued awards; `learningBits` measures an answer the card never collects; no Python mirror (C8). | wildcard | done (pending merge): catalogue regard gate with fallback, catalogue-only award reasons (nominee ≥ shortlist), `learningBits` dropped ("Another" stays a non-signal); Python mirror still C8 |
| H11 | Clustering thresholds for candidate themes (link 0.60 / distinct 0.75; hashed fallback 0.35 / 0.50) are unvalidated: tune after David's first accept/reject decisions. | weekly-enrichment | todo |

## Log
- 2026-12-15: weekly cloud run (scheduled): added Kaliane Bradley's A Visit to the Husband Archive (discovered, Sceptre 2027-05-06); no honors (BSFA/PKD/Kitschies 2026-works lists due Jan 2027). No plan item fixed: H1–H10 done, H11 waits on David's first theme accept/reject; A8c/A8d gated on A7; C items need network or are features. Review: model replay, 0 events (no ratings in data/), so predictions are prior-only (new book 3.7★ ± 1.0, P(≥4★) 0.50, below threshold 73); calibration gate not run (needs ≥ 20 ratings). No `Weekly enrichment` commit on main yet: enrich.yml's first scheduled run is Wed 2026-12-16.
- 2026-12-13: enrichment moved off David's machine to GitHub Actions (`.github/workflows/enrich.yml`, Wednesdays 03:40 UTC: enrich.py --only-new, fetch_covers, fetch_awards, build_feeds, schema check, commit to main; secret ANTHROPIC_API_KEY), so other users of the app never need a local step. Items above that say "run on David's machine" now run there.
- 2026-12-13: weekly cloud run (scheduled): quiet week, no new books or honors; re-confirmed 3 stale records' sources; feeds and site rebuilt. No pipeline changes (routine scope). Calibration evaluation skipped: model replay has 0 rating events (needs ≥ 20).
- 2026-12-13 (empty <75% lane): the stretch lane used a fixed match_score < 75 cut on P(≥4★), whose distribution moves with r̄ and the tier priors (an otherwise-unknown core-author book is already ≈73%); onboarding makes every chosen author core, so a browser profile with a few high ratings had every unread book ≥ 75 and the lane was empty. `horizonCutoff(books)` in lib/themes.ts keeps 75 but rises (cap 85) so the lane always holds the lowest fifth of unread books (min 3); used by the orbital bands, Horizon counts, dynamic-theme frontier counts and `pickHorizonNudges`. Mirrored in emberglass.
- 2026-12-13 (follow-up): removed Palaces of the Crow and Exodus: The Helium Sea (2027 dates were UK paperbacks of 2026 hardbacks); WEEKLY_RUN gh paths now use the renamed repo drphagefordays/perihelion. Open data question: The Eighth Face pages (record 512 pp / 9780316586764 vs Hachette US 384 pp ebook 9780316587471).
- 2026-12-13 (weekly run, after the external scanner's run that day): scan added 4 books, updated 6 (sources in data/runs.json); calibration.test triage-count test no longer assumes ≤30 books; A8e and I7 done. Review: scan model = replay, reason `no-saved-model`, 0 events (data/ has no ratings; real signals live in the browser), so predictions are prior-only (≈3.9–4.8★ ± 1.0, ordered by tier, then tags: core space-opera/hard-SF first, watchlist speculative-history last). Finding, no change made: with zero evidence 22 of 35 books sit at P(≥4★) ≥ 0.73, the email threshold, so the threshold separates little until ratings arrive; revisit with A7's gate, not before. Calibration gate (A7/A8e) not run: 0 ratings in data/ (needs David's export with ≥ 20). Discovery: look-for and frontier rotate by ISO-week draw as designed; candidate themes, new authors and forthcoming are empty because candidates.json / forthcoming.json / enrichment run only on David's machine.
- 2026-12-13: B7 (backlist books from the last year as calibration material) done (pending merge); live fetch pending on David's machine.
- 2026-12-13: scanner-feeds: H4 (series watch mirrors series.ts detection + status, release-tracking tests) and I9 (stamps from `--today`) done (pending merge).
- 2026-12-12: UI batch: G1 (stars ± sd everywhere a score shows, app + feeds, shared format fixture) and I10 (theme radar from `themeDistribution`, candidate-theme panel with Undo) done (pending merge).
- 2026-12-12: open-themes PR: F1–F5 and the F6 data function built, app passes themes.json to the model, E1 finished for all mechanics; skill refinement found H1–H11.
- 2026-12-12: PR #19 integrates the feedback, data-layer, scanner and enrichment batches (A1–A4, A6, A8a, B1–B6, C9, I1–I4), deploys the site, records D1 (stars) and D2 (no UCSD), and adds F (open themes) and G1.
- 2026-12-12: feedback-signals batch: A1, signals side of A3, A8a (signals.ts), I3, part of I2 done (pending merge).
- 2026-12-12: plan written. ed49ec9 landed A5, A7 (tooling), A8b, part of A2 and A8a, E1 for two skills.
- 2026-12-12: B3 (Open Library forthcoming sweep → data/forthcoming.json) and C9 (server-side refusal fallbacks on direct enrichment calls) done in worktree wt-enrich, pending merge.
