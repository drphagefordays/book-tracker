#!/usr/bin/env python3
"""
Recall check (B6): how many of the books a reference list says are coming
does the catalogue (data/books.json) actually track?

    python scripts/recall_check.py [--today YYYY-MM-DD] [--root R] [--reference PATH]

Reference list. David drops a file in data/reference/ on his machine:
``forthcoming.csv`` (preferred) or ``forthcoming.json``, with one row per
book and the columns

    title, author, release_date (YYYY-MM-DD, YYYY-MM or YYYY), isbn13 (optional)

JSON is either a list of such objects or ``{"books": [...]}``. How to fill
it, monthly: open a forthcoming-books listing that is *independent of the
weekly scanner's own sources* (ISFDB's forthcoming books listing, or Locus
magazine's monthly "Forthcoming Books" list), copy the next ~3 months into a
spreadsheet, keep the four columns above, and save as CSV. Independence
matters: a reference built from the same pages the scanner reads would
overstate recall. Nothing here fetches it (the sandbox cannot reach those
sites, and their terms differ); it is a manual export.

Scope. Only rows by authors the radar could be expected to cover count:
tracked authors (data/authors.json, not muted; matched by id, name or
alias) and the candidate authors of data/candidates.json (weekly-enrichment
PPR). Everything else is reported as ``out_of_scope`` and ignored; the
radar never claims to track all of SF.

Matching, in order: ISBN-13 (ISBN-10 converted; hyphens ignored) against a
book's ``isbn13``/``isbn``; then normalised author key + normalised title
(Unicode NFKD, accents and punctuation dropped, casefolded, ``&`` → ``and``,
a leading article dropped), on the full title or the main title before a
colon / dash subtitle.

Output: api/recall.json

    {schema_version, generated, reference, n, hits, recall, wilson95: [lo, hi],
     matched_by: {isbn, title}, out_of_scope, misses: [{title, author, release_date, isbn13}]}

recall = hits / n with a 95% Wilson score interval (Wilson 1927, JASA 22:
209–212; recommended over the Wald interval for small n by Brown, Cai &
DasGupta 2001, Statistical Science 16(2)). With n ≈ 20 a month the interval
is ±0.2 wide: one month says little, a trend over several says more. The
scan brief (scan_brief.py) shows the last result.

Deterministic given (files, --today); zero dependencies.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import re
import sys
import unicodedata
from datetime import date
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from perihelion import model as M

ROOT = Path(__file__).resolve().parent.parent

#: Two-sided 95% normal quantile, Φ⁻¹(0.975).
Z95 = 1.959963984540054
#: Misses listed in recall.json (all of them would bloat the brief; the count is in n − hits).
MAX_MISSES = 50
_ARTICLES = ("the ", "a ", "an ")


def wilson_interval(hits: int, n: int, z: float = Z95) -> tuple[float, float]:
    """95% Wilson score interval for a binomial proportion; (0, 1) when n = 0."""
    if n <= 0:
        return 0.0, 1.0
    p = hits / n
    z2 = z * z
    denom = 1 + z2 / n
    centre = (p + z2 / (2 * n)) / denom
    half = (z / denom) * math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))
    return max(0.0, centre - half), min(1.0, centre + half)


def norm_text(text: Any, drop_article: bool = True) -> str:
    """NFKD, accents and punctuation dropped, casefolded, & → and; a leading article dropped (titles only)."""
    s = unicodedata.normalize("NFKD", str(text or ""))
    s = "".join(c for c in s if not unicodedata.combining(c)).casefold().replace("&", " and ")
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    for art in _ARTICLES if drop_article else ():
        if s.startswith(art):
            s = s[len(art):]
            break
    return s


def title_keys(title: Any) -> set[str]:
    """Full title and main title (before a ':' or ' - ' subtitle), normalised."""
    raw = str(title or "")
    keys = {norm_text(raw)}
    main = re.split(r":| [-–—] ", raw, maxsplit=1)[0]
    keys.add(norm_text(main))
    return {k for k in keys if k}


def norm_isbn(value: Any) -> str | None:
    """ISBN-13 digits; ISBN-10 converted (978 prefix + new check digit); None if not an ISBN."""
    s = re.sub(r"[^0-9Xx]", "", str(value or "")).upper()
    if len(s) == 13 and s.isdigit():
        return s
    if len(s) == 10 and s[:9].isdigit():
        core = "978" + s[:9]
        check = (10 - sum(int(d) * (1 if i % 2 == 0 else 3) for i, d in enumerate(core)) % 10) % 10
        return core + str(check)
    return None


def author_key(name: Any) -> str:
    """Slug of the normalised name ("A. J. Core" → "a-j-core"); candidate ids are already slugs."""
    return M.slug(norm_text(name, drop_article=False)) if name else ""


def read_reference(path: Path) -> list[dict[str, Any]]:
    if path.suffix.lower() == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as fh:
            rows = [{(k or "").strip().lower(): (v or "").strip() for k, v in r.items()} for r in csv.DictReader(fh)]
    else:
        data = json.loads(path.read_text(encoding="utf-8"))
        rows = data.get("books", []) if isinstance(data, dict) else data
    return [r for r in rows if isinstance(r, dict) and r.get("title") and r.get("author")]


def find_reference(root: Path) -> Path | None:
    for name in ("forthcoming.csv", "forthcoming.json"):
        p = root / "data" / "reference" / name
        if p.exists():
            return p
    return None


def scope_keys(authors: list[dict], candidates: dict | None) -> dict[str, str]:
    """author key (slug of id, name or alias) → author id, for tracked non-muted and candidate authors."""
    out: dict[str, str] = {}
    for a in authors:
        if a.get("tier") == "muted":
            continue
        for n in [a.get("id"), a.get("name"), *(a.get("aliases") or [])]:
            if n:
                out.setdefault(author_key(n), a["id"])
    muted = {a["id"] for a in authors if a.get("tier") == "muted"}
    for r in (candidates or {}).get("authors") or []:
        aid = r.get("id")
        if aid and aid not in muted:
            out.setdefault(author_key(aid), aid)
    return out


def check(reference: list[dict], books: list[dict], authors: list[dict], candidates: dict | None) -> dict[str, Any]:
    scope = scope_keys(authors, candidates)
    by_isbn: dict[str, str] = {}
    by_title: set[tuple[str, str]] = set()
    for b in books:
        if b.get("origin") == "backlist":
            continue  # plan B7: published calibration books are not tracked releases
        for f in ("isbn13", "isbn"):
            i = norm_isbn(b.get(f))
            if i:
                by_isbn.setdefault(i, b["id"])
        a = M.find_author(b, authors)
        aid = a["id"] if a else scope.get(author_key(b.get("author")), author_key(b.get("author")))
        for t in title_keys(b.get("title")):
            by_title.add((aid, t))
    n = hits = out_of_scope = 0
    matched = {"isbn": 0, "title": 0}
    misses: list[dict[str, Any]] = []
    for r in reference:
        aid = scope.get(author_key(r.get("author")))
        if aid is None:
            out_of_scope += 1
            continue
        n += 1
        isbn = norm_isbn(r.get("isbn13"))
        if isbn and isbn in by_isbn:
            hits += 1
            matched["isbn"] += 1
        elif any((aid, t) in by_title for t in title_keys(r.get("title"))):
            hits += 1
            matched["title"] += 1
        else:
            misses.append({"title": r.get("title"), "author": r.get("author"), "release_date": r.get("release_date") or None, "isbn13": isbn})
    misses.sort(key=lambda x: (str(x.get("release_date") or "9999"), norm_text(x["author"]), norm_text(x["title"])))
    lo, hi = wilson_interval(hits, n)
    r4 = lambda x: M.js_round(x * 10000) / 10000
    return {
        "n": n,
        "hits": hits,
        "recall": r4(hits / n) if n else None,
        "wilson95": [r4(lo), r4(hi)],
        "matched_by": matched,
        "out_of_scope": out_of_scope,
        "misses": misses[:MAX_MISSES],
    }


def run(root: Path, today: str, reference: Path | None = None) -> dict[str, Any] | None:
    ref = reference or find_reference(root)
    if ref is None:
        return None
    load = lambda p: json.loads((root / "data" / p).read_text(encoding="utf-8"))
    cand_path = root / "data" / "candidates.json"
    candidates = json.loads(cand_path.read_text(encoding="utf-8")) if cand_path.exists() else None
    result = check(read_reference(ref), load("books.json").get("books", []), load("authors.json").get("authors", []), candidates)
    try:
        ref_label = ref.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        ref_label = ref.name
    out = {"schema_version": 1, "generated": today, "reference": ref_label, **result}
    api = root / "api"
    api.mkdir(parents=True, exist_ok=True)
    (api / "recall.json").write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Recall of tracked books against a reference forthcoming list (writes api/recall.json).")
    ap.add_argument("--today", default=date.today().isoformat(),  # noqa: DTZ011 (reader-local date)
                    help="ISO date stamped as `generated` (default: today)")
    ap.add_argument("--root", default=str(ROOT), help="Repository root holding data/ and api/")
    ap.add_argument("--reference", default=None, help="Reference file (default: data/reference/forthcoming.csv or .json)")
    args = ap.parse_args(argv)
    root = Path(args.root)
    out = run(root, args.today, Path(args.reference) if args.reference else None)
    if out is None:
        print("No reference list: put data/reference/forthcoming.csv (title,author,release_date,isbn13) there first.", file=sys.stderr)
        return 1
    rec = "n/a" if out["recall"] is None else f"{out['recall']:.2f}"
    print(f"Recall {out['hits']}/{out['n']} = {rec} (95% Wilson {out['wilson95'][0]:.2f}–{out['wilson95'][1]:.2f}); "
          f"{out['out_of_scope']} out of scope; wrote api/recall.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())
