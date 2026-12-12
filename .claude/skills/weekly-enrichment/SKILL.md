---
name: weekly-enrichment
description: Use when changing what Perihelion's weekly scan gathers or computes about books before scoring: synopsis embeddings, Claude enrichment (tag probabilities, normalised descriptions, series facts), candidate generation (award-ballot graph, author expansion), dedupe ids.
---
# Weekly enrichment

## Where
- `scripts/enrich.py`: CLI, `run(argv, data_dir=, client=, embedder=, sleep=, log=)` (injectable for tests).
- `scripts/perihelion/enrich/claude.py`: Claude profiles, cache, Batches, HyDE taste query.
- `scripts/perihelion/enrich/embeddings.py`: encoders, PCA basis, projection.
- `scripts/perihelion/enrich/candidates.py`: personalised PageRank candidates.
- Tests: `scripts/tests/test_enrich.py`.

Writes:
- `data/books.json` per book: `tag_probs`, `llm_profile` {description, confidence, series {name, number, confidence}, model, prompt_version, input_hash}, `embedding` (16 floats, 4 dp), and `series`/`series_number` only where missing and Claude's series confidence ≥ 0.8. `updated_at` is bumped only when a book changed.
- `data/embedding_basis.json`: encoder id + state (hashed idf), mean, 16 components, variance, scale, `id` (content hash).
- `data/enrich_cache.json`: Claude answers (and refusals) keyed by sha256(kind, model, PROMPT_VERSION, inputs).
- `data/taste_query.json`: HyDE text, seed ids, `embedding`, `basis_id`, `embedder`.
- `data/candidates.json`: seeds, params, ranked `books` and `authors` with `score`, `rank`, `provenance`.

## Run (David's machine, weekly)
```
ant auth login   # or set ANTHROPIC_API_KEY
pip install anthropic sentence-transformers   # both optional; numpy comes with sentence-transformers
python3 scripts/enrich.py --only-new          # weekly: new books only
python3 scripts/enrich.py --batch             # first full run: Batches API, half price, up to 24 h
python3 scripts/enrich.py --dry-run           # no API calls (cache only), no writes
```
Flags: `--today YYYY-MM-DD`, `--only-new`, `--no-claude`, `--batch`, `--dry-run`, `--refit-basis`, `--embedder auto|st|hashed`.
Without `anthropic` or credentials the Claude step is skipped (cached profiles still apply) and everything else runs.
The sandbox cannot reach api.anthropic.com or Hugging Face: never run live there; the repo's data has no embeddings until David runs this.

Cost (claude-opus-5-5, $4 / $20 per MTok; Batches half): a book is ~1k input tokens and a few hundred output tokens plus adaptive thinking at effort medium, roughly $0.02–0.05. A first full run of ~30 books is about $1 (≈ $0.50 batched); a weekly `--only-new` run with a few new books costs cents; cached books cost nothing. Changing `PROMPT_VERSION`, the model or the tag vocabulary re-asks every book.

## How
Order: Claude profiles → embeddings (so the description is what gets embedded) → taste query → candidates.

**Claude** (`claude.py`). `anthropic.Anthropic()`, `client.messages.create(model="claude-opus-5-5", max_tokens=16000, system, messages, output_config={"format": {"type": "json_schema", "schema": book_schema(tags)}, "effort": "medium"})`; thinking omitted (adaptive on Opus 5.5), no temperature. Tag vocabulary = `taste.json` `tag_weights` (key, label, description). Answer: `tag_probs` for every tag (independent multi-label P), ~80-word spoiler-free neutral `description`, `series` {name, number, confidence}, `confidence`. Hand tags are not sent, so `tag_probs` is independent evidence for the ½·hand + ½·p blend in features.ts. Only book-level data is sent (title, author, synopsis, known series, imprint, year); a test checks no ratings/notes/dates/tiers leak.
- `stop_reason` is checked before content: `refusal` → `Refused`, cached (not re-asked until inputs change); `max_tokens` → `Truncated`, not cached. Then `validate_profile` (exact key set, finite numbers clamped to [0,1], description 25–200 words, series number > 0).
- API errors: the SDK retries 429/5xx twice; `APIStatusError`/`APIConnectionError` then skip the book for this run.
- `--batch`: `client.messages.batches.create(requests=[{"custom_id": "b"+key[:40], "params": ...}])`, poll `batches.retrieve(id)` every 60 s until `processing_status == "ended"`, read `batches.results(id)` by custom_id (any order). Errored/expired/canceled results are not cached. No server-side fallbacks (not allowed in batches).
- HyDE (Gao et al. 2022): seeds = rated ≥ 4★ (best first), then boosted (feedback_history `boost` with `book_id`) / liked; core-author books fill in when fewer than 3; at most 12; dismissed and DNF never. Claude writes one hypothetical book description in the same register as the per-book descriptions; it is embedded with the current basis. If Claude is unavailable, last week's text is kept and re-projected.

