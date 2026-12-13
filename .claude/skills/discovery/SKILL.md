---
name: discovery
description: Use when changing how Perihelion finds or ranks books the reader doesn't track yet (similarity, Constellation, discovered authors, candidate generation, list ranking, exploration, diversity).
---
# Discovery

Read `.claude/skills/perihelion-backend/SKILL.md` and `.claude/BACKEND_PLAN.md` first.
Discovery decides which untracked/unread books to show and in what order. It keeps
no taste of its own: relevance, reasons and exploration all read the `lib/model`
posterior (`DiscoveryModel = Pick<Model, "post" | "vectors" | "featuresOf">`).
Candidate *generation* (award graph, author expansion, forthcoming sweep) is
weekly-enrichment's job; discovery only orders what is in `data/books.json`.

## Files (owned)
| File | Contents |
| --- | --- |
| `web/lib/discovery.ts` | `isCandidate`, `explain`, `rankForYou`, `exploreSeed`, `exploreSlots`, `explorePositions`, `buildList`, `historyBooks`, `listCalibration`; constants `REASON_MIN_STARS`, `REASON_MAX`, `LIST_LAMBDA`, `EXPLORE_SHARE`, `CALIBRATION_ALPHA` |
| `web/lib/similarity.ts` | `findAuthor`, `bookVector`, `dot`/`norm`/`cosine` (sparse tag vectors), `similarityProfile`, `profileSimilarity`, `bookSimilarity`, `nearestNeighbours`, `hash01`, `isoWeek`; `TAG_BLOCK_WEIGHT` |
| `web/lib/discovery-hints.ts` | `DiscoveryHints`, `NO_HINTS`, `parseDiscoveryHints`, `queryCosine`, `compareByHints` |
| `web/lib/discovery.test.ts`, `web/lib/discovery-hints.test.ts` | tests (below) |

## Who calls what (verified Dec 2026)
- `lib/data.ts:loadInitialRadarData` reads optional `data/candidates.json`, `data/taste_query.json`,
  `data/embedding_basis.json` and calls `parseDiscoveryHints(candidates, tasteQuery, basis.id)`;
  `app/page.tsx` passes `discoveryHints` to the workspace (default `NO_HINTS`).
- `book-radar-workspace.tsx`: `hintOrder = compareByHints(discoveryHints)` is the last tie-break of the
  `visibleBooks` sort: score mode `rating·20 + match_score`, then `prediction.utility`, then hints;
  date mode `release_date`, then `match_score`, then hints. No id fallback there (Array.sort is stable).
- `nearestNeighbours`: `book-constellation.tsx` (k = 7), `orbital-bridge.tsx` and `orbital-trajectory.tsx` (k = 5).
- `bookVector` + `cosine` (tag-only): star-to-star links in `book-constellation.tsx` (s ≥ 0.8) and
  `orbital-bridge.tsx` ambient filaments (s ≥ 0.78 or same author).
- `hash01`: layouts in constellation/bridge, `lib/themes.ts` palette pick. `isoWeek`: `wildcard-card.tsx`.
- **Not called anywhere in the app:** `rankForYou`, `exploreSlots`, `buildList`, `listCalibration`,
  `explain` (C11). Only tests exercise them.
- Data on main today: 28 books, no `embedding`, no `tag_probs`, no ratings, `post.events = 0`; the three
  hint files are absent, so hints are empty. Feature space d = 19 (bias, 11 tags, 7 others), Σ diagonal.

## How it works

### Candidates: `discovery.ts:isCandidate(book, authors)`
False when `reading_status` is read/reading/dnf, `rating > 0`, `user_signal === "dismissed"`,
`is_cataloged`, or tier muted, where tier = `findAuthor(book, authors)?.tier ?? book.tier`
(the author's tier wins over the book's). `want` books stay candidates.

### Similarity: `similarity.ts`
- `bookVector(book, authors)` = `model/features.ts:tagValues`: own tags `OWN_DECAY^i` = 1, 0.8, 0.64…
  (max over repeats), +`AUTHOR_TAG_WEIGHT` 0.35 per author tag, then if `tag_probs` exists
  v_k = ½·hand_k + ½·clamp(p_k, 0, 1) over the union of keys.
- `similarityProfile` stores the raw tag vector, the L2-unit tag block and the L2-unit embedding
  (`null` when missing, all zero or non-finite).
