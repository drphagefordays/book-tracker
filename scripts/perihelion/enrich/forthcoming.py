"""
Forthcoming sweep: announced books by the reader's authors, from Open Library.

For every core and watchlist author (data/authors.json) and every untracked
candidate author (data/candidates.json `authors` with tracked=false), ask the
Open Library search API for the author's newest works:

    https://openlibrary.org/search.json?author=<name>&sort=new
        &fields=key,title,author_name,first_publish_year,publish_date,isbn,edition_key,…  (FIELDS)
        &limit=SEARCH_LIMIT

and keep the works whose first publication falls between today − 30 days and
today + 18 months. Each kept work is matched against the catalogue
(data/books.json) by ISBN-13 → Open Library work → slug(author)-slug(title),
the cascade of web/lib/merge.ts `bookMatchKeys`; a match sets
`matched_existing_id`, and catalogue gaps OL can fill (a missing `ol_work`,
a missing ISBN when OL has exactly one) are listed under `gaps`.

Output: data/forthcoming.json
    {schema_version: 1, generated, source: "openlibrary", window {from, to},
     authors_checked, authors_failed: [{author_id, error}],
     books: [{title, author, author_id, release_date, isbn13?, ol_work,
              source_url, matched_existing_id?}],
     gaps: [{id, ol_work?, isbn13?}]}
`books` is sorted by (release_date, author_id, title, ol_work). This module
NEVER writes data/books.json: the weekly scanner (or David) verifies each
title against the publisher before adding it (plan B2/B4).

Honest limits. Open Library's coverage of not-yet-published titles is
partial: its records come from library catalogues, Amazon/BWB imports and
volunteers, so a book often appears only once a retailer lists it, usually
3–9 months ahead, and some never appear before release. UK-first editions
and small presses are thinner still. Publisher catalogues (plan C5) and
ISFDB's forthcoming lists are better sources for the far end of the window;
plan B6 measures recall against a reference list before deciding whether
C5 is worth building. OL's `publish_date` strings are free text, so dates
are parsed from a few common shapes only; anything else is ignored, and a
year-only date is kept as "YYYY" (an interval, not a day).

Network etiquette (https://openlibrary.org/developers/api): one request
per REQUEST_DELAY seconds, a generic User-Agent naming the tool (no personal
data), a timeout, one retry on 429/5xx/timeouts, and per-author isolation
(one failing author never stops the sweep). Stdlib only (urllib).
Tests inject `fetch` and `sleep`; nothing here runs at import.
"""

from __future__ import annotations

import calendar
import datetime as dt
import json
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

SCHEMA = 1
SOURCE = "openlibrary"
SEARCH_URL = "https://openlibrary.org/search.json"
DEFAULT_LANGUAGE = "eng"
FIELDS = (
    "key,title,author_name,first_publish_year,publish_date,isbn,edition_key,"
    "subject,cover_i,number_of_pages_median,edition_count,ratings_count,readinglog_count,language"
)
"""Fields per work. The last six are read only by the backlist sweep
(backlist.py, plan B7), which shares this exact URL so one response per
author serves both steps of an enrich run."""
SEARCH_LIMIT = 20
"""Newest works fetched per author. sort=new orders by first publication
year, so the window's works come first; a prolific SF author publishes 1–3
books a year (plus novellas, collections, reissues as new works), so 20
newest works span several years and the window with room to spare, while
keeping each response small."""
PAST_DAYS = 30
"""Keep books released up to a month ago: the scanner runs weekly and can
miss a release, and a just-released book is still news to the reader."""
AHEAD_MONTHS = 18
"""Publishers announce about a year ahead (two catalogue seasons) and SF
imprints list lead titles up to 18 months out; dates further out are
placeholders that slip, so they would only add noise."""
REQUEST_DELAY = 1.0
"""Seconds between requests. Open Library asks clients to stay at or under
about one request per second unless they arrange more; ~50 authors take
under a minute."""
TIMEOUT = 20.0
"""Seconds per request. search.json is usually sub-second but slow under load;
20 s gives it room without hanging the weekly run."""
RETRY_DELAY = 5.0
RETRY_AFTER_MAX = 60.0
"""One retry per author after RETRY_DELAY (or the server's Retry-After, capped
here) on 429, 5xx or a network error. Anything else is recorded and skipped."""
MAX_AUTHORS = 80
"""Hard cap on authors per run (≈ 80 s at one request per second). Today's
data has 28 tracked authors and at most candidates.TOP_AUTHORS = 20 untracked
ones, so this only guards against a runaway list."""
USER_AGENT = "perihelion-forthcoming/1 (personal reading-list tool; python-urllib)"
"""Generic: names the tool, carries no personal data or contact address."""
SWEEP_TIERS = ("core", "watchlist")

