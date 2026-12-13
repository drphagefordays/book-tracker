"""build_feeds.track_release_dates / recent_release_changes (H4) and deterministic stamps (I9)."""

from __future__ import annotations

import datetime as dt
import shutil
from pathlib import Path

import build_feeds as BF

REPO = Path(__file__).resolve().parents[2]
D = dt.date.fromisoformat


def book(**kw):
    return {"id": "b1", "title": "Heavy Light", "author": "Peter F. Hamilton", "release_date": "2027-03-01", **kw}


# ---- track_release_dates --------------------------------------------------------------


def test_first_run_only_seeds_the_ledger():
    books, ledger = [book()], {}
    assert BF.track_release_dates(books, ledger, D("2026-12-01")) == []
    assert ledger == {"dates": {"b1": "2027-03-01"}}
    assert "release_history" not in books[0]


def test_slip_is_recorded_once_with_slip_days():
    ledger = {"dates": {"b1": "2027-03-01"}}
    books = [book(release_date="2027-04-15")]
    changes = BF.track_release_dates(books, ledger, D("2026-12-08"))
    assert changes == [{"book_id": "b1", "title": "Heavy Light", "author": "Peter F. Hamilton", "from": "2027-03-01", "to": "2027-04-15", "slip_days": 45, "changed_on": "2026-12-08"}]
    assert books[0]["release_history"] == [{"date": "2027-03-01", "changed_on": "2026-12-08"}]
    assert ledger["dates"]["b1"] == "2027-04-15"
    # Re-running with the same data changes nothing (idempotent).
    assert BF.track_release_dates(books, ledger, D("2026-12-15")) == []
    assert len(books[0]["release_history"]) == 1


def test_pull_in_and_partial_dates():
    ledger = {"dates": {"b1": "2027-06-01", "b2": "2027"}}
    books = [book(release_date="2027-05-20"), book(id="b2", release_date="2027-06")]
    by = {c["book_id"]: c for c in BF.track_release_dates(books, ledger, D("2026-12-08"))}
    assert by["b1"]["slip_days"] == -12  # moved up
    assert by["b2"]["slip_days"] is None  # partial dates: no day count
    assert by["b2"]["from"] == "2027" and by["b2"]["to"] == "2027-06"


def test_no_duplicate_history_entry_and_skips_undated():
    # The book already carries the old date as its last history entry (e.g. the app wrote it).
    ledger = {"dates": {"b1": "2027-03-01", "nodate": "2027-01-01"}}
    books = [book(release_date="2027-04-01", release_history=[{"date": "2027-03-01", "changed_on": "2026-12-01"}]), {"id": "nodate", "title": "X"}, {"title": "no id", "release_date": "2027-01-01"}]
    changes = BF.track_release_dates(books, ledger, D("2026-12-08"))
    assert [c["book_id"] for c in changes] == ["b1"]
    assert books[0]["release_history"] == [{"date": "2027-03-01", "changed_on": "2026-12-01"}]
    assert ledger["dates"]["nodate"] == "2027-01-01"  # an undated book keeps its last known date


def test_a_to_b_to_c_chain():
    ledger: dict = {}
    b = [book(release_date="2027-01-01")]
    BF.track_release_dates(b, ledger, D("2026-10-01"))
    b[0]["release_date"] = "2027-02-01"
    BF.track_release_dates(b, ledger, D("2026-11-01"))
    b[0]["release_date"] = "2027-03-01"
    BF.track_release_dates(b, ledger, D("2026-12-01"))
    assert b[0]["release_history"] == [{"date": "2027-01-01", "changed_on": "2026-11-01"}, {"date": "2027-02-01", "changed_on": "2026-12-01"}]


# ---- recent_release_changes -----------------------------------------------------------


def chained():
    return book(series="Commonwealth", url="https://x", release_date="2027-03-01", release_history=[
        {"date": "2027-01-01", "changed_on": "2026-10-01"},
        {"date": "2027-02-01", "changed_on": "2026-11-20"},
    ])