- `profileSimilarity(a, b)` = α·cos_tag + (1−α)·cos_emb with α = `TAG_BLOCK_WEIGHT` = 0.5
  (equal weight: no data to tune it; each block caps at ½ so neither decides alone). This equals the
  cosine of the concatenation [√α·tagUnit ‖ √(1−α)·embUnit]. If either embedding is null or lengths
  differ (different PCA fits), s = cos_tag (missing cos_emb imputed by cos_tag). Range: [0, 1] tag-only,
  [−1, 1] with embeddings (PCA-centred projections). No embeddings + no tag_probs = the pre-embedding
  tag cosine exactly (tested).
- `nearestNeighbours(target, pool, authors, k = 7, minSimilarity = 0.15)` → `{book, similarity, shared}`,
  excludes the target id, sorted by similarity then id; `shared` = common tags by product of weights.
- `hash01(text)`: FNV-1a 32-bit → `(h % 100000)/100000`. `isoWeek(iso)` → `"YYYY-Www"` (Thursday rule),
  computed in UTC from `${iso}T12:00:00Z`.

### Exploit: `discovery.ts:rankForYou(model, books, {authors, taste?, by?, candidatesOnly?, limit?, hints?})`
- Pool = `isCandidate` books unless `candidatesOnly === false`. x = `model.vectors.get(id) ?? model.featuresOf(book)`.
- Each item: `prediction = predict(post, x)` (utility μᵀx, utilityVar xᵀΣx, rating clamped to
  [0.5, 5], sd = √(xᵀΣx + 0.8²), pLike = Φ((r̄ + μᵀx − 3.75)/sd)), `contributions` (μᵢxᵢ by group),
  `reasons`, `explanation` (reasons joined by " · ").
- Sort: `utility` (or `pLike` when `by: "pLike"`) desc → pLike desc → `compareByHints` (if given) → id.
  Sorting on unclamped utility avoids ties at the 0.5/5★ clamps; same order as expected stars.
- `explain(model, book, taste)`: per-feature μᵢxᵢ (all `emb:*` summed into one `"emb"` term, bias
  dropped), keep |term| ≥ `REASON_MIN_STARS` 0.1★ (a fifth of the half-star step), positive terms
  first, then |term| desc, then name; at most `REASON_MAX` 3. Exact additive decomposition of a linear
  predictor, so reasons are faithful. `reasonText` words tags (via `taste.tag_weights[k].label`),
  honors (`sortHonors` + `awardInfo(...).short`), pedigree, imprint, tiers, series, emb; unknown features
  fall to `"<feature> counts for/against it"`.

### Explore: `discovery.ts:exploreSlots(model, books, week, k, {authors?, taste?, exclude?})`
- Batch Thompson sampling (Thompson 1933; Agrawal & Goyal 2013; Kandasamy et al. 2018; Russo et al. 2018).
  Pool = candidates not in `exclude`, sorted by id. L = `cholesky(Σ)` (diagonal clamped at 1e-12).
  Per slot: z ~ N(0, I_d) from `mulberry32(exploreSeed(week))`, `exploreSeed = fnv1a("explore:" + week)`,
  w̃ = μ + Lz, pick the unpicked argmax w̃ᵀx (first index wins ties). One draw per slot, not per list.
- P(book picked) = P(it is the best remaining under the posterior): uncertain books get shown in
  proportion to their chance of being great.
- Item adds `sampledUtility` (w̃ᵀx) and `uncertainty`: "the model is unsure (±s★)" with
  s = √(xᵀΣx) (utility sd, *without* rating noise), plus the feature group with the largest
  xᵢ(Σx)ᵢ share (tag → "little evidence yet on <label>", emb, honor/pedigree, tier; others: head only).
- Cost: O(d³) Cholesky + O(k·(d² + n·d)) per call.

