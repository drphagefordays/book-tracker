---
name: weekly-enrichment
description: Use when changing what Perihelion's weekly scan gathers or computes about books before scoring: synopsis embeddings, Claude enrichment (tag probabilities, normalised descriptions, series facts, refusal fallbacks), candidate generation (award-ballot graph, author expansion), the Open Library forthcoming sweep, the backlist sweep (last year's books for calibration), dedupe ids.
---
# Weekly enrichment

## Where
- `scripts/enrich.py`: CLI, `run(argv, data_dir=, client=, embedder=, sleep=, log=)` (injectable for tests).
- `scripts/perihelion/enrich/claude.py`: Claude profiles, cache, Batches, HyDE taste query.
- `scripts/perihelion/enrich/embeddings.py`: encoders, PCA basis, projection.
- `scripts/perihelion/enrich/candidates.py`: personalised PageRank candidates.
- `scripts/perihelion/enrich/themes.py`: candidate themes (plan F3): average-linkage clustering of Claude's free-text themes, `propose`, `assign_theme_probs` (see the themes skill).
- `scripts/perihelion/enrich/forthcoming.py`: Open Library forthcoming sweep (B3).
- `scripts/perihelion/enrich/backlist.py`: backlist sweep (B7): last year's SF books → `data/books.json` with `origin: "backlist"`.
- Tests: `scripts/tests/test_enrich.py`, `scripts/tests/test_forthcoming.py` (+ fixture `scripts/tests/fixtures/openlibrary_search.json`, fabricated in OL's response shape).

Writes:
- `data/books.json` (B7, step 0): appends at most `MAX_ADD` 40 new backlist books per run (never touches existing ones), each `{id: slug(author)-slug(title), author, author_id, title, release_date (partial ISO), status: "Backlist", origin: "backlist", tags (≤3 from OL subjects via SUBJECT_TAGS, may be []), awards: [], source_name, url, last_reported: today, ol_work?, wikidata?, isbn13? (only when exactly one), cover_url? (covers.openlibrary.org/b/id/<cover_i>-L.jpg), pages? (OL median), honors? (ballots, detected: today)}`; checked with `schema.validate("books")` + `duplicate_problems` before they are added (any problem: none added).
- `data/books.json` per book: `tag_probs`, `llm_profile` {description, confidence, series {name, number, confidence}, model, prompt_version, input_hash}, `embedding` (16 floats, 4 dp), and `series`/`series_number` only where missing and Claude's series confidence ≥ 0.8. `updated_at` is bumped only when a book changed.
- `data/books.json` also: `llm_profile.themes` [{label, description, confidence}] (PROMPT_VERSION 2026-12-12.2) and `theme_probs` {theme key: 0–1} for non-retired child themes.
- `data/themes.json` (F3): new candidates (never active), refreshed candidate support, migrated custom themes; written only when changed.
- `data/embedding_basis.json`: encoder id + state (hashed idf), mean, 16 components, variance, scale, `id` (content hash).
- `data/enrich_cache.json`: Claude answers (and refusals) keyed by sha256(kind, requested model, PROMPT_VERSION, inputs); entries written since C9 also carry `served_by` (response.model) and `fallback` (bool). Older entries without them stay valid.
- `data/taste_query.json`: HyDE text, seed ids, `embedding`, `basis_id`, `embedder`.
- `data/candidates.json`: seeds, params, ranked `books` and `authors` with `score`, `rank`, `provenance`; author rows also carry `name` (authors.json, else a catalogued book's byline, else null) and `tracked`/`tier`.
- `data/forthcoming.json` (B3): `{schema_version: 1, generated, source: "openlibrary", window {from, to}, authors_checked, authors_failed [{author_id, error}], dropped {other_author, no_date, out_of_window, no_work}, books [{title, author, author_id, release_date, isbn13?, ol_work, source_url, matched_existing_id?}], gaps [{id, ol_work?, isbn13?}]}`. `release_date` is partial ISO (`YYYY`, `YYYY-MM` or `YYYY-MM-DD`). Never writes books.json.

## Run (David's machine, weekly)
```
ant auth login   # or set ANTHROPIC_API_KEY
pip install anthropic sentence-transformers   # both optional; numpy comes with sentence-transformers
python3 scripts/enrich.py --only-new          # weekly: new books only
python3 scripts/enrich.py --batch             # first full run: Batches API, half price, up to 24 h
python3 scripts/enrich.py --dry-run           # no API calls (cache only), no writes
python3 scripts/enrich.py --forthcoming-only  # just the Open Library sweep (~1 min)
python3 scripts/enrich.py --backlist          # just the backlist sweep (B7): writes only books.json (~1 min)
python3 scripts/enrich.py --no-network --embedder hashed   # fully offline
```
Flags: `--today YYYY-MM-DD`, `--only-new`, `--no-claude`, `--batch`, `--dry-run`, `--refit-basis`, `--embedder auto|st|hashed`, `--no-network` (implies `--no-claude`, skips the sweep), `--forthcoming-only` (reads the last `data/candidates.json` for candidate authors), `--backlist` (only step 0), `--no-backlist` (skip step 0), `--backlist-max N` (default 40). `--no-network`/`--dry-run` skip the backlist sweep too. One response per URL is shared across the run (`shared_fetch` memo), so the backlist and forthcoming sweeps cost one OL request per tracked author.
Without `anthropic` or credentials the Claude step is skipped (cached profiles still apply) and everything else runs.
The sandbox cannot reach api.anthropic.com, openlibrary.org or Hugging Face: never run live there; the repo's data has no embeddings until David runs this.

Cost (claude-opus-5-5, $4 / $20 per MTok; Batches half): a book is ~1k input tokens and a few hundred output tokens plus adaptive thinking at effort medium, roughly $0.02–0.05. A first full run of ~30 books is about $1 (≈ $0.50 batched); a weekly `--only-new` run with a few new books costs cents; cached books cost nothing. Changing `PROMPT_VERSION`, the model or the tag vocabulary re-asks every book.

## How
Order: backlist sweep (0, so the same run profiles and embeds the new books) → Claude profiles → embeddings (so the description is what gets embedded) → themes (2b, uses the basis' encoder) → taste query → candidates → forthcoming sweep.

**Claude** (`claude.py`). `anthropic.Anthropic()`, `client.messages.create(model="claude-opus-5-5", max_tokens=16000, system, messages, output_config={"format": {"type": "json_schema", "schema": book_schema(tags)}, "effort": "medium"})`; thinking omitted (adaptive on Opus 5.5), no temperature. Tag vocabulary = `taste.json` `tag_weights` (key, label, description). Answer: `tag_probs` for every tag (independent multi-label P), ~80-word spoiler-free neutral `description`, `series` {name, number, confidence}, `confidence`. Hand tags are not sent, so `tag_probs` is independent evidence for the ½·hand + ½·p blend in features.ts. Only book-level data is sent (title, author, synopsis, known series, imprint, year); a test checks no ratings/notes/dates/tiers leak.
- `stop_reason` is checked before content: `refusal` → `Refused`, cached (not re-asked until inputs change); `max_tokens` → `Truncated`, not cached. Then `validate_profile` (exact key set, finite numbers clamped to [0,1], description 25–200 words, series number > 0).
- **Refusal fallbacks (C9)**: every direct request (book profiles and the taste query) goes through `create_message(client, params)` → `client.beta.messages.create(**params, betas=["server-side-fallback-2026-07-01"], fallbacks="default")`. "default" routes by refusal category (no model list to maintain). `served_meta(message)` reads `response.model` and whether `usage.iterations` holds a `fallback_message` entry (not the `fallback` content block: sticky-served turns have none); stored as `served_by`/`fallback` on the cache entry, counted in stats `fallback`, and a profile written by a fallback model gets `llm_profile.served_by` (absent otherwise, so existing books do not change). A final `refusal` still raises `Refused` and is cached. SDKs whose beta `create()` lacks the typed `fallbacks` argument get it via `extra_body`; a client with no `beta` namespace gets a plain `messages.create`. The `anthropic` SDK is not installed in the sandbox, so the real signature is untested here.
- API errors: the SDK retries 429/5xx twice; `APIStatusError`/`APIConnectionError` then skip the book for this run.
- `--batch`: `client.messages.batches.create(requests=[{"custom_id": "b"+key[:40], "params": ...}])`, poll `batches.retrieve(id)` every 60 s until `processing_status == "ended"`, read `batches.results(id)` by custom_id (any order). Errored/expired/canceled results are not cached. Batch params never carry `betas`/`fallbacks` (the Batches API rejects `fallbacks`); a batch result with `stop_reason == "refusal"` is instead re-asked once on the direct path (with fallbacks) in the same run, and only that answer is cached.
- HyDE (Gao et al. 2022): seeds = rated ≥ 4★ (best first), then boosted (feedback_history `boost` with `book_id`) / liked; core-author books fill in when fewer than 3; at most 12; dismissed and DNF never. Claude writes one hypothetical book description in the same register as the per-book descriptions; it is embedded with the current basis. If Claude is unavailable, last week's text is kept and re-projected.

**Embeddings** (`embeddings.py`). Text = `llm_profile.description`, else synopsis (KAR, Xi et al. 2023); fewer than 5 words → no embedding. Encoder: sentence-transformers `all-MiniLM-L6-v2` (normalised) if installed, else hashed TF-IDF (uni+bigrams, signed blake2b hashing into 1024 buckets, sublinear tf, smoothed idf, L2). PCA to K = 16 via the n×n Gram matrix (numpy `eigh`, else cyclic Jacobi), sign fixed (largest loading positive), scaled so the catalogue's mean squared embedding norm is 1 (so posterior.ts `PRIOR_SD.emb` = 0.15 means ~0.15★ a priori), rounded basis saved and used for every projection.

**Candidates** (`candidates.py`). Undirected graph: book–author 1, book–series 1, book–award won 1 / nominated 0.5 (honors), author–award pedigree 0.5 (legacy `awards` strings mapped to catalogue keys), author–author similar_to 0.5. Seeds: rated ≥ 4★ (rating − 3), liked/boosted 1, core authors 1. PPR (Haveliwala 2002) with restart 0.3, dangling mass to seeds, L1 tol 1e-12. Output books follow discovery.ts `isCandidate` (not read/reading/dnf/rated/dismissed/catalogued, author not muted), seeds excluded; authors exclude seeds (core) and muted. Provenance = top 3 in-neighbours by mass sent.

**Forthcoming sweep** (`forthcoming.py`, B3). Authors: core then watchlist (by id) from authors.json, then untracked candidate authors in candidate rank order (name from candidates.json, else the de-slugged id); muted/other tiers skipped; ≤ `MAX_AUTHORS` 80. Per author one GET `https://openlibrary.org/search.json?author=<name>&sort=new&fields=key,title,author_name,first_publish_year,publish_date,isbn,edition_key&limit=20` (stdlib urllib, generic `USER_AGENT` without personal data, `TIMEOUT` 20 s, `REQUEST_DELAY` 1 s between requests, one retry after max(5 s, Retry-After ≤ 60 s) on 429/5xx/network errors; any other failure is recorded in `authors_failed` and the sweep goes on). Docs are kept when an `author_name` equals the author or an alias (accent/case/punctuation-free compare; OL's author search is fuzzy), the work has a key and title, and the work's first publication overlaps the window today − 30 days … today + 18 months. Dates: `parse_publish_date` handles `YYYY`, `YYYY-MM(-DD)`, `Mon/Month YYYY`, `Month D, YYYY` (with `.`/ordinals), `D Month YYYY`; each is an interval; `earliest_date` takes the date with the smallest interval end (tightest upper bound on first publication; ties to the finer date) over all edition dates plus `first_publish_year`, so reissues of old works drop out. Dedupe (`dedupe`): OL duplicates (co-authors, duplicate work records) collapse by shared key, earliest date wins; then the catalogue match cascade mirrors merge.ts `bookMatchKeys` (ISBN-13 incl. ISBN-10 → 978 conversion → `ol:` work → `slug(author)-slug(title)`), with every edition ISBN as a key and one extension: the slug of the title before a `:`/`(` subtitle. `isbn13` is given only when the work has exactly one ISBN (several editions: no single right one). Matches set `matched_existing_id`; `gaps` lists catalogue books OL can fill (`ol_work`, single `isbn13`). Output sorted by (release_date, author_id, title, ol_work). `enrich.py` writes the file only if at least one author answered (a fully failed sweep keeps last week's file); `--dry-run`/`--no-network` skip the step.

**Backlist sweep** (`backlist.py`, B7; David asked for last year's books "to get the algorithm working faster"). Window = [today − 365 d, today]; a work counts when ≥ half of its first-publication interval (`forthcoming.earliest_date`) is inside (`mostly_in_window`: "2026" on 2026-12-13 yes, "2025" no, "2026-12" no). Sources, by trust (`TRUST` author 1.0 / award 0.9 / subject 0.6, judgment calls):
- *author*: core + watchlist authors (`forthcoming.sweep_authors(authors, None)`), the same `search_url` as the forthcoming sweep (FIELDS now also asks `subject, cover_i, number_of_pages_median, edition_count, ratings_count, readinglog_count`), name-filtered like the forthcoming sweep;
- *award*: one WDQS query (`SPARQL`, `sparql_url`): works with P166/P1411 statements whose P585 year ≥ window start's year, P577 date (with precision 9/10/11) ≥ window start, award label regex built from the `BALLOT_AWARDS` (hugo, nebula, clarke, bsfa, locus, pkd, campbell, kitschies, otherwise) patterns (metacharacters escaped only: XPath regex has no `\ `); labels mapped by `award_catalog.match_award`, novel-length categories only (no short fiction, series, fantasy/horror); a win replaces a nomination for the same (award, category, year); stage = the award's `default_stage`;
- *subject*: `search.json?q=subject_key:science_fiction first_publish_year:[Y−1 TO Y] language:eng&sort=new`, `SUBJECT_PAGES` 2 × 100, kept only with `edition_count ≥ 2` and (`readinglog_count ≥ 10` or `ratings_count ≥ 3`) and no juvenile/comic/graphic/manga/fan-fiction/children subject.
Muted authors are dropped. `merge_rows` collapses the same work across sources (most trusted first; keys ISBN → OL → `wd:` → slugs incl. subtitle slug) and drops anything any catalogue key matches (also `slug:<catalogue id>`). Capacity = min(`--backlist-max`, `MAX_PENDING` 80 − backlist books with no signal/shelf/rating). `rank` is greedy BALD under fantasised updates, card value = trust × [ρ·I_rating + (1−ρ)·I_triage] (mirror of calibration.ts `triageCardBits`; I_triage = `scan_brief.triage_bits`; ρ = `read_chance`, mirror of `alreadyReadChance`), shrink = trust × mixture κ; ties: trust, then id. Failures are isolated per request (`stats.failed`); `REQUEST_DELAY` between requests.

## Invariants
- Stdlib only at import; `anthropic`, `sentence-transformers`, `numpy` lazily imported with a fallback.
- Deterministic: same data + cache + basis → same output. No randomness anywhere.
- A saved basis is reused; it is refit only when missing, built by a different encoder, or `--refit-basis`. A refit re-projects every book and drops embeddings of books that now have no text.
- Projection with a saved basis is bit-stable (tested).
- Claude never overwrites hand/scanner `series`/`series_number`.
- Tests never call the network: fake client, hashed embedder, injected `fetch` for Open Library.
- The forthcoming sweep never writes `data/books.json`; it only proposes (the scanner verifies, plan B2/B4).
- The backlist sweep only appends books with `origin: "backlist"`; it never edits an existing record, and a book the catalogue already has (any match key) is never added. Same data + responses + today → same picks.
- `read_chance` / `card_bits` / `could_have_read` equal the TS functions on `data/fixtures/backlist_cases.json` (bits to 1e-5: trapezoid vs Gauss–Hermite).
- Cache keys hash the requested model; fallbacks never change a key.

## Test
`python3 -m pytest scripts/tests -q` (`test_enrich.py`: schema, stop reasons, validation, cache hits/invalidation, batch path, API errors, refusal fallbacks (beta params on direct calls only, served_by/fallback recorded, final refusal still raises, pre-C9 cache entries valid, extra_body path, batch refusals rescued directly, taste query), series gap-fill, taste seeds, hashed embedder determinism, Jacobi vs numpy, PCA scale/rank, projection stability, refit on encoder change, PPR closed form, dangling mass, ranking/filtering/provenance, CLI end-to-end, dry run, --no-claude, --batch. `test_forthcoming.py`: ISBN/slug parity with merge.ts, date parsing and intervals, earliest-date rule, window edges and month arithmetic, author list, fixture sweep end to end (matches by ISBN-10→13, OL work, subtitle slug; co-author and duplicate-work dedupe; gaps), politeness (delay between every request, URL shape, User-Agent), retry/Retry-After cap, per-author error isolation, CLI --forthcoming-only/--no-network/--dry-run, failed sweep keeps the old file). `test_backlist.py` (fixture `scripts/tests/fixtures/backlist_sources.json`, fabricated OL + WDQS shapes): window rule, Wikidata precision, subject→tag map, each source's filters, SPARQL/subject URL shape, cross-source + catalogue dedupe (ISBN, OL, Wikidata), schema-valid records, TS parity (`data/fixtures/backlist_cases.json`), greedy spread and trust ties, sweep end to end (politeness, muted, caps, pending limit, failure isolation, sources), CLI `--backlist`/`--no-network`/`--dry-run`/`--no-backlist`, and the build_feeds consumers (no backlist book in upcoming/digest/ICS/RSS/honor ledger/release dates/brief gaps).
Lint: `ruff check scripts/enrich.py scripts/perihelion/enrich scripts/tests/test_enrich.py scripts/tests/test_forthcoming.py`; `mypy --ignore-missing-imports scripts/perihelion/enrich scripts/enrich.py`.

## Pitfalls
- Backlist: the OL `q=` field syntax and the SPARQL query are fixture-tested only; the first real run on David's machine is the live test (look at `summary.backlist.failed` and `by_source`). Year-only OL dates of last year mostly fail the half-window rule on purpose.
- Backlist books must keep `origin: "backlist"`: everything that keeps them out of feeds and alerts keys on it (`schema.is_backlist`, `web/lib/backlist.ts`).
- PROMPT_VERSION 2026-12-12.2 (themes) re-asks every book once (~$1, half with --batch); old cache entries stay but are not hit. `validate_themes` is lenient (bad items dropped), so a schema-valid answer without themes still yields a profile.
- Don't add `betas`/`fallbacks` to batch params: the Batches API rejects `fallbacks`. Batch refusals are re-asked directly instead.
- Don't put the served model into the cache key or `llm_profile.model`: keys hash the requested model so old caches stay valid; provenance lives in `served_by`.
- `fallback_message` in `usage.iterations` is the served-by signal; a `fallback` content block is absent on sticky-served turns. Read fields with `_get` (SDK objects or dicts, possibly missing).
- Open Library's `publish_date` is free text and `first_publish_year` can be an old year for a reissued work: always take the earliest date over all editions, never the newest edition's date.
- OL `search.json?author=` is fuzzy: always filter docs by the author's normalised name (or aliases).
- Matching must mirror `web/lib/merge.ts` (`normalizeIsbn13`, `slugBookId`, `bookMatchKeys`); change both together. The subtitle slug is a deliberate Python-only extension for OL titles.
- Tests that call `enrich.run` without `--no-network`/`--dry-run` must pass `fetch=` (and `sleep=`), or they would hit openlibrary.org.
- Year-only dates for the current year overlap the window even if the book came out in spring; the scanner verifies the day.

## Known gaps / planned
- The app reads `data/candidates.json` and `data/taste_query.json` (with `data/embedding_basis.json` `id`) only as tie-breakers (`web/lib/discovery-hints.ts`); `llm_profile` is typed (`LlmProfile` in types.ts), catalog-owned in merge.ts and validated in schema.ts. The app does not show `llm_profile.description` yet.
- The award graph only holds tracked books: no ballot lists exist yet in `award_catalog.json`, so candidates are re-rankings of tracked books plus `similar_to` authors. Ballots (title, author, year, result) per award would add untracked books.
- Descriptions and synopses are embedded into one space; until every book has a Claude description, the two registers mix.
- Open Library covers forthcoming titles only partially (often only once a retailer lists them, 3–9 months out; UK-first and small-press titles thinner). B6 (recall check) should measure what the sweep misses before C5 (publisher catalogues) is built. Only `search.json` is used (one request per author); the editions API would give per-edition dates/ISBNs at one extra request per work.
- `data/forthcoming.json` is not read by anything yet: the brief's "Announced, not tracked" (B2, scanner-feeds) and catalogue gap-filling (`gaps`) need wiring.
- Wikidata ids (`wikidata` in bookMatchKeys) are not produced by this mechanic.

## Open items (ids in `.claude/BACKEND_PLAN.md`)
- B7 Backlist sweep: done (pending merge). Run on David's machine: `python3 scripts/enrich.py --backlist` (then the normal weekly run profiles the new books). Tune `TRUST` and the subject thresholds once his answers show how each source's cards fare; read C4 shortlist parsers here when they exist.
- B3 Forthcoming sweep: done (pending merge). Follow-ups: B2 consumes it; B6 measures its recall.
- C9 Refusal fallbacks: done (pending merge). Verify on David's machine that the installed `anthropic` SDK accepts `fallbacks` (or the extra_body path is used).
- C3 Series from Wikidata (P179 series, P1545 ordinal) and Open Library, so series facts stop depending on Claude's self-reported confidence (SERIES_MIN_CONFIDENCE 0.8). Shared with series-follows. todo.
- C5 Publisher catalogue sweep (Tor, Orbit, Gollancz, DAW, Solaris, Angry Robot), decided by B6's measured OL recall. todo.
- C6 Author expansion by Wikidata P737 ("influenced by") as extra PPR edges in `candidates.py`, weighted like `similar_to` (0.5). todo.
- C7 Automatic tag repair: score each book against each subgenre description in the embedding space, flag hand tags that disagree (brief only, never auto-edit; scanner-feeds shows it). todo.
- C10 Award ballots with non-tracked nominees in `award_catalog.json` → PPR graph, so candidates reach books not tracked yet (awards-honors owns the catalogue). todo.
