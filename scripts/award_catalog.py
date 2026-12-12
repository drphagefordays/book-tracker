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
    """Same shape as honorKey() in web/lib/honors.ts."""
    return "|".join(
        [
            book_id,
            str(honor.get("award", "")),
            str(honor.get("category") or ""),
            str(honor.get("year") or ""),
            str(honor.get("result", "")),
        ]
    )


def honor_slot(honor: dict[str, Any]) -> tuple[str, str, str]:
    """Identity of an honor regardless of result (nominee -> winner upgrades)."""
    return (
        str(honor.get("award", "")),
        str(honor.get("category") or "").lower(),
        str(honor.get("year") or ""),
    )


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


def merge_honor(existing: list[dict[str, Any]], new: dict[str, Any], today_iso: str) -> str:
    """Merge one honor into a book's list in place.

    Returns "added", "upgraded" (nominee -> winner, or a later stage) or "same".
    A win is never downgraded to a nomination.
    """
    rank = {"longlist": 1, "shortlist": 2, "finalist": 2, None: 2}
    for cur in existing:
        if honor_slot(cur) != honor_slot(new):
            continue
        if cur.get("result") == "won":
            return "same"
        if new.get("result") == "won" or rank.get(new.get("stage"), 2) > rank.get(cur.get("stage"), 2):
            cur.update({k: v for k, v in new.items() if v is not None})
            if cur.get("result") == "won":
                cur.pop("stage", None)
            cur["detected"] = today_iso
            return "upgraded"
        for k in ("source", "announced", "category"):
            if new.get(k) and not cur.get(k):
                cur[k] = new[k]
        return "same"
    entry = {k: v for k, v in new.items() if v is not None}
    entry.setdefault("detected", today_iso)
    existing.append(entry)
    return "added"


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
