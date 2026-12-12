"""Scan brief (scripts/perihelion/scan_brief.py): deterministic, grounded in the posterior."""

from __future__ import annotations

import copy
import json
import math
from datetime import date
from pathlib import Path

import pytest
from perihelion import model as M
from perihelion import scan_brief as SB

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = json.loads((ROOT / "data" / "fixtures" / "model_golden.json").read_text(encoding="utf-8"))["inputs"]
TODAY = "2026-12-12"


def catalogue():
    authors = [
        {"id": "ann-core", "name": "Ann Core", "tier": "core", "affinity": 5, "tags": ["space-opera", "hard-sf"], "aliases": ["A. Core"], "wikidata": "Q1"},
        {"id": "bo-watch", "name": "Bo Watch", "tier": "watchlist", "affinity": 4, "tags": ["climate-sf"]},
        {"id": "mo-muted", "name": "Mo Muted", "tier": "muted", "affinity": 1, "tags": []},
    ]
    taste = {
        "email_threshold": 73,
        "tag_weights": {k: {"label": k.title(), "weight": 1.0} for k in ("space-opera", "hard-sf", "climate-sf", "first-contact")},
        "award_boosts": {"Hugo": 8},
        "feedback_history": [],
    }
    full = {"pages": 300, "isbn": "9780000000000", "synopsis": "x" * 80, "tags": ["space-opera"], "cover_url": "https://c/1.jpg", "last_reported": "2026-12-08"}
    books = [
        {"id": "s1", "title": "Saga One", "author": "Ann Core", "author_id": "ann-core", "series": "Saga", "series_number": 1, "release_date": "2024-05-01", "status": "Released", "reading_status": "read", **full},
        {"id": "s3", "title": "Saga Three", "author": "Ann Core", "author_id": "ann-core", "series": "Saga", "series_number": 3, "release_date": "2026-11-01", "status": "Recent (90d)", **full},
        {"id": "w1", "title": "Wet Two", "author": "Bo Watch", "author_id": "bo-watch", "series": "Wet", "series_number": 2, "release_date": "2027-03-01", "status": "New Announcement", **full},
        {"id": "late", "title": "Late Book", "author": "Bo Watch", "author_id": "bo-watch", "release_date": "2026-12-01", "status": "New Announcement", **full, "last_reported": "2026-10-01"},
        {"id": "vague", "title": "Vague", "author": "Bo Watch", "author_id": "bo-watch", "release_date": "2027-04", "status": "New Announcement", "tags": [], "synopsis": "short", "last_reported": "2026-12-08"},
        {"id": "far", "title": "Far", "author": "Ann Core", "author_id": "ann-core", "release_date": "2028", "status": "New Announcement", **full},
        {"id": "m1", "title": "Muted Book", "author": "Mo Muted", "author_id": "mo-muted", "release_date": "2026-12-01", "status": "New Announcement", "tags": []},
        {"id": "hugo-nom", "title": "Nominee", "author": "Ann Core", "author_id": "ann-core", "release_date": "2026-03-01", "status": "Released", "honors": [{"award": "bsfa", "result": "nominated", "stage": "longlist", "year": 2026}], **full},
    ]
    return books, authors, taste


def brief(books=None, authors=None, taste=None, today=TODAY):
    b, a, t = catalogue()
    return SB.build_brief(books or b, authors or a, taste or t, today)


def test_is_deterministic_and_json_serialisable():
    one, two = brief(), brief()
    assert json.dumps(one, sort_keys=True) == json.dumps(two, sort_keys=True)
    assert SB.render_markdown(one) == SB.render_markdown(two)


def test_data_gaps():
    g = brief()["data_gaps"]
    by = {x["id"]: x["missing"] for x in g["books"]}
    assert by["vague"] == ["pages", "isbn", "synopsis", "tags", "cover"]
    assert "s1" not in by and "m1" not in by  # complete; muted excluded
    assert {x["id"]: x["missing"] for x in g["authors"]} == {"bo-watch": ["aliases", "wikidata"]}
    assert g["counts"]["tags"] == 1 and g["counts"]["author_wikidata"] == 1
    assert SB.book_missing({"isbn13": "978", "pages": 1, "synopsis": "y" * 60, "tags": ["a"], "cover_url": "u"}) == []


