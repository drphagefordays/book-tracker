"""Recall check (scripts/recall_check.py, B6): matching, scope, Wilson interval, output file."""

from __future__ import annotations

import json
import math

import pytest
import recall_check as RC

AUTHORS = [
    {"id": "ann-core", "name": "Ann Core", "tier": "core", "aliases": ["A. J. Core"]},
    {"id": "bo-watch", "name": "Bo Watch", "tier": "watchlist"},
    {"id": "mo-muted", "name": "Mo Muted", "tier": "muted"},
]
BOOKS = [
    {"id": "s1", "title": "The Long Orbit: A Novel", "author": "Ann Core", "author_id": "ann-core", "isbn13": "978-0-00-000001-3"},
    {"id": "w1", "title": "Wet & Wild", "author": "Bo Watch", "author_id": "bo-watch"},
]
CANDIDATES = {"authors": [{"id": "zed-new", "tracked": False}]}


def test_wilson_interval_matches_textbook_values():
    lo, hi = RC.wilson_interval(7, 10)
    # Brown, Cai & DasGupta 2001 Table / any Wilson calculator: 7/10 → [0.3968, 0.8922].
    assert (round(lo, 4), round(hi, 4)) == (0.3968, 0.8922)
    assert RC.wilson_interval(0, 0) == (0.0, 1.0)
    lo, hi = RC.wilson_interval(0, 5)
    assert lo == 0.0 and 0 < hi < 0.5
    lo, hi = RC.wilson_interval(20, 20)
    assert hi == pytest.approx(1.0) and lo > 0.8


def test_norm_helpers():
    assert RC.norm_isbn("0-306-40615-2") == "9780306406157"  # ISBN-10 → 13
    assert RC.norm_isbn("978-0-306-40615-7") == "9780306406157"
    assert RC.norm_isbn("n/a") is None
    assert RC.title_keys("The Long Orbit: A Novel") == {"long orbit a novel", "long orbit"}
    assert RC.norm_text("Wet & Wíld!") == "wet and wild"


def test_check_matches_by_isbn_then_title_within_scope():
    reference = [
        {"title": "Totally Different Title", "author": "Ann Core", "isbn13": "9780000000013"},  # isbn hit
        {"title": "Long Orbit", "author": "A. J. Core"},  # alias + main title hit
        {"title": "Wet and Wild", "author": "Bo Watch", "release_date": "2027-02"},  # & ≈ and
        {"title": "Missing Book", "author": "Bo Watch", "release_date": "2027-01-10"},
        {"title": "Candidate Debut", "author": "Zed New", "release_date": "2027-03-01"},  # candidate author: in scope
        {"title": "Muted", "author": "Mo Muted"},  # muted: out of scope
        {"title": "Stranger", "author": "Nobody Known"},  # out of scope
    ]
    out = RC.check(reference, BOOKS, AUTHORS, CANDIDATES)
    assert (out["n"], out["hits"], out["out_of_scope"]) == (5, 3, 2)
    assert out["matched_by"] == {"isbn": 1, "title": 2}
    assert out["recall"] == 0.6
    lo, hi = RC.wilson_interval(3, 5)
    assert out["wilson95"] == [round(lo, 4), round(hi, 4)]
    assert [m["title"] for m in out["misses"]] == ["Missing Book", "Candidate Debut"]  # by release date


def test_run_writes_api_recall_json_deterministically(tmp_path):
    (tmp_path / "data" / "reference").mkdir(parents=True)
    (tmp_path / "data" / "books.json").write_text(json.dumps({"books": BOOKS}))
    (tmp_path / "data" / "authors.json").write_text(json.dumps({"authors": AUTHORS}))
    (tmp_path / "data" / "candidates.json").write_text(json.dumps(CANDIDATES))
    assert RC.main(["--root", str(tmp_path), "--today", "2026-12-12"]) == 1  # no reference yet
    (tmp_path / "data" / "reference" / "forthcoming.csv").write_text(
        "Title,Author,Release_Date,ISBN13\nLong Orbit,Ann Core,2027-01-01,\nNope,Bo Watch,2027-02-01,\n", encoding="utf-8"
    )
    assert RC.main(["--root", str(tmp_path), "--today", "2026-12-12"]) == 0
    path = tmp_path / "api" / "recall.json"
    first = path.read_text(encoding="utf-8")
    out = json.loads(first)
    assert out["generated"] == "2026-12-12" and out["reference"] == "data/reference/forthcoming.csv"
    assert (out["n"], out["hits"], out["recall"]) == (2, 1, 0.5)
    assert out["misses"] == [{"title": "Nope", "author": "Bo Watch", "release_date": "2027-02-01", "isbn13": None}]
    assert all(0 <= x <= 1 for x in out["wilson95"]) and not math.isnan(out["wilson95"][0])
    RC.main(["--root", str(tmp_path), "--today", "2026-12-12"])
    assert path.read_text(encoding="utf-8") == first


def test_json_reference_is_accepted(tmp_path):
    ref = tmp_path / "forthcoming.json"
    ref.write_text(json.dumps({"books": [{"title": "Wet & Wild", "author": "Bo Watch"}, {"title": "", "author": "x"}]}))
    assert RC.read_reference(ref) == [{"title": "Wet & Wild", "author": "Bo Watch"}]
