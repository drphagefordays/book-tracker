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

Several honors at once (e.g. a whole shortlist) from a CSV with the header
book_id,award,result,stage,year,category,source,announced — every row is
checked against data/award_catalog.json and nothing is written if any row is
invalid:

  python scripts/fetch_awards.py --from-csv shortlist.csv

Usage:
  python scripts/fetch_awards.py              # look up every non-muted book
  python scripts/fetch_awards.py --dry-run    # print, don't write
  python scripts/fetch_awards.py --book ID    # one book
  python scripts/fetch_awards.py --fixture f.json  # offline: canned SPARQL results keyed by book id
  --books PATH / --today YYYY-MM-DD override the books file and the date
  stamped as `detected` (tests use both).
Then run: python scripts/build_feeds.py
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from award_catalog import (  # noqa: E402
    BY_KEY,
    DEFAULT_STAGE,
    RESULTS,
    STAGES,
    honor_title,
    match_award,
    merge_honor,
)

# Shared title normalisation (NFKD, strip accents, & -> and, drop articles),
# the same rules web/lib/covers.ts uses, so a title that matches for covers
# matches for awards. fetch_covers.py is stdlib-only at import time.
from fetch_covers import words  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
BOOKS_PATH = ROOT / "data" / "books.json"
SPARQL_URL = "https://query.wikidata.org/sparql"
USER_AGENT = "perihelion-book-radar/1.0 (personal reading tracker; python-urllib)"

# Blazegraph's optimizer tends to start from the label or award triples and
# scans most of Wikidata (60 s timeouts, then HTTP 429 with Retry-After ~1000 s
# because the per-client query-time budget is spent). Fixing the join order to
# "author by exact label -> their works -> awards" keeps each query well under 1 s.
QUERY = """
SELECT ?title ?awardLabel ?kind ?date ?ref WHERE {
  hint:Query hint:optimizer "None" .
  ?author rdfs:label %(author)s@en .
  ?work wdt:P50 ?author .
  { ?work p:P166 ?st . ?st ps:P166 ?award . BIND("won" AS ?kind) }
  UNION
  { ?work p:P1411 ?st . ?st ps:P1411 ?award . BIND("nominated" AS ?kind) }
  ?work rdfs:label ?title .
  FILTER(LANG(?title) = "en")
  ?award rdfs:label ?awardLabel .
  FILTER(LANG(?awardLabel) = "en")
  OPTIONAL { ?st pq:P585 ?date }
  OPTIONAL { ?st prov:wasDerivedFrom/pr:P854 ?ref }
}
"""


def norm(text: str) -> str:
    """Shared normalisation (fetch_covers.normalize, via words()) minus articles."""
    return " ".join(words(text))


def titles_match(book_title: str, work_title: str) -> bool:
    """Exact after normalising, or equal main titles (before a colon).

    Deliberately stricter than the covers' 75 %-Jaccard rule: an award is a
    claim about one specific work, so near-miss titles are not accepted."""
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


CSV_FIELDS = ("book_id", "award", "result", "stage", "year", "category", "source", "announced")
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _award_key(value: str) -> str | None:
    """A catalog key, or an award label/short name that maps to one."""
    v = value.strip()
    if v in BY_KEY:
        return v
    low = v.lower()
    for key, award in BY_KEY.items():
        if low in (award["label"].lower(), award["short"].lower()):
            return key
    matched = match_award(v)
    return matched[0] if matched else None


