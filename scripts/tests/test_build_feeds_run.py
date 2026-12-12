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
    assert (repo / "data" / "scan-brief.md").read_text().startswith(f"# Scan brief — {TODAY}")
    digest = read(repo / "api" / "digest-latest.json")
    scores = [b["match_score"] for b in digest["top_upcoming"]]
    assert scores == sorted(scores, reverse=True)


def test_brief_is_identical_across_runs(repo):
    BF.main(["--today", TODAY])
    first = (repo / "api" / "scan-brief.json").read_text()
    BF.main(["--today", TODAY])
    assert (repo / "api" / "scan-brief.json").read_text() == first


def test_reply_commands_through_main_are_idempotent(repo):
    weights = read(repo / "data" / "taste.json")["tag_weights"]
    cmds = ["--apply-feedback", "watch Neal Stephenson", "--apply-feedback", "add Brand New Writer"]
    BF.main(["--today", TODAY, *cmds])
    taste = read(repo / "data" / "taste.json")
    authors = read(repo / "data" / "authors.json")["authors"]
    assert taste["tag_weights"] == weights  # B5
    assert [f["action"] for f in taste["feedback_history"][:2]] == ["author-add", "author-move"]
    assert next(a for a in authors if a["id"] == "brand-new-writer")["tags"] == []  # B7
    snap = {n: (repo / "data" / n).read_text() for n in ("taste.json", "authors.json", "books.json")}
    BF.main(["--today", TODAY, *cmds])
    assert {n: (repo / "data" / n).read_text() for n in snap} == snap
