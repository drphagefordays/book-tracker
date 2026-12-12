---
name: covers
description: Use when changing how Perihelion finds or validates book cover images (web/lib/covers.ts, scripts/fetch_covers.py).
---
# Covers

## Where
- `web/lib/covers.ts`: runtime fallback used by `components/book-cover.tsx` (`lookupCoverCandidates`, `looksLikeCover`). `BookCover` takes `isbn13` (callers pass `book.isbn13 ?? book.isbn`; data/books.json stores legacy `isbn`, now typed on BookRecord); cache key `perihelion_cover_cache_v4` (shared with orbital-trajectory.tsx).
- `scripts/fetch_covers.py`: bakes `cover_url` into data/books.json (also checks image bytes: ≥2 KB, ≥40×60, portrait 1.15–2.0).
- `data/fixtures/cover_cases.json`: shared accept/reject + ISBN table, run by `web/lib/covers.test.ts` and `scripts/tests/test_fetch_covers.py`. Add a row there for any rule change; both sides must pass.

## Order
1. ISBN first: a valid ISBN (`toIsbn13` / `to_isbn13`: ISBN-13 check digit, or ISBN-10 checked and converted to 978…) gives
   `https://covers.openlibrary.org/b/isbn/{isbn13}-L.jpg?default=false` (exact edition; 404 when missing). TS reads `CoverQuery.isbn13`;
   Python reads `isbn13`, `isbn`, `isbns`.
2. Text search (Open Library, Apple Books, Google Books); each hit must pass `hitMatches` / `accept`.

## Match rules (identical in TS and Python)
- Title: strip trailing `(Series #2)` / `[Series, Book 2]`; then normalised equality or word Jaccard ≥ 0.75 over the full title and each side of a `Title: Subtitle` split.
- Author (`splitAuthorName` / `split_author_name`): "Surname, Given" reordered, Jr/Sr/II–IV dropped; surname = last unit (hyphenated unit whole)
  plus particle units before it (le, de, van, von, der, el, …), never the first unit ("Da Chen" → chen). Hit matches if the surname, spaces removed,
  equals a contiguous run of a hit author's words ("LeGuin" ok, "Garcia" ≠ "Moreno-Garcia"), and, when both sides have given names,
  the book's first initial is among the hit's given initials ("Ken Liu" ≠ "Cixin Liu"). Hit fields with `&`, `;`, `and` are split.
- Year: hit year ≥ release year − 1 (missing year passes).

## Limits
- Cloud sandbox can't reach openlibrary.org / itunes / Google Books → tests use fakes; run `fetch_covers.py --refresh` on David's machine.

## Test
`cd web && npx vitest run lib/covers.test.ts`; `python3 -m pytest scripts/tests/test_fetch_covers.py -q`.
