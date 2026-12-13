"""
Backlist sweep (plan B7): SF books first published in the last year, added to
data/books.json as calibration material.

Why. The catalogue is ~28 mostly-upcoming books and the reader has no
ratings yet, so the preference model learns only from slider tunes and
triage cards. A book that is already out can be *read and rated*: a rating is
the model's strongest likelihood (Gaussian, sd 0.8★, posterior.ts NOISE.rating)
against an ordinal triage answer (sd 1.0, three bins). Books published in the
365 days before --today are recent enough to be on the reader's radar and
already in shops, so the calibration deck can ask "have you read it?" about
them (web/lib/calibration.ts alreadyReadChance / triageCardBits).

Sources, in order of trust (TRUST):
  author  tracked authors' works (core + watchlist, authors.json), from the
          same Open Library search the forthcoming sweep uses
          (forthcoming.search_url: author=<name>&sort=new); the enrich run
          shares one response per author between the two steps.
  award   award ballots of the current and last season from Wikidata: works
          with "award received" (P166) or "nominated for" (P1411) whose
          statement has a point in time (P585) in today.year − 1 or later, for
          the SF awards in BALLOT_AWARDS (labels matched by
          award_catalog.match_award), novel-length categories only. One SPARQL
          request. Plan C4 (shortlist page parsers) does not exist yet; when it
          does, its ballots should be read here too.
  subject Open Library's science-fiction subject search, newest first,
          filtered by edition and reader counts (SUBJECT_MIN_*) because the
          raw feed is mostly self-published and print-on-demand titles.

Every work keeps its first publication date (forthcoming.earliest_date: the
tightest upper bound over all edition dates and first_publish_year) and is
kept only when that date is *more likely than not* inside [today − 365,
today] under a uniform prior over its interval (mostly_in_window): a "2026"
on 2026-12-13 passes, a "2025" (18 days of 365 inside) does not.

Dedupe: works are collapsed across sources (same ISBN, OL work, Wikidata id
or author+title slug, the merge.ts bookMatchKeys cascade) and dropped when
any key hits a catalogue book (data/books.json), so a book the scanner
already tracks is never added twice.

Selection: at most MAX_ADD books per run, and never more than MAX_PENDING
backlist books waiting for any answer, ranked greedily by expected
information under the current model (Lindley 1956; BALD, Houlsby et al.
2011), each card's bits = trust × [ρ·I_rating + (1 − ρ)·I_triage] (the
calibration deck's triageCardBits, with ρ the same Beta–Bernoulli read
chance), with fantasised covariance updates between picks as the deck does
(Krause & Guestrin 2005), so the 40 picks spread over what the model does
not know instead of 40 books by one author. `trust` is the probability that
the card is a genuine SF book the reader can answer about: a junk card
teaches nothing, so expected bits scale with it. The trust values are
judgment calls to revisit once David's answers show how often each source's
books get "pass" or are skipped.

Records: origin "backlist", status "Backlist", tags from OL subjects mapped
onto the base subgenres (SUBJECT_TAGS; at most 3; none when nothing maps:
the next enrichment run's Claude tag_probs fill them in), release_date
(partial ISO), ol_work / wikidata, isbn13 when the work has exactly one,
cover_url from OL's cover id, pages (OL median), honors from ballots,
url, last_reported = today. Never touches existing books.

Honest limits. In December most of the season's ballots honour books from
the year before last, so the award source yields little until the spring
ballots (books of this year) appear. Open Library's subject tags and reader
counts are sparse and volunteer-made; the thresholds trade recall for
precision on purpose. The `q=` field syntax of the subject search and the
SPARQL query are fixture-tested only (the sandbox cannot reach either
service): run on David's machine first with --dry-run style care
(`python3 scripts/enrich.py --backlist`, which writes only books.json).

Network etiquette as forthcoming.py: REQUEST_DELAY between requests, generic
User-Agent, timeout, one retry on 429/5xx, per-request isolation. Stdlib only.
"""

from __future__ import annotations

import datetime as dt
import math
import re
import sys
import time
import urllib.parse
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .. import model as M
from .. import scan_brief
from ..schema import is_backlist
from . import forthcoming as fc

_SCRIPTS = Path(__file__).resolve().parents[2]
if str(_SCRIPTS) not in sys.path:  # award_catalog lives flat in scripts/
    sys.path.insert(0, str(_SCRIPTS))
