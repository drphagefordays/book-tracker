"""End-to-end weekly build (build_feeds.main) on a copy of data/, with a fixed --today."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import build_feeds as BF
import pytest
from perihelion import feeds as F

REPO = Path(__file__).resolve().parents[2]
TODAY = "2026-12-12"


@pytest.fixture()
def repo(tmp_path, monkeypatch):
    shutil.copytree(REPO / "data", tmp_path / "data", ignore=shutil.ignore_patterns("fixtures"))
    monkeypatch.setattr(BF, "ROOT", tmp_path)
    monkeypatch.setattr(BF, "DATA_DIR", tmp_path / "data")
    monkeypatch.setattr(BF, "API_DIR", tmp_path / "api")
    return tmp_path


def read(p: Path):
    return json.loads(p.read_text(encoding="utf-8"))


def test_weekly_run_scores_with_model_and_writes_brief(repo):
    BF.main(["--today", TODAY])
    up = read(repo / "api" / "upcoming.json")
    assert up["model"]["source"] == "replay"
    data = {n: read(repo / "data" / f"{n}.json") for n in ("books", "authors", "taste")}
    want = {s["id"]: s for s in F.score_books(data["books"]["books"], data["authors"]["authors"], data["taste"], TODAY)}
    for b in up["books"]:
        assert b["match_score"] == want[b["id"]]["match_score"]
        assert b["triggers_email"] == want[b["id"]]["triggers_email"]
        assert 0 <= b["match_score"] <= 100
        assert "prediction" in b and "breakdown" in b
    assert up["email_threshold"] == data["taste"].get("email_threshold", 73)
    brief = read(repo / "api" / "scan-brief.json")
    assert brief["today"] == TODAY
    assert (repo / "data" / "scan-brief.md").read_text(encoding="utf-8").startswith(f"# Scan brief — {TODAY}")
    digest = read(repo / "api" / "digest-latest.json")
    scores = [b["match_score"] for b in digest["top_upcoming"]]
    assert scores == sorted(scores, reverse=True)
    # G1: the reader sees predicted stars ± sd, never the 0–100 match score.
    for b in digest["top_upcoming"]:
        assert b["prediction_text"] == F.format_prediction(b["prediction"])
    for name in ("feed.xml", "releases.ics", "seen_books.md"):
        text = (repo / name).read_text(encoding="utf-8")
        assert "★ ± " in text, name
        assert "Match Score" not in text and "/100" not in text, name


def test_brief_is_identical_across_runs(repo):
    BF.main(["--today", TODAY])
    first = (repo / "api" / "scan-brief.json").read_text(encoding="utf-8")
    BF.main(["--today", TODAY])
    assert (repo / "api" / "scan-brief.json").read_text(encoding="utf-8") == first


def test_reply_commands_through_main_are_idempotent(repo):
    weights = read(repo / "data" / "taste.json")["tag_weights"]
    cmds = ["--apply-feedback", "watch Neal Stephenson", "--apply-feedback", "add Brand New Writer"]
    BF.main(["--today", TODAY, *cmds])
    taste = read(repo / "data" / "taste.json")
    authors = read(repo / "data" / "authors.json")["authors"]
    assert taste["tag_weights"] == weights  # B5
    assert [f["action"] for f in taste["feedback_history"][:2]] == ["author-add", "author-move"]
    assert next(a for a in authors if a["id"] == "brand-new-writer")["tags"] == []  # B7
    snap = {n: (repo / "data" / n).read_text(encoding="utf-8") for n in ("taste.json", "authors.json", "books.json")}
    BF.main(["--today", TODAY, *cmds])
    assert {n: (repo / "data" / n).read_text(encoding="utf-8") for n in snap} == snap


def test_model_block_reports_source_and_reason(repo):
    """A2: a saved posterior is used only on a fingerprint match; a reply after the save forces a replay."""
    from perihelion import model as M

    data = {n: read(repo / "data" / f"{n}.json") for n in ("books", "authors", "taste")}
    m = M.build_model(data["books"]["books"], data["authors"]["authors"], data["taste"], today=TODAY)
    taste = data["taste"]
    taste["model"] = M.save_posterior(m.post)
    basis_path = repo / "data" / "embedding_basis.json"
    if basis_path.exists():
        # Once enrich.py has fitted a basis (fitted_on = the real run date, after TODAY),
        # a save without basis_id is distrusted as embedding-mismatch; record the basis
        # the way a save made against it would, so this test stays about fingerprints.
        taste["model"]["basis_id"] = read(basis_path)["id"]
    (repo / "data" / "taste.json").write_text(json.dumps(taste), encoding="utf-8")
    BF.main(["--today", TODAY])
    up = read(repo / "api" / "upcoming.json")
    assert up["model"]["source"] == "saved" and up["model"]["reason"] == "fingerprint-match"
    assert read(repo / "api" / "digest-latest.json")["model"] == up["model"]
    assert read(repo / "api" / "scan-brief.json")["model"]["reason"] == "fingerprint-match"
    before = {b["id"]: b["match_score"] for b in up["books"]}

    BF.main(["--today", TODAY, "--apply-feedback", "tune hard-sf 0.2"])
    up = read(repo / "api" / "upcoming.json")
    assert (up["model"]["source"], up["model"]["reason"]) == ("replay", "fingerprint-mismatch")
    after = {b["id"]: b["match_score"] for b in up["books"]}
    assert any(after[k] < before[k] for k in before)


def test_brief_reads_optional_enrichment_files(repo):
    """B2/B6: candidates.json, forthcoming.json and api/recall.json reach the brief when present."""
    (repo / "data" / "candidates.json").write_text(json.dumps({"authors": [
        {"id": "someone-new", "rank": 1, "tracked": False, "provenance": [{"via": "author:martha-wells", "edge": "similar_to", "share": 1.0}]}
    ]}))
    (repo / "data" / "forthcoming.json").write_text(json.dumps({
        "schema_version": 1, "generated": "2026-12-10", "source": "openlibrary", "authors_checked": 1,
        "books": [{"title": "A Brand New Novel", "author": "Martha Wells", "author_id": "martha-wells", "release_date": "2027-06-01", "ol_work": "OL9W", "source_url": "https://openlibrary.org/works/OL9W"}],
    }))
    (repo / "api").mkdir(exist_ok=True)
    (repo / "api" / "recall.json").write_text(json.dumps({"generated": "2026-12-01", "reference": "data/reference/forthcoming.csv", "n": 4, "hits": 3, "recall": 0.75, "wilson95": [0.3, 0.95], "misses": []}))
    BF.main(["--today", TODAY])
    brief = read(repo / "api" / "scan-brief.json")
    assert [a["id"] for a in brief["new_authors"]] == ["someone-new"]
    assert [b["title"] for b in brief["announced_untracked"]["books"]] == ["A Brand New Novel"]
    assert brief["recall"]["hits"] == 3
    md = (repo / "data" / "scan-brief.md").read_text(encoding="utf-8")
    assert "Someone New" in md and "A Brand New Novel" in md and "3/4 reference books tracked" in md


def test_invalid_scanner_edit_fails_before_writing(repo, capsys):
    """B4: a malformed books.json stops the build with the problems listed; nothing is written."""
    p = repo / "data" / "books.json"
    data = read(p)
    data["books"][0]["tags"] = "hard-sf"  # must be a list
    p.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(SystemExit) as exc:
        BF.main(["--today", TODAY])
    assert exc.value.code == 1
    assert "tags" in capsys.readouterr().err
    assert not (repo / "api").exists()
