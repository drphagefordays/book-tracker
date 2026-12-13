#!/usr/bin/env python3
"""
Find verified covers for data/books.json.

Sources (queried for every book): first Open Library's exact-edition cover
by ISBN, when the book has a valid one (isbn13 or isbn; ISBN-10 is
converted, bad check digits are dropped); then a text search of Open Library,
Apple Books and Google Books. A search hit is only used when it passes the
same checks as web/lib/covers.ts (both run data/fixtures/cover_cases.json):

  * title   - "(Series #2)" suffixes stripped; normalised titles are equal or
              share >= 75% of their words, comparing the full title and each
              side of a "Title: Subtitle" split;
  * author  - the surname (last name plus particles: "Le Guin", "de Bodard";
              hyphenated kept whole) appears as a contiguous run in a hit
              author, spaces ignored, and first initials agree when both sides
              have a given name; "Surname, Given" is reordered;
  * year    - the hit is not more than a year older than the book's release
              year (rejects older books with the same name).

Each candidate image is then downloaded and checked: it must be an image of
at least 2 KB, at least 40x60 px, portrait (height/width 1.15-2.0). That
rejects Open Library's 1x1 "no cover" pixel and "image not available" art.

Usage:
  python scripts/fetch_covers.py            # fill books with no cover_url
  python scripts/fetch_covers.py --refresh  # also re-check stored covers:
                                            # replace ones that fail the
                                            # checks or that no source backs
"""

from __future__ import annotations

import argparse
import json
import os
import re
import struct
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BOOKS_PATH = ROOT / "data" / "books.json"
UA = {"User-Agent": "PerihelionBookRadar/1.1 (+https://github.com/drphagefordays/book-tracker)"}
STOP = {"the", "a", "an"}


# --- matching (keep in step with web/lib/covers.ts) -------------------------

def normalize(s: str) -> str:
    s = unicodedata.normalize("NFKD", s)
    # Drop every General Category M code point (Mn, Mc, Me), matching \p{M}
    # in covers.ts; unicodedata.combining() missed marks with class 0.
    s = "".join(c for c in s if not unicodedata.category(c).startswith("M")).lower()
    s = s.replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def words(s: str) -> list[str]:
    return [w for w in normalize(s).split(" ") if w and w not in STOP]


def to_isbn13(raw: object) -> str | None:
    """Valid ISBN-13 for an ISBN-13/ISBN-10 string, else None (ISO 2108 check digits)."""
    s = re.sub(r"[\s-]", "", str(raw or "")).upper()
    if re.fullmatch(r"97[89]\d{10}", s):
        return s if sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(s)) % 10 == 0 else None
    if re.fullmatch(r"\d{9}[\dX]", s):
        if sum((10 if c == "X" else int(c)) * (10 - i) for i, c in enumerate(s)) % 11:
            return None
        body = "978" + s[:9]
        t = sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(body))
        return body + str((10 - t % 10) % 10)
    return None


def book_isbns(book: dict) -> list[str]:
    """Valid ISBN-13s from isbn13 then isbn, deduped; mirrors bookIsbns in covers.ts.

    BookRecord has no `isbns` list, so it is not read (it never existed in data).
    """
    raw = [book.get("isbn13"), book.get("isbn")]
    out: list[str] = []
    for r in raw:
        v = to_isbn13(r)
        if v and v not in out:
            out.append(v)
    return out


def isbn_cover_url(isbn13: str) -> str:
    return f"https://covers.openlibrary.org/b/isbn/{isbn13}-L.jpg?default=false"


def strip_series_suffix(title: str) -> str:
    t = title.strip()
    while True:
        nxt = re.sub(r"\s*(\([^()]*\)|\[[^\[\]]*\])\s*$", "", t).strip()
        if nxt == t or not nxt:
            return t
        t = nxt


def title_variants(title: str) -> list[str]:
    """Full title + head/tail of the first-colon split; word-list duplicates dropped (= titleVariants)."""
    base = strip_series_suffix(title)
    out = [base]
    if ":" in base:
        head, tail = (p.strip() for p in base.split(":", 1))
        if len(words(head)) >= 2 or len(normalize(head)) >= 6:
            out.append(head)
        if len(words(tail)) >= 2:
            out.append(tail)
    seen: set[str] = set()
    uniq: list[str] = []
    for v in out:
        k = " ".join(words(v))
        if k not in seen:
            seen.add(k)
            uniq.append(v)
    return uniq


def jaccard(a: list[str], b: list[str]) -> float:
    A, B = set(a), set(b)
    if not A or not B:
        return 0.0
    return len(A & B) / len(A | B)