import award_catalog

WINDOW_DAYS = 365
"""David asked for books from the last year: first published in the 365 days before --today."""
MAX_ADD = 40
"""Books added per run. A calibration round deals 3 triage cards, so 40 books
are ~13 rounds of fresh material, more than a reader answers in a week; it
also bounds the next enrichment run's Claude cost (~$0.02–0.05 a book, so
≤ ~$2, half with --batch) and more than doubles today's 28-book catalogue
without swamping it."""
MAX_PENDING = 80
"""Never keep more than this many backlist books that have no answer yet
(no signal, shelf or rating): two weeks of MAX_ADD. Without it an unanswered
deck would grow by 40 books every week."""
TRUST = {"author": 1.0, "award": 0.9, "subject": 0.6}
"""P(the card is a genuine SF book the reader can answer about), per source.
Tracked authors are the reader's own picks; ballots are SF by construction
but include authors the reader has never met; the subject feed, even
filtered, still lets through mislabelled and fringe titles. Judgment calls."""
SOURCE_ORDER = ("author", "award", "subject")
SOURCE_NAMES = {
    "author": "Open Library (tracked author)",
    "award": "Wikidata award ballot",
    "subject": "Open Library science-fiction subject",
}

SUBJECT_LIMIT = 100
SUBJECT_PAGES = 2
"""Two pages of 100 newest science-fiction works: the year's English-language
trade SF output is a few hundred titles, and sort=new puts them first."""
SUBJECT_MIN_EDITIONS = 2
"""A trade release has at least two editions within months (hardcover or
paperback plus ebook, or a US and a UK edition); single-edition records are
mostly print-on-demand self-publishing or catalogue stubs."""
SUBJECT_MIN_READERS = 10
SUBJECT_MIN_RATINGS = 3
"""…and some readers: ≥ 10 Open Library reading-log entries (want to read,
reading, read) or ≥ 3 ratings. OL's community is small, so these are low
bars that still drop titles nobody has shelved; tune with B7 follow-up."""
SUBJECT_EXCLUDE = ("juvenile", "comic", "graphic novel", "manga", "fan fiction", "children")
"""Subjects that mark books outside an adult SF reader's shelf."""

BALLOT_AWARDS = ("hugo", "nebula", "clarke", "bsfa", "locus", "pkd", "campbell", "kitschies", "otherwise")
"""Catalogue awards (data/award_catalog.json) that are SF awards; the fantasy,
horror and general literary prizes are left out."""
SPARQL_URL = "https://query.wikidata.org/sparql"
SPARQL = """
SELECT ?work ?title ?authorLabel ?awardLabel ?kind ?when ?pub ?prec ?isbn WHERE {
  { ?work p:P166 ?st . ?st ps:P166 ?award . BIND("won" AS ?kind) }
  UNION
  { ?work p:P1411 ?st . ?st ps:P1411 ?award . BIND("nominated" AS ?kind) }
  ?st pq:P585 ?when .
  FILTER(YEAR(?when) >= %(year_from)d)
  ?award rdfs:label ?awardLabel . FILTER(LANG(?awardLabel) = "en")
  FILTER(REGEX(LCASE(?awardLabel), "%(pattern)s"))
  ?work wdt:P50 ?author ;
        rdfs:label ?title . FILTER(LANG(?title) = "en")
  ?work p:P577/psv:P577 [ wikibase:timeValue ?pub ; wikibase:timePrecision ?prec ] .
  FILTER(?pub >= "%(pub_from)sT00:00:00Z"^^xsd:dateTime)
  OPTIONAL { ?work wdt:P212 ?isbn }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" . }
}
"""

