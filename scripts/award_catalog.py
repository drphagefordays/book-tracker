"""
Award catalog shared by fetch_awards.py and build_feeds.py.

The catalog itself lives in data/award_catalog.json, the single source of
truth also imported by web/lib/honors.ts (AWARD_CATALOG). Edit the JSON, not
this file. tests/test_award_catalog.py and web/lib/honors.test.ts both check
the keys and boost names.

`patterns` match an award item's English label on Wikidata (lower-cased),
e.g. "Hugo Award for Best Novel" or "World Fantasy Award—Novel". Earlier
entries win, so "International Booker Prize" precedes "Booker Prize".
"""

from __future__ import annotations

import datetime as dt
import json
import re
from pathlib import Path
from typing import Any

CATALOG_PATH = Path(__file__).resolve().parent.parent / "data" / "award_catalog.json"


def load_catalog(path: Path = CATALOG_PATH) -> list[dict[str, Any]]:
    """The awards from data/award_catalog.json, in catalog order."""
    return json.loads(path.read_text(encoding="utf-8"))["awards"]


AWARDS: list[dict[str, Any]] = load_catalog()

BY_KEY = {a["key"]: a for a in AWARDS}

STAGES = ("finalist", "shortlist", "longlist")
RESULTS = ("won", "nominated")

# What a Wikidata "nominated for" (P1411) usually means for each award.
DEFAULT_STAGE: dict[str, str] = {a["key"]: a["default_stage"] for a in AWARDS if a.get("default_stage")}


def match_award(label: str) -> tuple[str, str | None] | None:
    """Map an award label to (catalog key, category) or None if not tracked.

    "Hugo Award for Best Novel" -> ("hugo", "Best Novel")
    "World Fantasy Award—Novel" -> ("world-fantasy", "Novel")
    "Arthur C. Clarke Award"    -> ("clarke", None)
    """
    low = label.lower().strip()
    for award in AWARDS:
        for pat in award["patterns"]:
            idx = low.find(pat)
            if idx < 0:
                continue
            rest = label[idx + len(pat):].strip()
            rest = re.sub(r"^(for|[—–-])\s*", "", rest, flags=re.IGNORECASE).strip()
            return award["key"], (rest or None)
    return None


def honor_key(book_id: str, honor: dict[str, Any]) -> str:
    """Identity of one honor at one result; same shape as honorKey() in web/lib/honors.ts.

    Used for display keys. Alerts use honor_alert_key(), which also sees stages.
    """
    return "|".join(
        [
            book_id,
            str(honor.get("award", "")),
            str(honor.get("category") or ""),
            str(honor.get("year") or ""),
            str(honor.get("result", "")),
        ]
    )


# Stage order for upgrades: a longlist is the only stage below the rest.
# finalist and shortlist are the same step under different award bodies'
# names, and a nomination without a stage is treated as that step too.
STAGE_RANK = {"longlist": 1, "shortlist": 2, "finalist": 2, None: 2}


def stage_rank(honor: dict[str, Any]) -> int:
    """longlist 1 < shortlist = finalist = no stage 2 < won 3."""
    if honor.get("result") == "won":
        return 3
    return STAGE_RANK.get(honor.get("stage"), 2)


def honor_alert_key(book_id: str, honor: dict[str, Any]) -> str:
    """Ledger / Award Watch key: one alert per honor per step it reaches (TS: honorAlertKey).

    honor_key plus "|longlist" while the honor is on a longlist, so the
    longlist -> shortlist step (the only stage upgrade merge_honor makes) gets
    a new key and alerts again, as nominee -> winner does through the result.
    Keys of wins and non-longlist nominations equal honor_key, so ledgers and
    seen-lists written before this change keep matching them.
    """
    key = honor_key(book_id, honor)
    if honor.get("result") != "won" and honor.get("stage") == "longlist":
        key += "|longlist"
    return key


def honor_alert_aliases(book_id: str, honor: dict[str, Any]) -> list[str]:
    """Keys whose presence in a ledger / seen list means this alert was already raised (TS: honorAlertAliases).

    The alert key itself; the same key with the year blank (an alert raised
    before the year was known, then merge_honor filled it in); and, for a
    longlist, the pre-stage key honor_key (ledgers from before honor_alert_key
    existed). Stages never go down, so a pre-stage key on a still-longlisted
    honor can only have been raised for that longlist.
    """
    keys = [honor_alert_key(book_id, honor)]
    if honor.get("result") != "won" and honor.get("stage") == "longlist":
        keys.append(honor_key(book_id, honor))
    if honor.get("year"):
        yearless = {**honor, "year": None}
        keys += [k for k in honor_alert_aliases(book_id, yearless) if k not in keys]
    return keys


def honor_slot(honor: dict[str, Any]) -> tuple[str, str, str]:
    """Identity of an honor regardless of result (nominee -> winner upgrades)."""
    return (
        str(honor.get("award", "")),
        str(honor.get("category") or "").lower(),
        str(honor.get("year") or ""),
    )


