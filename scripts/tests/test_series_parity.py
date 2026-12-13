"""H4: Python series detection (scan_brief.detect_series & co.) equals web/lib/series.ts,
and series_watch respects finales, planned sizes and detected series.

Fixture: scripts/tests/fixtures/series_ts.json, regenerate with
  cd web && npx vite-node ../scripts/tests/fixtures/gen_series_ts.ts
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pytest
from perihelion import scan_brief as SB

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "series_ts.json").read_text(encoding="utf-8"))
CASES = {c["name"]: c for c in FIXTURE["cases"]}
TODAY = date(2026, 12, 13)


@pytest.mark.parametrize("name", list(CASES))
def test_detect_series_matches_ts(name):
    c = CASES[name]
    for b in c["books"]:
        assert SB.detect_series(b, c["books"]) == c["detect"][b["id"]], b["id"]


@pytest.mark.parametrize("name", list(CASES))
def test_series_index_and_status_match_ts(name):
    c = CASES[name]
    got = [{"key": g["key"], "name": g["name"], "books": [b["id"] for b, _ in g["members"]]} for g in SB.series_index(c["books"])]
    assert got == c["index"]
    today = date.fromisoformat(c["today"])
    for key, want in c["status"].items():
        assert SB.series_status(key, c["books"], today) == want, key


def test_fixture_covers_every_cue_and_state():
    cues = {d["cue"] for c in FIXTURE["cases"] for d in c["detect"].values() if d}
    assert {"explicit", "numbered", "ordinal", "opening", "launches", "bracketed", "a-novel", "sequel"} <= cues
    states = {s["state"] for c in FIXTURE["cases"] for s in c["status"].values()}
    assert states == {"complete", "next-announced", "ongoing"}


def test_js_whitespace_and_ascii_word_rules():
    # JS \s includes U+00A0; JS \b is ASCII: "Book 5 in the X series" is a cue in both.
    s = SB.detect_series({"id": "x", "title": "T", "synopsis": "Book 5 in the Iron Sea series."})
    assert s and s["name"] == "Iron Sea" and s["number"] == 5 and s["confidence"] == SB.SERIES_CUES["numberedNoun"]
    assert SB.parse_series_number("2.5") == 2.5 and SB.parse_series_number("III") == 3 and SB.parse_series_number("twelve") == 12
    assert SB.parse_series_number("3") == 3 and isinstance(SB.parse_series_number("3"), int)


# ---- series_watch ---------------------------------------------------------------------


def scored(books):
    return [{"match_score": 50, "tier": "core", "author": "Ann Leckie", **b} for b in books]


def watch(books, today=TODAY):
    return {s["key"]: s for s in SB.series_watch(scored(books), [], today)}


def test_finished_trilogy_is_complete_not_look_for_4():
    """The H4 bug: a released trilogy used to say "look for #4"."""
    sw = watch([
        {"id": "t1", "title": "Ancillary Justice", "series": "Radch", "series_number": 1, "release_date": "2013-10-01", "synopsis": "Book 1 of the Radch trilogy.", "reading_status": "read"},
        {"id": "t2", "title": "Ancillary Sword", "series": "Radch", "series_number": 2, "release_date": "2014-10-07"},
        {"id": "t3", "title": "Ancillary Mercy", "series": "Radch", "series_number": 3, "release_date": "2015-10-06"},
    ])
    r = sw["radch"]
    assert r["state"] == "complete" and r["size"] == 3 and "look_for_number" not in r
    md = SB.render_markdown({**_empty_brief(), "series_watch": list(sw.values())})
    assert "look for an announcement of #4" not in md and "complete (3 of 3)" in md


def test_finale_by_cue_completes_the_series():
    sw = watch([
        {"id": "f2", "title": "Two", "series": "Sunflower", "series_number": 2, "release_date": "2026-06-01"},
        {"id": "f3", "title": "Three", "series": "Sunflower", "series_number": 3, "release_date": "2026-09-01", "synopsis": "The final book in the Sunflower Cycle."},
    ])
    assert sw["sunflower"]["state"] == "complete" and sw["sunflower"]["size"] == 3


def test_announced_finale_is_flagged_final():
    sw = watch([
        {"id": "q4", "title": "Four", "series": "Tyrant Philosophers", "series_number": 4, "release_date": "2025-02-01"},
        {"id": "q5", "title": "Five", "series": "Tyrant Philosophers", "series_number": 5, "release_date": "2027-02-09", "synopsis": "Book 5 and finale of the acclaimed Tyrant Philosophers quintet."},
    ])
    tp = sw["tyrant-philosophers"]
    assert tp["state"] == "next-announced" and tp["next"]["id"] == "q5" and tp["next"]["final"] and tp["size"] == 5


def test_planned_size_caps_the_next_number():
    # Duology #1 out, #2 known but undated: nothing beyond #2 to look for.
    sw = watch([
        {"id": "u1", "title": "One", "series": "Starless", "series_number": 1, "release_date": "2025-01-01", "synopsis": "Book 1 of the Starless duology."},
        {"id": "u2", "title": "Two", "series": "Starless", "series_number": 2, "release_date": "TBA"},
    ])
    s = sw["starless"]
    assert s["state"] == "watch" and s["look_for_number"] is None and s["finale_known"]
    # Size known and not reached: look for the next entry, "of N" in the Markdown.
    sw = watch([{"id": "u1", "title": "One", "series": "Starless", "series_number": 1, "release_date": "2025-01-01", "synopsis": "Book 1 of the Starless duology."}])
    assert sw["starless"]["look_for_number"] == 2 and not sw["starless"]["finale_known"]
    md = SB.render_markdown({**_empty_brief(), "series_watch": list(sw.values())})
    assert "#2 of 2" in md


def test_open_series_still_looks_for_next():
    sw = watch([{"id": "o1", "title": "One", "series": "Open Road", "series_number": 3, "release_date": "2025-01-01"}])
    assert sw["open-road"]["state"] == "watch" and sw["open-road"]["look_for_number"] == 4 and sw["open-road"].get("size") is None


def test_detected_series_are_grouped_like_the_app():
    """Books with no explicit series join a group by cue, and a "sequel to <title>" joins its predecessor."""
    sw = watch([
        {"id": "p1", "title": "Polostan", "synopsis": "Book 1 of the Bomb Light series.", "release_date": "2025-05-01", "reading_status": "read"},
        {"id": "p2", "title": "Fission", "synopsis": "The sequel to Polostan, set in 1950s Los Alamos.", "release_date": "2027-03-01"},
        {"id": "x", "title": "Standalone", "synopsis": "A standalone science fiction novel.", "release_date": "2027-01-01"},
    ])
    assert list(sw) == ["bomb-light"]
    bl = sw["bomb-light"]
    assert bl["books"] == ["p1", "p2"] and bl["source"] == "detected" and bl["confidence"] == 0.8
    assert bl["state"] == "next-announced" and bl["next"]["number"] == 2
    md = SB.render_markdown({**_empty_brief(), "series_watch": [bl]})
    assert "detected from blurbs, confidence 0.80" in md


def test_detected_and_explicit_share_a_group_with_the_explicit_name():
    sw = watch([
        {"id": "e1", "title": "One", "series": "Lantern", "series_number": 1, "release_date": "2025-01-01"},
        {"id": "e3", "title": "Lantern Three (Lantern #3)", "release_date": "2027-05-01"},
    ])
    s = sw["lantern"]
    assert s["books"] == ["e1", "e3"] and s["source"] == "explicit" and s["confidence"] == 0.9 and s["state"] == "next-announced"


def test_low_confidence_cues_never_make_a_group():
    sw = watch([{"id": "s", "title": "S", "synopsis": "Direct sequel to The Freeze-Frame Revolution.", "release_date": "2027-01-01"}])
    assert sw == {}


def test_state_order():
    sw = SB.series_watch(scored([
        {"id": "c1", "title": "C", "series": "Done", "series_number": 1, "release_date": "2020-01-01", "synopsis": "The final book in the Done series."},
        {"id": "a1", "title": "A", "series": "Ahead", "series_number": 2, "release_date": "2027-04-01"},
        {"id": "w1", "title": "W", "series": "Wait", "series_number": 1, "release_date": "2020-01-01"},
    ]), [], TODAY)
    assert [s["state"] for s in sw] == ["watch", "next-announced", "complete"]


def _empty_brief():
    b = SB.build_brief([], [{"id": "x", "name": "X", "tier": "core", "affinity": 5, "tags": []}], {"tag_weights": {"hard-sf": {"label": "Hard SF", "weight": 1.0}}, "feedback_history": []}, TODAY.isoformat())
    return b