# OL subject strings (lower-cased substrings) → base subgenre keys (model.BASE_TAGS).
# Checked in order; a subject may map to one tag. Generic "science fiction"
# maps to nothing: it is true of every book here and says nothing about taste.
SUBJECT_TAGS: list[tuple[str, str]] = [
    ("space opera", "space-opera"),
    ("interstellar", "space-opera"),
    ("galactic empire", "political-imperial-sf"),
    ("hard science fiction", "hard-sf"),
    ("military science fiction", "space-opera"),
    ("space warfare", "space-opera"),
    ("space colonies", "space-opera"),
    ("space flight", "hard-sf"),
    ("spaceships", "space-opera"),
    ("first contact", "first-contact"),
    ("human-alien encounters", "first-contact"),
    ("extraterrestrial", "first-contact"),
    ("aliens", "first-contact"),
    ("artificial intelligence", "post-human-ai"),
    ("robots", "post-human-ai"),
    ("androids", "post-human-ai"),
    ("cyborgs", "post-human-ai"),
    ("posthuman", "post-human-ai"),
    ("transhuman", "post-human-ai"),
    ("virtual reality", "near-future-tech"),
    ("cyberpunk", "near-future-tech"),
    ("hackers", "near-future-tech"),
    ("technothriller", "near-future-tech"),
    ("near future", "near-future-tech"),
    ("dystopia", "near-future-tech"),
    ("climat", "climate-sf"),
    ("ecolog", "climate-sf"),
    ("solarpunk", "climate-sf"),
    ("environment", "climate-sf"),
    ("terraforming", "climate-sf"),
    ("genetic engineering", "alien-biology-uplift"),
    ("evolution", "alien-biology-uplift"),
    ("biotechnology", "alien-biology-uplift"),
    ("cosmology", "cosmology"),
    ("far future", "cosmology"),
    ("black holes", "cosmology"),
    ("time travel", "speculative-history"),
    ("alternative histor", "speculative-history"),
    ("alternate histor", "speculative-history"),
    ("empires", "political-imperial-sf"),
    ("politic", "political-imperial-sf"),
    ("diplomat", "political-imperial-sf"),
    ("found family", "cozy-humanist-sf"),
    ("cozy", "cozy-humanist-sf"),
    ("hopepunk", "cozy-humanist-sf"),
]
MAX_TAGS = 3

Fetch = fc.Fetch


# ---------------------------------------------------------------- dates


def window(today: str) -> tuple[dt.date, dt.date]:
    t = dt.date.fromisoformat(today)
    return t - dt.timedelta(days=WINDOW_DAYS), t


def mostly_in_window(p: fc.PartialDate, lo: dt.date, hi: dt.date) -> bool:
    """True when at least half of the date's interval lies in [lo, hi]: under a
    uniform prior over the interval the book more likely than not came out
    in the window."""
    start, end = max(p.start, lo), min(p.end, hi)
    if end < start:
        return False
    inside = (end - start).days + 1
    return 2 * inside >= (p.end - p.start).days + 1


def wikidata_date(value: Any, precision: Any) -> fc.PartialDate | None:
    """A Wikidata time ('2026-03-10T00:00:00Z') at precision 9/10/11 (year/month/day)."""
    if not isinstance(value, str):
        return None
    m = re.match(r"^\+?(\d{4})-(\d{2})-(\d{2})", value)
    if not m:
        return None
    try:
        prec = int(precision)
    except (TypeError, ValueError):
        return None
    y, mo, d = int(m[1]), int(m[2]), int(m[3])
    if prec >= 11:
        return fc.parse_publish_date(f"{y:04d}-{mo:02d}-{d:02d}")
    if prec == 10:
        return fc.parse_publish_date(f"{y:04d}-{mo:02d}")
    if prec == 9:
        return fc.parse_publish_date(f"{y:04d}")
    return None


# ---------------------------------------------------------------- tags


def subject_tags(subjects: Any) -> list[str]:
    """Base subgenres named by OL subjects, most-mentioned first (ties: BASE_TAGS
    order), at most MAX_TAGS. Hand tags weigh 1, 0.8, 0.64 in the model, so the
    order matters; the next enrichment run adds Claude's tag_probs."""
    counts: dict[str, int] = {}
    for s in subjects or []:
        if not isinstance(s, str):
            continue
        low = s.lower()
        for pat, tag in SUBJECT_TAGS:
            if pat in low:
                counts[tag] = counts.get(tag, 0) + 1
                break
    order = {t: i for i, t in enumerate(M.BASE_TAGS)}
    return sorted(counts, key=lambda t: (-counts[t], order.get(t, 99), t))[:MAX_TAGS]


# ---------------------------------------------------------------- authors


