---
name: covers
description: Use when changing how Perihelion finds or validates book cover images (web/lib/covers.ts, scripts/fetch_covers.py).
---
# Covers

Covers are presentation, not taste: nothing here touches the preference model.
The job is to show the right edition's cover and never a wrong book's. A false
match (another book's cover) is worse than "Cover TBA", so every rule leans
towards rejecting.

## Where (file:function)
- `web/lib/covers.ts` (owned): runtime fallback in the browser.
  - `lookupCoverCandidates(q: CoverQuery, signal)`: candidate URLs, best first, deduped. `CoverQuery = {title, author, releaseDate?, isbn13?, isbns?}`;
    ISBN candidates = `validIsbns([isbn13, ...isbns])`.
  - `toIsbn13`, `validIsbns(raw[])`, `bookIsbns(book)` (`[isbn13, isbn]` valid, deduped; = Python `book_isbns`), `isbnCoverUrl`;
    `normalize`, `stripSeriesSuffix`, `titleVariants`, `titleMatches`; `splitAuthorName` (→ `NameParts {given, surname}`),
    `authorMatches`, `surnameOf`; `parseYear`, `yearOk`; `hitMatches(q, title, authors, year)` (title && author && year; aliased `accept`).
  - Cache helpers: `COVER_CACHE_KEY` (`perihelion_cover_cache_v4`, the single source for the key), `cachedCoverUrls(raw, bookId)`
    (string urls of one entry, [] on missing/corrupt, no TTL), `coverChain(coverUrl, cached)` (stored cover first, then cached, deduped).
  - Sources (private): `fromOpenLibrary`, `fromGoogleBooks`, `fromAppleBooks`, via `getJson` (throws on non-2xx; every source swallows errors).
  - `looksLikeCover(img)`: loaded-image check (≥40×60 px, height/width 1.15–2.0).
- `scripts/fetch_covers.py` (owned): bakes `cover_url` into `data/books.json`. Stdlib only.
  - Matching mirror: `normalize`, `words`, `to_isbn13`, `book_isbns` (`isbn13`, `isbn`; no `isbns` field exists), `isbn_cover_url`, `strip_series_suffix`, `title_variants`,
    `jaccard`, `title_matches`, `split_author_name` (→ `(given, surname)` tuple), `split_author_list`, `author_matches`, `surname_of`, `parse_year`, `year_ok`, `accept(book, title, authors, year)`.
  - Network: `get`, `get_json`, `from_open_library`, `from_google_books`, `from_apple_books`. Image: `image_size` (PNG/GIF/JPEG header parse), `valid_cover`.
  - `find_cover(book)` → `(first valid URL or None, all candidates)`; `main()` (`--refresh`).
- `data/fixtures/cover_cases.json`: shared table, `match_cases` (42: book, hit, `accept|reject`, `why`), `isbn_cases` (9),
  `normalize_cases` (4), `variant_cases` (5), `year_cases` (7). Both test files run every section.
- Callers (not owned):
  - `web/components/book-cover.tsx` `BookCover`: candidates = `[cover_url, ...lookup]`; looks up only when no candidate is left;
    `<img onError>` and `onLoad` + `looksLikeCover` advance to the next. localStorage cache `perihelion_cover_cache_v4` keyed by book id,
    `{urls, at}`; hit TTL 30 d, miss TTL 2 d (new releases get covers late). Still declares its own copy of the key and passes a single
    `isbn13={book.isbn13 ?? book.isbn}` from book-dossier, calibration-deck, launch-sequence, rate-prompt, wildcard-card (wiring pending: `isbns`).
  - `web/components/orbital-trajectory.tsx`: reads the cache via `COVER_CACHE_KEY` + `cachedCoverUrls`, shows `coverChain(cover_url, cached)[step]`;
    `onError`, `onLoad` + `looksLikeCover`, and a ref check for images settled before hydration advance `step` (guarded so one failure
    advances once); past the end shows the Cover TBA sprite. Steps reset when `books` changes.
  - `scripts/fetch_awards.py` imports `fetch_covers.words` for title normalisation (awards-honors). Renaming `words`/`normalize` breaks it.
  - `scripts/perihelion/scan_brief.py` lists books missing `cover_url` / ISBN as data gaps.
  - `web/lib/types.ts` `BookRecord`: `cover_url?`, `isbn13?`, legacy `isbn?` (ISBN-10 or 13, any punctuation), `ol_work?`.

## Order of candidates
1. **ISBN** (exact edition, no fuzzy matching): `https://covers.openlibrary.org/b/isbn/{isbn13}-L.jpg?default=false`.
   `default=false` makes a missing cover a 404 instead of a 1×1 pixel, so the next candidate is tried.
   Every valid ISBN is tried, deduped, in order: TS `[q.isbn13, ...q.isbns]`, Python `book_isbns` = `[isbn13, isbn]` (callers should pass
   `isbns: bookIsbns(book)` so both sides agree).
2. **Text search**, every hit filtered by `hitMatches` / `accept`, 10 results per query:
   - Open Library `search.json?title=<variant>&author=<full author>&fields=title,subtitle,author_name,cover_i,first_publish_year`;
     hit needs `cover_i > 0` → `https://covers.openlibrary.org/b/id/{cover_i}-L.jpg` (Python appends `?default=false`).
   - Google Books `q=intitle:"<variant>" inauthor:"<surname>"`, `printType=books`; `thumbnail` or `smallThumbnail`, forced https, `&edge=curl` removed.
   - Apple Books (iTunes) `term="<title> <author>"`, `media=ebook`; `artworkUrl100` rewritten to `600x600bb`. One query, no variants.
   - OL and Google loop over `titleVariants` and stop at the first variant with an accepted hit.
   - Hit title = `title: subtitle` when the source gives a subtitle.
   - Order: TS runs OL, Apple, Google in parallel (`Promise.all`) and concatenates in that order; Python runs them in the same order, sequentially, 0.3 s apart.

## Match rules (identical in TS and Python; the fixture enforces it)
- **Normalise**: NFKD, drop every General Category M code point (TS `\p{M}`, Python `category(c)[0] == "M"`), lower-case, `&` → " and ", non-`[a-z0-9]` → space. `words` also drops `the`, `a`, `an`.
- **Title**: `stripSeriesSuffix` repeatedly drops a trailing `(...)` / `[...]` group (never down to empty, so "(Untitled)" stays).
  `titleVariants` = [base] + head of a `Head: Tail` split at the first colon, even at position 0 (head if ≥2 words or ≥6 normalised chars)
  + tail (if ≥2 words); a variant whose word list equals an earlier one is dropped (saves a query, never changes a match).
  Match when any book variant and any hit variant have equal word lists or word-set Jaccard ≥ 0.75.
  With J = |∩|/|∪|: one added/dropped word on an n-word title gives n/(n+1), accepted iff n ≥ 3; one substituted word gives
  (n−1)/(n+1), accepted iff n ≥ 7. So short titles must match almost exactly. Hand-set and checked against the fixture,
  not fitted (no labelled data beyond ~40 cases).
- **Author** (`splitAuthorName`): exactly one comma → "Surname, Given" reordered; parts equal to a suffix dropped; units split on
  whitespace and periods (a hyphenated unit stays one unit with several words); trailing `jr|sr|ii|iii|iv` dropped.
  Surname = last unit + directly preceding particle units (`PARTICLES`: de, da, di, del, della, des, du, dos, das, do, le, la, van,
  von, der, den, ter, ten, st, saint, al, el, bin, ibn), but the first unit is always given ("Da Chen" → chen, "Le Guin" alone → guin).
  `authorMatches`: hit field split on `&`, `;`, word `and`; matches when the book's surname with spaces removed equals the
  concatenation of a contiguous run of ≤4 hit tokens ("LeGuin" ok, "Garcia" ≠ "Moreno-Garcia"), and either side has no given
  name or the book's first given initial equals the first letter of one of the hit's remaining tokens ("Ken Liu" ≠ "Liu Cixin").
  Empty book surname → reject.
- **Year**: hit year ≥ release year − 1 (one year allows ARCs / early foreign editions; older same-title books are rejected).
  `parseYear`/`parse_year`: exactly four ASCII digits at the start of `String(v)` ("2027-06-15", 2027), else unparseable
  ("20a7", " 2027", "27", null). Unparseable or missing year on either side passes.

## Image validation
- Python `valid_cover`: `Content-Type` `image/*`, ≥ 2048 bytes, and when `image_size` can read it, ≥40×60 px with height/width in
  [1.15, 2.0]. WebP and unknown formats pass on size alone. Rejects OL's 1×1 pixel and square "image not available" art.
  Trade paperbacks are ~1.5, mass-market ~1.6–1.8; 1.15 still admits slightly squat scans, 2.0 rejects banners.
- TS `looksLikeCover`: same pixel and ratio limits on the decoded `<img>`; no byte-size check (not visible in the DOM).

## fetch_covers.py `main`
- Default: only books with no `cover_url`. `--refresh`: re-check stored ones.
- Outcomes per book: `kept` (stored URL backed by a candidate, query ignored, and still valid), `added`/`replaced` (first valid
  candidate, `?default=false` stripped before storing), `removed` (stored URL dead or a placeholder, nothing found),
  `unverified` (loads but no source backs it: kept, flagged, so a network blip never wipes covers), `missing`.
- Rewrites `data/books.json` (indent 2, UTF-8) and appends a line to `$GITHUB_STEP_SUMMARY` when set. No workflow runs it today.
- User-Agent `PerihelionBookRadar/1.1 (+repo URL)`, no personal data. Timeouts 12 s (JSON), 15 s (images).

## Invariants
- TS and Python implement the same matching rules and constants (0.75, −1 year, ≤4-token run, `PARTICLES`, `SUFFIXES`, `STOP`,
  40×60, 1.15–2.0). Any rule change: edit both, add a `cover_cases.json` row, run both test files.
- ISBN candidates come before text-search candidates; invalid check digits never produce a URL.
- A stored `cover_url` is always tried first by `BookCover`; lookups only fill in behind it.
- Bumping the matching rules in a way that could make a cached list hold a now-rejected cover needs a new `COVER_CACHE_KEY` in
  covers.ts (orbital-trajectory imports it; book-cover.tsx must too, see wiring), or old wrong covers persist up to 30 days.
  H8 kept v4: its changes only *add* ISBN candidates and loosen "20a7"-style years / exotic marks that occur in no data, so no cached
  entry holds a cover the new rules reject.

## Tests (exact commands)
- `cd web && npx vitest run lib/covers.test.ts` (86: every fixture section, ISBN lists, `yearOk`, `looksLikeCover` size/ratio table,
  cache helpers, `lookupCoverCandidates` with stubbed `fetch` incl. multi-ISBN).
- `python3 -m pytest scripts/tests -q -k cover` (84: every fixture section, helpers, `book_isbns`, `image_size` on hand-built
  PNG/GIF/JPEG(+DHT skip)/WebP headers, `valid_cover` table with monkeypatched `get`, `from_open_library`).
- Checks: `cd web && npx tsc --noEmit && npx eslint lib/covers.ts lib/covers.test.ts components/orbital-trajectory.tsx`.
- No test covers `main`'s outcome logic, Google/Apple parsing, or the orbit component's render.

## Environment
- The cloud sandbox cannot reach openlibrary.org, covers.openlibrary.org, googleapis.com or itunes.apple.com. Tests use stubs only;
  never call live sources in tests. Run `python3 scripts/fetch_covers.py --refresh` on David's machine.
- Data (Dec 2026): 28 books, 19 with `cover_url`, 6 with an ISBN, 0 with `ol_work`.

## Pitfalls
- Until BookCover passes `isbns`, a book whose `isbn13` is invalid but `isbn` valid still gets no ISBN candidate in the app
  (callers' `??` picks the bad value); the lib side is ready.
- The orbit reads the cache without a TTL, so it can show a stale-but-valid hit; it never writes the cache.
- Node 22 ships Unicode 15.1, Python 3 here 17.0: a mark added after 15.1 is stripped in Python only. Fixture rows use old marks.
- `fetch_awards.py` depends on `fetch_covers.words`/`normalize`; changing normalisation changes award title matching too.
- Python stores OL URLs without `?default=false`, so a cover OL later deletes becomes a 1×1 pixel; the app's `looksLikeCover` catches it.
- Apple's query uses the raw title including any series suffix; Apple hits are still filtered, but recall is lower for such titles.
- Thin data: ~40 hand cases and 28 books. Don't tune thresholds against this; there is no labelled precision/recall set.

## Open items (BACKEND_PLAN.md ids)
- B3 / I8: feed `data/forthcoming.json` `gaps` (`ol_work`, `isbn13` OL can fill) into books so ISBN-first covers more of the catalogue (6/28 have an ISBN).
- Add an `ol_work` path: when a book has `ol_work`, use the work's `cover_i` (OL works API) before fuzzy search (follows B3; no plan id yet).
- H8 wiring (integrator): BookCover takes `isbns` and imports `COVER_CACHE_KEY` (see BACKEND_PLAN H8).
- Tests for `main`'s keep/replace/remove/unverified table (no plan id).
- E1: this file now meets E1 (pointers, invariants, tests, Pitfalls, Open items).