def test_information_formula_and_prior_tie():
    out = brief()["look_for"]
    bits = {s["tag"]: s["bits"] for s in out["subgenres"]}
    want = 0.5 * math.log2(1 + (M.PRIOR_SD["bias"] ** 2 + M.PRIOR_SD["tag"] ** 2) / M.NOISE["rating"] ** 2)
    # No ratings or signals in the catalogue: every subgenre ties at the prior value.
    assert all(v == pytest.approx(want, abs=1e-4) for v in bits.values())
    # Tie broken by fewest catalogue books carrying the tag, then key.
    order = [(s["catalogue_books"], s["tag"]) for s in out["subgenres"]]
    assert order == sorted(order)
    assert "mo-muted" not in [x["id"] for x in out["authors"]]


def test_ratings_shrink_information_where_evidence_landed():
    books, a, t = catalogue()
    books = copy.deepcopy(books)
    for bk in books:
        if bk["id"] in ("s1", "s3", "hugo-nom", "far"):
            bk["rating"] = 4.5  # four space-opera ratings
    out = SB.build_brief(books, a, t, TODAY)["look_for"]
    bits = {s["tag"]: s["bits"] for s in out["subgenres"]}
    assert bits["first-contact"] > bits["space-opera"]
    assert bits["space-opera"] == min(bits.values())


def test_award_season_window_and_nominees():
    seasons = brief(today="2026-12-12")["award_season"]
    keys = [s["key"] for s in seasons]
    assert "bsfa" in keys
    bsfa = next(s for s in seasons if s["key"] == "bsfa")
    assert [n["id"] for n in bsfa["tracked_nominees"]] == ["hugo-nom"]
    for s in seasons:
        for e in s["events"]:
            assert "2026-12" <= e["month"] <= "2027-01"


def test_stale_reasons():
    st = {s["id"]: s["reasons"] for s in brief()["stale"]}
    assert any("not re-reported for 72 days" in r for r in st["late"])
    assert any("status is still 'New Announcement'" in r for r in st["late"])
    assert st["vague"] == ["only a partial release date (2027-04)"]
    assert "far" not in st  # partial, but more than 180 days out
    assert "m1" not in st  # muted
    assert "s1" not in st  # released long ago: out of the watch window


def test_series_watch():
    sw = {s["key"]: s for s in brief()["series_watch"]}
    saga = sw["saga"]
    assert saga["state"] == "watch" and saga["look_for_number"] == 4
    assert saga["missing_numbers"] == [2] and saga["finished"] == 1 and saga["engaged"]
    wet = sw["wet"]
    assert wet["state"] == "next-announced" and wet["next"]["id"] == "w1"
    assert wet["missing_numbers"] == [1]
    assert list(sw) == ["saga", "wet"]  # watch before announced


def test_period_bounds_and_is_released():
    assert SB.period_bounds("2027-02") == (date(2027, 2, 1), date(2027, 2, 28))
    assert SB.period_bounds("2026-12") == (date(2026, 12, 1), date(2026, 12, 31))
    assert SB.period_bounds("soon") is None
    assert SB.is_released("2026-12", date(2026, 12, 30)) is False
    assert SB.is_released("2026-12", date(2026, 12, 31)) is True


def test_golden_inputs_and_written_files(tmp_path):
    out = SB.build_brief(GOLDEN["books"], GOLDEN["authors"], GOLDEN["taste"], GOLDEN["today"])
    assert out["model"]["events"] > 0
    SB.write_brief(out, tmp_path / "api", tmp_path / "data")
    assert json.loads((tmp_path / "api" / "scan-brief.json").read_text())["today"] == GOLDEN["today"]
    md = (tmp_path / "data" / "scan-brief.md").read_text()
    assert md.startswith(f"# Scan brief — {GOLDEN['today']}")


def test_cli_with_today(tmp_path):
    (tmp_path / "data").mkdir()
    b, a, t = catalogue()
    for name, payload in (("books.json", {"books": b}), ("authors.json", {"authors": a}), ("taste.json", t)):
        (tmp_path / "data" / name).write_text(json.dumps(payload))
    SB.main(["--today", TODAY, "--root", str(tmp_path)])
    first = (tmp_path / "api" / "scan-brief.json").read_text()
    SB.main(["--today", TODAY, "--root", str(tmp_path)])
    assert (tmp_path / "api" / "scan-brief.json").read_text() == first
