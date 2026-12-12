"""
Scan brief: what the weekly scanner should look for next.

Writes api/scan-brief.json (for tools) and data/scan-brief.md (for the LLM
scanner that edits data/*.json on Tuesdays). Deterministic: a pure function
of (data/*.json, --today); no clock, no network, every list has a total order.

Sections
  data_gaps      tracked books missing pages / isbn / synopsis / tags / cover,
                 authors missing aliases / wikidata. Books ordered by match
                 score (the books the reader is likeliest to open first).
  look_for       subgenres and authors where one more rated book would teach
                 the preference model the most (see INFORMATION below).
  award_season   awards announcing within AWARD_SEASON_WEEKS (award_catalog.award_season)
                 and the tracked books nominated for them.
  stale          books whose record may be out of date (see STALE_* below).
  series_watch   explicit series and their next instalment: announced (check
                 the date) or not yet (look for an announcement), plus
                 numbered gaps the catalogue lacks.

INFORMATION. For a linear-Gaussian rating r − r̄ = wᵀx + ε, ε ~ N(0, σₑ²), the
expected entropy reduction of w from rating a book with features x is

    I(x) = ½ ln(1 + xᵀΣx / σₑ²)  nats   (Lindley 1956, Ann. Math. Stat.;
                                         MacKay 1992, Neural Computation)

with Σ the posterior covariance and σₑ = NOISE["rating"] = 0.8★. Reported in
bits (÷ ln 2) to match gaussianInfoBits in web/lib/model/active.ts. For a
subgenre t the probe is a prototypical book of that subgenre only
(x = e_bias + e_tag:t); for an author it is a hypothetical new book by them,
tagged like the author, with the author's tier. This is the D-optimal /
uncertainty-sampling criterion for one observation; batch effects (two picks
on the same subgenre teach less than twice) are ignored because the brief
asks the scanner where to *look*, not which books to rate.

Where data is too thin: with no events every tag has the same prior variance
(PRIOR_SD["tag"]² = 0.0625), so all subgenres tie at
½ log₂(1 + (0.09 + 0.0625)/0.64) ≈ 0.154 bits. Ties break by how few
catalogue books carry the subgenre (fewer = more room for the scanner to
add candidates), then by key. Author ranks at the prior differ only through
how many tags the author has and their tier. The ranking becomes informative
once ratings start shrinking some directions more than others.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any

_SCRIPTS = Path(__file__).resolve().parents[1]
if str(_SCRIPTS) not in sys.path:  # award_catalog lives flat in scripts/
    sys.path.insert(0, str(_SCRIPTS))

if __package__ in (None, ""):  # run as a file: python scripts/perihelion/scan_brief.py
    from perihelion import model as M
    from perihelion.feeds import ScanModel, scan_model, score_books
else:
    from . import model as M
    from .feeds import ScanModel, scan_model, score_books

ROOT = _SCRIPTS.parent

#: Award season look-ahead requested by the weekly run: six weekly scans,
#: enough lead time to add longlisted books before the shortlist.
AWARD_SEASON_WEEKS = 6

#: A book in the watch window not re-reported for four weekly scans (a month)
#: is flagged. One missed week is normal (each scan sweeps a subset); four in
#: a row means the record may have drifted from the publisher's.
STALE_AFTER_DAYS = 28

#: Released books stay in the watch window this long, matching the scanner's
#: 90-day look-back sweep ("Recent (90d)" status, data/runs.json 2026-12-08).
RECENT_WINDOW_DAYS = 90

#: A partial release date ("2027", "2027-05") is flagged once its period
#: starts within this horizon. Publishers usually fix exact on-sale dates in
#: their seasonal catalogues about six months out; a convention, not a
#: fitted number.
PARTIAL_DATE_HORIZON_DAYS = 180

#: Statuses that claim a book is not out yet. If the date has passed and the
#: status still says one of these, the record needs a check.
ANNOUNCED_STATUSES = ("New Announcement", "Date Updated", "Announced", "Upcoming")

#: Fewer characters than this is not a usable synopsis (embeddings and the
#: Claude tagger need a sentence or two; a bare title echo is ~40 characters).
MIN_SYNOPSIS_CHARS = 60

#: How many items the Markdown shows per list (the JSON has them all).
MD_LIMIT = 10
#: How many subgenres / authors look_for keeps.
LOOK_FOR_N = 8

BOOK_FIELDS = ("pages", "isbn", "synopsis", "tags", "cover")
AUTHOR_FIELDS = ("aliases", "wikidata")


# ---- dates ---------------------------------------------------------------------------


def _day(s: str) -> date:
    return date.fromisoformat(s[:10])


def period_bounds(value: Any) -> tuple[date, date] | None:
    """(first day, last day) of a full or partial ISO date; None if unparseable."""
    if not isinstance(value, str):
        return None
    v = value.strip()
    try:
        if len(v) >= 10:
            d = date.fromisoformat(v[:10])
            return d, d
        if len(v) == 7:
            y, m = int(v[:4]), int(v[5:7])
            start = date(y, m, 1)
            end = (date(y + (m == 12), m % 12 + 1, 1)) - timedelta(days=1)
            return start, end
        if len(v) == 4:
            y = int(v)
            return date(y, 1, 1), date(y, 12, 31)
    except ValueError:
        return None
    return None


def is_released(value: Any, today: date) -> bool | None:
    """Out by today? Partial dates count as out once the whole period has passed (series.ts isReleased)."""
    b = period_bounds(value)
    return None if b is None else b[1] <= today


# ---- data gaps -----------------------------------------------------------------------


def book_missing(book: dict) -> list[str]:
    out: list[str] = []
    if not book.get("pages"):
        out.append("pages")
    if not (book.get("isbn") or book.get("isbn13")):
        out.append("isbn")
    if len((book.get("synopsis") or "").strip()) < MIN_SYNOPSIS_CHARS:
        out.append("synopsis")
    if not book.get("tags"):
        out.append("tags")
    if not book.get("cover_url"):
        out.append("cover")
    return out


def author_missing(author: dict) -> list[str]:
    out: list[str] = []
    if not author.get("aliases"):
        out.append("aliases")
    if not author.get("wikidata"):
        out.append("wikidata")
    return out


_TIER_ORDER = {"core": 0, "watchlist": 1, "discovered": 2, "muted": 3}


def data_gaps(scored: list[dict], authors: list[dict]) -> dict:
    books = []
    for b in scored:
        if b.get("tier") == "muted" or b.get("user_signal") == "dismissed":
            continue
        miss = book_missing(b)
        if miss:
            books.append({"id": b["id"], "title": b.get("title", ""), "author": b.get("author", ""), "match_score": b["match_score"], "missing": miss})
    books.sort(key=lambda g: (-g["match_score"], g["id"]))
    auth = []
    for a in authors:
        if a.get("tier") == "muted":
            continue
        miss = author_missing(a)
        if miss:
            auth.append({"id": a["id"], "name": a.get("name", ""), "tier": a.get("tier"), "missing": miss})
    auth.sort(key=lambda g: (_TIER_ORDER.get(g["tier"], 9), g["name"].lower(), g["id"]))
    counts = {f: sum(f in g["missing"] for g in books) for f in BOOK_FIELDS}
    counts.update({f"author_{f}": sum(f in g["missing"] for g in auth) for f in AUTHOR_FIELDS})
    return {"books": books, "authors": auth, "counts": counts}


# ---- information ---------------------------------------------------------------------


def info_bits(cov: M.Mat, x: M.Vec, noise_sd: float = M.NOISE["rating"]) -> float:
    """½ log₂(1 + xᵀΣx / σₑ²): gaussianInfoBits in web/lib/model/active.ts."""
    return 0.5 * math.log2(1 + max(0.0, M.quad(cov, x)) / (noise_sd * noise_sd))


def _r4(x: float) -> float:
    return M.js_round(x * 10000) / 10000


def look_for(m: ScanModel, books: list[dict], authors: list[dict], taste: dict, n: int = LOOK_FOR_N) -> dict:
    post = m.post
    idx = post.space["index"]
    weights = taste.get("tag_weights") or {}
    known = set(weights)
    carried: dict[str, int] = {t: 0 for t in known}
    for b in books:
        author = M.find_author(b, authors)
        for t in M.defining_tags(b, author, known):
            carried[t] += 1

    subgenres = []
    for t in sorted(known):
        j = idx.get(f"tag:{t}")
        if j is None:
            continue
        x = M.zeros(len(post.space["names"]))
        x[idx["bias"]] = 1.0
        x[j] = 1.0
        p = M.predict(post, x)
        subgenres.append(
            {
                "tag": t,
                "label": weights[t].get("label", t),
                "bits": _r4(info_bits(post.cov, x)),
                "sd": _r4(math.sqrt(max(0.0, post.cov[j][j]))),
                "p_like": _r4(p["p_like"]),
                "catalogue_books": carried.get(t, 0),
            }
        )
    subgenres.sort(key=lambda s: (-s["bits"], s["catalogue_books"], s["tag"]))

    tracked: dict[str, int] = {}
    for b in books:
        a = M.find_author(b, authors)
        if a:
            tracked[a["id"]] = tracked.get(a["id"], 0) + 1
    people = []
    for a in authors:
        if a.get("tier") == "muted":
            continue
        probe = {"id": f"__brief__:{a['id']}", "title": "", "author": a.get("name", ""), "author_id": a["id"], "tags": list(a.get("tags") or [])}
        x = m.features_of(probe)
        p = M.predict(post, x)
        people.append(
            {
                "id": a["id"],
                "name": a.get("name", ""),
                "tier": a.get("tier"),
                "bits": _r4(info_bits(post.cov, x)),
                "p_like": _r4(p["p_like"]),
                "tracked_books": tracked.get(a["id"], 0),
            }
        )
    people.sort(key=lambda s: (-s["bits"], s["tracked_books"], s["name"].lower(), s["id"]))
    return {"subgenres": subgenres[:n], "authors": people[:n]}


# ---- award season --------------------------------------------------------------------


def award_watch(books: list[dict], today: date, weeks: int = AWARD_SEASON_WEEKS) -> list[dict]:
    from award_catalog import award_season

    out = []
    for entry in award_season(today.isoformat(), weeks):
        nominees = []
        for b in books:
            for h in b.get("honors") or []:
                if h.get("award") != entry["key"] or h.get("result") == "won":
                    continue
                if h.get("year") is not None and int(h["year"]) < today.year - 1:
                    continue
                nominees.append({"id": b["id"], "title": b.get("title", ""), "year": h.get("year"), "stage": h.get("stage")})
        nominees.sort(key=lambda x: x["id"])
        out.append({**entry, "tracked_nominees": nominees})
    return out


# ---- stale ---------------------------------------------------------------------------


def stale_books(scored: list[dict], today: date) -> list[dict]:
    out = []
    for b in scored:
        if b.get("tier") == "muted" or b.get("user_signal") == "dismissed":
            continue
        bounds = period_bounds(b.get("release_date"))
        reasons: list[str] = []
        in_window = bounds is None or (today - bounds[1]).days <= RECENT_WINDOW_DAYS
        last = b.get("last_reported")
        if in_window:
            try:
                age = (today - _day(last)).days if last else None
            except ValueError:
                age = None
            if age is None:
                reasons.append("never re-reported")
            elif age > STALE_AFTER_DAYS:
                reasons.append(f"not re-reported for {age} days")
        if bounds is not None and bounds[1] <= today and b.get("status") in ANNOUNCED_STATUSES:
            reasons.append(f"release date passed but status is still {b.get('status')!r}")
        rd = str(b.get("release_date") or "")
        if bounds is not None and len(rd.strip()) < 10 and bounds[1] >= today and (bounds[0] - today).days <= PARTIAL_DATE_HORIZON_DAYS:
            reasons.append(f"only a partial release date ({rd.strip()})")
        if bounds is None:
            reasons.append("no usable release date")
        if reasons:
            out.append({"id": b["id"], "title": b.get("title", ""), "author": b.get("author", ""), "release_date": b.get("release_date"), "match_score": b["match_score"], "reasons": reasons})
    out.sort(key=lambda s: (-s["match_score"], s["id"]))
    return out


# ---- series --------------------------------------------------------------------------


def _num(b: dict) -> float | None:
    n = b.get("series_number")
    return float(n) if isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n) else None


def series_watch(scored: list[dict], authors: list[dict], today: date) -> list[dict]:
    """Explicit series (book.series, slug-keyed as in the model) and their next instalment."""
    groups: dict[str, list[dict]] = {}
    for b in scored:
        k = M.series_key_of(b)
        if k:
            groups.setdefault(k, []).append(b)
    out = []
    for key, members in groups.items():
        members.sort(key=lambda b: (_num(b) if _num(b) is not None else 999, str(b.get("release_date") or "9999"), b["id"]))
        if all(b.get("tier") == "muted" for b in members):
            continue
        name = members[0].get("series", key)
        numbers = [n for n in (_num(b) for b in members) if n is not None]
        latest = max(numbers) if numbers else None
        upcoming = [b for b in members if is_released(b.get("release_date"), today) is False]
        upcoming.sort(key=lambda b: (period_bounds(b.get("release_date"))[0], b["id"]))  # type: ignore[index]
        finished = sum(b.get("reading_status") == "read" for b in members)
        core = any(b.get("tier") == "core" for b in members)
        whole = {int(n) for n in numbers if float(n).is_integer()}
        missing = [n for n in range(1, int(latest)) if n not in whole] if latest is not None else []
        entry: dict[str, Any] = {
            "key": key,
            "name": name,
            "author": members[0].get("author", ""),
            "books": [b["id"] for b in members],
            "latest_number": latest,
            "finished": finished,
            "engaged": finished > 0 or core,
            "best_match": max(b["match_score"] for b in members),
            "missing_numbers": missing,
        }
        if upcoming:
            nxt = upcoming[0]
            entry.update({"state": "next-announced", "next": {"id": nxt["id"], "title": nxt.get("title", ""), "number": _num(nxt), "release_date": nxt.get("release_date")}})
        else:
            entry.update({"state": "watch", "look_for_number": (math.floor(latest) + 1) if latest is not None else None})
        out.append(entry)
    out.sort(key=lambda s: (s["state"] != "watch", not s["engaged"], -s["best_match"], s["key"]))
    return out


# ---- brief ---------------------------------------------------------------------------


def build_brief(
    books: list[dict],
    authors: list[dict],
    taste: dict,
    today_iso: str,
    model: ScanModel | None = None,
    scored: list[dict] | None = None,
) -> dict:
    today = _day(today_iso)
    m = model or scan_model(books, authors, taste, today_iso)
    s = scored if scored is not None else score_books(books, authors, taste, today_iso, m)
    return {
        "schema_version": 1,
        "today": today.isoformat(),
        "model": {"source": m.source, "events": m.post.events, "as_of": m.post.as_of, "rating_mean": _r4(m.post.rating_mean)},
        "data_gaps": data_gaps(s, authors),
        "look_for": look_for(m, books, authors, taste),
        "award_season": award_watch(books, today),
        "stale": stale_books(s, today),
        "series_watch": series_watch(s, authors, today),
        "constants": {
            "award_season_weeks": AWARD_SEASON_WEEKS,
            "stale_after_days": STALE_AFTER_DAYS,
            "recent_window_days": RECENT_WINDOW_DAYS,
            "partial_date_horizon_days": PARTIAL_DATE_HORIZON_DAYS,
            "rating_noise_sd": M.NOISE["rating"],
        },
    }


def _more(n: int) -> list[str]:
    return [f"- …and {n - MD_LIMIT} more (api/scan-brief.json)"] if n > MD_LIMIT else []


def render_markdown(brief: dict) -> str:
    L: list[str] = [
        f"# Scan brief — {brief['today']}",
        "",
        "Generated by `scripts/perihelion/scan_brief.py` from data/*.json. What the weekly scan should look for next.",
        f"Model: {brief['model']['source']}, {brief['model']['events']} events (as of {brief['model']['as_of']}).",
        "",
        "## Look for (most informative)",
        "",
        "Bits = expected information from one rating, ½·log₂(1 + xᵀΣx/0.8²). Find upcoming or recent books here.",
        "",
        "Subgenres:",
    ]
    for s in brief["look_for"]["subgenres"]:
        L.append(f"- **{s['label']}** (`{s['tag']}`) — {s['bits']:.3f} bits, {s['catalogue_books']} tracked books")
    L += ["", "Authors:"]
    for a in brief["look_for"]["authors"]:
        L.append(f"- **{a['name']}** ({a['tier']}) — {a['bits']:.3f} bits, P(like) {a['p_like']:.2f}, {a['tracked_books']} tracked books")
    if brief["model"]["events"] < 20:
        L += ["", "_Few events yet: subgenre information is near-uniform; ties are broken by fewest tracked books._"]

    L += ["", "## Series watch", ""]
    sw = brief["series_watch"]
    for s in sw[:MD_LIMIT]:
        if s["state"] == "watch":
            num = f" #{s['look_for_number']}" if s.get("look_for_number") else ""
            what = f"look for an announcement of{num}"
        else:
            n = s["next"]
            what = f"next: {n['title']} ({n['release_date']}) — confirm the date"
        miss = s["missing_numbers"]
        gap = ""
        if miss:
            shown = ", #".join(str(n) for n in miss[:5])
            gap = f"; catalogue lacks #{shown}" + (f" (+{len(miss) - 5} more)" if len(miss) > 5 else "")
        L.append(f"- **{s['name']}** ({s['author']}) — {what}{gap}")
    L += _more(len(sw)) or ([] if sw else ["- *(no series)*"])

    L += ["", "## Award season (next 6 weeks)", ""]
    for a in brief["award_season"]:
        ev = ", ".join(f"{e['kind']} {e['month']}" for e in a["events"])
        nom = f"; tracked nominees: {', '.join(n['title'] for n in a['tracked_nominees'])}" if a["tracked_nominees"] else ""
        L.append(f"- **{a['label']}** — {ev}{nom}")
    if not brief["award_season"]:
        L.append("- *(nothing expected)*")

    L += ["", "## Stale records", ""]
    st = brief["stale"]
    for s in st[:MD_LIMIT]:
        L.append(f"- {s['title']} — {s['author']} ({s['release_date']}): {'; '.join(s['reasons'])}")
    L += _more(len(st)) or ([] if st else ["- *(none)*"])

    g = brief["data_gaps"]
    L += ["", "## Data gaps", "", "Counts: " + ", ".join(f"{k} {v}" for k, v in g["counts"].items()), "", "Books (highest match first):"]
    for b in g["books"][:MD_LIMIT]:
        L.append(f"- {b['title']} — {b['author']}: {', '.join(b['missing'])}")
    L += _more(len(g["books"]))
    L += ["", "Authors:"]
    for a in g["authors"][:MD_LIMIT]:
        L.append(f"- {a['name']} ({a['tier']}): {', '.join(a['missing'])}")
    L += _more(len(g["authors"]))
    return "\n".join(L) + "\n"


def write_brief(brief: dict, api_dir: Path, data_dir: Path) -> None:
    api_dir.mkdir(parents=True, exist_ok=True)
    data_dir.mkdir(parents=True, exist_ok=True)
    (api_dir / "scan-brief.json").write_text(json.dumps(brief, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (data_dir / "scan-brief.md").write_text(render_markdown(brief), encoding="utf-8")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Write the weekly scan brief (api/scan-brief.json, data/scan-brief.md).")
    ap.add_argument("--today", default=date.today().isoformat(),  # noqa: DTZ011 (reader-local date)
                    help="ISO date the brief is for (default: today)")
    ap.add_argument("--root", default=str(ROOT), help="Repository root holding data/ and api/")
    args = ap.parse_args(argv)
    root = Path(args.root)
    load = lambda p: json.loads((root / "data" / p).read_text(encoding="utf-8"))
    books = load("books.json").get("books", [])
    authors = load("authors.json").get("authors", [])
    taste = load("taste.json")
    brief = build_brief(books, authors, taste, args.today)
    write_brief(brief, root / "api", root / "data")
    print(f"Wrote scan brief for {args.today}: {len(brief['stale'])} stale, {len(brief['series_watch'])} series, {len(brief['data_gaps']['books'])} books with gaps.")


if __name__ == "__main__":
    main()