def test_recent_changes_window_and_to_dates():
    out = BF.recent_release_changes([chained()], D("2026-12-01"))
    # Only the change within 30 days; its "to" is the current date (the next entry's date otherwise).
    assert out == [{"book_id": "b1", "title": "Heavy Light", "author": "Peter F. Hamilton", "series": "Commonwealth", "from": "2027-02-01", "to": "2027-03-01", "slip_days": 28, "changed_on": "2026-11-20", "url": "https://x"}]
    wide = BF.recent_release_changes([chained()], D("2026-12-01"), days=90)
    assert [(c["from"], c["to"]) for c in wide] == [("2027-02-01", "2027-03-01"), ("2027-01-01", "2027-02-01")]
    assert wide[1]["slip_days"] == 31


def test_recent_changes_cutoff_is_inclusive_and_sorted():
    a = book(id="a", release_history=[{"date": "2027-01-01", "changed_on": "2026-11-01"}])  # exactly 30 days before
    b = book(id="b", release_history=[{"date": "2027-01-01", "changed_on": "2026-11-01"}])
    c = book(id="c", release_history=[{"date": "2027-01-01", "changed_on": "2026-10-31"}])  # 31 days: out
    out = BF.recent_release_changes([a, c, b], D("2026-12-01"))
    assert [x["book_id"] for x in out] == ["b", "a"]  # newest first, ties by id descending
    assert BF.recent_release_changes([book()], D("2026-12-01")) == []


def test_recent_changes_partial_dates_have_no_slip():
    out = BF.recent_release_changes([book(release_date="2027-05", release_history=[{"date": "2027", "changed_on": "2026-12-01"}])], D("2026-12-02"))
    assert out[0]["slip_days"] is None


# ---- I9: stamps from --today ----------------------------------------------------------


def test_feed_stamps_come_from_today():
    books = [book(prediction={"rating": 4.2, "sd": 0.6}, tier="core", release_date="2027-03-01")]
    ics = BF.generate_ics(books, D("2026-12-13"))
    assert "DTSTAMP:20261213T000000Z" in ics
    assert ics == BF.generate_ics(books, D("2026-12-13"))
    rss = BF.generate_rss(books, "https://site/", [{"key": "k", "alerted": "bad"}], [{"book_id": "b1", "changed_on": None}], D("2026-12-13"))
    assert "<lastBuildDate>Sun, 13 Dec 2026 00:00:00 +0000</lastBuildDate>" in rss
    # Unparseable alert/change dates fall back to the build day, not the clock.
    assert rss.count("Sun, 13 Dec 2026 09:00:00 +0000") == 2
    assert BF.stamp_iso(D("2026-12-13")) == "2026-12-13T00:00:00+00:00"


def test_later_stamp_never_moves_backwards():
    s = BF.stamp_iso(D("2026-12-13"))
    assert BF.later_stamp("2026-12-13T14:00:00+01:00", s) == "2026-12-13T14:00:00+01:00"
    assert BF.later_stamp("2026-12-01T10:00:00+01:00", s) == s
    assert BF.later_stamp("", s) == s and BF.later_stamp(None, s) == s
    assert BF.later_stamp("2026-12-14T00:00:00Z", s) == "2026-12-14T00:00:00Z"


def _build(root: Path, monkeypatch, today: str) -> None:
    shutil.copytree(REPO / "data" / "fixtures" / "snapshot", root / "data", ignore=shutil.ignore_patterns("fixtures"))
    monkeypatch.setattr(BF, "ROOT", root)
    monkeypatch.setattr(BF, "DATA_DIR", root / "data")
    monkeypatch.setattr(BF, "API_DIR", root / "api")
    BF.main(["--today", today])


def test_whole_build_is_byte_reproducible(tmp_path, monkeypatch):
    """I9: same data + --today → identical bytes in every file the build writes."""
    a, b = tmp_path / "a", tmp_path / "b"
    _build(a, monkeypatch, "2026-12-13")
    _build(b, monkeypatch, "2026-12-13")
    files = sorted(p.relative_to(a) for p in a.rglob("*") if p.is_file())
    assert any(str(p) == "feed.xml" for p in files) and any(str(p) == "releases.ics" for p in files)
    for rel in files:
        assert (a / rel).read_bytes() == (b / rel).read_bytes(), rel
    up = (a / "api" / "upcoming.json").read_text(encoding="utf-8")
    assert '"generated_at": "2026-12-13T00:00:00+00:00"' in up