def title_matches(mine: str, theirs: str) -> bool:
    m = [words(v) for v in title_variants(mine)]
    t = [words(v) for v in title_variants(theirs)]
    return any(x == y or jaccard(x, y) >= 0.75 for x in m for y in t)


PARTICLES = {
    "de", "da", "di", "del", "della", "des", "du", "dos", "das", "do",
    "le", "la", "van", "von", "der", "den", "ter", "ten", "st", "saint",
    "al", "el", "bin", "ibn",
}
SUFFIXES = {"jr", "sr", "ii", "iii", "iv"}


def split_author_name(name: str) -> tuple[list[str], list[str]]:
    """(given, surname) words; mirrors splitAuthorName in covers.ts."""
    parts = [p.strip() for p in name.strip().split(",")]
    parts = [p for p in parts if p and normalize(p) not in SUFFIXES]
    raw = f"{parts[1]} {parts[0]}" if len(parts) == 2 else " ".join(parts)
    units = [u for u in (normalize(x).split() for x in re.split(r"[\s.]+", raw)) if u]
    while len(units) > 1 and len(units[-1]) == 1 and units[-1][0] in SUFFIXES:
        units.pop()
    if not units:
        return [], []
    start = len(units) - 1
    while start > 1 and len(units[start - 1]) == 1 and units[start - 1][0] in PARTICLES:
        start -= 1
    return [w for u in units[:start] for w in u], [w for u in units[start:] for w in u]


def split_author_list(authors: list[str]) -> list[str]:
    return [a for x in authors for a in re.split(r"\s*(?:&|;|\band\b)\s*", x, flags=re.I) if a.strip()]


def author_matches(mine: str, theirs: list[str]) -> bool:
    given, surname = split_author_name(mine)
    if not surname:
        return False
    key = "".join(surname)
    for a in split_author_list(theirs):
        g, s = split_author_name(a)
        toks = g + s
        for i in range(len(toks)):
            for j in range(i + 1, min(len(toks), i + 4) + 1):
                if "".join(toks[i:j]) != key:
                    continue
                their_given = toks[:i] + toks[j:]
                if not given or not their_given or any(w[0] == given[0][0] for w in their_given):
                    return True
    return False


def surname_of(author: str) -> str:
    return " ".join(split_author_name(author)[1]) or author


def parse_year(v: object) -> int | None:
    """Four ASCII digits at the start ("2027", 2027, "2027-06-15"), else None; = parseYear."""
    m = re.match(r"[0-9]{4}", "" if v is None else str(v))
    return int(m.group(0)) if m else None


def year_ok(release: str | None, hit: object) -> bool:
    mine, theirs = parse_year(release), parse_year(hit)
    if mine is None or theirs is None:
        return True
    return theirs >= mine - 1


def accept(book: dict, title: str, authors: list[str], year: object) -> bool:
    return (
        title_matches(book["title"], title)
        and author_matches(book["author"], authors)
        and year_ok(book.get("release_date"), year)
    )


# --- network ----------------------------------------------------------------

def get(url: str, timeout: int = 12) -> tuple[bytes, str]:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read(), resp.headers.get("Content-Type", "")


def get_json(url: str) -> dict:
    return json.loads(get(url)[0].decode("utf-8"))


def from_open_library(book: dict) -> list[str]:
    out: list[str] = [isbn_cover_url(i) for i in book_isbns(book)]
    n_isbn = len(out)
    for t in title_variants(book["title"]):
        q = urllib.parse.urlencode({
            "title": t, "author": book["author"], "limit": 10,
            "fields": "title,subtitle,author_name,cover_i,first_publish_year",
        })
        try:
            docs = get_json(f"https://openlibrary.org/search.json?{q}").get("docs", [])
        except Exception as e:  # noqa: BLE001
            print(f"    open library: {e}", file=sys.stderr)
            continue
        for d in docs:
            if not d.get("cover_i") or d["cover_i"] <= 0:
                continue
            full = f"{d.get('title', '')}: {d['subtitle']}" if d.get("subtitle") else d.get("title", "")
            if accept(book, full, d.get("author_name", []), d.get("first_publish_year")):
                out.append(f"https://covers.openlibrary.org/b/id/{d['cover_i']}-L.jpg?default=false")
        if len(out) > n_isbn:
            break
    return out


