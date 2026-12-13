"""Scan brief (scripts/perihelion/scan_brief.py): deterministic, grounded in the posterior."""

from __future__ import annotations

import copy
import json
import math
from datetime import date, timedelta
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


def test_triage_bits_is_ordinal_mutual_information():
    """triage_bits = H[E P(Y|u)] − E H[P(Y|u)], checked against a seeded Monte Carlo estimate."""
    rand = M.mulberry32(7)
    for m, v in ((0.0, 0.1525), (0.6, 0.5), (-1.0, 0.05)):
        s2 = M.NOISE["triage"] ** 2
        marginal = SB._triage_probs(m, s2 + v)
        n, cond = 20000, 0.0
        for _ in range(n):
            cond += SB._h(SB._triage_probs(m + math.sqrt(v) * M.gaussian(rand), s2))
        want = SB._h(marginal) - cond / n
        assert SB.triage_bits(m, v) == pytest.approx(want, abs=3e-3)
    assert SB.triage_bits(0.0, 0.0) == 0.0
    # Less than the Gaussian proxy ½log₂(1 + v/s²) at the prior: a 3-way answer carries less than a real-valued one.
    assert SB.triage_bits(0.0, 0.1525) < 0.5 * math.log2(1 + 0.1525)
    # Far from the cuts the answer is nearly certain and teaches little.
    assert SB.triage_bits(3.0, 0.1525) < SB.triage_bits(0.05, 0.1525) / 5


def test_look_for_lists_every_subgenre_with_probe_stats():
    _, _, t = catalogue()
    out = brief()["look_for"]
    assert out["week"] == "2026-W50" and out["seed"] == "brief:2026-W50" and out["bits"] == "triage-ordinal-probit"
    assert sorted(s["tag"] for s in out["subgenres"]) == sorted(t["tag_weights"])
    draws = [s["draw"] for s in out["subgenres"]]
    assert draws == sorted(draws, reverse=True)
    sd = math.sqrt(M.PRIOR_SD["bias"] ** 2 + M.PRIOR_SD["tag"] ** 2)
    for s in out["subgenres"]:
        assert s["utility_sd"] == pytest.approx(sd, abs=1e-4)  # no events: prior sd of bias + tag
        assert s["bits"] == pytest.approx(SB.triage_bits(s["utility"], sd * sd), abs=1e-4)
        assert 0 < s["p_like"] < 1
    assert "mo-muted" not in [x["id"] for x in out["authors"]]


def test_thompson_draw_is_deterministic_per_week():
    b, a, t = catalogue()
    one = SB.build_brief(b, a, t, "2026-12-07")["look_for"]  # Monday of W50
    two = SB.build_brief(b, a, t, "2026-12-13")["look_for"]  # Sunday of W50
    assert one == two
    weeks = {tuple(s["tag"] for s in SB.build_brief(b, a, t, d)["look_for"]["subgenres"]) for d in ("2026-12-14", "2026-12-21", "2026-12-28", "2027-01-04")}
    assert len(weeks) > 1  # a fresh draw each week


def test_shipped_prior_favours_hard_sf_and_space_opera_over_cozy():
    """B1: with data/*.json (no events) the draw follows the sliders most weeks.

    Prior tag means are TAG_SCALE·(slider − mean slider), sd 0.25 each, so
    P(w̃_hard > w̃_cozy) = Φ(0.5·(1.40 − 0.95)/(0.25·√2)) ≈ 0.74 and
    P(w̃_space > w̃_cozy) = Φ(0.5·0.40/0.354) ≈ 0.71: over 52 weeks we expect
    ~0.74 and ~0.71 of the weeks. Over 260 weeks (binomial sd ≈ 7) we assert
    at least 60% for each, which a coin flip (p = ½) reaches with probability
    < 0.1%, and that the count is within 3 sd of the analytic rate. (52 weeks
    was too few: one draw stream per week over a 23-tag vector gave 29/52 for
    hard SF after 6a1a1db added six sliders, ~3 sd low, while the rate over
    520 weeks stayed at 0.75.) The rank is not frozen: cozy still
    leads some weeks (exploration), so the assertion is a frequency.
    """
    load = lambda n: json.loads((ROOT / "data" / "fixtures" / "snapshot" / n).read_text(encoding="utf-8"))
    books, authors, taste = load("books.json")["books"], load("authors.json")["authors"], load("taste.json")
    from perihelion.feeds import scan_model

    m = scan_model(books, authors, taste, TODAY)
    assert m.post.events == 0
    w = {k: v["weight"] for k, v in taste["tag_weights"].items()}
    hard = space = cozy_top = 0
    N = 260
    for k in range(N):
        day = date(2027, 1, 4) + timedelta(weeks=k)
        order = [s["tag"] for s in SB.look_for(m, books, authors, taste, day)["subgenres"]]
        hard += order.index("hard-sf") < order.index("cozy-humanist-sf")
        space += order.index("space-opera") < order.index("cozy-humanist-sf")
        cozy_top += order[0] == "cozy-humanist-sf"
    for count, other in ((hard, "hard-sf"), (space, "space-opera")):
        p = M.norm_cdf(M.TAG_SCALE * (w[other] - w["cozy-humanist-sf"]) / (M.PRIOR_SD["tag"] * math.sqrt(2)))
        assert count >= 0.6 * N
        assert abs(count - N * p) <= 3 * math.sqrt(N * p * (1 - p))
    assert cozy_top < N / 4


