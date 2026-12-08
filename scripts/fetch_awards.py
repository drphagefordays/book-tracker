#!/usr/bin/env python3
"""
Perihelion — award honors collector.

Looks up each tracked book on Wikidata ("award received" P166 = won,
"nominated for" P1411 = nominated) for the awards in award_catalog.py and
merges what it finds into data/books.json as `honors`. Anything new gets a
`detected` date; build_feeds.py turns new honors into alerts (digest email
field, RSS items, api/honor-alerts.json) and the app shows them in Award Watch.

Wikidata lags the award bodies by days to weeks, so the weekly scanner (or you)
can also record an honor by hand:

  python scripts/fetch_awards.py --add ann-leckie-by-a-whisker \
      --award hugo --result nominated --stage finalist --year 2028 \
      --category "Best Novel" --source https://www.thehugoawards.org/...

Usage:
  python scripts/fetch_awards.py              # look up every non-muted book
  python scripts/fetch_awards.py --dry-run    # print, don't write
  python scripts/fetch_awards.py --book ID    # one book
  python scripts/fetch_awards.py --fixture f.json  # offline: canned SPARQL results keyed by book id
Then run: python scripts/build_feeds.py
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from award_catalog import BY_KEY, STAGES, honor_title, match_award, merge_honor  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
BOOKS_PATH = ROOT / "data" / "books.json"
SPARQL_URL = "https://query.wikidata.org/sparql"
USER_AGENT = "perihelion-book-radar/1.0 (personal reading tracker; python-urllib)"

# What a Wikidata "nominated for" usually means for each award.
DEFAULT_STAGE = {
    "hugo": "finalist",
    "nebula": "finalist",
    "locus": "finalist",
    "pkd": "finalist",
    "world-fantasy": "finalist",
    "british-fantasy": "finalist",
    "campbell": "finalist",
    "clarke": "shortlist",
    "bsfa": "shortlist",
    "kitschies": "shortlist",
    "booker": "shortlist",
    "international-booker": "shortlist",
    "womens-prize": "shortlist",
    "national-book": "finalist",
    "pulitzer": "finalist",
}

QUERY = """
SELECT ?title ?awardLabel ?kind ?date ?ref WHERE {
  ?author rdfs:label %(author)s@en .
  ?work wdt:P50 ?author ;
        rdfs:label ?title .
  FILTER(LANG(?title) = "en")
  { ?work p:P166 ?st . ?st ps:P166 ?award . BIND("won" AS ?kind) }
  UNION
  { ?work p:P1411 ?st . ?st ps:P1411 ?award . BIND("nominated" AS ?kind) }
  OPTIONAL { ?st pq:P585 ?date }
  OPTIONAL { ?st prov:wasDerivedFrom/pr:P854 ?ref }
  ?award rdfs:label ?awardLabel .
  FILTER(LANG(?awardLabel) = "en")
}
"""


def norm(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"[^a-z0-9 ]+", " ", text.lower())
    text = re.sub(r"^(the|a|an) ", "", text.strip())
    return re.sub(r"\s+", " ", text).strip()


def titles_match(book_title: str, work_title: str) -> bool:
    """Exact after normalising, or equal main titles (before a colon)."""
    a, b = norm(book_title), norm(work_title)
    if a == b:
        return True
    main_a = norm(book_title.split(":")[0])
    main_b = norm(work_title.split(":")[0])
    return bool(main_a) and main_a == main_b and len(main_a) >= 4


def sparql_literal(text: str) -> str:
    return json.dumps(text, ensure_ascii=False)


def run_query(author: str) -> list[dict[str, Any]]:
    q = QUERY % {"author": sparql_literal(author)}
    url = SPARQL_URL + "?" + urllib.parse.urlencode({"query": q, "format": "json"})
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/sparql-results+json"})
    with urllib.request.urlopen(req, timeout=40) as resp:
        payload = json.load(resp)
    return payload.get("results", {}).get("bindings", [])


def honors_from_bindings(book: dict[str, Any], rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    for row in rows:
        title = row.get("title", {}).get("value", "")
        if not titles_match(book.get("title", ""), title):
            continue
        matched = match_award(row.get("awardLabel", {}).get("value", ""))
        if not matched:
            continue
        key, category = matched
        result = row.get("kind", {}).get("value", "nominated")
        date = row.get("date", {}).get("value", "")
        year = int(date[:4]) if re.match(r"^\d{4}", date) else None
        honor: dict[str, Any] = {
            "award": key,
            "category": category,
            "year": year,
            "result": "won" if result == "won" else "nominated",
            "stage": None if result == "won" else DEFAULT_STAGE.get(key),
            "source": row.get("ref", {}).get("value") or None,
        }
        found.append(honor)
    # A win and a nomination for the same slot: keep the win.
    wins = {(h["award"], h["category"], h["year"]) for h in found if h["result"] == "won"}
    return [h for h in found if h["result"] == "won" or (h["award"], h["category"], h["year"]) not in wins]


def main() -> None:
    parser = argparse.ArgumentParser(description="Collect award wins and nominations for tracked books.")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--book", help="Only this book id")
    parser.add_argument("--fixture", help="JSON file: {book_id: [SPARQL bindings]} instead of querying Wikidata")
    parser.add_argument("--add", metavar="BOOK_ID", help="Record one honor by hand")
    parser.add_argument("--award", choices=sorted(BY_KEY))
    parser.add_argument("--result", choices=["won", "nominated"])
    parser.add_argument("--stage", choices=list(STAGES))
    parser.add_argument("--year", type=int)
    parser.add_argument("--category")
    parser.add_argument("--announced", help="ISO date the award body announced it")
    parser.add_argument("--source", help="URL of the announcement")
    args = parser.parse_args()

    today = dt.date.today().isoformat()
    data = json.loads(BOOKS_PATH.read_text(encoding="utf-8"))
    books = data.get("books", [])
    changes: list[str] = []

    if args.add:
        if not (args.award and args.result):
            parser.error("--add needs --award and --result")
        book = next((b for b in books if b["id"] == args.add), None)
        if not book:
            parser.error(f"No book with id {args.add!r}")
        honor = {
            "award": args.award,
            "category": args.category,
            "year": args.year,
            "result": args.result,
            "stage": args.stage if args.result == "nominated" else None,
            "announced": args.announced,
            "source": args.source,
        }
        outcome = merge_honor(book.setdefault("honors", []), honor, today)
        changes.append(f"{outcome}: {book['title']} — {honor_title(honor)} ({args.result})")
    else:
        fixture = json.loads(Path(args.fixture).read_text(encoding="utf-8")) if args.fixture else None
        by_author: dict[str, list[dict[str, Any]]] = {}
        for book in books:
            if args.book and book["id"] != args.book:
                continue
            if book.get("tier") == "muted" or book.get("user_signal") == "dismissed":
                continue
            if fixture is not None:
                rows = fixture.get(book["id"], [])
            else:
                author = book.get("author", "")
                if author not in by_author:
                    try:
                        by_author[author] = run_query(author)
                    except urllib.error.HTTPError as exc:
                        if exc.code == 429:
                            print(
                                f"  ! Wikidata rate-limited (HTTP 429) at {author}; stopping further queries.",
                                file=sys.stderr,
                            )
                            break
                        print(f"  ! Wikidata lookup failed for {author}: {exc}", file=sys.stderr)
                        by_author[author] = []
                    except Exception as exc:  # network, timeout
                        print(f"  ! Wikidata lookup failed for {author}: {exc}", file=sys.stderr)
                        by_author[author] = []
                    time.sleep(1.0)  # be polite to the public endpoint
                rows = by_author[author]
            for honor in honors_from_bindings(book, rows):
                outcome = merge_honor(book.setdefault("honors", []), honor, today)
                if outcome != "same":
                    changes.append(f"{outcome}: {book['title']} — {honor_title(honor)} ({honor['result']})")
            if not book.get("honors"):
                book.pop("honors", None)

    for line in changes:
        print("  " + line)
    print(f"{len(changes)} honor change(s).")
    if changes and not args.dry_run:
        data["updated_at"] = dt.datetime.now(dt.timezone.utc).astimezone().isoformat(timespec="seconds")
        BOOKS_PATH.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Wrote {BOOKS_PATH.relative_to(ROOT)}. Run scripts/build_feeds.py to raise alerts.")


if __name__ == "__main__":
    main()
