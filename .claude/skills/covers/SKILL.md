---
name: covers
description: Use when changing how Perihelion finds or validates book cover images (web/lib/covers.ts, scripts/fetch_covers.py).
---
# Covers

## Where
- `web/lib/covers.ts` (runtime fallback) and `scripts/fetch_covers.py` (bakes `cover_url` into data/books.json). Same rules in both.
- Sources: Open Library search, Google Books, Apple Books (iTunes search).

## Rules now
- Title: normalised equality or word Jaccard ≥ 0.75, comparing full title and each side of a 'Title: Subtitle' split.
- Author: surname (last word) must appear in hit authors.
- Year: hit year ≥ release year − 1.
- Python also rejects tiny/placeholder images.

## Limits
- Multi-word surnames / particles ('Le Guin', 'de Bodard') and single-name authors.
- No ISBN, so every lookup is a fuzzy text match.
- Cloud sandbox can't reach openlibrary.org / itunes; Google Books quota 0 → run `fetch_covers.py --refresh` on David's machine, or test with Playwright route mocks.

## Planned direction (Phase 5)
- ISBN-first: Open Library `https://covers.openlibrary.org/b/isbn/{isbn}-L.jpg?default=false` is exact; text matching only as fallback.
- Surname = trailing particle group, not last word.

## Test
Table-driven title/author/year cases in both languages with identical expectations.
