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

--add gets the same checks and defaults as a CSV row (award by key or label,
nominations default to the award's default_stage, a win takes no stage, year
1900-2100, --announced YYYY-MM-DD, --source http(s)); an honor already
recorded is reported and nothing is written.

On HTTP 429 the Wikidata lookup waits (Retry-After, else 15/30/60 s) and
retries the same author up to 3 times, then moves on to the next author; after
3 authors in a row give up, or 10 min of waiting, the remaining lookups are
skipped and listed.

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
    same_honor,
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


# --- rate limiting ------------------------------------------------------------
# The Wikidata Query Service gives each client 60 s of query time per 60 s
# window and answers HTTP 429, usually with a Retry-After header, once that is
# spent (WDQS User Manual, "Query limits", mediawiki.org). The fix is to wait,
# not to stop: retry the same author with capped exponential backoff
# (Metcalfe & Boggs 1976, Ethernet, CACM 19(7); the AWS "Exponential Backoff
# and Jitter" note, Brooker 2015). No jitter: jitter decorrelates many
# clients, and this is one client running alone.
RATE_LIMIT_RETRIES = 3        # attempts after the first 429 for one author
BACKOFF_BASE_S = 15.0         # 15, 30, 60 s: the last spans a full 60-s WDQS window
RETRY_AFTER_CAP_S = 120.0     # never wait longer than two windows on one 429
BACKOFF_BUDGET_S = 600.0      # total 429 waiting per run (10 min), then stop querying
BREAKER_AUTHORS = 3           # consecutive authors that exhaust retries -> stop (circuit breaker, Nygard 2007, "Release It!")


class RateLimited(Exception):
    """Wikidata kept answering 429 for one author after the allowed retries."""


def retry_delay(attempt: int, retry_after: str | None) -> float:
    """Seconds to wait before retry `attempt` (0-based): Retry-After seconds if given, else 15 * 2^attempt; capped."""
    if retry_after and retry_after.strip().isdigit():
        return min(float(retry_after.strip()), RETRY_AFTER_CAP_S)
    return min(BACKOFF_BASE_S * 2**attempt, RETRY_AFTER_CAP_S)


def query_with_backoff(author: str, budget: list[float]) -> list[dict[str, Any]]:
    """run_query with bounded retries on HTTP 429.

    budget is a one-element list of seconds of 429 waiting left this run
    (shared across authors, decremented here). Raises RateLimited when the
    retries or the budget run out; any other HTTP/network error propagates.
    """
    for attempt in range(RATE_LIMIT_RETRIES + 1):
        try:
            return run_query(author)
        except urllib.error.HTTPError as exc:
            if exc.code != 429:
                raise
            if attempt == RATE_LIMIT_RETRIES:
                break
            headers = getattr(exc, "headers", None)
            delay = retry_delay(attempt, headers.get("Retry-After") if headers else None)
            if delay > budget[0]:
                break
            budget[0] -= delay
            print(f"  ! Wikidata rate-limited (HTTP 429) at {author}; retrying in {delay:.0f} s.", file=sys.stderr)
            time.sleep(delay)
    raise RateLimited(author)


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
    # A win and a nomination of the same honor: keep the win. same_honor also
    # pairs a year-less statement with a dated one (P585 is often missing).
    wins = [h for h in found if h["result"] == "won"]
    keep = [h for h in found if h["result"] == "won" or not any(same_honor(h, w) for w in wins)]
    # Dated rows first, so a year-less duplicate merges into the dated record
    # instead of being added before it (merge_honor fills a missing year either way).
    return sorted(keep, key=lambda h: h["year"] is None)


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


def honor_field_errors(
    result: str, stage: str | None, year: str | None, announced: str | None, source: str | None
) -> list[str]:
    """Checks shared by --from-csv and --add: result, stage, year, announced, source."""
    bad: list[str] = []
    if result not in RESULTS:
        bad.append(f"result must be one of {', '.join(RESULTS)}, got {result!r}")
    if stage and stage not in STAGES:
        bad.append(f"stage must be one of {', '.join(STAGES)} or empty, got {stage!r}")
    if stage and result == "won":
        bad.append("a win has no stage (leave stage empty)")
    if year and not (re.fullmatch(r"\d{4}", year) and 1900 <= int(year) <= 2100):
        bad.append(f"year must be a 4-digit year, got {year!r}")
    if announced:
        try:
            if not ISO_DATE.match(announced):
                raise ValueError
            dt.date.fromisoformat(announced)
        except ValueError:
            bad.append(f"announced must be YYYY-MM-DD, got {announced!r}")
    if source and not re.match(r"^https?://", source):
        bad.append(f"source must be an http(s) URL, got {source!r}")
    return bad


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
        stage = row.get("stage", "").lower() or None
        year_text = row.get("year") or None
        announced = row.get("announced") or None
        source = row.get("source") or None
        field_errors = honor_field_errors(result, stage, year_text, announced, source)
        bad.extend(field_errors)
        if bad:
            errors.extend(f"{where}: {msg}" for msg in bad)
            continue
        assert award is not None
        year = int(year_text) if year_text else None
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
    parser.add_argument("--award", help="Catalog key, label or short name (as in --from-csv)")
    parser.add_argument("--result", choices=list(RESULTS))
    parser.add_argument("--stage", choices=list(STAGES), help="Nominations only; default: the award's default_stage")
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
        # Same checks and defaults as a --from-csv row.
        award = _award_key(args.award)
        errors = [] if award else [f"award {args.award!r} is not in data/award_catalog.json"]
        errors += honor_field_errors(
            args.result, args.stage, None if args.year is None else str(args.year), args.announced, args.source
        )
        if errors:
            for err in errors:
                print(f"  ! --add: {err}", file=sys.stderr)
            print("Nothing written.", file=sys.stderr)
            return 2
        assert award is not None
        stage = (args.stage or DEFAULT_STAGE.get(award)) if args.result == "nominated" else None
        honor = {
            "award": award,
            "category": args.category or None,
            "year": args.year,
            "result": args.result,
            "stage": stage,
            "announced": args.announced,
            "source": args.source,
        }
        outcome = merge_honor(book.setdefault("honors", []), honor, today)
        line = f"{book['title']} — {honor_title(honor)} ({args.result})"
        if outcome == "same":
            print(f"  already recorded: {line}")
        else:
            changes.append(f"{outcome}: {line}")
    else:
        fixture = json.loads(Path(args.fixture).read_text(encoding="utf-8")) if args.fixture else None
        by_author: dict[str, list[dict[str, Any]]] = {}
        budget = [BACKOFF_BUDGET_S]
        rate_limited: list[str] = []  # authors given up on after 429s
        exhausted_in_a_row = 0
        breaker_open = False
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
                    if breaker_open:
                        # Endpoint is refusing everyone: skip the lookup, keep the book's honors as they are.
                        rate_limited.append(author)
                        by_author[author] = []
                        continue
                    try:
                        by_author[author] = query_with_backoff(author, budget)
                        exhausted_in_a_row = 0
                    except RateLimited:
                        rate_limited.append(author)
                        by_author[author] = []
                        exhausted_in_a_row += 1
                        if exhausted_in_a_row >= BREAKER_AUTHORS or budget[0] < BACKOFF_BASE_S:
                            breaker_open = True
                            print("  ! Wikidata keeps rate-limiting; skipping the remaining lookups.", file=sys.stderr)
                    except Exception as exc:  # other HTTP errors, network, timeout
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
        if rate_limited:
            names = ", ".join(dict.fromkeys(rate_limited))
            print(f"  ! Not looked up (rate-limited): {names}. Re-run later for these.", file=sys.stderr)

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