def author_index(authors: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Normalised name / alias → author (forthcoming._name_key)."""
    out: dict[str, dict[str, Any]] = {}
    for a in sorted(authors, key=lambda a: a.get("id", "")):
        for n in [a.get("name"), *(a.get("aliases") or [])]:
            if isinstance(n, str) and n:
                out.setdefault(fc._name_key(n), a)
    return out


def _resolve(name: str, index: dict[str, dict[str, Any]]) -> tuple[str, str, str | None]:
    """(display name, author_id, tier) — the reader's spelling for a tracked author."""
    a = index.get(fc._name_key(name))
    if a:
        return a["name"], a["id"], a.get("tier")
    return name, fc.slugify(name), None


# ---------------------------------------------------------------- per-source rows


def _row(source: str, title: str, author: str, author_id: str, when: fc.PartialDate, **kw: Any) -> dict[str, Any]:
    return {
        "source": source,
        "title": " ".join(title.split()),
        "author": author,
        "author_id": author_id,
        "release_date": when.iso,
        "_order": (when.end, -len(when.iso), when.iso),
        "_isbns": kw.pop("isbns", []),
        "tags": kw.pop("tags", []),
        "honors": kw.pop("honors", []),
        **kw,
    }


def _isbns(raw: Any) -> list[str]:
    return sorted({i for i in (fc.normalize_isbn13(x) for x in raw or []) if i})


def _ol_extras(d: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if isinstance(d.get("cover_i"), int) and d["cover_i"] > 0:
        out["cover_url"] = f"https://covers.openlibrary.org/b/id/{d['cover_i']}-L.jpg"
    pages = d.get("number_of_pages_median")
    if isinstance(pages, int) and not isinstance(pages, bool) and pages > 0:
        out["pages"] = pages
    return out


def author_rows(
    docs: list[Any],
    author: dict[str, Any],
    lo: dt.date,
    hi: dt.date,
    *,
    language: str | None = fc.DEFAULT_LANGUAGE,
) -> list[dict[str, Any]]:
    """One tracked author's OL search docs → works first published in the window."""
    want = {fc._name_key(n) for n in [author["name"], *author.get("aliases", [])] if n}
    out = []
    for d in docs:
        if not isinstance(d, dict):
            continue
        if not any(fc._name_key(n) in want for n in d.get("author_name") or [] if isinstance(n, str)):
            continue  # author= search is fuzzy
        work = fc.ol_work_id(d.get("key"))
        title = d.get("title")
        if not work or not isinstance(title, str) or not title.strip():
            continue
        if not fc.matches_language(d, language):
            continue
        when = fc.earliest_date(d.get("publish_date") or [], d.get("first_publish_year"))
        if when is None or not mostly_in_window(when, lo, hi):
            continue
        out.append(_row("author", title, author["name"], author["id"], when, isbns=_isbns(d.get("isbn")),
                        tags=subject_tags(d.get("subject")), ol_work=work, **_ol_extras(d)))
    return out


def _subject_ok(d: dict[str, Any]) -> bool:
    subjects = [s.lower() for s in d.get("subject") or [] if isinstance(s, str)]
    if any(x in s for s in subjects for x in SUBJECT_EXCLUDE):
        return False
    if int(d.get("edition_count") or 0) < SUBJECT_MIN_EDITIONS:
        return False
    return int(d.get("readinglog_count") or 0) >= SUBJECT_MIN_READERS or int(d.get("ratings_count") or 0) >= SUBJECT_MIN_RATINGS


def subject_rows(docs: list[Any], index: dict[str, dict[str, Any]], lo: dt.date, hi: dt.date) -> tuple[list[dict[str, Any]], int]:
    """Subject-search docs → works in the window that pass the noise filter. Returns (rows, dropped by filter)."""
    out, dropped = [], 0
    for d in docs:
        if not isinstance(d, dict):
            continue
        names = [n for n in d.get("author_name") or [] if isinstance(n, str) and n.strip()]
        work = fc.ol_work_id(d.get("key"))
        title = d.get("title")
        if not names or not work or not isinstance(title, str) or not title.strip():
            continue
        when = fc.earliest_date(d.get("publish_date") or [], d.get("first_publish_year"))
        if when is None or not mostly_in_window(when, lo, hi):
            continue
        if not _subject_ok(d):
            dropped += 1
            continue
        name, aid, _ = _resolve(names[0], index)
        out.append(_row("subject", title, name, aid, when, isbns=_isbns(d.get("isbn")),
                        tags=subject_tags(d.get("subject")), ol_work=work, **_ol_extras(d)))
    return out, dropped


def _qid(uri: Any) -> str | None:
    m = re.search(r"(Q\d+)$", uri) if isinstance(uri, str) else None
    return m.group(1) if m else None


def _val(b: dict[str, Any], k: str) -> Any:
    v = b.get(k)
    return v.get("value") if isinstance(v, dict) else None


def ballot_rows(bindings: list[Any], index: dict[str, dict[str, Any]], lo: dt.date, hi: dt.date) -> list[dict[str, Any]]:
    """SPARQL bindings → one row per work in the window, with its honors (SF awards, novel-length categories)."""
    works: dict[str, dict[str, Any]] = {}
    for b in bindings:
        if not isinstance(b, dict):
            continue
        qid, title, author = _qid(_val(b, "work")), _val(b, "title"), _val(b, "authorLabel")
        matched = award_catalog.match_award(_val(b, "awardLabel") or "")
        if not qid or not isinstance(title, str) or not isinstance(author, str) or not matched:
            continue
        key, category = matched
        if key not in BALLOT_AWARDS:
            continue
        cat = (category or "").lower()
        if category and ("novel" not in cat or "fantasy" in cat or "horror" in cat or "graphic" in cat):
            continue  # short fiction, series, fantasy/horror categories
        when = wikidata_date(_val(b, "pub"), _val(b, "prec"))
        if when is None or not mostly_in_window(when, lo, hi):
            continue
        year_m = re.match(r"^\+?(\d{4})", _val(b, "when") or "")
        result = "won" if _val(b, "kind") == "won" else "nominated"
        honor: dict[str, Any] = {"award": key}
        if category:
            honor["category"] = category
        if year_m:
            honor["year"] = int(year_m[1])
        honor["result"] = result
        if result == "nominated" and award_catalog.DEFAULT_STAGE.get(key):
            honor["stage"] = award_catalog.DEFAULT_STAGE[key]
        honor["source"] = f"https://www.wikidata.org/wiki/{qid}"
        w = works.get(qid)
        if w is None:
            name, aid, _ = _resolve(author, index)
            w = works[qid] = _row("award", title, name, aid, when, wikidata=qid,
                                  url=f"https://www.wikidata.org/wiki/{qid}")
        elif author < w["_byline"]:
            name, aid, _ = _resolve(author, index)  # co-authors: the first by name, deterministic
            w.update(author=name, author_id=aid)
        w.setdefault("_byline", author)
        w["_byline"] = min(w["_byline"], author)
        isbn = fc.normalize_isbn13(_val(b, "isbn"))
        if isbn and isbn not in w["_isbns"]:
            w["_isbns"] = sorted([*w["_isbns"], isbn])
        _add_honor(w["honors"], honor)
    for w in works.values():
        w.pop("_byline", None)
    return [works[k] for k in sorted(works)]


def _add_honor(honors: list[dict[str, Any]], h: dict[str, Any]) -> None:
    """One honor per (award, category, year); a win replaces a nomination."""
    slot = (h["award"], h.get("category"), h.get("year"))
    for i, x in enumerate(honors):
        if (x["award"], x.get("category"), x.get("year")) == slot:
            if h["result"] == "won" and x["result"] != "won":
                honors[i] = h
            return
    honors.append(h)
    honors.sort(key=lambda x: (x["award"], str(x.get("category")), x.get("year") or 0))


# ---------------------------------------------------------------- dedupe


def _keys(r: dict[str, Any]) -> list[str]:
    keys = fc.candidate_keys(r["author"], r["title"], r["_isbns"], r.get("ol_work"))
    if r.get("wikidata"):
        keys.insert(len(r["_isbns"]) + (1 if r.get("ol_work") else 0), f"wd:{r['wikidata']}")
    return keys


def _catalogue_keys(b: dict[str, Any]) -> list[str]:
    keys = fc.catalogue_keys(b)
    if isinstance(b.get("wikidata"), str) and b["wikidata"].strip():
        keys.append(f"wd:{b['wikidata'].strip()}")
    if b.get("id"):
        keys.append(f"slug:{b['id']}")  # an id is a slug too: never reuse one
    return keys


def merge_rows(rows: list[dict[str, Any]], catalogue: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    """Collapse the same work across sources (most trusted source first, so its
    record wins; later rows add ISBNs, ids, tags, honors, cover, pages) and
    drop works the catalogue already has. Returns (new works, matched count)."""
    known: set[str] = set()
    for b in catalogue:
        known.update(_catalogue_keys(b))
    order = sorted(rows, key=lambda r: (SOURCE_ORDER.index(r["source"]), r["_order"], r.get("ol_work") or r.get("wikidata") or "", r["author_id"], r["title"]))
    groups: list[dict[str, Any]] = []
    owner: dict[str, int] = {}
    for r in order:
        keys = _keys(r)
        hit = next((owner[k] for k in keys if k in owner), None)
        if hit is None:
            hit = len(groups)
            groups.append({**r, "_isbns": list(r["_isbns"]), "tags": list(r["tags"]), "honors": list(r["honors"]),
                           "_sources": [r["source"]]})
        else:
            g = groups[hit]
            g["_isbns"] = sorted(set(g["_isbns"]) | set(r["_isbns"]))
            if r["source"] not in g["_sources"]:
                g["_sources"].append(r["source"])
            for t in r["tags"]:
                if t not in g["tags"] and len(g["tags"]) < MAX_TAGS:
                    g["tags"].append(t)
            for h in r["honors"]:
                _add_honor(g["honors"], h)
            for k in ("ol_work", "wikidata", "cover_url", "pages"):
                if g.get(k) is None and r.get(k) is not None:
                    g[k] = r[k]
            if r["_order"] < g["_order"]:
                g["_order"], g["release_date"] = r["_order"], r["release_date"]
        for k in _keys(r):
            owner.setdefault(k, hit)
    out, matched = [], 0
    for g in groups:
        if any(k in known for k in _keys(g)):
            matched += 1
            continue
        out.append(g)
    return out, matched


# ---------------------------------------------------------------- records


def to_record(g: dict[str, Any], today: str) -> dict[str, Any]:
    """A BookRecord (web/lib/types.ts) for a new backlist book."""
    rec: dict[str, Any] = {
        "id": fc.slug_book_id(g["author"], g["title"]),
        "author": g["author"],
        "author_id": g["author_id"],
        "title": g["title"],
        "release_date": g["release_date"],
        "status": "Backlist",
        "origin": "backlist",
        "tags": list(g["tags"]),
        "awards": [],
        "source_name": SOURCE_NAMES[g["source"]],
        "url": g.get("url") or (f"https://openlibrary.org/works/{g['ol_work']}" if g.get("ol_work") else ""),
        "last_reported": today,
    }
    for k in ("ol_work", "wikidata", "cover_url", "pages"):
        if g.get(k) is not None:
            rec[k] = g[k]
    if len(g["_isbns"]) == 1:
        rec["isbn13"] = g["_isbns"][0]
    if g["honors"]:
        rec["honors"] = [{**h, "detected": today} for h in g["honors"]]
    return rec


# ---------------------------------------------------------------- information (mirror of calibration.ts)


READ_PRIOR = (1, 3)
"""Beta(1, 3) prior on P(already read): calibration.ts READ_PRIOR."""


def could_have_read(b: dict[str, Any], today: str | None) -> bool:
    """web/lib/backlist.ts couldHaveRead: backlist, or a full release date ≤ today."""
    if is_backlist(b):
        return True
    d = b.get("release_date") or ""
    return today is not None and bool(today) and bool(re.match(r"^\d{4}-\d{2}-\d{2}", d)) and d[:10] <= today


def read_chance(books: list[dict[str, Any]], taste: dict[str, Any], today: str | None) -> float:
    """calibration.ts alreadyReadChance: Beta–Bernoulli posterior mean from the
    deck's answers on books that could have been read (mark-read vs calibrate-*)."""
    eligible = {b["id"] for b in books if could_have_read(b, today)}
    read = unread = 0
    for f in taste.get("feedback_history") or []:
        bid = f.get("book_id")
        if not bid or bid not in eligible:
            continue
        action = f.get("action") or ""
        if action == "mark-read":
            read += 1
        elif action.startswith("calibrate-"):
            unread += 1
    return (READ_PRIOR[0] + read) / (READ_PRIOR[0] + READ_PRIOR[1] + read + unread)


def rating_info_bits(v: float) -> float:
    s2 = M.NOISE["rating"] ** 2
    return 0.5 * math.log2(1 + v / s2) if v > 1e-12 else 0.0


def card_bits(m: float, v: float, rho: float) -> float:
    """calibration.ts triageCardBits: ρ·I_rating + (1 − ρ)·I_triage (scan_brief.triage_bits)."""
    t = scan_brief.triage_bits(m, v)
    return rho * rating_info_bits(v) + (1 - rho) * t if rho > 0 else t


def _triage_shrink(m: float, v: float) -> float:
    """calibration.ts expectedShrink for the triage probit: Σ_k P_k (S² − Var(z|k)) / S⁴."""
    if not v > 1e-12:
        return 0.0
    s2 = v + M.NOISE["triage"] ** 2
    s = math.sqrt(s2)
    edges = [-math.inf, M.TRIAGE_CUTS["pass_below"], M.TRIAGE_CUTS["must_above"], math.inf]
    k = 0.0
    prev = 0.0
    for i in range(3):
        cdf = 1.0 if i == 2 else M.norm_cdf((edges[i + 1] - m) / s)
        p = max(0.0, cdf - prev)
        prev = cdf
        if p < 1e-15:
            continue
        k += p * (s2 - M.truncated_moments(m, s, edges[i], edges[i + 1])["variance"])
    return max(0.0, k) / (s2 * s2)


def card_shrink(m: float, v: float, rho: float) -> float:
    t = _triage_shrink(m, v)
    return rho / (v + M.NOISE["rating"] ** 2) + (1 - rho) * t if rho > 0 else t


def rank(records: list[dict[str, Any]], trust: list[float], model: M.Model, rho: float, k: int) -> list[tuple[int, float]]:
    """Greedy selection of k records by trust × card bits under fantasised
    updates (Σ ← Σ − trust·κ·Σx(Σx)ᵀ after each pick). Ties: higher trust,
    then id. Returns [(index, expected bits)]."""
    post = model.post
    xs = [model.features_of(r) for r in records]
    m = [M.dot(x, post.mean) for x in xs]
    sa = [M.mat_vec(post.cov, x) for x in xs]
    v = [max(0.0, M.dot(x, s)) for x, s in zip(xs, sa)]
    taken = [False] * len(records)
    out: list[tuple[int, float]] = []
    while len(out) < k:
        best, best_bits = -1, -math.inf
        for i in range(len(records)):
            if taken[i]:
                continue
            bits = trust[i] * card_bits(m[i], v[i], rho)
            if best < 0 or bits > best_bits + 1e-9 or (
                    bits > best_bits - 1e-9 and (trust[i], records[best]["id"]) > (trust[best], records[i]["id"])):
                best, best_bits = i, bits
        if best < 0:
            break
        taken[best] = True
        out.append((best, best_bits))
        kappa = trust[best] * card_shrink(m[best], v[best], rho)
        if kappa <= 0:
            continue
        sb = sa[best][:]
        for i in range(len(records)):
            if taken[i]:
                continue
            c = M.dot(xs[i], sb)
            if c == 0:
                continue
            v[i] = max(0.0, v[i] - kappa * c * c)
            row = sa[i]
            for j in range(len(row)):
                row[j] -= kappa * c * sb[j]
    return out


# ---------------------------------------------------------------- network


def subject_url(today: str, page: int) -> str:
    """OL search for English science-fiction works first published last or this year, newest first."""
    lo, hi = window(today)
    q = f"subject_key:science_fiction first_publish_year:[{lo.year} TO {hi.year}] language:eng"
    return f"{fc.SEARCH_URL}?" + urllib.parse.urlencode(
        {"q": q, "sort": "new", "fields": fc.FIELDS, "limit": str(SUBJECT_LIMIT), "page": str(page)})


def sparql_url(today: str) -> str:
    lo, _ = window(today)
    pats = []
    for a in award_catalog.AWARDS:
        if a["key"] in BALLOT_AWARDS:
            # XPath regex (SPARQL REGEX) has no "\ " escape, so only metacharacters are
            # escaped, doubled for the SPARQL string literal: "c." → "c\\."
            pats += [re.sub(r"([.^$|?*+()\[\]{}])", r"\\\\\1", p) for p in a["patterns"]]
    query = SPARQL % {"year_from": lo.year, "pattern": "|".join(pats), "pub_from": lo.isoformat()}
    return f"{SPARQL_URL}?" + urllib.parse.urlencode({"query": query, "format": "json"})


def pending_count(books: list[dict[str, Any]]) -> int:
    """Backlist books with no answer yet (no signal, shelf or rating)."""
    return sum(1 for b in books if is_backlist(b) and not (b.get("user_signal") or b.get("reading_status") or (b.get("rating") or 0) > 0))


def sweep(
    books: list[dict[str, Any]],
    authors: list[dict[str, Any]],
    taste: dict[str, Any],
    today: str,
    *,
    themes: dict[str, Any] | None = None,
    fetch: Fetch | None = None,
    sleep: Callable[[float], None] = time.sleep,
    log: Callable[[str], None] = print,
    sources: tuple[str, ...] = SOURCE_ORDER,
    max_add: int = MAX_ADD,
) -> dict[str, Any]:
    """Query the sources (errors isolated per request), dedupe, rank and return
    {"added": [BookRecord], "stats": {...}}. Writes nothing."""
    fetch = fetch or fc.http_get_json
    lo, hi = window(today)
    index = author_index(authors)
    rows: list[dict[str, Any]] = []
    failed: list[dict[str, str]] = []
    stats: dict[str, Any] = {"window": {"from": lo.isoformat(), "to": hi.isoformat()}}
    requests = 0

    def get(url: str, what: str) -> Any:
        nonlocal requests
        if requests:
            sleep(fc.REQUEST_DELAY)
        requests += 1
        try:
            return fc._fetch_with_retry(fetch, url, sleep)
        except Exception as e:  # noqa: BLE001 - one failing request never stops the sweep
            failed.append({"request": what, "error": f"{type(e).__name__}: {e}"})
            log(f"  [backlist err] {what}: {type(e).__name__}: {e}")
            return None

    if "author" in sources:
        targets = fc.sweep_authors(authors, None)
        n = 0
        for a in targets:
            data = get(fc.search_url(a["name"]), f"author:{a['id']}")
            docs = data.get("docs") if isinstance(data, dict) else None
            if isinstance(docs, list):
                found = author_rows(docs, a, lo, hi)
                n += len(found)
                rows += found
        stats["author"] = {"authors": len(targets), "works": n}
    if "award" in sources:
        data = get(sparql_url(today), "wikidata:ballots")
        bindings = ((data or {}).get("results") or {}).get("bindings") if isinstance(data, dict) else None
        found = ballot_rows(bindings or [], index, lo, hi)
        rows += found
        stats["award"] = {"works": len(found)}
    if "subject" in sources:
        n = dropped = 0
        for page in range(1, SUBJECT_PAGES + 1):
            data = get(subject_url(today, page), f"subject:page{page}")
            docs = data.get("docs") if isinstance(data, dict) else None
            if not isinstance(docs, list):
                break
            found, d = subject_rows(docs, index, lo, hi)
            n += len(found)
            dropped += d
            rows += found
            if len(docs) < SUBJECT_LIMIT:
                break
        stats["subject"] = {"works": n, "dropped_by_filter": dropped}

    muted = {a["id"] for a in authors if a.get("tier") == "muted"}
    rows = [r for r in rows if r["author_id"] not in muted]
    fresh, matched = merge_rows(rows, books)
    pending = pending_count(books)
    capacity = max(0, min(max_add, MAX_PENDING - pending))
    stats.update({"candidates": len(fresh), "matched_catalogue": matched, "pending_before": pending,
                  "capacity": capacity, "failed": failed, "requests": requests})
    if not fresh or capacity == 0:
        stats["added"] = 0
        return {"added": [], "stats": stats}

    records = [to_record(g, today) for g in fresh]
    trust = [max(TRUST[s] for s in g["_sources"]) for g in fresh]
    model = M.build_model(books, authors, taste, legacy_pairs=M.LEGACY_PAIRS, today=today, themes=themes)
    rho = read_chance(books, taste, today)
    picks = rank(records, trust, model, rho, capacity)
    added = []
    used: set[str] = {b["id"] for b in books}
    for i, bits in picks:
        r = records[i]
        if r["id"] in used:
            continue  # two OL works slug to one id: keep the first pick
        used.add(r["id"])
        added.append(r)
        log(f"  + {r['title']} — {r['author']} ({r['release_date']}, {fresh[i]['source']}, {bits:.3f} bits)")
    stats.update({"added": len(added), "read_chance": round(rho, 4),
                  "by_source": {s: sum(1 for i, _ in picks if fresh[i]["source"] == s) for s in SOURCE_ORDER}})
    return {"added": added, "stats": stats}
