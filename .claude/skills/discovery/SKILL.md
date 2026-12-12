---
name: discovery
description: Use when changing how Perihelion finds or ranks books the reader doesn't track yet (similarity, Constellation, discovered authors, candidate generation, list ranking, exploration, diversity).
---
# Discovery

## Where
- `web/lib/similarity.ts` (also `hash01`, `isoWeek`; the legacy cosine wildcard and `tasteVector` are deleted)
  - `bookVector` = the model's `tagValues` (own tags 0.8^i, author tags +0.35, ½·hand + ½·`tag_probs` when present); `findAuthor` = the model's (aliases).
  - `similarityProfile` / `profileSimilarity` / `bookSimilarity`: s = α·cos_tag + (1−α)·cos_emb, each block L2-normalised, `TAG_BLOCK_WEIGHT` α = 0.5. If either book lacks an `embedding` (or lengths differ) s = cos_tag. No embeddings and no tag_probs → exactly the old tag cosine.
  - `nearestNeighbours(target, pool, authors, k=7, min=0.15)`: same signature and `{book, similarity, shared}` shape; now embedding-aware.
- `web/lib/discovery.ts`
  - `isCandidate(book, authors)`: the one definition (not read/reading/dnf/rated/dismissed/cataloged, author or book tier not muted; "want" stays a candidate).
  - `rankForYou(model, books, {authors, taste?, by?, candidatesOnly=true, limit?})` → `RankedBook {book, prediction, contributions, reasons, explanation}`; sorted by expected utility (or pLike), ties pLike then id. `explain()` = top 3 μᵢxᵢ terms ≥ 0.1★ in words ("Hard Science Fiction you rate highly", "Clarke winner", "an author you follow closely").
  - `exploreSlots(model, books, week, k, {authors?, exclude?, taste?})`: batch Thompson sampling, one draw w̃ = μ + Lz per slot, z from `mulberry32(fnv1a("explore:"+week))`, pool sorted by id. Items add `sampledUtility` and `uncertainty` (largest xᵢ(Σx)ᵢ term, e.g. "little evidence yet on First Contact").
  - `buildList(model, books, {authors, week, taste?, k=10, lambda=2/3, exploreK=round(0.2k)})`: MMR with rel = expected stars, sim = `profileSimilarity`; λ = 2/3 makes an exact duplicate cost 0.5★. Explore picks exclude the exploit picks and sit at `explorePositions(n, e)` (evenly spaced, never first; 10/2 → [3, 7]). MMR fills if explore runs short.
  - `listCalibration(list, model, books)` → `{kl, history, list} | null`: Steck's KL(p‖q̃), q̃ = 0.99q + 0.01p; mixes from the model's tag features; history = read, reading, rated or liked.
- `web/lib/discovery-hints.ts`: `parseDiscoveryHints(candidates, tasteQuery, basisId)` → `{candidateRank, tasteQuery}` (query only when `basis_id` equals data/embedding_basis.json `id`); `queryCosine`; `compareByHints` = candidate rank (lower first) then taste-query cosine (higher first), 0 otherwise. Tie-breakers only: `rankForYou({hints})` applies it after utility and pLike, before id; the workspace list sort after score (and expected utility) / date + score.
- Consumers: workspace `visibleBooks` sort (model score + hints), `book-constellation.tsx`, `orbital-bridge.tsx`, `orbital-trajectory.tsx` (nearestNeighbours). `rankForYou`/`buildList`/`exploreSlots` are not yet shown in the UI.
- New books come from the weekly scan (`data/books.json`, tier `discovered`); candidate generation is weekly-enrichment's job.

## Invariants
- No private taste: relevance, explanations and exploration all read the `lib/model` posterior.
- Deterministic: same posterior + candidates + week → same list, independent of input order. No clock reads.
- Pure functions; components only call them.

## Limits
- 11 hand tags; many books share a tag set → ties until embeddings land.
- With no ratings Σ is the diagonal prior, so Thompson mostly follows tag count; it matters once ratings make Σ uneven. α, λ and the explore share are untuned (no data); tune via replay.
- Single user → content-based only (Lops et al. 2011).

## Planned
- Candidate generation in the scan: award-ballot graph with personalised PageRank (Haveliwala 2002; Pixie 2018), author expansion (`similar_to`, Wikidata P737), forthcoming sweep, ISBN/OL dedupe; candidate reason paths into explanations.
- Optional item-item similarity from UCSD Goodreads (Wan & McAuley 2018).

## Test
`cd web && npx vitest run lib/discovery.test.ts lib/discovery-hints.test.ts` covers: hint parsing/basis check and ties-only ordering; isCandidate; tag-only similarity equals the old cosine on shipped data; embeddings break tag ties; per-week determinism and order independence; TS shows a high-variance book more than an equal-mean low-variance one (sign test over 400 weeks); MMR beats pure ranking on diversity and calibration KL; λ = 1 equals pure ranking; explore positions. Planned: offline prequential replay (nDCG@10, coverage, bootstrap CIs).