**Embeddings** (`embeddings.py`). Text = `llm_profile.description`, else synopsis (KAR, Xi et al. 2023); fewer than 5 words → no embedding. Encoder: sentence-transformers `all-MiniLM-L6-v2` (normalised) if installed, else hashed TF-IDF (uni+bigrams, signed blake2b hashing into 1024 buckets, sublinear tf, smoothed idf, L2). PCA to K = 16 via the n×n Gram matrix (numpy `eigh`, else cyclic Jacobi), sign fixed (largest loading positive), scaled so the catalogue's mean squared embedding norm is 1 (so posterior.ts `PRIOR_SD.emb` = 0.15 means ~0.15★ a priori), rounded basis saved and used for every projection.

**Candidates** (`candidates.py`). Undirected graph: book–author 1, book–series 1, book–award won 1 / nominated 0.5 (honors), author–award pedigree 0.5 (legacy `awards` strings mapped to catalogue keys), author–author similar_to 0.5. Seeds: rated ≥ 4★ (rating − 3), liked/boosted 1, core authors 1. PPR (Haveliwala 2002) with restart 0.3, dangling mass to seeds, L1 tol 1e-12. Output books follow discovery.ts `isCandidate` (not read/reading/dnf/rated/dismissed/catalogued, author not muted), seeds excluded; authors exclude seeds (core) and muted. Provenance = top 3 in-neighbours by mass sent.

## Invariants
- Stdlib only at import; `anthropic`, `sentence-transformers`, `numpy` lazily imported with a fallback.
- Deterministic: same data + cache + basis → same output. No randomness anywhere.
- A saved basis is reused; it is refit only when missing, built by a different encoder, or `--refit-basis`. A refit re-projects every book and drops embeddings of books that now have no text.
- Projection with a saved basis is bit-stable (tested).
- Claude never overwrites hand/scanner `series`/`series_number`.
- Tests never call the network: fake client, hashed embedder.

## Test
`python3 -m pytest scripts/tests -q` (`test_enrich.py`: schema, stop reasons, validation, cache hits/invalidation, batch path, API errors, series gap-fill, taste seeds, hashed embedder determinism, Jacobi vs numpy, PCA scale/rank, projection stability, refit on encoder change, PPR closed form, dangling mass, ranking/filtering/provenance, CLI end-to-end, dry run, --no-claude, --batch).
Lint: `ruff check scripts/enrich.py scripts/perihelion/enrich scripts/tests/test_enrich.py`; `mypy --ignore-missing-imports scripts/perihelion/enrich scripts/enrich.py`.

## Known gaps / planned
- The app reads `data/candidates.json` and `data/taste_query.json` (with `data/embedding_basis.json` `id`) only as tie-breakers (`web/lib/discovery-hints.ts`); `llm_profile` is typed (`LlmProfile` in types.ts), catalog-owned in merge.ts and validated in schema.ts. The app does not show `llm_profile.description` yet.
- The award graph only holds tracked books: no ballot lists exist yet in `award_catalog.json`, so candidates are re-rankings of tracked books plus `similar_to` authors. Ballots (title, author, year, result) per award would add untracked books.
- Descriptions and synopses are embedded into one space; until every book has a Claude description, the two registers mix.
- Server-side refusal fallbacks are not enabled on the direct path (plain `client.messages.create`); a refused book just keeps its hand tags.
- Dedupe ids (ISBN/OL/Wikidata) are not part of this mechanic yet.
