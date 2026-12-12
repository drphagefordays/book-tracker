"""score_books (scripts/perihelion/feeds.py) must equal scoreBooks in web/lib/scoring.ts.

The TS side is frozen in fixtures/score_books_ts.json (regenerate with
`cd web && npx vite-node ../scripts/tests/fixtures/gen_score_books_ts.ts`).
"""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from perihelion import feeds as F
from perihelion import model as M

ROOT = Path(__file__).resolve().parents[2]
TS = json.loads((Path(__file__).parent / "fixtures" / "score_books_ts.json").read_text(encoding="utf-8"))
GOLDEN = json.loads((ROOT / "data" / "fixtures" / "model_golden.json").read_text(encoding="utf-8"))
CASES = {c["name"]: c for c in TS["cases"]}


@pytest.mark.parametrize("name", sorted(CASES))
def test_score_books_matches_ts(name):
    c = CASES[name]
    got = F.score_books(c["books"], c["authors"], c["taste"], c["today"])
    assert [g["id"] for g in got] == [s["id"] for s in c["scored"]]
    for g, t in zip(got, c["scored"]):
        for k, v in t.items():
            assert g[k] == v, f"{name}/{t['id']}.{k}: {g[k]!r} != {v!r}"


def test_fixture_covers_the_email_rules():
    """The fixture exercises every branch of triggers_email (so the parity test means something)."""
    c = CASES["golden_default_threshold"]
    assert "email_threshold" not in c["taste"]
    by = {s["id"]: s for s in c["scored"]}
    assert by["half-gone"]["triggers_email"]  # fresh honor, watchlist, below 73
    assert by["half-gone"]["match_score"] < F.DEFAULT_EMAIL_THRESHOLD
    assert not by["new-sky"]["triggers_email"]  # honor 11 days old
    assert not by["grey-machines"]["triggers_email"]  # muted author, fresh honor
    assert any(s["tier"] == "core" and s["triggers_email"] for s in c["scored"])


def test_match_score_is_round_100_plike_of_golden_today_posterior():
    """Ties the TS fixture back to the model golden file (same posterior, drifted to today)."""
    inp = GOLDEN["inputs"]
    got = F.score_books(inp["books"], inp["authors"], inp["taste"], inp["today"])
    # The golden "today" snapshot includes legacy pairs; rebuild without them for scoreBooks parity.
    m = M.build_model(inp["books"], inp["authors"], inp["taste"], today=inp["today"])
    for g in got:
        p = M.predict(m.post, m.vectors[g["id"]])
        assert g["match_score"] == int(M.js_round(100 * p["p_like"]))


def test_default_threshold_is_73_when_missing():
    assert F.email_threshold({}) == 73
    assert F.email_threshold({"email_threshold": None}) == 73
    assert F.email_threshold({"email_threshold": 85}) == 85


def test_saved_posterior_reproduces_replay():
    """taste.model = savePosterior(replay) scores like the replay (rounding 1e-6 aside)."""
    inp = GOLDEN["inputs"]
    taste = copy.deepcopy(inp["taste"])
    m = M.build_model(inp["books"], inp["authors"], taste, today=inp["today"])
    taste["model"] = M.save_posterior(m.post)
    sm = F.scan_model(inp["books"], inp["authors"], taste, inp["today"])
    assert sm.source == "saved"
    for b in inp["books"]:
        a = M.predict(m.post, m.vectors[b["id"]])
        s = sm.predict(b)
        assert s["p_like"] == pytest.approx(a["p_like"], abs=1e-5)


def test_saved_posterior_is_drifted_to_today():
    inp = GOLDEN["inputs"]
    taste = copy.deepcopy(inp["taste"])
    m = M.build_model(inp["books"], inp["authors"], taste)
    saved = M.save_posterior(m.post)
    post = F.posterior_from_saved(saved, "2027-12-12")
    days = (M._parse_day("2027-12-12") - M._parse_day(saved["as_of"])).days
    i = post.space["index"]["bias"]
    assert post.cov[i][i] == pytest.approx(saved["cov"][i][i] + M.PRIOR_SD["bias"] ** 2 * M.DRIFT_PER_DAY * days)
    assert post.as_of == "2027-12-12"


def test_stale_saved_posterior_falls_back_to_replay():
    inp = GOLDEN["inputs"]
    taste = copy.deepcopy(inp["taste"])
    m = M.build_model(inp["books"], inp["authors"], taste, today=inp["today"])
    saved = M.save_posterior(m.post)
    saved["events"] = m.post.events - 1  # data now hold more evidence than the app saved
    taste["model"] = saved
    assert F.scan_model(inp["books"], inp["authors"], taste, inp["today"]).source == "replay"
    taste["model"] = {"features": ["bias"], "mean": [0.0], "cov": [[0.09, 1]]}  # malformed
    assert F.scan_model(inp["books"], inp["authors"], taste, inp["today"]).source == "replay"


def test_saved_posterior_with_unknown_features_ignores_them():
    """New tags since the save carry no weight; dropped ones count as 0 (predict_saved semantics)."""
    inp = GOLDEN["inputs"]
    taste = copy.deepcopy(inp["taste"])
    m = M.build_model(inp["books"], inp["authors"], taste, today=inp["today"])
    saved = M.save_posterior(m.post)
    taste["model"] = saved
    taste["tag_weights"]["brand-new-tag"] = {"label": "New", "weight": 2.0}
    book = {"id": "probe", "title": "P", "author": "Ezra Pell", "tags": ["brand-new-tag"]}
    sm = F.scan_model(inp["books"], inp["authors"], taste, inp["today"])
    want = M.predict_saved(saved, ["bias"], [1.0])
    assert sm.source == "saved"
    assert sm.predict(book)["p_like"] == pytest.approx(want["p_like"], abs=1e-12)


def test_days_until_and_fresh_honor_mirror_ts():
    assert F.days_until("2026-12-19", "2026-12-12") == 7
    assert F.days_until("2027-02", "2026-12-12") is None
    assert F.days_until("2027", "2026-12-12") is None
    assert F.days_until(None, "2026-12-12") is None
    assert F.has_fresh_honor({"honors": [{"detected": "2026-12-05"}]}, "2026-12-12")
    assert not F.has_fresh_honor({"honors": [{"detected": "2026-12-04"}]}, "2026-12-12")
    assert not F.has_fresh_honor({"honors": [{"detected": "2026-12-13"}]}, "2026-12-12")
    assert F.has_fresh_honor({"honors": [{"announced": "2026-12-12"}]}, "2026-12-12")


def test_breakdown_sums_to_match_score():
    c = CASES["shipped"]
    for g in F.score_books(c["books"], c["authors"], c["taste"], c["today"]):
        assert sum(g["breakdown"].values()) == g["match_score"]