def same_honor(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """Same award and category, and the same year or a year missing on either side.

    A book is eligible for an award category in one year (eligibility is by
    publication year for the Hugo, Nebula, Clarke, Booker and the rest of the
    catalog), so a Wikidata nomination without a point-in-time qualifier
    (P585) and a dated record of the same award and category are one honor.
    """
    sa, sb = honor_slot(a), honor_slot(b)
    return sa[:2] == sb[:2] and (sa[2] == sb[2] or not sa[2] or not sb[2])


def stage_label(honor: dict[str, Any]) -> str:
    if honor.get("result") == "won":
        return "Won"
    return {"finalist": "Finalist", "shortlist": "Shortlist", "longlist": "Longlist"}.get(
        honor.get("stage") or "", "Nominee"
    )


def honor_title(honor: dict[str, Any]) -> str:
    award = BY_KEY.get(honor.get("award", ""), {}).get("label", honor.get("award", ""))
    parts = [award, honor.get("category"), str(honor["year"]) if honor.get("year") else None]
    return " · ".join(p for p in parts if p)


FILLABLE = ("year", "source", "announced")


def _find_match(existing: list[dict[str, Any]], new: dict[str, Any]) -> dict[str, Any] | None:
    """The record `new` refers to: the exact slot, else a year-compatible one (newest year first)."""
    exact = [c for c in existing if honor_slot(c) == honor_slot(new)]
    if exact:
        return exact[0]
    loose = [c for c in existing if same_honor(c, new)]
    if not loose:
        return None
    return max(loose, key=lambda c: int(c.get("year") or 0))


def merge_honor(existing: list[dict[str, Any]], new: dict[str, Any], today_iso: str) -> str:
    """Merge one honor into a book's list in place.

    Returns "added" (new honor), "upgraded" (nominee -> winner, or a later
    stage; `detected` = today, so it alerts), "updated" (only filled missing
    year / source / announced: written, but no new alert) or "same".
    A win is never downgraded to a nomination. A record without a year and a
    dated one of the same award and category merge (same_honor), so a
    year-less Wikidata nomination does not duplicate a dated record.
    """
    cur = _find_match(existing, new)
    if cur is None:
        entry = {k: v for k, v in new.items() if v is not None}
        entry.setdefault("detected", today_iso)
        existing.append(entry)
        return "added"
    if cur.get("result") != "won" and stage_rank(new) > stage_rank(cur):
        cur.update({k: v for k, v in new.items() if v is not None and k != "detected"})
        if cur.get("result") == "won":
            cur.pop("stage", None)
        cur["detected"] = today_iso
        return "upgraded"
    filled = False
    for k in FILLABLE:
        if new.get(k) and not cur.get(k):
            cur[k] = new[k]
            filled = True
    return "updated" if filled else "same"


# --- award season ------------------------------------------------------------
# Which awards are expected to announce a list or a winner soon, from the
# approximate month calendar in the catalog. Month granularity is all the
# calendar supports: an announcement month counts as "soon" when any day of it
# falls inside [today, today + 7·weeks]. Mirrors awardSeason() in
# web/lib/honors.ts; both are tested against the same expected output.

SEASON_KINDS = (("longlist", "longlist_months"), ("shortlist", "shortlist_months"))


def _month_events(award: dict[str, Any]) -> list[tuple[str, int]]:
    cal = award.get("calendar") or {}
    out = [(kind, int(m)) for kind, field in SEASON_KINDS for m in cal.get(field) or []]
    if cal.get("winner_month"):
        out.append(("winner", int(cal["winner_month"])))
    return out


def award_season(today_iso: str, weeks: int) -> list[dict[str, Any]]:
    """Awards with an announcement expected within `weeks` weeks of today.

    Returns [{"key", "label", "short", "events": [{"kind", "month"}]}] where
    kind is longlist / shortlist / winner and month is "YYYY-MM", ordered by
    the earliest expected month, then catalog order. Pure: depends only on
    today_iso, never on the clock.
    """
    start = dt.date.fromisoformat(today_iso[:10])
    end = start + dt.timedelta(days=7 * max(0, int(weeks)))
    month_start = (start.year, start.month)
    month_end = (end.year, end.month)
    out: list[tuple[str, int, dict[str, Any]]] = []
    for order, award in enumerate(AWARDS):
        events: list[dict[str, str]] = []
        for kind, month in _month_events(award):
            for year in range(start.year, end.year + 1):
                if month_start <= (year, month) <= month_end:
                    events.append({"kind": kind, "month": f"{year:04d}-{month:02d}"})
        if not events:
            continue
        events.sort(key=lambda e: (e["month"], ["longlist", "shortlist", "winner"].index(e["kind"])))
        out.append(
            (
                events[0]["month"],
                order,
                {"key": award["key"], "label": award["label"], "short": award["short"], "events": events},
            )
        )
    out.sort(key=lambda t: (t[0], t[1]))
    return [entry for _, _, entry in out]
