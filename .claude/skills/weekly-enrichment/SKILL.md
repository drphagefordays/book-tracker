---
name: weekly-enrichment
description: Use when changing what Perihelion's weekly scan gathers or computes about books before scoring: synopsis embeddings, Claude enrichment (tag probabilities, normalised descriptions, series facts), candidate generation (award-ballot graph, author expansion), dedupe ids.
---
# Weekly enrichment

## Where
`scripts/enrich.py` (CLI) and `scripts/perihelion/enrich/` (embeddings.py, claude.py, candidates.py). Writes fields on books in `data/books.json`: `embedding` (k=16 PCA dims), `tag_probs`, `series`/`series_number` when confident, `llm_profile` (cached Claude output with input hash), and `data/candidates.json`.

## Design
- Embeddings: sentence-transformers all-MiniLM-L6-v2 (Reimers & Gurevych 2019) if installed, else a deterministic hashed TF-IDF fallback; PCA to 16 dims fitted on the catalogue each run (the posterior is rebuilt by replay, so refitting axes is safe).
- Claude enrichment (optional, needs `anthropic` + credentials on David's machine): per new or changed book (cache key = hash of title+author+synopsis), Claude returns structured JSON: subgenre probabilities over the taxonomy, a neutral 80–120-word reader's description (themes, tone, pacing, setting), series facts with confidence, comparable titles. The description is what gets embedded (LLM-augmented item representation: Xi et al. 2023, KAR), so marketing-copy noise drops out. A taste query is written by Claude from the reader's top-rated books and embedded as a hypothetical document (HyDE, Gao et al. 2022) to retrieve candidates.
- Candidates: personalised PageRank over a book–author–award-ballot graph seeded from liked/high-rated books (Haveliwala 2002; Eksombatchai et al. 2018), plus `similar_to` edges.
- Claude API usage: official `anthropic` SDK, `anthropic.Anthropic()` (credentials from `ant auth login` or ANTHROPIC_API_KEY), model `claude-opus-5-5`, structured outputs via `output_config={"format": {"type": "json_schema", "schema": ...}, "effort": "medium"}`, check `stop_reason` (refusal/max_tokens) before parsing; Batches API (`client.messages.batches`) when more than ~20 books (50% cost, no fallbacks there). Never live-call in tests: inject a fake client.

## Test
`python3 -m pytest scripts/tests -q` with fixture books and a fake client.