def parse_honor_csv(text: str, book_ids: set[str]) -> tuple[list[tuple[str, dict[str, Any]]], list[str]]:
    """Validate a bulk-import CSV against the catalog.

    Returns ([(book_id, honor)], errors). Errors name the CSV line; callers
    must not write anything when errors is non-empty (all-or-nothing).
    """
    reader = csv.DictReader(text.splitlines())
    header = [h.strip() for h in (reader.fieldnames or [])]
    missing = [f for f in ("book_id", "award", "result") if f not in header]
    unknown = [h for h in header if h and h not in CSV_FIELDS]
    errors: list[str] = []
    if missing:
        return [], [f"header: missing column(s) {', '.join(missing)}"]
    if unknown:
        errors.append(f"header: unknown column(s) {', '.join(unknown)} (expected {', '.join(CSV_FIELDS)})")
    out: list[tuple[str, dict[str, Any]]] = []
    for line, raw in enumerate(reader, start=2):
        row = {(k or "").strip(): (v or "").strip() for k, v in raw.items() if k}
        if not any(row.values()):
            continue
        where = f"line {line}"
        bad: list[str] = []
        book_id = row.get("book_id", "")
        if book_id not in book_ids:
            bad.append(f"unknown book_id {book_id!r}")
        award = _award_key(row.get("award", ""))
        if not award:
            bad.append(f"award {row.get('award', '')!r} is not in data/award_catalog.json")
        result = row.get("result", "").lower()
        if result not in RESULTS:
            bad.append(f"result must be one of {', '.join(RESULTS)}, got {row.get('result', '')!r}")
        stage = row.get("stage", "").lower() or None
        if stage and stage not in STAGES:
            bad.append(f"stage must be one of {', '.join(STAGES)} or empty, got {stage!r}")
        if stage and result == "won":
            bad.append("a win has no stage (leave stage empty)")
        year: int | None = None
        if row.get("year"):
            if re.fullmatch(r"\d{4}", row["year"]) and 1900 <= int(row["year"]) <= 2100:
                year = int(row["year"])
            else:
                bad.append(f"year must be a 4-digit year, got {row['year']!r}")
        announced = row.get("announced") or None
        if announced:
            try:
                if not ISO_DATE.match(announced):
                    raise ValueError
                dt.date.fromisoformat(announced)
            except ValueError:
                bad.append(f"announced must be YYYY-MM-DD, got {announced!r}")
        source = row.get("source") or None
        if source and not re.match(r"^https?://", source):
            bad.append(f"source must be an http(s) URL, got {source!r}")
        if bad:
            errors.extend(f"{where}: {msg}" for msg in bad)
            continue
        assert award is not None
        if result == "nominated" and not stage:
            stage = DEFAULT_STAGE.get(award)
        out.append(
            (
                book_id,
                {
                    "award": award,
                    "category": row.get("category") or None,
                    "year": year,
                    "result": result,
                    "stage": stage if result == "nominated" else None,
                    "announced": announced,
                    "source": source,
                },
            )
        )
    return out, errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Collect award wins and nominations for tracked books.")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--book", help="Only this book id")
    parser.add_argument("--fixture", help="JSON file: {book_id: [SPARQL bindings]} instead of querying Wikidata")
    parser.add_argument("--from-csv", metavar="CSV", help="Bulk-import honors from a CSV (see module docstring)")
    parser.add_argument("--books", default=str(BOOKS_PATH), help="books.json to read and write (default data/books.json)")
    parser.add_argument("--today", help="ISO date stamped as `detected` (default: today)")
    parser.add_argument("--add", metavar="BOOK_ID", help="Record one honor by hand")
    parser.add_argument("--award", choices=sorted(BY_KEY))
    parser.add_argument("--result", choices=["won", "nominated"])
    parser.add_argument("--stage", choices=list(STAGES))
    parser.add_argument("--year", type=int)
    parser.add_argument("--category")
    parser.add_argument("--announced", help="ISO date the award body announced it")
    parser.add_argument("--source", help="URL of the announcement")
    args = parser.parse_args(argv)

    today = dt.date.fromisoformat(args.today).isoformat() if args.today else dt.date.today().isoformat()
    books_path = Path(args.books)
    data = json.loads(books_path.read_text(encoding="utf-8"))
    books = data.get("books", [])
    changes: list[str] = []

    if args.from_csv:
        rows, errors = parse_honor_csv(
            Path(args.from_csv).read_text(encoding="utf-8-sig"), {b["id"] for b in books}
        )
        if errors:
            for err in errors:
                print(f"  ! {err}", file=sys.stderr)
            print(f"{len(errors)} invalid row(s) in {args.from_csv}; nothing written.", file=sys.stderr)
            return 2
        by_id = {b["id"]: b for b in books}
        for book_id, honor in rows:
            book = by_id[book_id]
            outcome = merge_honor(book.setdefault("honors", []), honor, today)
            if outcome != "same":
                changes.append(f"{outcome}: {book['title']} — {honor_title(honor)} ({honor['result']})")
    elif args.add:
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
                                f"  ! Wikidata rate-limited (HTTP 429, Retry-After {exc.headers.get('Retry-After', '?')} s) at {author}; stopping further queries.",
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
        books_path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
        print(f"Wrote {books_path}. Run scripts/build_feeds.py to raise alerts.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