def test_ratings_shrink_uncertainty_where_evidence_landed():
    books, a, t = catalogue()
    books = copy.deepcopy(books)
    for bk in books:
        if bk["id"] in ("s1", "s3", "hugo-nom", "far"):
            bk["rating"] = 4.5  # four space-opera ratings
    out = SB.build_brief(books, a, t, TODAY)["look_for"]
    sd = {s["tag"]: s["utility_sd"] for s in out["subgenres"]}
    assert sd["space-opera"] == min(sd.values())
    assert sd["first-contact"] > sd["space-opera"]


def test_new_authors_and_announced_untracked():
    b, a, t = catalogue()
    candidates = {
        "authors": [
            {"id": "ann-core", "rank": 1, "tracked": True, "tier": "core", "provenance": []},
            {"id": "zed-new", "rank": 2, "score": 0.01, "tracked": False, "tier": None,
             "provenance": [{"via": "author:ann-core", "edge": "similar_to", "share": 0.75}, {"via": "award:hugo", "edge": "nominee", "share": 0.25}]},
        ]
    }
    forthcoming = {
        "schema_version": 1, "generated": "2026-12-10", "source": "openlibrary", "authors_checked": 3,
        "books": [
            {"title": "Known", "author": "Ann Core", "author_id": "ann-core", "release_date": "2027-03-01", "ol_work": "OL1W", "source_url": "u1", "matched_existing_id": "s3"},
            {"title": "Fresh Saga", "author": "Ann Core", "author_id": "ann-core", "release_date": "2027-05-01", "isbn13": "9781111111111", "ol_work": "OL2W", "source_url": "u2"},
            {"title": "Wet Things", "author": "Bo Watch", "author_id": "bo-watch", "release_date": "2027-02-01", "ol_work": "OL3W", "source_url": "u3"},
            {"title": "Hush", "author": "Mo Muted", "author_id": "mo-muted", "release_date": "2027-02-01", "ol_work": "OL4W", "source_url": "u4"},
        ],
    }
    recall = {"generated": "2026-12-01", "reference": "data/reference/forthcoming.csv", "n": 10, "hits": 7, "recall": 0.7,
              "wilson95": [0.397, 0.892], "misses": [{"title": "Lost", "author": "Ann Core", "release_date": "2027-01-01"}]}
    out = SB.build_brief(b, a, t, TODAY, extras={"candidates": candidates, "forthcoming": forthcoming, "recall": recall})
    assert [x["id"] for x in out["new_authors"]] == ["zed-new"]
    assert out["new_authors"][0]["name"] == "Zed New"
    assert out["new_authors"][0]["provenance"][0] == {"via": "author:ann-core", "label": "Ann Core", "edge": "similar_to", "share": 0.75}
    au = out["announced_untracked"]
    assert [x["title"] for x in au["books"]] == ["Fresh Saga", "Wet Things"]  # matched + muted skipped; core author first
    assert au["age_days"] == 2
    assert out["recall"]["hits"] == 7
    md = SB.render_markdown(out)
    assert "## New authors to check" in md and "Zed New" in md and "Ann Core (similar_to, 75%)" in md
    assert "## Announced, not tracked" in md and "Fresh Saga" in md and "Hush" not in md
    assert "7/10 reference books tracked" in md and "missed: Lost" in md
    # Every extra is optional.
    bare = SB.build_brief(b, a, t, TODAY)
    assert bare["new_authors"] == [] and bare["announced_untracked"] is None and bare["recall"] is None
    assert "data/forthcoming.json missing" in SB.render_markdown(bare)


