# Weekly scan and maintenance run

A scheduled Claude Code task (Tuesdays 19:05 Europe/Stockholm, just after the weekly usage reset; fresh cloud
session each time) follows this file. Edit this file to change what the run
does; the task's prompt only points here.

Project rules: merge your own PR once CI (`.github/workflows/test.yml`) is
green, without waiting for review. Never push to `main` directly. Never skip,
disable or loosen a test to get green.

## 0. Orient (5 min)
1. `git fetch origin && git checkout -B claude/weekly-$(date +%G-W%V) origin/main`.
2. Read `.claude/BACKEND_PLAN.md`, then `.claude/skills/perihelion-backend/SKILL.md`.
3. List open PRs (`gh api repos/drphagefordays/book-tracker/pulls?state=open`).
   Any plan item an open PR already covers is off limits this week.
4. Setup: `cd web && npm ci`; `pip install pytest numpy` (what CI uses).

## 1. Scan for new and changed books
The cloud sandbox cannot reach openlibrary.org, Wikidata, the Anthropic API
or itunes from the shell, so `scripts/enrich.py`, `fetch_awards.py` and
`fetch_covers.py` run on David's computer in step 6. Use the WebSearch tool (and WebFetch where
the host allows it) instead:
1. `python3 scripts/build_feeds.py` once to refresh `data/scan-brief.md`, and
   read it: look-for list, new authors, series watch, stale entries, data gaps.
2. For every core and watchlist author in `data/authors.json` (skip muted),
   and the brief's new-author / series-watch entries, search for books
   announced or released from 90 days ago to 18 months ahead. Prefer
   publisher pages, author sites, ISFDB, Locus, Fantastic Fiction.
3. Add new books to `data/books.json` in the existing record shape (id =
   `<author-id>-<title-slug>`, `author_id`, `title`, `release_date`
   YYYY-MM-DD or partial, `status`, `tags` from the 11 base subgenres only,
   `imprint`, `synopsis`, `url` = the source you read, `last_reported` =
   today). Update dates/status of tracked books whose news changed; set
   `last_reported` when you confirmed a book. Never invent facts: if a date,
   ISBN or cover can't be confirmed from a source, leave the field out.
4. Do not change user fields (rating, status read/dnf, user_signal, queue,
   dates read) or `data/taste.json` except through step 1's reply commands.
5. Validate: `python3 scripts/perihelion/schema.py --check data/`.
6. Append a run to `data/runs.json` (`date`, `updates_found`,
   `email_sent: false`, `notes` naming what was added/changed and sources).

## 2. Rebuild feeds
`python3 scripts/build_feeds.py --today <today>`; check that the digest and
brief look sane (no "/100", predictions as "4.2★ ± 0.6").

## 3. Fix bugs
Take at most two plan items (section H first, then A/C) that are `todo`, have
no open PR, and need no network the sandbox lacks. Follow that mechanic's
SKILL.md, add a test, update the item status in BACKEND_PLAN.md and the
SKILL.md in the same commit. Also fix anything the scan or checks exposed.

## 4. Review the algorithm outputs
Look at this week's `api/upcoming.json`, `api/digest-latest.json`,
`api/scan-brief.json` and the model block (`source`, `reason`, `events`):
- Model: is the saved posterior used (`fingerprint-match`) or replayed, and
  why? Do new books get sensible predicted stars ± sd for their tags?
- Calibration/evaluation: if `data/taste.json` has ≥ 20 ratings, run
  `cd web && npm run evaluate -- ../data` and record log-loss, nDCG and the
  reliability table against the legacy baseline in BACKEND_PLAN.md (A7/A8e).
- Discovery: look-for, frontier and new-author lists diverse and not stuck
  on the same items as last week; candidate themes reasonable.
Change model parameters only with evidence (a failing evaluation, a test, or
a cited method), keep TS and Python in parity, regenerate fixtures as the
plan describes. Otherwise write findings in the Log, no change.

## 5. Checks, deploy, PR, merge
1. `cd web && npx vitest run && npx next typegen && npx tsc --noEmit && npx eslint .`
   (one suite at a time; the sandbox runs out of memory in parallel), then
   `python3 -m pytest scripts/tests -q`.
2. Deploy (GitHub Pages serves the repo root): `cd web && NODE_ENV=production npx next build`,
   `rm -rf ../_next ../_not-found`, `cp -r out/. ..`, `git checkout web/AGENTS.md`.
3. Add a dated line to the Log in BACKEND_PLAN.md. Commit everything
   (books, feeds, site) with message `Weekly run <date>: ...`, push, open a PR
   whose body lists books added/changed with sources, fixes, review findings
   and what was skipped.
4. Wait for CI; when green, squash-merge
   (`gh api -X PUT repos/drphagefordays/book-tracker/pulls/<n>/merge -f merge_method=squash`).
   If CI fails, fix and push; if still red after two tries, leave the PR
   open and say why.

## 6. Local steps on David's computer (Remote Control)
The cloud sandbox can't reach Open Library, Wikidata, Apple/itunes or the
Anthropic API, so these run on David's computer. After step 5 is merged:
1. Call `start_remote_control` with folder `C:\Users\dapark\Downloads\Books`
   and the instructions below. If it returns `asked`, end the turn: David
   approves when he sees it, and the session then runs. If his computer is
   off or Remote Control fails, say so in the run's summary and stop; the
   cloud part of the week is already done.
2. Instructions for the Remote Control session:
   - Find the book-tracker clone under the folder (a directory whose
     `git remote get-url origin` is drphagefordays/book-tracker); if none,
     `git clone https://github.com/drphagefordays/book-tracker.git` there.
   - `git fetch origin && git checkout -B claude/weekly-local-<YYYY-Www> origin/main`.
   - `python scripts/enrich.py --only-new` (needs ANTHROPIC_API_KEY in the
     environment; if missing, run with `--no-claude` and report it),
     `python scripts/fetch_awards.py`, `python scripts/fetch_covers.py --refresh`.
   - `python scripts/perihelion/schema.py --check data/`, then
     `python scripts/build_feeds.py --today <today>`, then
     `python -m pytest scripts/tests -q`.
   - Commit (`Weekly run <date>: local enrichment, awards, covers`), push the
     branch, open a PR, squash-merge it once CI is green. Report what changed
     (new candidates, forthcoming books, honors, covers) and any step that failed.
3. Fully unattended local runs need a scheduled task created from the Claude
   desktop app on that computer; a cloud session can't create one.

## Still manual
- Sending the digest email and reading email reply commands.
