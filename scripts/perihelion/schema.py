"""Python mirror of web/lib/schema.ts and the book-id half of web/lib/merge.ts.

Zero-dependency (standard library only). Used by the weekly scan
(``build_feeds.py`` runs ``load_data_dir`` before writing anything) and by the
external scanner, which runs::

    python3 scripts/perihelion/schema.py --check data/            # exit 1 + problems
    python3 scripts/perihelion/schema.py --check data/ --fix-dupes  # rewrite books.json deduped

before committing. Parity with the TypeScript side is enforced by
``data/fixtures/schema_cases.json``, run by ``web/lib/schema-parity.test.ts``
and ``scripts/tests/test_schema.py``: same problem strings, same migrations,
same match keys, same de-duplication.

- ``validate(kind, data)`` -> list of ``"path: message"`` problems ([] = valid).
  Only what the code relies on is checked (required keys, types, enums);
  unknown keys are allowed. ``None`` is accepted for every optional key: in
  a user field (``NULLABLE_USER_BOOK_FIELDS``) it means "cleared by the
  reader" (plan A3) and must survive merges and syncs.
- ``migrate(kind, data)`` brings a file to ``CURRENT_SCHEMA_VERSION`` one
  step at a time (missing version = 1; newer than supported raises).
- ``book_match_keys`` / ``dedupe_books`` mirror ``bookMatchKeys`` /
  ``dedupeBooks``: two records are the same book when they share any key of
  isbn13 (ISBN-10 converted) -> Open Library work -> Wikidata -> slug(author)-
  slug(title) -> id; the first occurrence wins and later ones fill its gaps.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path
from typing import Any, Callable

#: See the version history in web/lib/schema.ts. v2 (Dec 2026, plan A4):
#: taste.email_threshold is on the P(>=4 stars)*100 scale.
CURRENT_SCHEMA_VERSION = 2

#: Mirror of MIGRATED_EMAIL_THRESHOLD / DEFAULT_EMAIL_THRESHOLD (73 ~ 100*Phi(0.5/0.8)).
MIGRATED_EMAIL_THRESHOLD = 73
#: Fixed date of the migration log entry, so two migrated copies dedupe (see schema.ts).
SCHEMA_V2_DATE = "2026-12-12"
THRESHOLD_MIGRATED_ACTION = "threshold-migrated"

KINDS = ("authors", "taste", "books", "runs")
#: Validated when present (check_dir), never required.
OPTIONAL_KINDS = ("themes",)
THEME_DECISIONS = ("accept", "reject", "rename", "merge")
THEME_STATUSES = ("candidate", "active", "retired")

AUTHOR_TIERS = ("core", "watchlist", "muted")
BOOK_TIERS = AUTHOR_TIERS + ("discovered",)
SIGNALS = ("liked", "seen", "dismissed")
READING = ("want", "reading", "read", "dnf")
#: BookOrigin values (web/lib/types.ts); absent = a scanner-tracked release.
#: "backlist" = added by scripts/enrich.py --backlist as calibration material (plan B7).
ORIGINS = ("backlist",)
BACKLIST_ORIGIN = "backlist"

#: User fields in which null means "cleared" (mirror of schema.ts).
NULLABLE_USER_BOOK_FIELDS = (
    "rating",
    "dnf_date",
    "read_date",
    "started_date",
    "current_page",
    "user_signal",
    "queue_rank",
    "user_note",
    "reading_status",
)


class SchemaError(Exception):
    """Raised by ``migrate`` / ``parse_file``; ``problems`` lists every issue."""

    def __init__(self, source: str, problems: list[str]):
        self.source = source
        self.problems = problems
        shown = "\n  ".join(problems[:20])
        more = f"\n  ... and {len(problems) - 20} more" if len(problems) > 20 else ""
        super().__init__(f"Invalid {source}:\n  {shown}{more}")


# ---------------------------------------------------------------- type tests (JS semantics)


def _is_obj(v: Any) -> bool:
    return isinstance(v, dict)


def _is_num(v: Any) -> bool:
    """JS ``typeof v === "number" && Number.isFinite(v)``; bool is not a number."""
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _is_int(v: Any) -> bool:
    """JS ``Number.isInteger``: JSON ``1.0`` parses to the integer 1 in JS."""
    return _is_num(v) and float(v).is_integer()


def _is_str(v: Any) -> bool:
    return isinstance(v, str)


def _is_str_arr(v: Any) -> bool:
    return isinstance(v, list) and all(isinstance(x, str) for x in v)


def _num_record(v: Any) -> bool:
    return _is_obj(v) and all(_is_num(x) for x in v.values())


def _one_of(*xs: str) -> Callable[[Any], bool]:
    return lambda v: isinstance(v, str) and v in xs


def describe(v: Any) -> str:
    """Mirror of schema.ts ``describe``: the type name the TS message uses."""
    if v is None:
        return "null"
    if isinstance(v, list):
        return "array"
    if isinstance(v, str):
        # JS slices UTF-16 code units; identical for the BMP, which is all the data uses.
        s = v[:40] + "…" if len(v) > 40 else v
        return "string " + json.dumps(s, ensure_ascii=False)
    if isinstance(v, bool):
        return "boolean"
    if isinstance(v, (int, float)):
        return "number"
    return "object"


def _js_num(v: Any) -> str:
    """``String(n)`` in JS for the numbers a threshold can hold (85.0 -> "85")."""
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


class _Checker:
    def __init__(self) -> None:
        self.issues: list[str] = []

    def add(self, path: str, msg: str) -> None:
        self.issues.append(f"{path}: {msg}")

    def req(self, o: dict, key: str, path: str, test: Callable[[Any], bool], what: str) -> None:
        if key not in o:
            self.add(f"{path}.{key}", f"missing (expected {what})")
        elif not test(o[key]):
            self.add(f"{path}.{key}", f"expected {what}, got {describe(o[key])}")

    def opt(self, o: dict, key: str, path: str, test: Callable[[Any], bool], what: str) -> None:
        if o.get(key) is not None and not test(o[key]):
            self.add(f"{path}.{key}", f"expected {what}, got {describe(o[key])}")


def _check_header(c: _Checker, o: dict, path: str, with_updated: bool = True) -> None:
    c.req(o, "schema_version", path, _is_int, "integer")
    if with_updated:
        c.req(o, "updated_at", path, _is_str, "string")


def _check_author(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    c.req(v, "id", p, lambda x: _is_str(x) and len(x) > 0, "non-empty string")
    c.req(v, "name", p, _is_str, "string")
    c.req(v, "tier", p, _one_of(*AUTHOR_TIERS), "|".join(AUTHOR_TIERS))
    c.req(v, "affinity", p, _is_num, "number")
    c.req(v, "tags", p, _is_str_arr, "string[]")
    for k in ("aliases", "notable_works", "similar_to"):
        c.opt(v, k, p, _is_str_arr, "string[]")


def _is_pair(x: Any) -> bool:
    return _is_obj(x) and _is_obj(x.get("a")) and _is_obj(x.get("b")) and x.get("winner") in ("a", "b")


def _check_feedback(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    c.req(v, "date", p, _is_str, "string")
    c.req(v, "action", p, _is_str, "string")
    c.req(v, "target", p, _is_str, "string")
    c.opt(v, "book_id", p, _is_str, "string")
    c.opt(v, "note", p, _is_str, "string")
    c.opt(v, "from", p, _one_of(*AUTHOR_TIERS), "|".join(AUTHOR_TIERS))
    c.opt(v, "to", p, _one_of(*AUTHOR_TIERS), "|".join(AUTHOR_TIERS))
    c.opt(v, "deltas", p, _num_record, "Record<string, number>")
    c.opt(v, "pair", p, _is_pair, "{a, b, winner: a|b}")
    c.opt(
        v, "theme", p,
        lambda x: _is_obj(x) and x.get("decision") in THEME_DECISIONS and _is_str(x.get("key")),
        "{decision: accept|reject|rename|merge, key, label?, into?, parent?}",
    )


def _is_llm_themes(x: Any) -> bool:
    return x is None or (isinstance(x, list) and all(
        _is_obj(t) and _is_str(t.get("label")) and _is_num(t.get("confidence")) for t in x))


def _check_theme(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    c.req(v, "key", p, lambda x: _is_str(x) and len(x) > 0, "non-empty string")
    c.req(v, "label", p, _is_str, "string")
    c.req(v, "status", p, _one_of(*THEME_STATUSES), "|".join(THEME_STATUSES))
    c.req(v, "added", p, _is_str, "string")
    for k in ("parent", "description", "merged_into", "nearest", "centroid_basis_id"):
        c.opt(v, k, p, _is_str, "string")
    for k in ("aliases", "examples"):
        c.opt(v, k, p, _is_str_arr, "string[]")
    for k in ("support", "cohesion", "nearest_cos"):
        c.opt(v, k, p, _is_num, "number")
    c.opt(v, "feature", p, _one_of("theme", "tag"), "theme|tag")
    c.opt(v, "source", p, _one_of("enrichment", "migration", "app"), "enrichment|migration|app")
    c.opt(v, "centroid", p, lambda x: isinstance(x, list) and all(_is_num(e) for e in x), "number[]")


_BOOK_STR_FIELDS = (
    "status", "imprint", "synopsis", "cover_url", "series", "isbn13", "isbn", "ol_work",
    "wikidata", "read_date", "started_date", "dnf_date", "user_note",
)


def _is_llm_profile(x: Any) -> bool:
    return (
        _is_obj(x)
        and _is_str(x.get("description"))
        and _is_num(x.get("confidence"))
        and _is_obj(x.get("series"))
        and _is_num(x["series"].get("confidence"))
        and _is_str(x.get("model"))
        and _is_str(x.get("prompt_version"))
        and _is_str(x.get("input_hash"))
        and _is_llm_themes(x.get("themes"))
    )


def _check_book(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    c.req(v, "id", p, lambda x: _is_str(x) and len(x) > 0, "non-empty string")
    c.req(v, "author", p, _is_str, "string")
    c.req(v, "title", p, _is_str, "string")
    c.req(v, "release_date", p, _is_str, "string")
    for k in ("tags", "awards"):
        c.opt(v, k, p, _is_str_arr, "string[]")
    for k in _BOOK_STR_FIELDS:
        c.opt(v, k, p, _is_str, "string")
    c.opt(v, "tier", p, _one_of(*BOOK_TIERS), "|".join(BOOK_TIERS))
    c.opt(v, "origin", p, _one_of(*ORIGINS), "|".join(ORIGINS))
    c.opt(v, "user_signal", p, _one_of(*SIGNALS), "|".join(SIGNALS))
    c.opt(v, "reading_status", p, _one_of(*READING), "|".join(READING))
    c.opt(v, "rating", p, lambda x: _is_num(x) and 0 <= x <= 5, "number 0–5")
    for k in ("pages", "current_page", "queue_rank", "series_number"):
        c.opt(v, k, p, lambda x: _is_num(x) and x >= 0, "number ≥ 0")
    c.opt(
        v, "honors", p,
        lambda x: isinstance(x, list)
        and all(_is_obj(h) and _is_str(h.get("award")) and h.get("result") in ("won", "nominated") for h in x),
        "{award, result: won|nominated}[]",
    )
    c.opt(
        v, "release_history", p,
        lambda x: isinstance(x, list)
        and all(_is_obj(h) and _is_str(h.get("date")) and _is_str(h.get("changed_on")) for h in x),
        "{date, changed_on}[]",
    )
    c.opt(v, "tag_probs", p, _num_record, "Record<string, number>")
    c.opt(v, "theme_probs", p, _num_record, "Record<string, number>")
    c.opt(v, "embedding", p, lambda x: isinstance(x, list) and all(_is_num(e) for e in x), "number[]")
    c.opt(
        v, "llm_profile", p, _is_llm_profile,
        "{description, confidence, series {name, number, confidence}, model, prompt_version, input_hash}",
    )


def _check_run(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    c.req(v, "date", p, _is_str, "string")
    c.req(v, "updates_found", p, _is_num, "number")
    c.req(v, "email_sent", p, lambda x: isinstance(x, bool), "boolean")
    c.opt(v, "notes", p, _is_str, "string")


def _check_list(c: _Checker, o: dict, key: str, path: str, item: Callable[[_Checker, Any, str], None]) -> None:
    if not isinstance(o.get(key), list):
        return c.add(f"{path}.{key}", f"expected array, got {describe(o.get(key)) if key in o else 'undefined'}")
    for i, v in enumerate(o[key]):
        item(c, v, f"{path}.{key}[{i}]")


def _check_duplicate_ids(c: _Checker, lst: Any, path: str) -> None:
    if not isinstance(lst, list):
        return
    seen: dict[str, int] = {}
    for i, x in enumerate(lst):
        if not _is_obj(x) or not _is_str(x.get("id")):
            continue
        if x["id"] in seen:
            c.add(f"{path}[{i}].id", f'duplicate id "{x["id"]}" (also at [{seen[x["id"]]}])')
        else:
            seen[x["id"]] = i


def _is_model(x: Any) -> bool:
    return (
        _is_obj(x)
        and _is_str_arr(x.get("features"))
        and isinstance(x.get("mean"), list)
        and isinstance(x.get("cov"), list)
        # fingerprint (plan A2/I4) identifies the event set the posterior came from.
        and ("fingerprint" not in x or _is_str(x["fingerprint"]))
    )


def _check_taste_body(c: _Checker, v: dict, p: str) -> None:
    c.req(v, "email_threshold", p, _is_num, "number")
    c.req(v, "tier_base_scores", p, _num_record, "Record<string, number>")
    c.req(
        v, "tag_weights", p,
        lambda x: _is_obj(x)
        and all(_is_obj(w) and _is_str(w.get("label")) and _is_num(w.get("weight")) for w in x.values()),
        "Record<string, {label, weight}>",
    )
    c.req(v, "award_boosts", p, _num_record, "Record<string, number>")
    c.req(v, "imprint_boosts", p, _num_record, "Record<string, number>")
    c.req(v, "launch_week_boost", p, _is_num, "number")
    c.opt(v, "discovery_focus", p, _is_str_arr, "string[]")
    c.opt(v, "model", p, _is_model, "{features, mean, cov, fingerprint?: string, …}")


def _validate_authors(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    _check_header(c, v, p)
    _check_list(c, v, "authors", p, _check_author)
    _check_duplicate_ids(c, v.get("authors"), f"{p}.authors")


def _validate_taste(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    _check_header(c, v, p)
    _check_taste_body(c, v, p)
    _check_list(c, v, "feedback_history", p, _check_feedback)


def _validate_books(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    _check_header(c, v, p)
    _check_list(c, v, "books", p, _check_book)
    _check_duplicate_ids(c, v.get("books"), f"{p}.books")


def _validate_runs(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    _check_header(c, v, p, with_updated=False)
    _check_list(c, v, "runs", p, _check_run)


def _validate_themes(c: _Checker, v: Any, p: str) -> None:
    if not _is_obj(v):
        return c.add(p, f"expected object, got {describe(v)}")
    _check_header(c, v, p)
    _check_list(c, v, "themes", p, _check_theme)
    if not isinstance(v.get("themes"), list):
        return
    seen: dict[str, int] = {}
    for i, t in enumerate(v["themes"]):
        if not _is_obj(t) or not _is_str(t.get("key")):
            continue
        if t["key"] in seen:
            c.add(f"{p}.themes[{i}].key", f'duplicate key "{t["key"]}" (also at [{seen[t["key"]]}])')
        else:
            seen[t["key"]] = i


_VALIDATORS = {
    "authors": _validate_authors,
    "taste": _validate_taste,
    "books": _validate_books,
    "runs": _validate_runs,
    "themes": _validate_themes,
}


def validate(kind: str, data: Any) -> list[str]:
    """Every problem with ``data`` as a ``kind`` file ([] when valid). Does not migrate."""
    if kind not in _VALIDATORS:
        raise ValueError(f"unknown kind {kind!r} (expected one of {', '.join(KINDS)})")
    c = _Checker()
    _VALIDATORS[kind](c, data, kind)
    return c.issues


# ---------------------------------------------------------------- migrations


def _taste_v1_to_v2(d: dict) -> dict:
    """Mirror of schema.ts ``tasteV1toV2`` (plan A4); see the reasoning there."""
    old = d.get("email_threshold")
    if not _is_num(old) or old == MIGRATED_EMAIL_THRESHOLD:
        return d
    entry = {
        "date": SCHEMA_V2_DATE,
        "action": THRESHOLD_MIGRATED_ACTION,
        "target": "email_threshold",
        "note": (
            f"email_threshold {_js_num(old)} (old points scale) reset to {MIGRATED_EMAIL_THRESHOLD} "
            "(match_score is now 100·P(≥4★)); set the slider again if you want another cut-off"
        ),
    }
    log = d.get("feedback_history") if isinstance(d.get("feedback_history"), list) else []
    i = next(
        (
            j
            for j, f in enumerate(log)
            if not (_is_obj(f) and _is_str(f.get("date")) and f["date"][:10] > SCHEMA_V2_DATE)
        ),
        len(log),
    )
    return {**d, "email_threshold": MIGRATED_EMAIL_THRESHOLD, "feedback_history": [*log[:i], entry, *log[i:]]}


#: MIGRATIONS[kind][v] upgrades a ``kind`` file from v to v+1 (mirror of schema.ts).
MIGRATIONS: dict[str, dict[int, Callable[[dict], dict]]] = {
    "taste": {1: _taste_v1_to_v2},
}


def migrate(kind: str, data: Any, target: int = CURRENT_SCHEMA_VERSION) -> Any:
    """Bring ``data`` up to ``target``. Pure: returns a new dict, never mutates ``data``.

    Missing schema_version = 1. A malformed version is returned untouched
    (``validate`` reports it). A newer version raises SchemaError: an older
    script must not rewrite data it cannot read.
    """
    if not _is_obj(data):
        return data
    raw = data.get("schema_version")
    v = 1 if "schema_version" not in data else raw
    if not _is_int(v) or v < 1:
        return data
    v = int(v)
    if v > target:
        raise SchemaError(
            kind,
            [f"{kind}.schema_version: {v} is newer than this app supports ({target}); reload the latest app"],
        )
    out = {**data, "schema_version": 1} if "schema_version" not in data else data
    while v < target:
        step = MIGRATIONS.get(kind, {}).get(v)
        out = {**(step(out) if step else out), "schema_version": v + 1}
        v += 1
    return out


def parse_file(kind: str, data: Any, source: str | None = None) -> Any:
    """Migrate + validate; raises SchemaError naming ``source`` with every problem."""
    source = source or f"{kind}.json"
    try:
        migrated = migrate(kind, data)
    except SchemaError as err:
        raise SchemaError(source, err.problems) from None
    problems = validate(kind, migrated)
    if problems:
        raise SchemaError(source, problems)
    return migrated


# ---------------------------------------------------------------- book ids (mirror of merge.ts)


def slugify(text: str) -> str:
    """Mirror of scoring.ts ``slugify``."""
    return re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-") or "item"


def is_backlist(b: dict) -> bool:
    """Mirror of web/lib/backlist.ts isBacklist: added as calibration material
    (origin "backlist"), so never an upcoming release (feeds, alerts, dates)."""
    return isinstance(b, dict) and b.get("origin") == BACKLIST_ORIGIN


def normalize_isbn13(raw: Any) -> str | None:
    """ISBN-10 or ISBN-13 (any punctuation) -> ISBN-13 digits, else None.

    ISBN-10 becomes the 978-prefixed EAN-13 with a recomputed check digit
    (ISO 2108: weights 1,3,1,3..., check = (10 - sum mod 10) mod 10).
    """
    if isinstance(raw, bool) or not isinstance(raw, (str, int)):
        return None
    s = re.sub(r"[^0-9X]", "", str(raw).upper())
    if re.fullmatch(r"\d{13}", s):
        return s
    if re.fullmatch(r"\d{9}[\dX]", s):
        body = "978" + s[:9]
        total = sum(int(ch) * (1 if i % 2 == 0 else 3) for i, ch in enumerate(body))
        return body + str((10 - total % 10) % 10)
    return None


def slug_book_id(author: str, title: str) -> str:
    return f"{slugify(author or '')}-{slugify(title or '')}"


def book_match_keys(b: dict) -> list[str]:
    """Mirror of ``bookMatchKeys``: isbn -> ol -> wd -> slug -> id, strongest first."""
    keys: list[str] = []
    isbn_raw = b.get("isbn13") if b.get("isbn13") is not None else b.get("isbn")
    isbn = normalize_isbn13(isbn_raw)
    if isbn:
        keys.append(f"isbn:{isbn}")
    if isinstance(b.get("ol_work"), str) and b["ol_work"]:
        keys.append(f"ol:{b['ol_work'].strip().upper()}")
    if isinstance(b.get("wikidata"), str) and b["wikidata"]:
        keys.append(f"wd:{b['wikidata'].strip().upper()}")
    if b.get("author") and b.get("title"):
        keys.append(f"slug:{slug_book_id(b['author'], b['title'])}")
    if b.get("id"):
        keys.append(f"id:{b['id']}")
    return keys


def same_book(a: dict, b: dict) -> bool:
    kb = set(book_match_keys(b))
    return any(k in kb for k in book_match_keys(a))


def _fill_missing(primary: dict, extra: dict) -> dict:
    """The first record wins; keys it lacks are filled from the duplicate (a null is a value)."""
    out = dict(primary)
    for k, v in extra.items():
        if k not in out:
            out[k] = v
    return out


def dedupe_books(books: list[dict]) -> list[dict]:
    """Mirror of ``dedupeBooks``: collapse duplicates, first occurrence wins, gaps filled."""
    out: list[dict] = []
    for b in books:
        i = next((j for j, o in enumerate(out) if same_book(o, b)), -1)
        if i == -1:
            out.append(b)
        else:
            out[i] = _fill_missing(out[i], b)
    return out


def duplicate_problems(books: list[Any], path: str = "books.books") -> list[str]:
    """One problem per record that ``dedupe_books`` would merge into an earlier one.

    Replays ``dedupe_books`` exactly (a merged record gains its duplicate's
    keys, so a third record can match through them). Duplicates whose only
    shared key is the id are left to ``validate``'s duplicate-id check.
    """
    problems: list[str] = []
    out: list[tuple[int, dict]] = []
    for i, b in enumerate(books):
        if not _is_obj(b):
            continue
        keys = book_match_keys(b)
        hit = None
        for j, (first, o) in enumerate(out):
            shared = [k for k in book_match_keys(o) if k in keys]
            if shared:
                hit = (j, first, shared[0])
                break
        if hit is None:
            out.append((i, b))
            continue
        j, first, key = hit
        out[j] = (first, _fill_missing(out[j][1], b))
        if not key.startswith("id:"):
            problems.append(f"{path}[{i}]: same book as [{first}] by {key} (run --fix-dupes to merge)")
    return problems


# ---------------------------------------------------------------- data directory


def _read(path: Path) -> tuple[Any, list[str]]:
    try:
        return json.loads(path.read_text(encoding="utf-8")), []
    except FileNotFoundError:
        return None, [f"{path.name}: missing"]
    except json.JSONDecodeError as err:
        return None, [f"{path.name}: invalid JSON ({err})"]


def check_dir(data_dir: Path | str) -> tuple[dict[str, Any], list[str]]:
    """Load, migrate and validate data/{authors,taste,books,runs}.json.

    Returns (migrated data by kind, problems). Problems are prefixed with the
    file name; an empty list means every file is usable. Same-book duplicates
    in books.json (different ids, shared ISBN/OL/Wikidata/slug) are problems
    too, because the app would collapse them on load.
    """
    data_dir = Path(data_dir)
    out: dict[str, Any] = {}
    problems: list[str] = []
    for kind in KINDS:
        name = f"{kind}.json"
        raw, errs = _read(data_dir / name)
        if errs:
            problems += errs
            continue
        try:
            migrated = migrate(kind, raw)
        except SchemaError as err:
            problems += [f"{name}: {p}" for p in err.problems]
            continue
        problems += [f"{name}: {p}" for p in validate(kind, migrated)]
        if kind == "books" and _is_obj(migrated) and isinstance(migrated.get("books"), list):
            problems += [f"{name}: {p}" for p in duplicate_problems(migrated["books"])]
        out[kind] = migrated
    for kind in OPTIONAL_KINDS:
        name = f"{kind}.json"
        if not (data_dir / name).exists():
            continue
        raw, errs = _read(data_dir / name)
        if errs:
            problems += errs
            continue
        try:
            migrated = migrate(kind, raw)
        except SchemaError as err:
            problems += [f"{name}: {p}" for p in err.problems]
            continue
        problems += [f"{name}: {p}" for p in validate(kind, migrated)]
        out[kind] = migrated
    return out, problems


def load_data_dir(data_dir: Path | str) -> dict[str, Any]:
    """``check_dir`` that raises SchemaError listing every problem; for build_feeds.py."""
    data, problems = check_dir(data_dir)
    if problems:
        raise SchemaError(str(data_dir), problems)
    return data


def fix_dupes(data_dir: Path | str) -> int:
    """Rewrite books.json with ``dedupe_books`` applied; returns how many records were merged.

    Only the ``books`` list changes (the file keeps its own schema_version and
    other keys), written like the app's serializeDataFile (2-space JSON + newline).
    """
    path = Path(data_dir) / "books.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    books = data.get("books")
    if not isinstance(books, list) or not all(_is_obj(b) for b in books):
        return 0
    deduped = dedupe_books(books)
    removed = len(books) - len(deduped)
    if removed:
        data["books"] = deduped
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    return removed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate Perihelion data files (mirror of web/lib/schema.ts).")
    parser.add_argument("--check", metavar="DATA_DIR", required=True, help="directory holding authors/taste/books/runs.json")
    parser.add_argument("--fix-dupes", action="store_true", help="merge same-book duplicates in books.json first")
    args = parser.parse_args(argv)
    if args.fix_dupes:
        try:
            n = fix_dupes(args.check)
            print(f"books.json: merged {n} duplicate record(s)" if n else "books.json: no duplicates")
        except (OSError, json.JSONDecodeError) as err:
            print(f"books.json: cannot fix duplicates ({err})", file=sys.stderr)
    _, problems = check_dir(args.check)
    if problems:
        print(f"{len(problems)} problem(s) in {args.check}:", file=sys.stderr)
        for p in problems:
            print(f"  {p}", file=sys.stderr)
        return 1
    print(f"{args.check}: ok (schema v{CURRENT_SCHEMA_VERSION})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
