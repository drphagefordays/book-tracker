---
name: data-layer
description: Use when changing how Perihelion loads, stores, merges or syncs data (data/*.json, localStorage profiles, GitHub Sync, schema, book/author ids, Python↔TS parity).
---
# Data layer

## Where
- `web/lib/types.ts` — BookRecord, Author, TasteData, FeedbackEntry, ScoredBook.
- `web/lib/data.ts` — `loadInitialRadarData()` reads `data/{authors,taste,books,runs}.json` from disk at build time, falls back to raw.githubusercontent.
- `web/components/book-radar-workspace.tsx` — `loadProfileData`, `persistLocal`, profiles (`perihelion_profiles_index_v1`, `perihelion_active_profile_v1`, per-profile state key), `handleCommitGitHub`, export/import.
- `web/lib/follows.ts` — follows in `perihelion_follows_<profile>_v1`.
- `scripts/build_feeds.py` — Python reader/writer of the same files.

## How it works now
- Build bakes the JSON into the static page. On mount, a profile's saved snapshot `{authorsData, tasteData, booksData}` replaces it.
- Default profile: saved books win whole; remote books are added only if their id is missing locally.
- Every handler builds new objects, calls `persistLocal(authors, taste, books)` → localStorage, sets dirty.
- GitHub Sync: for each of authors/taste/books it GETs the sha then PUTs the whole file (PAT in localStorage).
- Book id = `slugify(author)-slugify(title)`; author id = `slugify(name)`.
- `schema_version` exists on files but nothing migrates or validates.

## Invariants
- `localIsoDate()` (reader's local date), never `toISOString()` for "today".
- Scanner-owned fields (dates, tags, honors, covers, series, release_history) must not be overwritten by stale browser copies.
- TS and Python must produce the same score for the same inputs.

## Known bugs
- B2: stale local book copies hide scanner updates to existing books (`loadProfileData`).
- B3: GitHub Sync overwrites whole files; reading the sha just before PUT defeats optimistic concurrency → lost updates of scanner commits.
- B5: Python `apply_feedback_command` diverges from TS (all tags, +0.03 watch, no `deltas`).
- B7: new authors get invented tags `space-opera`, `hard-sf`.

## Planned direction (overhaul plan, Phase 1)
- Split stores: `data/catalog/*` (scanner only), `data/user/events.jsonl` (append-only user actions), `data/user/state.json` (derived snapshot).
- Event sourcing: taste = f(prior, events); undo = drop event + replay.
- Sync by appending events, retry on sha conflict; multi-device merge = event union by timestamp.
- Stable ids: `isbn13`, `ol_work`, `wikidata`; author `aliases`.
- Validate with zod (TS) + same JSON Schema (Python); explicit migrations keyed by `schema_version`.
- Golden vectors `data/fixtures/scoring_cases.json` run by both Vitest and pytest.

## Test
`cd web && npx next typegen && npx tsc --noEmit && npx eslint .`; build per book-tracker-dev notes. No test suite yet (Phase 0 adds Vitest/pytest + test-only CI).
