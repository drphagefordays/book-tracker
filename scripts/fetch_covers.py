#!/usr/bin/env python3
"""
Enrich data/books.json with verified cover_url values from Open Library
and Google Books (only updating entries that don't already have cover_url).
"""

from __future__ import annotations

import json
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BOOKS_PATH = ROOT / "data" / "books.json"


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "PerihelionBookRadar/1.0"})
    with urllib.request.urlopen(req, timeout=8) as resp:
        return json.loads(resp.read().decode("utf-8"))


def find_cover(title: str, author: str) -> str | None:
    short_title = title.split(":")[0].strip()

    # 1. Open Library title + author
    for t in (title, short_title):
        try:
            u = (
                "https://openlibrary.org/search.json?"
                f"title={urllib.parse.quote(t)}&author={urllib.parse.quote(author)}"
                "&limit=3&fields=cover_i,title,author_name"
            )
            data = fetch_json(u)
            for doc in data.get("docs", []):
                if doc.get("cover_i"):
                    return f"https://covers.openlibrary.org/b/id/{doc['cover_i']}-L.jpg"
        except Exception:
            pass

    # 2. Google Books API
    for q in (f'intitle:"{short_title}" inauthor:"{author}"', f"{short_title} {author}"):
        try:
            u = f"https://www.googleapis.com/books/v1/volumes?q={urllib.parse.quote(q)}&maxResults=3"
            data = fetch_json(u)
            for item in data.get("items", []):
                info = item.get("volumeInfo", {})
                authors_joined = " ".join(info.get("authors", [])).lower()
                last_name = author.split()[-1].lower()
                if last_name not in authors_joined:
                    continue
                img = info.get("imageLinks", {}).get("thumbnail") or info.get("imageLinks", {}).get("smallThumbnail")
                if img:
                    return img.replace("http://", "https://").replace("zoom=1", "zoom=2")
        except Exception:
            pass

    return None


def main() -> None:
    data = json.loads(BOOKS_PATH.read_text(encoding="utf-8"))
    found_count = 0
    for book in data.get("books", []):
        if book.get("cover_url"):
            found_count += 1
            print(f"[cached] {book['title']} -> {book['cover_url']}")
            continue
        url = find_cover(book["title"], book["author"])
        if url:
            book["cover_url"] = url
            found_count += 1
            print(f"[found ] {book['title']} -> {url}")
        else:
            print(f"[none  ] {book['title']} ({book['release_date']})")

    BOOKS_PATH.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Done: {found_count}/{len(data.get('books', []))} books have real cover URLs.")


if __name__ == "__main__":
    main()