Fetch = Callable[[str], Any]


# ---------------------------------------------------------------- ids (mirror web/lib)


def slugify(text: str) -> str:
    """web/lib/scoring.ts slugify: lower, non-[a-z0-9] runs → '-', trimmed; '' → 'item'."""
    return re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-") or "item"


def slug_book_id(author: str, title: str) -> str:
    """web/lib/merge.ts slugBookId."""
    return f"{slugify(author or '')}-{slugify(title or '')}"


def normalize_isbn13(raw: Any) -> str | None:
    """web/lib/merge.ts normalizeIsbn13: ISBN-10 or -13 (any punctuation) →
    13 digits. ISBN-10 → '978' + first 9 digits + EAN-13 check digit (ISO 2108:
    weights 1,3,1,3…, check = (10 − sum mod 10) mod 10). ISBN-13 check digits
    are not verified, as in the TS original."""
    if isinstance(raw, bool) or not isinstance(raw, (str, int)):
        return None
    s = re.sub(r"[^0-9X]", "", str(raw).upper())
    if re.fullmatch(r"\d{13}", s):
        return s
    if re.fullmatch(r"\d{9}[\dX]", s):
        body = "978" + s[:9]
        total = sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(body))
        return body + str((10 - total % 10) % 10)
    return None


def ol_work_id(key: Any) -> str | None:
    """'/works/OL123W' or 'OL123W' → 'OL123W'."""
    if not isinstance(key, str):
        return None
    m = re.search(r"(OL\d+W)\b", key.strip().upper())
    return m.group(1) if m else None


def catalogue_keys(b: dict[str, Any]) -> list[str]:
    """merge.ts bookMatchKeys minus wikidata/id (OL records carry neither):
    isbn → ol → slug, strongest first."""
    keys = []
    isbn = normalize_isbn13(b.get("isbn13") if b.get("isbn13") is not None else b.get("isbn"))
    if isbn:
        keys.append(f"isbn:{isbn}")
    if isinstance(b.get("ol_work"), str) and b["ol_work"].strip():
        keys.append(f"ol:{b['ol_work'].strip().upper()}")
    if b.get("author") and b.get("title"):
        keys.append(f"slug:{slug_book_id(b['author'], b['title'])}")
    return keys


def _short_title(title: str) -> str:
    """Title before a subtitle (': A Novel', ': Book Two of …')."""
    return re.split(r"\s*[:(]\s*", title, maxsplit=1)[0].strip()


def candidate_keys(author: str, title: str, isbns: list[str], ol_work: str | None) -> list[str]:
    """Keys of an OL work, strongest first. Every edition ISBN is a key (any
    shared ISBN is the same book). The slug uses the reader's spelling of the
    author's name, as the catalogue does. One extension over merge.ts: the
    slug of the title without its subtitle, because OL often carries
    'Title: A Novel' where the catalogue has 'Title'."""
    keys = [f"isbn:{i}" for i in isbns]
    if ol_work:
        keys.append(f"ol:{ol_work}")
    keys.append(f"slug:{slug_book_id(author, title)}")
    short = _short_title(title)
    if short and short != title:
        keys.append(f"slug:{slug_book_id(author, short)}")
    return keys


# ---------------------------------------------------------------- dates


_MONTHS = {m.lower(): i for i, m in enumerate(calendar.month_name) if m}
_MONTHS.update({m.lower(): i for i, m in enumerate(calendar.month_abbr) if m})
_MONTHS["sept"] = 9


@dataclass(frozen=True)
class PartialDate:
    """A date known to year, month or day: `iso` is 'YYYY', 'YYYY-MM' or
    'YYYY-MM-DD'; [start, end] is the interval it stands for."""

    iso: str
    start: dt.date
    end: dt.date


