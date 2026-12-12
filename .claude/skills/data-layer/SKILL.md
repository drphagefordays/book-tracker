---
name: data-layer
description: Use when changing how Perihelion loads, stores, merges or syncs data (data/*.json, localStorage profiles, GitHub Sync, schema, book/author ids, Python↔TS parity).
---
# Data layer

## Where
- `web/lib/types.ts` — BookRecord, Author, TasteData, FeedbackEntry, SavedPosterior.
- `web/lib/data.ts` — `loadInitialRadarData()` (build time): reads `data/{authors,taste,books,runs}.json` from disk, else raw.githubusercontent; every file goes through `parseFile` (migrate + validate) and **throws** on bad JSON/schema. Only "file not found" falls through. Also reads the optional enrichment outputs `candidates.json`, `taste_query.json`, `embedding_basis.json` (`readOptionalJson`: any failure → undefined) into `discoveryHints` (lib/discovery-hints.ts); only the basis `id` is kept.
- `web/lib/schema.ts` — dependency-free `validate(kind, json)` → `["path: message"]`, `parseFile`/`safeParseFile`, `migrate()` keyed by `schema_version` (`CURRENT_SCHEMA_VERSION = 1`, `MIGRATIONS[kind][v]` upgrades v→v+1; missing version = 1; newer version throws), and lenient `parseSnapshot()` for localStorage (drops bad items, reports `issues`, `snapshot: null` if unusable).
- `web/lib/merge.ts` — field-level local/remote merge and book ids (below).
- `web/lib/sync.ts` — `syncToGitHub({fetch, repo, branch, token, local, model, now, maxAttempts=3})`.
- `web/components/book-radar-workspace.tsx` (integrator) — `loadProfileData`, `persistLocal`, profile keys (`perihelion_profiles_index_v1`, `perihelion_active_profile_v1`, `perihelion_local_state_v1` / `perihelion_profile_<id>_v1`), `handleCommitGitHub`, export/import.
  - Load: `parseSnapshot(saved)` → `mergeProfileData(snapshot, build data, {addNew: profile === "default"})`; a soft profile keeps its own taste. Bad snapshot → build data, saved string untouched.
  - Commit: `syncToGitHub({fetch, repo, branch, token, local, model: savePosterior(model.post), now})`; `local.tasteData.discovery_focus` from the model. The result's `merged` becomes state and is stored with `synced: true` (dirty = default profile and not `synced`; any `persistLocal` drops the flag).
  - Import: `parseSnapshot` (invalid items skipped and counted).
- `web/lib/follows.ts` — follows in `perihelion_follows_<profile>_v1`.
- `scripts/build_feeds.py` — Python reader/writer of the same files (no validation there yet).

## How it works
- **Ownership per field** (`BOOK_FIELD_OWNER`, typed over `keyof BookRecord` so a new field must be classified). User: `user_signal, reading_status, rating, read_date, started_date, current_page, pages, queue_rank, dnf_date, user_note, is_cataloged`. Everything else is catalog, including legacy `isbn` (now typed; readers use `isbn13 ?? isbn`) and `llm_profile` (weekly enrichment; schema checks `{description, confidence, series {…, confidence}, model, prompt_version, input_hash}`). Unknown keys are catalog too.
- **`mergeBook(local, remote)`**: catalog fields = remote's, including absence (scan may delete a cover); for hand-logged (`is_cataloged`) books local fills gaps. User fields = local if defined, else remote. id = local (feedback/follows refer to it) unless another remote book owns it.
- **`mergeBookList`**: remote order, matched one-to-one (`BookMatcher`); remote-only added when `addNew` (default profile; false for soft profiles so blank stays blank); local-only kept if `is_cataloged` or has user state, else dropped (pruned upstream). Output ids unique. Idempotent.
- **Ids**: `bookMatchKeys` = `isbn:` (isbn13 or legacy isbn, ISBN-10 converted) → `ol:` → `wd:` → `slug:slug(author)-slug(title)` → `id:`; first key that hits an unclaimed book wins. `dedupeBooks` collapses duplicates within a list. Authors match by id, slug(name), or alias.
- **Authors**: remote catalog fields + local `tier`, `affinity`, aliases (union). Local-only authors kept.
- **Taste**: local prior wins (`email_threshold`, `launch_week_boost`, `discovery_focus`, per-key `tag_weights`/`tier_base_scores`/`award_boosts`/`imprint_boosts`; remote-only keys added). `feedback_history` = multiset union by `feedbackKey` (`date|action|target|book_id|pair`), newest first. `model` = local ?? remote.
- **Sync** per file (books → authors → taste): GET (no-store) → validate remote → merge with local → skip if unchanged (`sameContent`, ignores `updated_at`) → PUT with that sha → on 409/422 redo from GET (max 3), each time from the untouched local snapshot. Taste gets the caller's `model`. Returns `merged` = what GitHub now holds. Invalid/oversized remote files are never overwritten.

## Invariants
- `localIsoDate()` for "today", never `toISOString()`. Merge/sync take no clock (sync takes `now`).
- Scanner-owned fields are never overwritten by stale browser copies; user fields never by the scan.
- Same inputs → same merge; merge(merge(l, r), r) = merge(l, r).
- Bad data fails loudly at build (data.ts) and on sync; the browser falls back via `parseSnapshot` without overwriting the saved string.

## Known bugs / gaps
- Clearing a user field locally (rating → undefined) is undone by a remote copy that still has it; needs tombstones/event log.
- Python side has no schema validation/migrations yet.

## Planned direction
- Event log (`data/user/events.jsonl`) + catalog/user store split; taste = f(prior, events); sync appends events.
- Same JSON Schema for Python; golden vectors run by Vitest and pytest.

## Test
`cd web && npx vitest run lib/merge.test.ts lib/schema.test.ts lib/sync.test.ts` (sync uses an in-memory fake GitHub that commits between GET and PUT); `npx next typegen && npx tsc --noEmit && npx eslint lib/data.ts lib/merge.ts lib/sync.ts lib/schema.ts`.
