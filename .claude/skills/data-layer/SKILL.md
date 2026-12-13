---
name: data-layer
description: Use when changing how Perihelion loads, stores, merges or syncs data (data/*.json, localStorage profiles, GitHub Sync, schema, book/author ids, Python↔TS parity).
---
# Data layer

Outstanding work: `.claude/BACKEND_PLAN.md` (data-layer items: A3, A4, A6, B4/C2, C1, C13, I4).

## Where
- `web/lib/types.ts` (integrator) — BookRecord, Author, TasteData, FeedbackEntry, SavedPosterior.
- `web/lib/data.ts` — `loadInitialRadarData()` (build time): reads `data/{authors,taste,books,runs}.json` from disk, else raw.githubusercontent; every file goes through `parseFile` (migrate + validate) and **throws** on bad JSON/schema. Only "file not found" falls through. Also reads the optional enrichment outputs `candidates.json`, `taste_query.json`, `embedding_basis.json` (`readOptionalJson`: any failure → undefined) into `discoveryHints` (lib/discovery-hints.ts); only the basis `id` is kept.
- `web/lib/schema.ts` — dependency-free `validate(kind, json)` → `["path: message"]`, `parseFile`/`safeParseFile`, `migrate()` keyed by `schema_version` (`CURRENT_SCHEMA_VERSION = 2`, `MIGRATIONS[kind][v]` upgrades v→v+1; missing version = 1; newer version throws), lenient `parseSnapshot()` for localStorage (drops bad items, reports `issues`, `snapshot: null` if unusable). Exports `NULLABLE_USER_BOOK_FIELDS`, `MIGRATED_EMAIL_THRESHOLD` (73), `SCHEMA_V2_DATE`, `THRESHOLD_MIGRATED_ACTION`.
- `data/themes.json` (plan F1): kind `themes` in schema.ts/schema.py (optional in `check_dir`; `OPTIONAL_KINDS`), loaded by `data.ts` into `RadarData.themesData` (absent → undefined, invalid → throws). Books gain `theme_probs` (catalog-owned), `llm_profile.themes`; feedback entries gain `theme` {decision, key, label?, into?, parent?}; `feedbackKey` appends the theme record when present.
- `origin?: "backlist"` (B7, `BookOrigin` in types.ts): catalog-owned optional field, validated as an enum in schema.ts and schema.py (shared case "book origin (plan B7)" in `schema_cases.json`); no schema bump (absent = a scanner release). `web/lib/backlist.ts` (`isBacklist`, `backlistLabel`, `releaseLabel`, `onReleaseRadar`, `couldHaveRead`) and Python `schema.is_backlist` are the only tests of it; every consumer of release dates goes through them. Chosen over a `tier: "backlist"` because a book's tier is its author's (the `tier:core` feature).
- `web/lib/merge.ts` — field-level local/remote merge, book ids, `rebaseAfterSync` (below).
- `web/lib/sync.ts` — `syncToGitHub({fetch, repo, branch, token, local, model, now, maxAttempts=3})`.
- `scripts/perihelion/schema.py` — zero-dependency Python mirror: `validate`, `migrate`, `parse_file`, `normalize_isbn13`, `book_match_keys`, `dedupe_books`, `duplicate_problems`, `check_dir(dir) → (data, problems)`, `load_data_dir(dir)` (raises `SchemaError` with `.problems`), `fix_dupes(dir)`; CLI `python3 scripts/perihelion/schema.py --check data/ [--fix-dupes]` (exit 1 + listed problems on stderr).
- `data/fixtures/schema_cases.json` — shared golden cases (validate problem strings, migrations, ISBN normalisation, match keys, dedupe), generated from TS by `scripts/tests/fixtures/gen_schema_cases.ts`, replayed by `web/lib/schema-parity.test.ts` and `scripts/tests/test_schema.py`.
- `web/components/book-radar-workspace.tsx` (integrator) — `loadProfileData`, `persistLocal`, profile keys (`perihelion_profiles_index_v1`, `perihelion_active_profile_v1`, `perihelion_local_state_v1` / `perihelion_profile_<id>_v1`), `handleCommitGitHub`, export/import.
  - Load: `parseSnapshot(saved)` → `mergeProfileData(snapshot, build data, {addNew: profile === "default"})`; a soft profile keeps its own taste. Bad snapshot → build data, saved string untouched.
  - Commit: `syncToGitHub({…, local, model: savePosterior(model.post), now})`; the result's `merged` becomes state, stored with `synced: true`. (A6 wiring pending: should become `rebaseAfterSync(latestLocal, merged)`.)
  - Import: `parseSnapshot` (invalid items skipped and counted).
- `web/lib/follows.ts` — follows in `perihelion_follows_<profile>_v1`.
- `scripts/build_feeds.py` (scanner-feeds) — Python reader/writer of the same files; B4 wiring to `schema.load_data_dir` pending.

## How it works
- **Ownership per field** (`BOOK_FIELD_OWNER`, typed over `keyof BookRecord` so a new field must be classified). User: `user_signal, reading_status, rating, read_date, started_date, current_page, pages, queue_rank, dnf_date, user_note, is_cataloged`. Everything else is catalog, including legacy `isbn` (readers use `isbn13 ?? isbn`) and `llm_profile`. Unknown keys are catalog too.
- **Cleared = null (A3).** A user field the reader clears is written as `null`, not deleted. The validator accepts null for every optional key (`Checker.opt`); `NULLABLE_USER_BOOK_FIELDS` names the ones where null means "cleared" (TS and Python). `mergeBook` treats null as defined, so a local null beats a remote value; `contentKey` and JSON keep null, so sync pushes it; `dedupeBooks` keeps a primary's null; `hasUserState` ignores null.
- **`mergeBook(local, remote)`**: catalog fields = remote's, including absence; for hand-logged (`is_cataloged`) books local fills gaps. User fields = local if defined (null counts), else remote. id = local unless another remote book owns it.
- **`mergeBookList`**: remote order, matched one-to-one (`BookMatcher`); remote-only added when `addNew`; local-only kept if `is_cataloged` or has user state, else dropped. Output ids unique. Idempotent.
- **Ids**: `bookMatchKeys` = `isbn:` (isbn13 or legacy isbn, ISBN-10 → 978 EAN-13, ISO 2108 check digit) → `ol:` (trim, upper) → `wd:` → `slug:slug(author)-slug(title)` → `id:`; two records are the same book when they share any key. `dedupeBooks`: first occurrence wins, later duplicates fill keys it lacks (so a merged record gains their keys and a later record can match through them). Python mirrors both exactly; `duplicate_problems` replays dedupe and reports each merged record (id-only clashes are left to the duplicate-id check). Authors match by id, slug(name), or alias.
- **Authors**: remote catalog fields + local `tier`, `affinity`, aliases (union). Local-only authors kept.
- **Taste**: local prior wins (`email_threshold`, `launch_week_boost`, `discovery_focus`, per-key records; remote-only keys added). `feedback_history` = multiset union by `feedbackKey` (`date|action|target|book_id|pair`), newest first. `model` = local ?? remote.
- **Schema v2 (A4).** `MIGRATIONS.taste[1]`: a v1 taste whose `email_threshold` is not 73 is set to 73 (= `DEFAULT_EMAIL_THRESHOLD`, P(≥4★)·100 scale) and gets one feedback entry `{date: SCHEMA_V2_DATE ("2026-12-12"), action: "threshold-migrated", target: "email_threshold", note: "email_threshold <old> (old points scale) reset to 73 …"}`, inserted in date order (newest first). The date is fixed so two devices migrating the same file produce one entry after the union. A v1 taste already at 73 is only re-versioned. books/authors/runs v1→v2 only bump the version. A v2 file is never re-migrated. The entry has no `deltas`, so the model ignores it.
- **Repo files stay at v1** (`data/*.json`): every reader migrates on read (data.ts → parseFile, sync → parseFile, browser → parseSnapshot, Python → schema.migrate), so bumping them buys nothing. They become v2 on GitHub the next time a sync changes that file (unchanged files are not rewritten, since comparison is after migration).
- **Sync** per file (books → authors → taste): GET (no-store) → parseFile remote (migrates) → merge with local → skip if unchanged (`sameContent`, ignores `updated_at`) → PUT with that sha → on 409/422 redo from GET (max 3), each time from the untouched local snapshot. Taste gets the caller's `model`. Returns `merged` = what GitHub now holds.
- **`rebaseAfterSync(latestLocal, merged)` (A6)** = `mergeProfileData(latestLocal, merged, {addNew: true})` with `tasteData.model` taken from `merged` (the posterior this sync wrote). Actions taken during the sync await survive (user fields from latest local, catalog from merged, logs unioned). Result has the same content as `merged` iff nothing happened during the sync, so the app should set `synced` only when `sameContent(result, merged)`.
- **Validation scope (I4).** Only what code relies on: required keys/types/enums; unknown keys pass through. Checked optionals include `model.fingerprint` (string), feedback `note` (string), `from`/`to` (author tier).

## Invariants
- `localIsoDate()` for "today", never `toISOString()`. Merge/sync/migrations take no clock (sync takes `now`).
- Scanner-owned fields are never overwritten by stale browser copies; user fields never by the scan.
- Same inputs → same merge; merge(merge(l, r), r) = merge(l, r). migrate(migrate(x)) = migrate(x); migrations are pure (never mutate input).
- TS and Python produce identical problem strings, migrations, match keys and dedupe for `schema_cases.json`.
- Bad data fails loudly at build (data.ts), on sync, and (once wired) in the Python scan; the browser falls back via `parseSnapshot` without overwriting the saved string.

## Pitfalls
- Clearing with `undefined` (or `delete`) is **not** a clear: the remote value comes back on the next load. Write `null`.
- A v1 file cannot say which scale its threshold is on; a reader who set e.g. 80 on the P-scale before v2 is reset to 73 (the old value is in the log note).
- Don't stamp migration entries with "today": two devices would log two entries.
- An undo during a sync (log entry removed) comes back through `rebaseAfterSync`'s union; needs C1.
- Changing a validation message or migration: regenerate the fixture (`cd web && npx vite-node ../scripts/tests/fixtures/gen_schema_cases.ts`) and update `schema.py` to match; both parity tests fail otherwise.
- `describe()` truncates strings at 40 UTF-16 units in TS, 40 code points in Python: identical except for astral characters (none in the data).
- New files created in the workspace with `schema_version: 1` are fine (migrated on read).

## Open items (BACKEND_PLAN.md)
- A3 remaining: `signals.ts` clear writes `null` (feedback-signals); `types.ts` nullable user fields (I2).
- A6 remaining: workspace `handleCommitGitHub` uses `rebaseAfterSync` with refs to the latest state (integrator).
- B4 remaining: `build_feeds.py` calls `schema.load_data_dir(DATA_DIR)` first (scanner-feeds).
- **C1** (todo): event log (`data/user/events.jsonl`) as source of truth; taste = f(prior, events); undo removes an event; sync appends events with sha-conflict retry. Needs a migration and a replay round-trip test.
- **C13** (todo, prefer C1): multi-device user fields — "local wins when defined" lets an older device overwrite a newer one; per-field LWW with timestamps (Shapiro et al. 2011) or solved by C1.

## Test
- `cd web && npx vitest run lib/merge.test.ts lib/schema.test.ts lib/schema-parity.test.ts lib/sync.test.ts` (sync uses an in-memory fake GitHub that commits between GET and PUT).
- `python3 -m pytest scripts/tests/test_schema.py -q`.
- `cd web && npx next typegen && npx tsc --noEmit && npx eslint lib/data.ts lib/merge.ts lib/sync.ts lib/schema.ts`.