def _mk(y: int, m: int | None = None, d: int | None = None) -> PartialDate | None:
    try:
        if m is None:
            return PartialDate(f"{y:04d}", dt.date(y, 1, 1), dt.date(y, 12, 31))
        if d is None:
            last = calendar.monthrange(y, m)[1]
            return PartialDate(f"{y:04d}-{m:02d}", dt.date(y, m, 1), dt.date(y, m, last))
        day = dt.date(y, m, d)
        return PartialDate(day.isoformat(), day, day)
    except ValueError:
        return None


def parse_publish_date(raw: Any) -> PartialDate | None:
    """Parse OL's free-text publish_date. Handles 'YYYY', 'YYYY-MM',
    'YYYY-MM-DD', 'Mon YYYY' / 'Month YYYY', 'Month D, YYYY' (also
    'Mon. D YYYY', '1st'…), and 'D Month YYYY'. Anything else → None.
    Years outside 1000–2999 are rejected (OL has typos like '20277')."""
    if isinstance(raw, int) and not isinstance(raw, bool):
        raw = str(raw)
    if not isinstance(raw, str):
        return None
    s = " ".join(raw.replace(",", " , ").split()).strip(" .")
    s = re.sub(r"\s+,", ",", s)
    out: PartialDate | None = None
    if m := re.fullmatch(r"(\d{4})", s):
        out = _mk(int(m[1]))
    elif m := re.fullmatch(r"(\d{4})-(\d{1,2})", s):
        out = _mk(int(m[1]), int(m[2]))
    elif m := re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})", s):
        out = _mk(int(m[1]), int(m[2]), int(m[3]))
    elif (m := re.fullmatch(r"([A-Za-z]+)\.?,? (\d{4})", s)) and m[1].lower() in _MONTHS:
        out = _mk(int(m[2]), _MONTHS[m[1].lower()])
    elif (m := re.fullmatch(r"([A-Za-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})", s)) and m[1].lower() in _MONTHS:
        out = _mk(int(m[3]), _MONTHS[m[1].lower()], int(m[2]))
    elif (m := re.fullmatch(r"(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]+)\.?,? (\d{4})", s)) and m[2].lower() in _MONTHS:
        out = _mk(int(m[3]), _MONTHS[m[2].lower()], int(m[1]))
    if out is None or not 1000 <= out.start.year <= 2999:
        return None
    return out


def earliest_date(publish_dates: list[Any], first_publish_year: Any = None) -> PartialDate | None:
    """The work's first publication, from all its editions' dates.

    Each parsed date is an interval that contains its edition's release. The
    first release is at or before every edition's interval end, so the
    smallest end is the tightest upper bound we have; the date that gives it
    is returned (ties: the finer date, then the ISO string). OL's own
    first_publish_year joins as one more year-level date, so a reissue of an
    old work (old year, new edition date) is never mistaken for a new book."""
    parsed = [p for p in (parse_publish_date(x) for x in publish_dates or []) if p]
    fpy = parse_publish_date(first_publish_year) if first_publish_year is not None else None
    if fpy:
        parsed.append(fpy)
    if not parsed:
        return None
    return min(parsed, key=lambda p: (p.end, -len(p.iso), p.iso))


def add_months(d: dt.date, months: int) -> dt.date:
    y, m = divmod(d.month - 1 + months, 12)
    y += d.year
    m += 1
    return dt.date(y, m, min(d.day, calendar.monthrange(y, m)[1]))


def window(today: str) -> tuple[dt.date, dt.date]:
    t = dt.date.fromisoformat(today)
    return t - dt.timedelta(days=PAST_DAYS), add_months(t, AHEAD_MONTHS)


def in_window(p: PartialDate, lo: dt.date, hi: dt.date) -> bool:
    """A partial date is kept when its interval overlaps the window (a
    'YYYY' this year may be next month; the scanner verifies the day)."""
    return p.end >= lo and p.start <= hi


# ---------------------------------------------------------------- authors


def _name_key(name: str) -> str:
    """Accent-, case- and punctuation-free form: 'N. K. Jemisin' == 'N.K. Jemisin'."""
    s = unicodedata.normalize("NFKD", name or "")
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", s.lower())


def _deslug(aid: str) -> str:
    return " ".join(w.capitalize() for w in aid.split("-") if w)


