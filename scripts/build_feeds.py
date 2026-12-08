#!/usr/bin/env python3
"""
Perihelion — Sci-Fi Book Radar
Zero-dependency scoring engine, feedback processor, Markdown sync,
and static JSON / iCal (.ics) / RSS (.xml) feed generator.
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import re
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from award_catalog import BY_KEY as AWARD_BY_KEY, honor_key, honor_title, stage_label  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
HONOR_ALERT_WINDOW_DAYS = 7  # the digest is weekly
DATA_DIR = ROOT / "data"
API_DIR = ROOT / "api"


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug or "item"


def parse_release_date(value: str | None) -> dt.date | None:
    if not value:
        return None
    for fmt in ("%Y-%m-%d", "%Y-%m", "%Y"):
        try:
            parsed = dt.datetime.strptime(value.strip(), fmt).date()
            return parsed
        except ValueError:
            continue
    return None


def score_book(
    book: dict[str, Any],
    authors_by_id: dict[str, dict[str, Any]],
    authors_by_name: dict[str, dict[str, Any]],
    taste: dict[str, Any],
    today: dt.date,
) -> dict[str, Any]:
    """Compute a deterministic 0-100 match score with a transparent breakdown."""
    author_id = book.get("author_id") or slugify(book.get("author", ""))
    author = authors_by_id.get(author_id) or authors_by_name.get(book.get("author", "").lower())

    tier = author["tier"] if author else book.get("tier", "discovered")
    if tier == "muted":
        return {
            "score": 0,
            "tier": "muted",
            "days_until_release": None,
            "triggers_email": False,
            "breakdown": {"muted": 0},
        }

    tier_bases = taste.get("tier_base_scores", {"core": 62, "watchlist": 46, "discovered": 34})
    tier_base = float(tier_bases.get(tier, 34))

    affinity = int(author.get("affinity", 3)) if author else 3
    affinity_bonus = max(0, (affinity - 3)) * 3.0  # +0..+6

    # Combine book tags + author tags
    combined_tags = set(book.get("tags") or [])
    if author:
        combined_tags.update(author.get("tags") or [])

    tag_weights = taste.get("tag_weights", {})
    tag_points = 0.0
    matched_tags: list[str] = []
    for tag in sorted(combined_tags):
        if tag in tag_weights:
            w = float(tag_weights[tag].get("weight", 1.0))
            tag_points += w * 5.0
            matched_tags.append(tag)
    tag_score = min(24.0, round(tag_points, 1))

    # Award pedigree boost
    award_boosts = taste.get("award_boosts", {})
    award_score = 0.0
    for award in book.get("awards") or []:
        for key, pts in award_boosts.items():
            if key.lower() in award.lower():
                award_score = max(award_score, float(pts))

    # The book's own wins and nominations outrank the author's pedigree.
    award_score = max(award_score, honor_score(book.get("honors") or [], award_boosts))

    # Publisher / imprint boost
    imprint_boosts = taste.get("imprint_boosts", {})
    imprint_score = 0.0
    imprint = (book.get("imprint") or "").lower()
    for key, pts in imprint_boosts.items():
        if key.lower() in imprint:
            imprint_score = max(imprint_score, float(pts))

    # Launch-week urgency boost
    rel_date = parse_release_date(book.get("release_date"))
    days_until: int | None = None
    launch_bonus = 0.0
    if rel_date is not None:
        days_until = (rel_date - today).days
        if 0 <= days_until <= 7:
            launch_bonus = float(taste.get("launch_week_boost", 6))

    # Explicit user bookmark / dismiss signal
    user_signal = book.get("user_signal")  # "liked" | "dismissed" | None
    feedback_bonus = 8.0 if user_signal == "liked" else (-30.0 if user_signal == "dismissed" else 0.0)

    raw_total = (
        tier_base
        + affinity_bonus
        + tag_score
        + award_score
        + imprint_score
        + launch_bonus
        + feedback_bonus
    )
    final_score = max(0, min(100, int(round(raw_total))))
    threshold = int(taste.get("email_threshold", 85))
    triggers_email = (tier == "core") or (final_score >= threshold)

    return {
        "score": final_score,
        "tier": tier,
        "days_until_release": days_until,
        "triggers_email": triggers_email,
        "matched_tags": matched_tags,
        "breakdown": {
            "tier_base": round(tier_base, 1),
            "affinity_bonus": round(affinity_bonus, 1),
            "tag_score": round(tag_score, 1),
            "award_score": round(award_score, 1),
            "imprint_score": round(imprint_score, 1),
            "launch_bonus": round(launch_bonus, 1),
            "feedback_bonus": round(feedback_bonus, 1),
        },
    }


def honor_score(honors: list[dict[str, Any]], award_boosts: dict[str, Any]) -> float:
    """Win = 1.5x the award's boost, finalist/shortlist = 1x, longlist = 0.5x.
    Mirrors honorScore() in web/lib/honors.ts."""
    best = 0.0
    for h in honors:
        boost_key = AWARD_BY_KEY.get(h.get("award", ""), {}).get("boost", h.get("award", ""))
        boost = float(award_boosts.get(boost_key, 5))
        factor = 1.5 if h.get("result") == "won" else (0.5 if h.get("stage") == "longlist" else 1.0)
        best = max(best, round(boost * factor, 1))
    return best


def update_honor_alerts(
    books: list[dict[str, Any]],
    ledger: dict[str, Any],
    today: dt.date,
) -> list[dict[str, Any]]:
    """Add an alert for every honor (at its current result) not yet in the ledger.

    Muted authors and dismissed books are skipped. A nominee that later wins
    gets a second alert, since the key includes the result. Returns the alerts
    added this run.
    """
    known = {a["key"] for a in ledger.setdefault("alerts", [])}
    added: list[dict[str, Any]] = []
    for b in books:
        if b.get("tier") == "muted" or b.get("user_signal") == "dismissed":
            continue
        for h in b.get("honors") or []:
            key = honor_key(b["id"], h)
            if key in known:
                continue
            alert = {
                "key": key,
                "book_id": b["id"],
                "title": b.get("title", ""),
                "author": b.get("author", ""),
                "award": h.get("award"),
                "award_label": AWARD_BY_KEY.get(h.get("award", ""), {}).get("label", h.get("award")),
                "category": h.get("category"),
                "year": h.get("year"),
                "result": h.get("result"),
                "stage": h.get("stage"),
                "headline": f"{stage_label(h)}: {b.get('title', '')} — {honor_title(h)}",
                "source": h.get("source"),
                "detected": h.get("detected") or today.isoformat(),
                "alerted": today.isoformat(),
            }
            ledger["alerts"].append(alert)
            known.add(key)
            added.append(alert)
    ledger["alerts"].sort(key=lambda a: (a.get("alerted", ""), a.get("key", "")), reverse=True)
    return added


def track_release_dates(
    books: list[dict[str, Any]],
    ledger: dict[str, Any],
    today: dt.date,
) -> list[dict[str, Any]]:
    """Record release-date changes between runs.

    The ledger maps book id -> the release date seen last run. When a book's
    date differs, the old date is appended to the book's ``release_history``
    (``{"date": old, "changed_on": today}``) so the app can show slips and
    pull-ins. Mutates ``books`` in place; returns the changes found this run.
    """
    seen = ledger.setdefault("dates", {})
    changes: list[dict[str, Any]] = []
    for b in books:
        bid = b.get("id")
        new = b.get("release_date")
        if not bid or not new:
            continue
        old = seen.get(bid)
        if old and old != new:
            history = b.setdefault("release_history", [])
            if not history or history[-1].get("date") != old:
                history.append({"date": old, "changed_on": today.isoformat()})
            old_d, new_d = parse_release_date(old), parse_release_date(new)
            changes.append(
                {
                    "book_id": bid,
                    "title": b.get("title", ""),
                    "author": b.get("author", ""),
                    "from": old,
                    "to": new,
                    "slip_days": (new_d - old_d).days if old_d and new_d else None,
                    "changed_on": today.isoformat(),
                }
            )
        seen[bid] = new
    return changes


def recent_release_changes(books: list[dict[str, Any]], today: dt.date, days: int = 30) -> list[dict[str, Any]]:
    """Every recorded date change in the last ``days``, newest first."""
    cutoff = (today - dt.timedelta(days=days)).isoformat()
    out: list[dict[str, Any]] = []
    for b in books:
        history = b.get("release_history") or []
        for i, h in enumerate(history):
            if h.get("changed_on", "") < cutoff:
                continue
            to = history[i + 1]["date"] if i + 1 < len(history) else b.get("release_date")
            old_d, new_d = parse_release_date(h.get("date")), parse_release_date(to)
            out.append(
                {
                    "book_id": b.get("id"),
                    "title": b.get("title", ""),
                    "author": b.get("author", ""),
                    "series": b.get("series"),
                    "from": h.get("date"),
                    "to": to,
                    "slip_days": (new_d - old_d).days if old_d and new_d else None,
                    "changed_on": h.get("changed_on"),
                    "url": b.get("url"),
                }
            )
    out.sort(key=lambda c: (c.get("changed_on") or "", c.get("book_id") or ""), reverse=True)
    return out


def recent_honor_alerts(ledger: dict[str, Any], today: dt.date) -> list[dict[str, Any]]:
    cutoff = (today - dt.timedelta(days=HONOR_ALERT_WINDOW_DAYS)).isoformat()
    return [a for a in ledger.get("alerts", []) if a.get("alerted", "") >= cutoff]


def apply_feedback_command(
    command: str,
    authors_data: dict[str, Any],
    taste_data: dict[str, Any],
    today_iso: str,
) -> str:
    """
    Parse simple feedback commands (from Gmail replies or CLI):
      promote <Author Name>
      watch <Author Name>
      add <Author Name>
      mute <Author Name>
    Updates authors.json and nudges taste.json tag weights accordingly.
    """
    m = re.match(r"^\s*(promote|watch|add|mute)\s*[:\-]?\s+(.+?)\s*$", command, re.IGNORECASE)
    if not m:
        return f"Ignored unrecognized command: {command}"

    action = m.group(1).lower()
    name = m.group(2).strip()
    aid = slugify(name)
    authors = authors_data["authors"]
    existing = next((a for a in authors if a["id"] == aid or a["name"].lower() == name.lower()), None)

    target_tier = "core" if action in ("promote", "add") else ("watchlist" if action == "watch" else "muted")
    delta_weight = 0.08 if target_tier == "core" else (-0.08 if target_tier == "muted" else 0.03)

    if existing:
        existing["tier"] = target_tier
        existing["affinity"] = 5 if target_tier == "core" else (4 if target_tier == "watchlist" else 1)
        tags_to_nudge = existing.get("tags", [])
    else:
        new_entry = {
            "id": aid,
            "name": name,
            "tier": target_tier,
            "affinity": 5 if target_tier == "core" else (4 if target_tier == "watchlist" else 1),
            "tags": ["space-opera", "hard-sf"] if target_tier != "muted" else [],
            "notable_works": [],
            "similar_to": [],
        }
        authors.append(new_entry)
        tags_to_nudge = new_entry["tags"]

    # Dynamically adapt taste weights
    tag_weights = taste_data.get("tag_weights", {})
    for tag in tags_to_nudge:
        if tag in tag_weights:
            cur = float(tag_weights[tag]["weight"])
            tag_weights[tag]["weight"] = round(max(0.2, min(2.0, cur + delta_weight)), 2)

    taste_data.setdefault("feedback_history", []).append(
        {
            "date": today_iso,
            "action": action,
            "target": name,
            "note": f"Moved {name} to {target_tier} ({delta_weight:+.2f} tag weight nudge)",
        }
    )
    return f"Applied: {action} -> {name} ({target_tier})"


def generate_ics(books: list[dict[str, Any]]) -> str:
    now_stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Perihelion//Sci-Fi Book Radar//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "X-WR-CALNAME:Perihelion — Upcoming Sci-Fi Releases",
        "X-WR-TIMEZONE:Europe/Berlin",
    ]
    for b in books:
        rel = parse_release_date(b.get("release_date"))
        if not rel or len(str(b.get("release_date", ""))) < 10:
            continue
        if b.get("tier") == "muted":
            continue
        dtstart = rel.strftime("%Y%m%d")
        dtend = (rel + dt.timedelta(days=1)).strftime("%Y%m%d")
        uid = f"{slugify(b.get('author', ''))}-{slugify(b.get('title', ''))}@perihelion.local"
        summary = f"Book Release: {b.get('title', 'Untitled')} — {b.get('author', 'Unknown')}"
        desc_parts = [
            f"Match Score: {b.get('match_score', 0)}/100 ({b.get('tier', 'discovered').upper()})",
            b.get("synopsis", ""),
            f"More info: {b.get('url', '')}" if b.get("url") else "",
        ]
        desc = "\\n".join(p.replace(",", "\\,").replace(";", "\\;") for p in desc_parts if p)
        lines.extend(
            [
                "BEGIN:VEVENT",
                f"UID:{uid}",
                f"DTSTAMP:{now_stamp}",
                f"DTSTART;VALUE=DATE:{dtstart}",
                f"DTEND;VALUE=DATE:{dtend}",
                f"SUMMARY:{summary.replace(',', '\\,')}",
                f"DESCRIPTION:{desc}",
                f"URL:{b.get('url', '')}" if b.get("url") else "",
                "END:VEVENT",
            ]
        )
    lines.append("END:VCALENDAR")
    return "\r\n".join(line for line in lines if line != "") + "\r\n"


def generate_rss(
    books: list[dict[str, Any]],
    site_url: str,
    honor_alerts: list[dict[str, Any]] | None = None,
    release_changes: list[dict[str, Any]] | None = None,
) -> str:
    now_rfc822 = dt.datetime.now(dt.timezone.utc).strftime("%a, %d %b %Y %H:%M:%S +0000")
    items_xml: list[str] = []
    # Award alerts first, dated when they were raised, so feed readers notify.
    for a in (honor_alerts or [])[:20]:
        when = parse_release_date(a.get("alerted")) or dt.date.today()
        pub = dt.datetime.combine(when, dt.time(9, 0), dt.timezone.utc).strftime("%a, %d %b %Y %H:%M:%S +0000")
        verb = "won" if a.get("result") == "won" else "is a nominee for"
        items_xml.append(
            f"""    <item>
      <title>{html.escape("Award alert — " + a.get("headline", ""))}</title>
      <link>{html.escape(a.get("source") or site_url)}</link>
      <guid isPermaLink="false">{html.escape("honor:" + a.get("key", ""))}</guid>
      <pubDate>{pub}</pubDate>
      <category>award-alert</category>
      <description>{html.escape(f"{a.get('title', '')} by {a.get('author', '')} {verb} the {a.get('award_label', '')}" + (f" ({a['category']}, {a['year']})" if a.get("category") and a.get("year") else ""))}</description>
    </item>"""
        )
    # Release-date slips and pull-ins, so followed books notify too.
    for c in (release_changes or [])[:20]:
        when = parse_release_date(c.get("changed_on")) or dt.date.today()
        pub = dt.datetime.combine(when, dt.time(9, 0), dt.timezone.utc).strftime("%a, %d %b %Y %H:%M:%S +0000")
        slip = c.get("slip_days")
        verb = "slipped" if slip is not None and slip > 0 else "moved up" if slip is not None and slip < 0 else "changed"
        items_xml.append(
            f"""    <item>
      <title>{html.escape(f"Release date {verb} — {c.get('title', '')} ({c.get('from')} → {c.get('to')})")}</title>
      <link>{html.escape(c.get("url") or site_url)}</link>
      <guid isPermaLink="false">{html.escape(f"date:{c.get('book_id')}:{c.get('from')}>{c.get('to')}")}</guid>
      <pubDate>{pub}</pubDate>
      <category>release-date-change</category>
      <description>{html.escape(f"{c.get('title', '')} by {c.get('author', '')} {verb}" + (f" by {abs(slip)} days" if slip else "") + f": now {c.get('to')}.")}</description>
    </item>"""
        )
    for b in books[:40]:
        if b.get("tier") == "muted":
            continue
        title = html.escape(f"{b.get('title', 'Untitled')} — {b.get('author', 'Unknown')} ({b.get('release_date', 'TBA')})")
        link = html.escape(b.get("url") or site_url)
        guid = html.escape(b.get("id") or f"{slugify(b.get('author', ''))}-{slugify(b.get('title', ''))}")
        desc = html.escape(
            f"Match Score: {b.get('match_score', 0)}/100 | Tier: {b.get('tier', 'discovered')} | "
            f"Status: {b.get('status', 'Announced')} — {b.get('synopsis', '')}"
        )
        items_xml.append(
            f"""    <item>
      <title>{title}</title>
      <link>{link}</link>
      <guid isPermaLink="false">{guid}</guid>
      <pubDate>{now_rfc822}</pubDate>
      <description>{desc}</description>
    </item>"""
        )
    items_block = "\n".join(items_xml)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Perihelion — Upcoming Sci-Fi Book Radar</title>
    <link>{html.escape(site_url)}</link>
    <description>Dynamic upcoming sci-fi book releases scored against your personal taste profile.</description>
    <lastBuildDate>{now_rfc822}</lastBuildDate>
{items_block}
  </channel>
</rss>
"""