def from_google_books(book: dict) -> list[str]:
    out: list[str] = []
    surname = surname_of(book["author"])
    for t in title_variants(book["title"]):
        q = urllib.parse.urlencode({
            "q": f'intitle:"{t}" inauthor:"{surname}"', "maxResults": 10, "printType": "books",
        })
        try:
            items = get_json(f"https://www.googleapis.com/books/v1/volumes?{q}").get("items", [])
        except Exception as e:  # noqa: BLE001
            print(f"    google books: {e}", file=sys.stderr)
            continue
        for it in items:
            v = it.get("volumeInfo", {})
            links = v.get("imageLinks", {})
            img = links.get("thumbnail") or links.get("smallThumbnail")
            if not img:
                continue
            full = f"{v.get('title', '')}: {v['subtitle']}" if v.get("subtitle") else v.get("title", "")
            if accept(book, full, v.get("authors", []), v.get("publishedDate")):
                out.append(img.replace("http://", "https://").replace("&edge=curl", ""))
        if out:
            break
    return out


def from_apple_books(book: dict) -> list[str]:
    q = urllib.parse.urlencode({"term": f"{book['title']} {book['author']}", "media": "ebook", "limit": 10})
    try:
        results = get_json(f"https://itunes.apple.com/search?{q}").get("results", [])
    except Exception as e:  # noqa: BLE001
        print(f"    apple books: {e}", file=sys.stderr)
        return []
    return [
        re.sub(r"/\d+x\d+bb\.", "/600x600bb.", r["artworkUrl100"])
        for r in results
        if r.get("artworkUrl100")
        and accept(book, r.get("trackName", ""), [r.get("artistName", "")], r.get("releaseDate"))
    ]


# --- image validation -------------------------------------------------------

def image_size(data: bytes) -> tuple[int, int] | None:
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
        return struct.unpack(">II", data[16:24])
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return struct.unpack("<HH", data[6:10])
    if data[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            length = struct.unpack(">H", data[i + 2:i + 4])[0]
            if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                h, w = struct.unpack(">HH", data[i + 5:i + 9])
                return w, h
            i += 2 + length
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return None  # treat as unknown; accepted on size alone below
    return None


def valid_cover(url: str) -> bool:
    try:
        data, ctype = get(url, timeout=15)
    except Exception:  # noqa: BLE001
        return False
    if not ctype.startswith("image/") or len(data) < 2048:
        return False
    size = image_size(data)
    if size is None:
        return True
    w, h = size
    return w >= 40 and h >= 60 and 1.15 <= h / w <= 2.0


def find_cover(book: dict) -> tuple[str | None, list[str]]:
    candidates: list[str] = []
    for source in (from_open_library, from_apple_books, from_google_books):
        for url in source(book):
            if url not in candidates:
                candidates.append(url)
        time.sleep(0.3)
    for url in candidates:
        if valid_cover(url):
            return url, candidates
    return None, candidates


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--refresh", action="store_true", help="re-check covers that are already stored")
    args = ap.parse_args()

    data = json.loads(BOOKS_PATH.read_text(encoding="utf-8"))
    books = data.get("books", [])
    tally = {"added": 0, "replaced": 0, "removed": 0, "kept": 0, "unverified": 0, "missing": 0}

    for book in books:
        current = book.get("cover_url")
        if current and not args.refresh:
            tally["kept"] += 1
            continue
        found, candidates = find_cover(book)
        # Strip our own ?default=false so stored URLs match what the app expects.
        clean = found.replace("?default=false", "") if found else None
        current_backed = bool(current) and any(
            current.split("?")[0] == c.split("?")[0] for c in candidates
        )

        if current and current_backed and valid_cover(current):
            tally["kept"] += 1
            print(f"[kept    ] {book['title']}")
        elif clean:
            book["cover_url"] = clean
            key = "replaced" if current else "added"
            tally[key] += 1
            print(f"[{key:8}] {book['title']} -> {clean}" + (f"  (was {current})" if current else ""))
        elif current and not valid_cover(current):
            book.pop("cover_url", None)
            tally["removed"] += 1
            print(f"[removed ] {book['title']}  (was {current}; image is dead or a placeholder)")
        elif current:
            # Loads fine but no source backs it. Keep it rather than wipe covers
            # on a network hiccup; flag it for a human look.
            tally["unverified"] += 1
            print(f"[unverif.] {book['title']} -> {current}")
        else:
            tally["missing"] += 1
            print(f"[missing ] {book['title']} ({book.get('release_date')})")

    BOOKS_PATH.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    have = sum(1 for b in books if b.get("cover_url"))
    print(f"Done: {have}/{len(books)} books have covers. " + ", ".join(f"{k} {v}" for k, v in tally.items()))
    if "GITHUB_STEP_SUMMARY" in os.environ:
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(f"Covers: {have}/{len(books)}. " + ", ".join(f"{k} {v}" for k, v in tally.items()) + "\n")


if __name__ == "__main__":
    main()