def sweep_authors(authors: list[dict[str, Any]], candidate_authors: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """[{id, name, aliases, source}] to query: core, then watchlist (by id),
    then untracked candidate authors in candidate rank order. Muted and other
    tiers are skipped; ids are unique; at most MAX_AUTHORS."""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    known = {a["id"] for a in authors}
    for tier in SWEEP_TIERS:
        for a in sorted((a for a in authors if a.get("tier") == tier), key=lambda a: a["id"]):
            if a.get("name") and a["id"] not in seen:
                seen.add(a["id"])
                out.append({"id": a["id"], "name": a["name"], "aliases": list(a.get("aliases") or []),
                            "source": tier})
    for row in sorted(candidate_authors or [], key=lambda r: (r.get("rank") or 10**9, r.get("id") or "")):
        aid = row.get("id")
        if not aid or row.get("tracked") or aid in seen or aid in known:
            continue
        seen.add(aid)
        out.append({"id": aid, "name": row.get("name") or _deslug(aid), "aliases": [], "source": "candidate"})
    return out[:MAX_AUTHORS]


# ---------------------------------------------------------------- language


_LANGUAGE_ALIASES: dict[str, set[str]] = {
    "eng": {"eng", "en"},
    "nor": {"nor", "nob", "nno"},
    "ice": {"ice", "isl"},
    "fre": {"fre", "fra"},
    "ger": {"ger", "deu"},
}

_NON_LATIN_SCRIPT_RE = re.compile(
    r"[\u0400-\u052F\u0600-\u06FF\u0590-\u05FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]"
)
_FOREIGN_EDITION_MARKER_RE = re.compile(
    r"\b(edici[oó]n|edicion|[eé]dition\s+(?:anniversaire|collector|illustr[eé]e|int[eé]grale|fran[cç]aise|"
    r"de\s+luxe|poche|broch[eé]e|sp[eé]ciale)|ausgabe|sonderausgabe|taschenbuch|romanzo|edizione|edi[cç][aã]o|"
    r"utg[åa]va|upplaga|pocketutg[åa]va|utgave|udgave|painos|[úu]tg[áa]fa|tome\s+\d+|band\s+\d+|teil\s+\d+|"
    r"del\s+\d+|bask[ıi]|cilt\s+\d+|en\s+espa[nñ]ol|en\s+fran[cç]ais|auf\s+deutsch|p[åa]\s+svenska|"
    r"(?:spanish|french|german|italian|portuguese|swedish|norwegian|danish|finnish|icelandic|turkish|polish|"
    r"dutch|russian|japanese|korean|chinese)\s+edition)\b",
    re.IGNORECASE,
)
_HARD_NON_ENGLISH_CHAR_RE = re.compile(r"[ßğşıİ¿¡ñçãõłśźćżńąęčšžřěůďťňýőűșțđðþÐÞ]")
_UMLAUT_OR_NORDIC_CHAR_RE = re.compile(r"[äöüåøáíúóÄÖÜÅØÁÍÚÓ]")
_FOREIGN_PHRASE_RE = re.compile(
    r"(?:^(?:der|das|ein|eine|einen|einem|los|las|une|des|gli|della|delle|ett)\s+"
    r"|\b(?:in|an|aus|auf|mit|von|f[üu]r|[üu]ber|durch|unter|gegen|nach|vor|bei|zum|zur)\s+(?:der|die|das|dem|den|ein|eine|einem|einer)\b"
    r"|\bdie\s+(?:verwandlung|welt|zeit|nacht|stadt|erde|zukunft|maschine|menschen|chronik|geschichte|drachen|schatten)\b"
    r"|\b(?:de\s+la|de\s+los|de\s+las|en\s+el|en\s+la|por\s+el|por\s+la|con\s+el|con\s+la|para\s+el|para\s+la|dans\s+le|dans\s+la|sur\s+le|sur\s+la|pour\s+le|pour\s+la|avec\s+le|avec\s+la|et\s+le|et\s+la)\b)",
    re.IGNORECASE,
)
_FOREIGN_TITLE_STOPWORDS: tuple[set[str], ...] = (
    {"el", "la", "los", "las", "del", "una", "por", "para", "con", "sobre", "entre", "sin", "historia", "secreta", "bosque", "oscuro", "trilla", "dia", "día", "viento", "verdad"},
    {"les", "des", "une", "dans", "pour", "avec", "sur", "sous", "chez", "entre", "sans", "tome", "histoire", "secrète", "forêt", "sombre"},
    {"der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "und", "oder", "nicht", "mit", "von", "aus", "für", "durch", "über", "flammengeküsst", "verwandlung", "friedenskrieg", "realzeit", "gestrandet"},
    {"ve", "bir", "ile", "için", "rüzgar", "hakikat", "gölge", "kılıç"},
    {"os", "as", "dos", "das", "uma", "com", "para", "pelo", "pela", "história", "secreta"},
    {"gli", "degli", "delle", "della", "dello", "nella", "nelle", "con", "senza", "storia", "segreta"},
    {"i", "w", "na", "do", "od", "po", "za", "pod", "nad", "przez", "bez", "dla", "jak", "nie", "się", "zwane", "zwany", "zwana", "pokojem", "pustkowie", "miasto", "świat", "wojna", "gwiazd"},
    {"a", "v", "na", "do", "od", "po", "za", "pro", "při", "před", "bez", "nad", "pod", "mezi", "poslední", "posledná", "šanca", "šance", "výdech", "svět", "hvězd", "pohár", "skazy"},
    {"és", "más", "egy", "az", "nem", "vagy", "novellák", "méregpohár", "kilégzés", "sötét", "erdő", "szárny", "tűz", "vihar", "király", "árnyék", "világ"},
    {"och", "att", "det", "som", "med", "från", "inte", "eller", "för", "ett", "på", "av", "till", "den", "de"},
    {"og", "det", "som", "med", "fra", "ikke", "eller", "for", "til", "på", "av", "en", "et"},
    {"ja", "on", "ei", "että", "kun", "tai", "mutta", "niin", "oli", "hän", "tämä"},
    {"og", "að", "er", "ekki", "sem", "við", "fyrir", "frá", "það", "til", "með"},
)


def _has_foreign_title_signal(fragment: str) -> bool:
    if not fragment.strip():
        return False
    if _NON_LATIN_SCRIPT_RE.search(fragment):
        return True
    if _FOREIGN_EDITION_MARKER_RE.search(fragment):
        return True
    if _HARD_NON_ENGLISH_CHAR_RE.search(fragment):
        return True
    if _FOREIGN_PHRASE_RE.search(fragment.strip()):
        return True
    words = re.findall(r"[^\W\d_]+", fragment.lower(), flags=re.UNICODE)
    if not words:
        return False
    has_umlaut = bool(_UMLAUT_OR_NORDIC_CHAR_RE.search(fragment))
    for group in _FOREIGN_TITLE_STOPWORDS:
        hits = sum(1 for w in words if w in group)
        if hits >= 2 or (has_umlaut and hits >= 1):
            return True
    if has_umlaut and any(len(w) >= 9 and _UMLAUT_OR_NORDIC_CHAR_RE.search(w) for w in words):
        return True
    return False


def is_likely_non_english_title(title: str) -> bool:
    """Detect untagged translated or bilingual-slash titles when English is requested."""
    if _has_foreign_title_signal(title):
        return True
    if "/" in title:
        halves = [p.strip() for p in title.split("/") if p.strip()]
        if len(halves) >= 2 and any(_has_foreign_title_signal(h) for h in halves):
            return True
    return False


def matches_language(doc: dict[str, Any], language: str | None = DEFAULT_LANGUAGE) -> bool:
    """True when an OL search doc matches the requested edition language (default 'eng')."""
    if not language or language.strip().lower() == "all":
        return True
    lang = language.strip().lower()
    allowed = _LANGUAGE_ALIASES.get(lang, {lang})
    raw_langs = doc.get("language")
    if isinstance(raw_langs, list) and raw_langs:
        norm = [
            re.sub(r"^/languages/", "", x.strip(), flags=re.IGNORECASE).lower()
            for x in raw_langs
            if isinstance(x, str) and x.strip()
        ]
        if norm and not any(code in allowed for code in norm):
            return False
    title = doc.get("title")
    if lang == "eng" and isinstance(title, str) and is_likely_non_english_title(title):
        return False
    return True


# ---------------------------------------------------------------- network


def search_url(name: str, limit: int = SEARCH_LIMIT, language: str | None = DEFAULT_LANGUAGE) -> str:
    params = {"author": name, "sort": "new", "fields": FIELDS, "limit": str(limit)}
    if language and language.strip().lower() != "all":
        params["language"] = language.strip().lower()
    q = urllib.parse.urlencode(params)
    return f"{SEARCH_URL}?{q}"


class FetchError(Exception):
    def __init__(self, msg: str, retryable: bool = False, retry_after: float | None = None):
        super().__init__(msg)
        self.retryable = retryable
        self.retry_after = retry_after


def http_get_json(url: str, timeout: float = TIMEOUT) -> Any:
    """GET url → parsed JSON, with the generic User-Agent. Raises FetchError."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read()
    except urllib.error.HTTPError as e:
        ra = e.headers.get("Retry-After") if e.headers else None
        try:
            retry_after = float(ra) if ra is not None else None
        except ValueError:
            retry_after = None
        raise FetchError(f"HTTP {e.code}", retryable=e.code == 429 or e.code >= 500, retry_after=retry_after) from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise FetchError(f"network: {getattr(e, 'reason', e)}", retryable=True) from e
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise FetchError(f"bad JSON: {e}") from e


def _fetch_with_retry(fetch: Fetch, url: str, sleep: Callable[[float], None]) -> Any:
    try:
        return fetch(url)
    except FetchError as e:
        if not e.retryable:
            raise
        sleep(min(RETRY_AFTER_MAX, max(RETRY_DELAY, e.retry_after or 0.0)))
        return fetch(url)


# ---------------------------------------------------------------- per-author results


def works_in_window(
    doc_list: list[dict[str, Any]],
    author: dict[str, Any],
    lo: dt.date,
    hi: dt.date,
    *,
    language: str | None = DEFAULT_LANGUAGE,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """OL search docs → kept works for one author, with drop counts."""
    want = {_name_key(n) for n in [author["name"], *author.get("aliases", [])] if n}
    kept: list[dict[str, Any]] = []
    drops = {"other_author": 0, "other_language": 0, "no_date": 0, "out_of_window": 0, "no_work": 0}
    for d in doc_list:
        if not isinstance(d, dict):
            continue
        names = d.get("author_name") or []
        if not any(_name_key(n) in want for n in names if isinstance(n, str)):
            drops["other_author"] += 1  # search author= is fuzzy: "Ann Leckie" also finds "Anne Leckie"
            continue
        work = ol_work_id(d.get("key"))
        title = d.get("title")
        if not work or not isinstance(title, str) or not title.strip():
            drops["no_work"] += 1
            continue
        if not matches_language(d, language):
            drops["other_language"] += 1
            continue
        when = earliest_date(d.get("publish_date") or [], d.get("first_publish_year"))
        if when is None:
            drops["no_date"] += 1
            continue
        if not in_window(when, lo, hi):
            drops["out_of_window"] += 1
            continue
        isbns = sorted({i for i in (normalize_isbn13(x) for x in d.get("isbn") or []) if i})
        kept.append({
            "title": " ".join(title.split()),
            "author": author["name"],
            "author_id": author["id"],
            "release_date": when.iso,
            "_order": (when.end, -len(when.iso), when.iso),
            "_isbns": isbns,
            "ol_work": work,
            "source_url": f"https://openlibrary.org/works/{work}",
        })
    return kept, drops


# ---------------------------------------------------------------- dedupe


def dedupe(found: list[dict[str, Any]], catalogue: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Collapse duplicate OL works and match each against the catalogue.

    Within OL: the same work found under two authors (co-authors), or two OL
    work records for one book (OL has many duplicate works), share a key;
    the earliest release wins (ordered as in `earliest_date`: interval end,
    then the finer date; then the lower work id), keeping the union of ISBNs. Against the catalogue: the strongest key that hits a tracked book
    sets matched_existing_id. Returns (books, gaps)."""
    index: dict[str, str] = {}
    for b in sorted(catalogue, key=lambda b: str(b.get("id"))):
        for k in catalogue_keys(b):
            index.setdefault(k, b["id"])
    by_id = {b["id"]: b for b in catalogue}

    order = sorted(found, key=lambda r: (r["_order"], r["ol_work"], r["author_id"]))
    groups: list[dict[str, Any]] = []
    owner: dict[str, int] = {}
    for r in order:
        keys = candidate_keys(r["author"], r["title"], r["_isbns"], r["ol_work"])
        hit = next((owner[k] for k in keys if k in owner), None)
        if hit is None:
            hit = len(groups)
            groups.append({**r, "_isbns": list(r["_isbns"])})
        else:
            g = groups[hit]
            g["_isbns"] = sorted(set(g["_isbns"]) | set(r["_isbns"]))
        for k in keys:
            owner.setdefault(k, hit)

    books: list[dict[str, Any]] = []
    gaps: dict[str, dict[str, Any]] = {}
    for g in groups:
        keys = candidate_keys(g["author"], g["title"], g["_isbns"], g["ol_work"])
        match = next((index[k] for k in keys if k in index), None)
        row = {k: v for k, v in g.items() if not k.startswith("_")}
        if len(g["_isbns"]) == 1:
            row["isbn13"] = g["_isbns"][0]  # several editions: no single ISBN to give
        if match:
            row["matched_existing_id"] = match
            cat = by_id[match]
            gap: dict[str, Any] = {}
            if not cat.get("ol_work"):
                gap["ol_work"] = g["ol_work"]
            if not normalize_isbn13(cat.get("isbn13") or cat.get("isbn")) and row.get("isbn13"):
                gap["isbn13"] = row["isbn13"]
            if gap and match not in gaps:
                gaps[match] = {"id": match, **gap}
        books.append(row)
    books.sort(key=lambda r: (r["release_date"], r["author_id"], r["title"], r["ol_work"]))
    return books, [gaps[k] for k in sorted(gaps)]


# ---------------------------------------------------------------- sweep


def sweep(
    books: list[dict[str, Any]],
    authors: list[dict[str, Any]],
    candidate_authors: list[dict[str, Any]] | None,
    today: str,
    *,
    fetch: Fetch | None = None,
    sleep: Callable[[float], None] = time.sleep,
    log: Callable[[str], None] = print,
    language: str | None = DEFAULT_LANGUAGE,
) -> dict[str, Any]:
    """Query OL for each author (errors isolated per author) and build the
    forthcoming.json payload. `authors_checked` counts successful queries."""
    fetch = fetch or http_get_json
    lo, hi = window(today)
    targets = sweep_authors(authors, candidate_authors)
    found: list[dict[str, Any]] = []
    failed: list[dict[str, str]] = []
    checked = 0
    drops_total: dict[str, int] = {}
    for i, a in enumerate(targets):
        if i:
            sleep(REQUEST_DELAY)
        try:
            data = _fetch_with_retry(fetch, search_url(a["name"], language=language), sleep)
            docs = data.get("docs") if isinstance(data, dict) else None
            if not isinstance(docs, list):
                raise FetchError("response has no docs list")
            kept, drops = works_in_window(docs, a, lo, hi, language=language)
        except Exception as e:  # noqa: BLE001 - one author's failure never stops the sweep
            failed.append({"author_id": a["id"], "error": f"{type(e).__name__}: {e}"})
            log(f"  [ol err  ] {a['name']}: {type(e).__name__}: {e}")
            continue
        checked += 1
        found.extend(kept)
        for k, v in drops.items():
            drops_total[k] = drops_total.get(k, 0) + v
    out_books, gaps = dedupe(found, books)
    return {
        "schema_version": SCHEMA,
        "generated": today,
        "source": SOURCE,
        "window": {"from": lo.isoformat(), "to": hi.isoformat()},
        "authors_checked": checked,
        "authors_failed": sorted(failed, key=lambda f: f["author_id"]),
        "dropped": dict(sorted(drops_total.items())),
        "books": out_books,
        "gaps": gaps,
    }


def summarize(payload: dict[str, Any]) -> dict[str, Any]:
    bs = payload["books"]
    return {
        "authors_checked": payload["authors_checked"],
        "authors_failed": len(payload["authors_failed"]),
        "books": len(bs),
        "untracked": sum(1 for b in bs if not b.get("matched_existing_id")),
        "matched": sum(1 for b in bs if b.get("matched_existing_id")),
        "gaps": len(payload["gaps"]),
    }
