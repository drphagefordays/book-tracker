"""
Award catalog shared by fetch_awards.py and build_feeds.py.
Keep keys and boost names in step with web/lib/honors.ts.

`patterns` match an award item's English label on Wikidata (lower-cased),
e.g. "Hugo Award for Best Novel" or "World Fantasy Award—Novel".
"""

from __future__ import annotations

import re
from typing import Any

AWARDS: list[dict[str, Any]] = [
    {"key": "hugo", "label": "Hugo Award", "boost": "Hugo", "patterns": ["hugo award"]},
    {"key": "nebula", "label": "Nebula Award", "boost": "Nebula", "patterns": ["nebula award"]},
    {"key": "clarke", "label": "Arthur C. Clarke Award", "boost": "Arthur C. Clarke", "patterns": ["arthur c. clarke award"]},
    {"key": "bsfa", "label": "BSFA Award", "boost": "BSFA", "patterns": ["bsfa award", "british science fiction association award"]},
    {"key": "locus", "label": "Locus Award", "boost": "Locus", "patterns": ["locus award"]},
    {"key": "pkd", "label": "Philip K. Dick Award", "boost": "Philip K. Dick", "patterns": ["philip k. dick award"]},
    {"key": "campbell", "label": "John W. Campbell Memorial Award", "boost": "Campbell Memorial", "patterns": ["john w. campbell memorial award"]},
    {"key": "world-fantasy", "label": "World Fantasy Award", "boost": "World Fantasy", "patterns": ["world fantasy award"]},
    {"key": "british-fantasy", "label": "British Fantasy Award", "boost": "British Fantasy", "patterns": ["british fantasy award"]},
    {"key": "kitschies", "label": "The Kitschies", "boost": "Kitschies", "patterns": ["kitschies", "kitschie"]},
    {"key": "le-guin", "label": "Ursula K. Le Guin Prize", "boost": "Le Guin", "patterns": ["ursula k. le guin prize"]},
    {"key": "otherwise", "label": "Otherwise Award", "boost": "Otherwise", "patterns": ["otherwise award", "james tiptree jr. award"]},
    # International Booker before Booker so the longer name wins.
    {"key": "international-booker", "label": "International Booker Prize", "boost": "Booker", "patterns": ["international booker prize"]},
    {"key": "booker", "label": "Booker Prize", "boost": "Booker", "patterns": ["booker prize"]},
    {"key": "womens-prize", "label": "Women's Prize for Fiction", "boost": "Women's Prize", "patterns": ["women's prize for fiction", "women’s prize for fiction"]},
    {"key": "national-book", "label": "National Book Award", "boost": "National Book Award", "patterns": ["national book award for fiction"]},
    {"key": "pulitzer", "label": "Pulitzer Prize for Fiction", "boost": "Pulitzer", "patterns": ["pulitzer prize for fiction"]},
]

BY_KEY = {a["key"]: a for a in AWARDS}

STAGES = ("finalist", "shortlist", "longlist")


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