def sync_markdown(
    authors_data: dict[str, Any],
    scored_books: list[dict[str, Any]],
    runs_data: dict[str, Any],
) -> None:
    """Keep human-readable authors.md and seen_books.md in sync with data/*.json."""
    by_tier: dict[str, list[dict[str, Any]]] = {"core": [], "watchlist": [], "muted": []}
    for a in authors_data["authors"]:
        by_tier.setdefault(a["tier"], []).append(a)

    md_lines = [
        "# Favorite Authors (Synced from `data/authors.json`)",
        "",
        "Edit via the **Perihelion** dashboard, Gmail reply commands (`promote`, `watch`, `add`, `mute`), or `data/authors.json`.",
        "",
        "## Core Favorites",
        "",
    ]
    for a in sorted(by_tier["core"], key=lambda x: x["name"]):
        tags = ", ".join(a.get("tags", []))
        md_lines.append(f"- **{a['name']}** — `{tags}`")

    md_lines.extend(["", "## Watchlist", ""])
    for a in sorted(by_tier["watchlist"], key=lambda x: x["name"]):
        tags = ", ".join(a.get("tags", []))
        md_lines.append(f"- **{a['name']}** — `{tags}`")

    md_lines.extend(["", "## Muted", ""])
    if by_tier["muted"]:
        for a in sorted(by_tier["muted"], key=lambda x: x["name"]):
            md_lines.append(f"- {a['name']}")
    else:
        md_lines.append("- *(none)*")

    (ROOT / "authors.md").write_text("\n".join(md_lines) + "\n", encoding="utf-8")

    seen_lines = [
        "# Seen Books & Run Log",
        "",
        "Automatically synced from `data/books.json` and `data/runs.json`.",
        "",
        "## Tracked Upcoming Books",
        "",
        "| Score | Tier | Author | Title | Release Date | Status | Honors | Last Reported | Source |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for b in scored_books:
        url = f"[Link]({b['url']})" if b.get("url") else "—"
        honors = ", ".join(
            f"{stage_label(h)} {AWARD_BY_KEY.get(h.get('award', ''), {}).get('label', h.get('award', ''))}"
            + (f" {h['year']}" if h.get("year") else "")
            for h in b.get("honors") or []
        ) or "—"
        seen_lines.append(
            f"| {b.get('match_score', 0)} | {b.get('tier', '')} | {b.get('author', '')} | "
            f"{b.get('title', '')} | {b.get('release_date', 'TBA')} | {b.get('status', '')} | {honors} | "
            f"{b.get('last_reported', '—')} | {url} |"
        )

    seen_lines.extend(
        [
            "",
            "## Weekly Run Log",
            "",
            "| Date | Updates Found | Email Sent | Notes |",
            "| --- | --- | --- | --- |",
        ]
    )
    for r in runs_data.get("runs", []):
        seen_lines.append(
            f"| {r.get('date', '')} | {r.get('updates_found', 0)} | "
            f"{'Yes' if r.get('email_sent') else 'No'} | {r.get('notes', '')} |"
        )

    (ROOT / "seen_books.md").write_text("\n".join(seen_lines) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Perihelion static API, feeds, and Markdown views.")
    parser.add_argument(
        "--apply-feedback",
        action="append",
        default=[],
        help="Feedback command such as 'promote Martha Wells' or 'mute Author Name'",
    )
    parser.add_argument(
        "--site-url",
        default="https://drphagefordays.github.io/book-tracker/",
        help="Canonical GitHub Pages URL for RSS metadata",
    )
    args = parser.parse_args()

    today = dt.date.today()
    now_iso = dt.datetime.now(dt.timezone.utc).astimezone().isoformat(timespec="seconds")

    authors_data = load_json(DATA_DIR / "authors.json")
    taste_data = load_json(DATA_DIR / "taste.json")
    books_data = load_json(DATA_DIR / "books.json")
    runs_data = load_json(DATA_DIR / "runs.json")

    if args.apply_feedback:
        for cmd in args.apply_feedback:
            result = apply_feedback_command(cmd, authors_data, taste_data, today.isoformat())
            print(result)
        authors_data["updated_at"] = now_iso
        taste_data["updated_at"] = now_iso
        save_json(DATA_DIR / "authors.json", authors_data)
        save_json(DATA_DIR / "taste.json", taste_data)

    dates_path = DATA_DIR / "release_dates.json"
    dates_ledger = load_json(dates_path) if dates_path.exists() else {"schema_version": 1, "dates": {}}
    date_changes = track_release_dates(books_data.get("books", []), dates_ledger, today)
    save_json(dates_path, dates_ledger)
    if date_changes:
        books_data["updated_at"] = now_iso
        save_json(DATA_DIR / "books.json", books_data)

    authors_by_id = {a["id"]: a for a in authors_data["authors"]}
    authors_by_name = {a["name"].lower(): a for a in authors_data["authors"]}

    scored_books: list[dict[str, Any]] = []
    for raw in books_data.get("books", []):
        res = score_book(raw, authors_by_id, authors_by_name, taste_data, today)
        enriched = dict(raw)
        enriched["match_score"] = res["score"]
        enriched["tier"] = res["tier"]
        enriched["days_until_release"] = res["days_until_release"]
        enriched["triggers_email"] = res["triggers_email"]
        enriched["matched_tags"] = res.get("matched_tags", [])
        enriched["score_breakdown"] = res["breakdown"]
        scored_books.append(enriched)

    ledger_path = DATA_DIR / "honor_alerts.json"
    ledger = load_json(ledger_path) if ledger_path.exists() else {"schema_version": 1, "alerts": []}
    new_alerts = update_honor_alerts(scored_books, ledger, today)
    save_json(ledger_path, ledger)
    weekly_alerts = recent_honor_alerts(ledger, today)
    alerted_ids = {a["book_id"] for a in weekly_alerts}
    for b in scored_books:
        b["honor_alert"] = b["id"] in alerted_ids
        if b["honor_alert"]:
            b["triggers_email"] = True

    # Sort by soonest valid release date, then highest match score
    def sort_key(b: dict[str, Any]) -> tuple[int, str, int]:
        d = parse_release_date(b.get("release_date"))
        return (0 if d else 1, d.isoformat() if d else "9999-99-99", -int(b.get("match_score", 0)))

    scored_books.sort(key=sort_key)

    API_DIR.mkdir(parents=True, exist_ok=True)
    save_json(
        API_DIR / "upcoming.json",
        {
            "generated_at": now_iso,
            "count": len(scored_books),
            "email_threshold": taste_data.get("email_threshold", 85),
            "books": scored_books,
        },
    )
    save_json(API_DIR / "authors.json", authors_data)
    save_json(API_DIR / "honor-alerts.json", {"generated_at": now_iso, **ledger})
    save_json(API_DIR / "taste.json", taste_data)
    save_json(
        API_DIR / "digest-latest.json",
        {
            "generated_at": now_iso,
            "latest_run": runs_data["runs"][-1] if runs_data.get("runs") else None,
            # Award wins/nominations raised in the last week. The Tuesday email
            # leads with these whenever email_honor_alerts is true.
            "email_honor_alerts": bool(weekly_alerts),
            "honor_alerts": weekly_alerts,
            # Release-date slips/pull-ins recorded in the last 30 days.
            "release_changes": recent_release_changes(scored_books, today),
            "top_upcoming": sorted(scored_books, key=lambda b: -b["match_score"])[:10],
        },
    )

    (ROOT / "releases.ics").write_text(generate_ics(scored_books), encoding="utf-8")
    (ROOT / "feed.xml").write_text(generate_rss(scored_books, args.site_url, ledger["alerts"], recent_release_changes(scored_books, today)), encoding="utf-8")
    sync_markdown(authors_data, scored_books, runs_data)

    print(
        f"Built Perihelion feeds: {len(authors_data['authors'])} authors, "
        f"{len(scored_books)} books, {len(runs_data.get('runs', []))} runs."
    )
    for a in new_alerts:
        print(f"  Award alert: {a['headline']}")
    for c in date_changes:
        print(f"  Release date change: {c['title']} {c['from']} -> {c['to']}")


if __name__ == "__main__":
    main()
