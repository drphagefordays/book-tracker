#!/usr/bin/env python3
"""
Perihelion — Sci-Fi Book Radar: the weekly build.

Zero-dependency. Scores books with the Bayesian preference model
(scripts/perihelion/feeds.py → model.py, the mirror of web/lib/scoring.ts
scoreBooks), applies email reply commands as feedback events, tracks
release-date changes and award alerts, writes the static JSON API, iCal and
RSS feeds, Markdown views, and the scan brief (scripts/perihelion/scan_brief.py).

    python scripts/build_feeds.py [--today YYYY-MM-DD] [--apply-feedback "promote Martha Wells"]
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
from award_catalog import BY_KEY as AWARD_BY_KEY
from award_catalog import honor_alert_aliases, honor_alert_key, honor_title, stage_label
from perihelion import feeds, scan_brief, schema
from perihelion.feeds import (
    apply_feedback_command,
    score_books,
)

ROOT = Path(__file__).resolve().parent.parent
HONOR_ALERT_WINDOW_DAYS = 7  # the digest is weekly
DATA_DIR = ROOT / "data"
API_DIR = ROOT / "api"


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")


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


def slip_days(old: str | None, new: str | None) -> int | None:
    """Days a release date moved (> 0 slipped, < 0 moved up), or None unless both are full dates.

    A partial date ("2027", "2027-05") is a period, not a day: "2027" → "2027-06-15"
    is a refinement, not a 165-day slip. Mirrors web/lib/follows.ts dateAlertKind,
    which calls such a change "dated" rather than slipped/moved-up.
    """
    if not (isinstance(old, str) and isinstance(new, str) and len(old.strip()) >= 10 and len(new.strip()) >= 10):
        return None
    a, b = parse_release_date(old.strip()[:10]), parse_release_date(new.strip()[:10])
    return (b - a).days if a and b else None


def update_honor_alerts(
    books: list[dict[str, Any]],
    ledger: dict[str, Any],
    today: dt.date,
) -> list[dict[str, Any]]:
    """Add an alert for every honor (at its current step) not yet in the ledger.

    Muted authors and dismissed books are skipped. Keys are
    award_catalog.honor_alert_key: a nominee that later wins, or a longlisted
    book that reaches the shortlist, gets a second alert. An honor counts as
    alerted if any of honor_alert_aliases is in the ledger (e.g. the year-less
    key, when the year was filled in later). Mirrors collectHonorAlerts +
    unseenHonorAlerts in web/lib/honors.ts. Returns the alerts added this run.
    """
    alerts = ledger.setdefault("alerts", [])
    # Ledgers written before honor_alert_key stored longlist alerts under the
    # stage-less key; rename them so that key is free for the shortlist alert.
    for a in alerts:
        if a.get("result") == "nominated" and a.get("stage") == "longlist" and not a.get("key", "").endswith("|longlist"):
            a["key"] = a.get("key", "") + "|longlist"
    known = {a["key"] for a in alerts}
    added: list[dict[str, Any]] = []
    for b in books:
        if b.get("tier") == "muted" or b.get("user_signal") == "dismissed":
            continue
        if schema.is_backlist(b):
            continue  # plan B7: a backlist book's ballots are old news (honors.ts collectHonorAlerts)
        for h in b.get("honors") or []:
            key = honor_alert_key(b["id"], h)
            if any(k in known for k in honor_alert_aliases(b["id"], h)):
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
        if not bid or not new or schema.is_backlist(b):
            continue  # backlist books (plan B7) are published: no date to watch
        old = seen.get(bid)
        if old and old != new:
            history = b.setdefault("release_history", [])
            if not history or history[-1].get("date") != old:
                history.append({"date": old, "changed_on": today.isoformat()})
            changes.append(
                {
                    "book_id": bid,
                    "title": b.get("title", ""),
                    "author": b.get("author", ""),
                    "from": old,
                    "to": new,
                    "slip_days": slip_days(old, new),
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
            out.append(
                {
                    "book_id": b.get("id"),
                    "title": b.get("title", ""),
                    "author": b.get("author", ""),
                    "series": b.get("series"),
                    "from": h.get("date"),
                    "to": to,
                    "slip_days": slip_days(h.get("date"), to),
                    "changed_on": h.get("changed_on"),
                    "url": b.get("url"),
                }
            )
    out.sort(key=lambda c: (c.get("changed_on") or "", c.get("book_id") or ""), reverse=True)
    return out


def recent_honor_alerts(ledger: dict[str, Any], today: dt.date) -> list[dict[str, Any]]:
    cutoff = (today - dt.timedelta(days=HONOR_ALERT_WINDOW_DAYS)).isoformat()
    return [a for a in ledger.get("alerts", []) if a.get("alerted", "") >= cutoff]


def build_stamp(today: dt.date) -> dt.datetime:
    """I9: every timestamp a build writes is derived from --today, never the clock.

    00:00 UTC of the build date, so the same data + --today give byte-identical
    feeds and JSON (replayable, diffable runs). RFC 5545 §3.8.7.2 only needs
    DTSTAMP to be a UTC date-time; RSS 2.0 pubDate/lastBuildDate any RFC 822
    date. The cost is that two builds on one day carry the same stamp.
    """
    return dt.datetime.combine(today, dt.time(0, 0), dt.timezone.utc)


def stamp_iso(today: dt.date) -> str:
    """`generated_at` / `updated_at` value for a build on ``today`` (I9)."""
    return build_stamp(today).isoformat(timespec="seconds")


def later_stamp(previous: Any, stamp: str) -> str:
    """The later of a file's existing ``updated_at`` and ``stamp``.

    A clock-stamped value from the app (e.g. 14:00 local on the build day)
    must not move backwards to the build's 00:00 UTC stamp: web/lib/merge.ts
    keeps the later ``updated_at`` (laterIso), and posterior.ts uses its day
    as the fallback event date. Unparseable or missing → ``stamp``.
    """
    try:
        prev = dt.datetime.fromisoformat(str(previous).replace("Z", "+00:00"))
        if prev.tzinfo is None:
            prev = prev.replace(tzinfo=dt.timezone.utc)
    except ValueError:
        return stamp
    return str(previous) if prev > dt.datetime.fromisoformat(stamp) else stamp


def _rfc822(when: dt.datetime) -> str:
    return when.strftime("%a, %d %b %Y %H:%M:%S +0000")


def generate_ics(books: list[dict[str, Any]], today: dt.date | None = None) -> str:
    """iCal feed. ``today`` (the build date) sets DTSTAMP (I9); None keeps the clock for old callers."""
    when = build_stamp(today) if today else dt.datetime.now(dt.timezone.utc)
    now_stamp = when.strftime("%Y%m%dT%H%M%SZ")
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
            f"Predicted: {feeds.format_prediction(b.get('prediction'))} ({b.get('tier', 'discovered').upper()})",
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
    today: dt.date | None = None,
) -> str:
    """RSS feed. ``today`` (the build date) sets lastBuildDate and book pubDates (I9); None keeps the clock."""
    build = build_stamp(today) if today else dt.datetime.now(dt.timezone.utc)
    build_day = build.date()
    now_rfc822 = _rfc822(build)
    items_xml: list[str] = []
    # Award alerts first, dated when they were raised, so feed readers notify.
    for a in (honor_alerts or [])[:20]:
        when = parse_release_date(a.get("alerted")) or build_day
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
        when = parse_release_date(c.get("changed_on")) or build_day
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
            f"Predicted: {feeds.format_prediction(b.get('prediction'))} | Tier: {b.get('tier', 'discovered')} | "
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
    backlist_books: list[dict[str, Any]] | None = None,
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

    (ROOT / "authors.md").write_text("\n".join(md_lines) + "\n", encoding="utf-8", newline="\n")

    seen_lines = [
        "# Seen Books & Run Log",
        "",
        "Automatically synced from `data/books.json` and `data/runs.json`.",
        "",
        "## Tracked Upcoming Books",
        "",
        "| Predicted | Tier | Author | Title | Release Date | Status | Honors | Last Reported | Source |",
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
            f"| {feeds.format_prediction(b.get('prediction'))} | {b.get('tier', '')} | {b.get('author', '')} | "
            f"{b.get('title', '')} | {b.get('release_date', 'TBA')} | {b.get('status', '')} | {honors} | "
            f"{b.get('last_reported', '—')} | {url} |"
        )

    if backlist_books:
        seen_lines.extend(
            [
                "",
                "## Backlist for Calibration",
                "",
                "Published in the last year; added by `scripts/enrich.py --backlist` so the deck can ask whether you read them.",
                "",
                "| Predicted | Author | Title | Published | Source |",
                "| --- | --- | --- | --- | --- |",
            ]
        )
        for b in sorted(backlist_books, key=lambda b: (b.get("release_date", ""), b.get("id", "")), reverse=True):
            url = f"[Link]({b['url']})" if b.get("url") else "—"
            seen_lines.append(
                f"| {feeds.format_prediction(b.get('prediction'))} | {b.get('author', '')} | {b.get('title', '')} | "
                f"{b.get('release_date', '')} | {url} |"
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

    (ROOT / "seen_books.md").write_text("\n".join(seen_lines) + "\n", encoding="utf-8", newline="\n")


def _plain(x: float) -> float | int:
    return int(x) if float(x).is_integer() else x


def apply_feedback_commands(
    commands: list[str],
    books_data: dict[str, Any],
    authors_data: dict[str, Any],
    taste_data: dict[str, Any],
    today_iso: str,
    themes_data: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Apply email reply commands in order (feeds.apply_feedback_command); returns each result."""
    return [apply_feedback_command(cmd, authors_data, taste_data, today_iso, books_data, themes_data) for cmd in commands]