def test_load_extras_reads_optional_files(tmp_path):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "candidates.json").write_text('{"authors": []}')
    (tmp_path / "data" / "forthcoming.json").write_text("not json")
    ex = SB.load_extras(tmp_path)
    assert ex == {"candidates": {"authors": []}, "forthcoming": None, "embedding_basis": None, "themes": None, "recall": None}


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
    assert wet["missing_numbers"] == [] and not wet["engaged"]  # B5: no backlist gaps for an unread series
    assert list(sw) == ["saga", "wet"]  # watch before announced


def test_series_gaps_need_engagement():
    """B5: a core author's unread series lists only the next instalment; a rating makes it engaged."""
    books, a, t = catalogue()
    books = copy.deepcopy(books)
    for bk in books:
        if bk["id"] == "s1":
            bk.pop("reading_status")
    saga = next(s for s in SB.build_brief(books, a, t, TODAY)["series_watch"] if s["key"] == "saga")
    assert saga["core_author"] and not saga["engaged"] and saga["missing_numbers"] == []
    assert saga["look_for_number"] == 4
    md = SB.render_markdown(SB.build_brief(books, a, t, TODAY))
    assert "catalogue lacks" not in md
    next(bk for bk in books if bk["id"] == "s3")["rating"] = 4.0
    saga = next(s for s in SB.build_brief(books, a, t, TODAY)["series_watch"] if s["key"] == "saga")
    assert saga["engaged"] and saga["rated"] == 1 and saga["missing_numbers"] == [2]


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
    assert json.loads((tmp_path / "api" / "scan-brief.json").read_text(encoding="utf-8"))["today"] == GOLDEN["today"]
    md = (tmp_path / "data" / "scan-brief.md").read_text(encoding="utf-8")
    assert md.startswith(f"# Scan brief — {GOLDEN['today']}")


def test_cli_with_today(tmp_path):
    (tmp_path / "data").mkdir()
    b, a, t = catalogue()
    for name, payload in (("books.json", {"books": b}), ("authors.json", {"authors": a}), ("taste.json", t)):
        (tmp_path / "data" / name).write_text(json.dumps(payload))
    SB.main(["--today", TODAY, "--root", str(tmp_path)])
    first = (tmp_path / "api" / "scan-brief.json").read_text(encoding="utf-8")
    SB.main(["--today", TODAY, "--root", str(tmp_path)])
    assert (tmp_path / "api" / "scan-brief.json").read_text(encoding="utf-8") == first


def test_new_authors_use_candidate_names_i7():
    """Plan I7: the brief shows the byline enrichment stored, not a de-slugged id."""
    b, a, t = catalogue()
    candidates = {
        "authors": [
            {"id": "jk-le-guin", "name": "J. K. Le Guin", "rank": 1, "tracked": False,
             "provenance": [{"via": "author:mx-o-brien", "edge": "similar_to", "share": 1.0}]},
            {"id": "mx-o-brien", "name": "Mx O'Brien", "rank": 2, "tracked": False, "provenance": []},
            {"id": "no-name-yet", "name": None, "rank": 3, "tracked": False, "provenance": []},
            {"id": "ann-core", "name": "Someone Else", "rank": 4, "tracked": False, "provenance": []},
        ]
    }
    out = SB.build_brief(b, a, t, TODAY, extras={"candidates": candidates})
    rows = {r["id"]: r for r in out["new_authors"]}
    assert rows["jk-le-guin"]["name"] == "J. K. Le Guin"
    assert rows["mx-o-brien"]["name"] == "Mx O'Brien"
    assert rows["jk-le-guin"]["provenance"][0]["label"] == "Mx O'Brien"
    assert rows["no-name-yet"]["name"] == "No Name Yet"  # fallback when enrichment found no byline
    assert "ann-core" not in rows  # tracked in authors.json wins over a stale tracked flag
