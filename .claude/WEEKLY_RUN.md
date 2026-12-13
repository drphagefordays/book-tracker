# Weekly scan and maintenance run

A scheduled Claude Code task runs this every Tuesday at 19:05
Europe/Stockholm (just after David's weekly usage reset). Each run is one
straight line that ends with **one PR, merged to main, so the live site and
data on GitHub are updated**. Edit this file to change what the run does.

The same task runs this runbook in both drphagefordays/perihelion and
drphagefordays/emberglass, one after the other, one merged PR per repo.
Other jobs own the rest of the week, so don't try them here: enrichment,
covers and the Wikidata award pull run in GitHub Actions (below), and the
Antigravity run on David's computer reads Gmail reply commands and sends the
digest after this run has merged.

Rules: merge your own PR once CI (`.github/workflows/test.yml`) is green,
without waiting for review. Never push to `main` directly. Never skip,
disable or loosen a test to get green. No step below may block the push:
if a step can't run, skip it and say so in the PR.

## 1. Start
- `git fetch origin && git checkout -B claude/weekly-$(date +%G-W%V) origin/main`
- Read `.claude/BACKEND_PLAN.md` and `.claude/skills/perihelion-backend/SKILL.md`.
- List open PRs (`gh api repos/drphagefordays/perihelion/pulls?state=open`);
  plan items an open PR covers are off limits.
- `cd web && npm ci`; `pip install pytest numpy`.

## 2. Scan for books
1. `python3 scripts/build_feeds.py` to refresh `data/scan-brief.md`; read it
   (look-for, new authors, series watch, stale entries, data gaps).
2. With WebSearch (and WebFetch where allowed), for every core and watchlist
   author in `data/authors.json` (skip muted) plus the brief's new-author and
   series-watch entries, find books announced or released from 90 days ago
   to 18 months ahead. Prefer publisher pages, author sites, ISFDB, Locus,
   Fantastic Fiction.
3. Add or update `data/books.json` in the existing record shape (id
   `<author-id>-<title-slug>`, `author_id`, `title`, `release_date`, `status`,
   `tags` from the 11 base subgenres, `imprint`, `synopsis`, `url` = source,
   no `last_reported`: the digest run stamps it when it
   emails). Never invent a date, ISBN or cover; leave a field
   out if no source confirms it. Never change user fields (rating, read/dnf,
   user_signal, queue, read dates) or `data/taste.json`.
4. Award honors: check the brief's Award season section and search the web
   for new longlists, shortlists, finalists and winners of the awards in
   `data/award_catalog.json`. Record each confirmed one with
   `python3 scripts/fetch_awards.py --add <book-id> --award <key> --result <won|nominated> [--stage <stage>] --year <YYYY> --category "<cat>" --source "<url>"`
   (works offline; dedupes and upgrades stages). Never add an honor without
   a source.
5. `python3 scripts/perihelion/schema.py --check data/`.
6. Append the run to `data/runs.json` (`date`, `updates_found`,
   `email_sent: false`, `notes` with what changed and sources).

## 3. Fix bugs
Up to two `todo` plan items (section H first, then A/C) that no open PR
covers and that need no network the cloud lacks. Follow the mechanic's
SKILL.md, add a test, update the item in BACKEND_PLAN.md and the SKILL.md.

## 4. Review the algorithm outputs
After `python3 scripts/build_feeds.py --today <today>`, check
`api/upcoming.json`, `api/digest-latest.json`, `api/scan-brief.json`:
- Model: source/reason (`fingerprint-match` or replay, and why); predicted
  stars ± sd for new books make sense for their tags.
- Calibration: with ≥ 20 ratings in `data/taste.json`, run
  `cd web && npm run evaluate -- ../data`; record log-loss, nDCG and the
  reliability table vs the legacy baseline in BACKEND_PLAN.md (A7/A8e).
- Discovery: look-for, frontier, new-author lists varied week to week;
  candidate themes reasonable.
Change parameters only with evidence (failing evaluation, test, cited
method), keep TS/Python parity and regenerate fixtures; otherwise record
findings in the plan's Log.

## 5. Check, deploy, push, merge
1. One suite at a time: `cd web && npx vitest run && npx next typegen && npx tsc --noEmit && npx eslint .`;
   `python3 -m pytest scripts/tests -q`.
2. Site: `cd web && NODE_ENV=production npx next build`, `rm -rf ../_next ../_not-found`,
   `cp -r out/. ..`, `git checkout web/AGENTS.md`.
3. Add a dated line to the plan's Log. Commit everything (`Weekly run <date>`),
   push, open one PR listing books added/changed with sources, fixes,
   findings and skipped steps.
4. When CI is green: `gh api -X PUT repos/drphagefordays/perihelion/pulls/<n>/merge -f merge_method=squash`.
   If CI fails, fix and push; after two failed tries leave it open and say why.
5. Final message: link the merged PR and list the books added.

## Enrichment runs separately, in GitHub Actions
`.github/workflows/enrich.yml` runs every Wednesday at 03:40 UTC (after both
Tuesday scans) on a GitHub runner, which can reach Open Library, Wikidata,
Hugging Face and the Claude API: `scripts/enrich.py --only-new`,
`scripts/fetch_covers.py`, `scripts/fetch_awards.py`, `scripts/build_feeds.py`,
a schema check, then one commit to main ("Weekly enrichment <date>"). It
uses the repository secret `ANTHROPIC_API_KEY`. Nobody runs these locally any
more, and this run doesn't run them either. To run it now (or with
`--refresh` covers / a refit basis), start it from the Actions tab.
The digest email isn't sent by this run.