def sort_for_feeds(scored_books: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Soonest valid release date first, then highest match score, then id (a total order)."""

    def key(b: dict[str, Any]) -> tuple[int, str, int, str]:
        d = parse_release_date(b.get("release_date"))
        return (0 if d else 1, d.isoformat() if d else "9999-99-99", -int(b.get("match_score", 0)), b.get("id", ""))

    return sorted(scored_books, key=key)


def build_scored(
    books_data: dict[str, Any],
    authors_data: dict[str, Any],
    taste_data: dict[str, Any],
    today_iso: str,
    embedding_basis: dict[str, Any] | None = None,
    themes_data: dict[str, Any] | None = None,
) -> tuple[feeds.ScanModel, list[dict[str, Any]]]:
    """Score every book with the preference model (identical to TS scoreBooks).

    The saved posterior (taste.json `model`) is used only when its fingerprint
    matches the replay of data/*.json (feeds.scan_model, A2).
    """
    books = books_data.get("books", [])
    authors = authors_data.get("authors", [])
    model = feeds.scan_model(books, authors, taste_data, today_iso, embedding_basis=embedding_basis, themes=themes_data)
    return model, score_books(books, authors, taste_data, today_iso, model)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Build Perihelion static API, feeds, and Markdown views.")
    parser.add_argument(
        "--apply-feedback",
        action="append",
        default=[],
        help="Email reply command: promote|watch|add|mute <Author>, boost|dismiss <Book>, tune <subgenre> <weight>, "
        "theme accept|reject <theme>, theme rename <theme> to <label>, theme merge <theme> into <theme>",
    )
    parser.add_argument(
        "--site-url",
        default="https://drphagefordays.github.io/book-tracker/",
        help="Canonical GitHub Pages URL for RSS metadata",
    )
    parser.add_argument("--today", default=None, help="ISO date to build for (default: today). Makes runs replayable.")
    args = parser.parse_args(argv)

    today = dt.date.fromisoformat(args.today) if args.today else dt.date.today()  # noqa: DTZ011 (reader-local date)
    today_iso = today.isoformat()
    now_iso = stamp_iso(today)  # I9: from --today, never the clock (byte-reproducible builds)

    # B4: validate and migrate every data file before anything is applied or written
    # (scripts/perihelion/schema.py mirrors web/lib/schema.ts); bad scanner edits fail here.
    try:
        loaded = schema.load_data_dir(DATA_DIR)
    except schema.SchemaError as err:
        print(err, file=sys.stderr)
        sys.exit(1)
    authors_data, taste_data, books_data, runs_data = (loaded[k] for k in ("authors", "taste", "books", "runs"))
    themes_data = loaded.get("themes")  # data/themes.json (optional, plan F)

    if args.apply_feedback:
        results = apply_feedback_commands(args.apply_feedback, books_data, authors_data, taste_data, today_iso, themes_data)
        for r in results:
            print(r["message"])
        if any(r["status"] == "applied" for r in results):
            for d in (authors_data, taste_data, books_data):
                d["updated_at"] = later_stamp(d.get("updated_at"), now_iso)
            save_json(DATA_DIR / "authors.json", authors_data)
            save_json(DATA_DIR / "taste.json", taste_data)
            save_json(DATA_DIR / "books.json", books_data)

    dates_path = DATA_DIR / "release_dates.json"
    dates_ledger = load_json(dates_path) if dates_path.exists() else {"schema_version": 1, "dates": {}}
    date_changes = track_release_dates(books_data.get("books", []), dates_ledger, today)
    save_json(dates_path, dates_ledger)
    if date_changes:
        books_data["updated_at"] = later_stamp(books_data.get("updated_at"), now_iso)
        save_json(DATA_DIR / "books.json", books_data)

    # Optional enrichment outputs (candidates, forthcoming sweep, embedding basis) and the last recall check.
    extras = scan_brief.load_extras(ROOT)
    extras["themes"] = themes_data
    model, scored_books = build_scored(books_data, authors_data, taste_data, today_iso, extras["embedding_basis"], themes_data)

    ledger_path = DATA_DIR / "honor_alerts.json"
    ledger = load_json(ledger_path) if ledger_path.exists() else {"schema_version": 1, "alerts": []}
    new_alerts = update_honor_alerts(scored_books, ledger, today)
    save_json(ledger_path, ledger)
    weekly_alerts = recent_honor_alerts(ledger, today)
    alerted_ids = {a["book_id"] for a in weekly_alerts}
    for b in scored_books:
        # Ledger flag for the digest. triggers_email stays exactly the TS rule
        # (which already fires for honors detected in the last 7 days).
        b["honor_alert"] = b["id"] in alerted_ids

    scored_books = sort_for_feeds(scored_books)
    # Plan B7: backlist books (origin "backlist") are calibration material, not
    # releases. They stay out of upcoming.json, the digest, iCal, RSS and the
    # "Tracked Upcoming Books" table; seen_books.md lists them separately.
    backlist_books = [b for b in scored_books if schema.is_backlist(b)]
    scored_books = [b for b in scored_books if not schema.is_backlist(b)]
    # source "saved" only on a fingerprint match; reason says why (feeds.SAVED_MODEL_REASONS).
    model_info = model.info()

    API_DIR.mkdir(parents=True, exist_ok=True)
    save_json(
        API_DIR / "upcoming.json",
        {
            "generated_at": now_iso,
            "today": today_iso,
            "count": len(scored_books),
            "backlist_count": len(backlist_books),
            "email_threshold": _plain(feeds.email_threshold(taste_data)),
            "model": model_info,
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
            "today": today_iso,
            "latest_run": runs_data["runs"][-1] if runs_data.get("runs") else None,
            # Award wins/nominations raised in the last week. The Tuesday email
            # leads with these whenever email_honor_alerts is true.
            "email_honor_alerts": bool(weekly_alerts),
            "honor_alerts": weekly_alerts,
            # Release-date slips/pull-ins recorded in the last 30 days.
            "release_changes": recent_release_changes(scored_books, today),
            "model": model_info,
            # Sorted by match_score (internal); the email shows prediction_text
            # ("4.2★ ± 0.6", feeds.format_prediction), never the 0–100 score (G1).
            "top_upcoming": [
                {**b, "prediction_text": feeds.format_prediction(b.get("prediction"))}
                for b in sorted(scored_books, key=lambda b: (-b["match_score"], b["id"]))[:10]
            ],
        },
    )

    brief = scan_brief.build_brief(
        books_data.get("books", []), authors_data.get("authors", []), taste_data, today_iso, model=model, scored=scored_books + backlist_books, extras=extras
    )
    scan_brief.write_brief(brief, API_DIR, DATA_DIR)

    (ROOT / "releases.ics").write_text(generate_ics(scored_books, today), encoding="utf-8", newline="\n")
    (ROOT / "feed.xml").write_text(generate_rss(scored_books, args.site_url, ledger["alerts"], recent_release_changes(scored_books, today), today), encoding="utf-8", newline="\n")
    sync_markdown(authors_data, scored_books, runs_data, backlist_books)

    print(
        f"Built Perihelion feeds: {len(authors_data['authors'])} authors, "
        f"{len(scored_books)} books, {len(runs_data.get('runs', []))} runs; model {model.source} "
        f"({model.reason}, {model.post.events} events); scan brief written."
    )
    for a in new_alerts:
        print(f"  Award alert: {a['headline']}")
    for c in date_changes:
        print(f"  Release date change: {c['title']} {c['from']} -> {c['to']}")


if __name__ == "__main__":
    main()