### List: `discovery.ts:buildList(model, books, {authors, week, taste?, k = 10, lambda, exploreK, frontierK, themes?, hints?})`
- Slot budget (H1): `room = k − 1`; exploreK ≤ room, frontierK ≤ room − exploreK (both floored), so
  position 0 is always an exploit pick (the model's best book) and every item has a book, whatever the
  caller passes. k = 1 → one exploit pick.
- `cands = rankForYou(model, books, {authors, taste, themes, hints})`; MMR keeps the earlier-ranked
  book on exact ties, so hints order model ties in the list too. rel_i = r̄ + utility_i (stars,
  unclamped, not min–max scaled), sim = `profileSimilarity`.
- MMR (Carbonell & Goldstein 1998) via `mmrExtend`: argmax λ·rel − (1−λ)·max(0, max_{j∈S} sim(i, j)), strict
  improvement > 1e-12 (earlier = better-ranked index wins ties). Redundancy floors at 0: a negative
  embedding cosine ("opposed") is treated as unrelated, not rewarded. λ = `LIST_LAMBDA` = 2/3: an exact
  duplicate (s = 1) pays (1−λ)/λ = 0.5★, one half-star rating step. λ = 1 = pure ranking (tested).
- k − exploreK exploit picks first, then `exploreSlots(..., exploreK, {exclude: exploit ids})`,
  exploreK default round(k·`EXPLORE_SHARE`) = round(0.2k) (2 of 10). If exploit + explore < k, MMR fills
  the rest (with the explore picks counted as already listed).
- Explore items go at `explorePositions(n, e)`: c = min(e, n−1) positions p_i = round(i·n/(c+1)),
  provably distinct and in [1, n−1] (step n/(c+1) ≥ 1); 10/2 → [3, 7], 5/1 → [3], 2/2 → [1]. Fixed positions keep position bias equal for explore and
  exploit picks so later feedback on them is comparable. Items carry `slot: "exploit" | "explore"`.

### Frontier slot (plan F5): `discovery.ts`
- `frontierElements(model, books, book, {authors, themes, taste})`: active child themes on the book with
  < `FRONTIER_MAX_RATED` (3) rated books, then the author if it has < 3 rated books.
- `frontierSlots(model, books, week, k, opts)`: batch Thompson, seed `frontier:<week>`; explanation
  "new theme for you: X, because you like P" when μ_P > 0.
- `buildList({frontierK = FRONTIER_SLOTS (1) when k ≥ 3, themes})` puts the pick at the last free
  position (`slot: "frontier"`, with a `frontier` element); `frontierK: 0` turns it off. Clamped with
  exploreK to k − 1 in total (see List).
- `RankOptions/ExploreOptions.themes`: `explain` rewrites a positive parent reason as
  "<child>, because you like <parent>" and names `theme:` terms.
- With 0 ratings every author is frontier, so the slot is just a Thompson pick until ~3 books per
  author are rated. Tests: `lib/discovery.test.ts` "frontier slot (F5)"; distribution: `lib/themes.test.ts`.

### Calibration diagnostic: `discovery.ts:listCalibration(list, model, books)`
Steck 2018: KL(p ‖ q̃) = Σ_g p(g) log(p(g)/q̃(g)), q̃ = (1−α)q + αp, α = `CALIBRATION_ALPHA` 0.01 (keeps KL
finite when the list misses a subgenre). Mix per book = its positive `tag:*` features (model vector, so
tag_probs count) normalised to 1, averaged per book (`tagMix`, books with no tag mass skipped).
p from `historyBooks` (read, reading, rated or `user_signal === "liked"`). Returns `{kl, history, list}`,
or null when either mix is empty. Accepts books or `{book}` items.

### Hints: `discovery-hints.ts`
- `parseDiscoveryHints(candidates, tasteQuery, basisId)`: `candidateRank[id]` = row `rank` if finite else
  1-based row index; first row per id wins; malformed rows dropped. `tasteQuery` kept only when `basisId`
  is set, `taste_query.basis_id === basisId` and the embedding is a non-empty finite array.
- `queryCosine(book, query)`: plain cosine, null if either is missing, lengths differ or a norm is 0.
- `compareByHints(hints)`: candidate rank asc (unranked = ∞ last), then query cosine desc (missing last),
  else 0. Tie-breaker only: PPR rank (Haveliwala 2002) and HyDE cosine (Gao et al. 2022) are
  unvalidated, so they never override the posterior (principle 1).

## Invariants
1. No private taste: every score is from `predict`/`post.mean`/`post.cov`; hints only break exact ties.
2. Deterministic: same posterior + candidate set + week → same output, independent of input order
   (exploreSlots sorts by id; rankForYou ends on id). No clock reads; the week is passed in.
3. Candidates are defined once (`isCandidate`); exploit and explore never share a book in one list.
4. `bookVector` is the model's `tagValues`, so "similar" and "scored" use the same tag values.
5. With no embeddings and no tag_probs, similarity equals the legacy tag cosine.
6. Pure functions; components only call them.

## Testing
```
cd /home/user/<worktree>/web
npx vitest run lib/discovery.test.ts lib/discovery-hints.test.ts   # discovery.test.ts: 29 tests, all pass (Dec 2026)
npx next typegen && npx tsc --noEmit
npx eslint lib/discovery.ts lib/discovery-hints.ts lib/similarity.ts lib/discovery.test.ts lib/discovery-hints.test.ts
```
- `discovery.test.ts` uses the shipped `data/*.json` with `TODAY = "2026-12-12"` and a
  `syntheticModel(names, mean, variance, vectors)` helper (hand-built `Posterior`: must set
  `ratingMean`, `ratingSum`, `ratingCount`). Covers: isCandidate exclusions; tag-only similarity =
  old cosine on shipped data; embeddings break tag ties; mismatched lengths fall back to tags;
  rankForYou order + words; `candidatesOnly: false`; Thompson determinism per week, order independence,
  `exclude`, variation over 12 weeks; high- vs low-variance sign test over 400 weeks (z > 4, H rate
  0.5–0.75); MMR more diverse and lower KL than pure ranking, λ = 1 = pure; explore positions [3, 7]
  in a 10-list, stable per week; MMR fill with 3 candidates; listCalibration null / ≈0; explorePositions cases.
  H1 block ("buildList slot clamping"): explorePositions sweep n 0..30, e 0..n+2 (min(e, n−1) distinct,
  sorted, in [1, n−1]); buildList k = 2/3/4/10 with exploreK = k, with frontierK 1/k/2k, frontier-only
  = k, and k = 1 (every item has a book, no duplicates, slot 0 exploit = rankForYou's best); hints
  pass-through orders model ties; MMR floor (opposed embedding gets no bonus). All 12 fail on the old code.
- `discovery-hints.test.ts`: parsing and basis check, `queryCosine`, `compareByHints`, rankForYou with
  hints reorders only model ties.
- Not tested: `isoWeek`, `hash01`, `explain` term ordering beyond word matching, `by: "pLike"`.

## Pitfalls (break silently)
- `buildList` silently clamps exploreK/frontierK (explore + frontier ≤ k − 1): asking for k explore
  slots returns k − 1. Callers that need "all explore" should call `exploreSlots` directly.
- `vectorOf` prefers `model.vectors.get(id)`: passing an edited copy of a book with the same id silently
  scores the model's cached vector, not the edit.
- Thompson draws are aligned to feature *indices*: adding a tag, an embedding dim or (F2) a theme
  feature changes d and reshuffles every week's picks; not a bug, but explore lists jump after a schema change.
- The "±s★" in `uncertainty` is the utility sd (√xᵀΣx), smaller than `prediction.sd` (adds 0.8★ rating noise).
- Missing-embedding imputation favours un-embedded books: a tag-identical book with no embedding scores
  s = 1, above an embedded near-twin (0.5 + 0.5·0.95). Tested as intended behaviour; matters once
  only some books are embedded.
- Embedding cosines can be negative. MMR floors redundancy at 0, but `nearestNeighbours` still reports
  the signed similarity (filtered by `minSimilarity`).
- `similarity.ts` counts every tag on the book; the model and `tagMix` only see tags in
  `taste.tag_weights` (`buildFeatureSpace`). A book tag missing from tag_weights affects similarity and
  MMR but not score or calibration KL.
- Constellation links and bridge filaments use tag-only `cosine(bookVector)` while `nearestNeighbours`
  is embedding-aware: once embeddings land, the links and the neighbour list can disagree.
- `reasonText`/`uncertaintyText` know only today's feature groups; new groups (F2 `theme:*`) fall to the
  generic `"<feature> counts for it"` text and a bare "unsure" head until handled.
- `hash01` has only 100 000 buckets; fine for layout, not for ids.

## Known limits with thin data
- No ratings, events = 0: Σ is the diagonal prior (sd tag 0.25, tier 0.3, series 0.3, honor 0.2,
  pedigree 0.15, imprint 0.1, bias 0.3). Thompson variance xᵀΣx then grows with the *number* of
  features a book has, so exploration mostly favours multi-tag/honoured books, not genuinely unknown
  ones. It becomes meaningful when ratings make Σ uneven.
- 11 hand tags and repeated tag sets (3 books share space-opera/political-imperial/cosmology) → many
  exact model ties; hints would break them, but no hint files exist on main yet.
- α = 0.5, λ = 2/3, explore share 0.2 and the 0.1★ reason floor are untuned principled defaults; tune
  with the prequential replay (`lib/model/evaluate.ts`, nDCG@10 vs intra-list diversity/coverage) once
  ≥ 20 ratings exist (A7 gate). With 28 books, MMR and KL differences are a few books either way.
- Single user → content-based only (Lops, de Gemmis & Semeraro 2011); item-item CF from UCSD Goodreads
  was declined (D2: do not build).

## Stretch lane (plan J1/J2, Dec 13)
- `stretchList(model, books, {authors, week, taste, themes, k, cutoff, maxPerAuthor=1})`: `buildList`
  restricted (via `eligible`) to books with round(100·pLike) < cutoff and not liked; asks for 2k and keeps
  one per author. Frontier uses `genres: true`: base tags with < 3 rated books are `kind: "genre"` elements.
- `lib/themes.ts pickHorizonNudges(..., cutoff, {model, week, themes})` maps it to HorizonNudge (no model → []).
  `buildDynamicThemes` horizonKind "frontier" = < 3 familiar books (read/reading/rated/liked/tracked author).
- `lib/expansion.ts suggestExpansionAuthors` with a model ranks by Bayes-UCB μ + 1·σ of a typical book
  (candidate's tags, no tier) + 0.05★ for a similar_to anchor; hand weights only without a model.

- J6 `idsSlots(model, books, week, k, opts)`: deterministic IDS (Russo & Van Roy 2018; Kirschner & Krause 2018), used for the stretch lane's explore slots (`buildList({explore: "ids"})`). J15 `isConfidentDislike` / `isConfidentDislikeStored`.

## Open items (BACKEND_PLAN.md ids)
- J8 `stretchTarget(model, books, β=0.2)` (rated-genre mix spilled to co-occurring genres) + `calibratedOrder` (greedy stars − 0.5★·KL(p*‖q̃), Steck 2018) reorder the stretch lane inside `stretchList`. J13 `retiredGenres(model, books)`: ≥ 3 rated and P(w > 0) < 0.2 → the stretch lane skips books led by that genre. J12 `listMetrics(model, list, authors, target)` (genre coverage, intra-list diversity, KL) and `model/evaluate.frontierOutcome` (frontier hit rate, Beta(1,1), serendipity share) printed by `npm run evaluate`.
- J9 bridge labels in `expansion.suggestExpansionAuthors` come from the posterior when a model is given (`BRIDGE_LIKED_P`, `BRIDGE_FRONTIER_RATED`, `BRIDGE_FRONTIER_MIN_P`). J10 candidates.json `stretch` (embedding kNN outside the top genres) → `DiscoveryHints.stretchRank`; `stretchList` applies `forStretch(hints)`. J11 `screenScouted(model, found, {fallbackTags, limit})` screens live theme scouting.
- **C11** (integrator, UI): `buildList` now reaches the app through the stretch lane (J1); a main "for you"
  list and `llm_profile` are still not shown.
- **F5** built (see Frontier slot above); brief side lives in scan_brief.py `frontier`.
- **F6**: `web/lib/themes.ts:themeDistribution(model, themes, n, {taste})` built (parents + strongest
  children, slider-scale mean ± sd, support/rated, sorted by weight × support); UI wiring is integrator's.
- **F2** (preference-model): `theme:<key>` features; discovery must word them in `reasonText` /
  `uncertaintyText` and include them in `tagMix` if calibration should see themes.
- **F3** (weekly-enrichment): `theme_probs` per book; similarity may want them in the tag block.
- **G1** (feedback-signals helper + UI): stars ± sd display; reuse `formatPrediction` for discovery lists.
- **C6, C10** (enrichment/awards): more PPR edges and non-tracked nominees feed `candidates.json` → hints.
- **I6** (integrator): posterior `basis_id`; the taste-query basis check here already exists.
- **A7** gate: needed before tuning α, λ, explore share.
- **H1** done (pending merge): slot clamping, distinct explore positions; also hints pass-through and
  the MMR redundancy floor.
