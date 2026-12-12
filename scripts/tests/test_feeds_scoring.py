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
    model = F.scan_model(c["books"], c["authors"], c["taste"], c["today"], themes=c["themes"]) if c.get("themes") else None
    got = F.score_books(c["books"], c["authors"], c["taste"], c["today"], model)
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


def _app_save(inp, taste, pairs=None):
    """What the app writes on sync: savePosterior(buildModel(...)) with the app's legacy pairs."""
    pairs = GOLDEN["inputs"]["legacy_pairs"] if pairs is None else pairs
    m = M.build_model(inp["books"], inp["authors"], taste, legacy_pairs=pairs, today=inp["today"])
    return M.save_posterior(m.post)


def _scan(inp, taste, books=None, **kw):
    return F.scan_model(books or inp["books"], inp["authors"], taste, inp["today"], legacy_pairs=GOLDEN["inputs"]["legacy_pairs"], **kw)


def test_saved_posterior_used_only_on_fingerprint_match():
    inp = GOLDEN["inputs"]
    taste = copy.deepcopy(inp["taste"])
    taste["model"] = _app_save(inp, taste)
    sm = _scan(inp, taste)
    assert (sm.source, sm.reason) == ("saved", "fingerprint-match")
    assert sm.fingerprint == taste["model"]["fingerprint"]
    assert sm.info() == {"source": "saved", "reason": "fingerprint-match", "events": 14, "as_of": inp["today"], "fingerprint": sm.fingerprint}


def test_stale_or_malformed_saved_posterior_falls_back_to_replay():
    inp = GOLDEN["inputs"]
    taste = copy.deepcopy(inp["taste"])
    assert _scan(inp, taste).reason == "no-saved-model"
    taste["model"] = {"features": ["bias"], "mean": [0.0], "cov": [[0.09, 1]]}  # malformed
    assert (_scan(inp, taste).source, _scan(inp, taste).reason) == ("replay", "invalid-saved-model")
    saved = _app_save(inp, taste)
    taste["model"] = {**saved, "fingerprint": ""}  # saved before fingerprints existed
    assert _scan(inp, taste).reason == "fingerprint-missing"
    del taste["model"]["fingerprint"]
    assert _scan(inp, taste).reason == "fingerprint-missing"
    taste["model"] = {**saved, "fingerprint": "deadbeef"}
    assert (_scan(inp, taste).source, _scan(inp, taste).reason) == ("replay", "fingerprint-mismatch")


def test_new_subgenre_makes_saved_posterior_stale():
    """A tag added since the save changes the feature names, so the replay scores (it knows the tag's prior)."""
    inp = GOLDEN["inputs"]
    taste = copy.deepcopy(inp["taste"])
    taste["model"] = _app_save(inp, taste)
    taste["tag_weights"]["brand-new-tag"] = {"label": "New", "weight": 2.0}
    sm = _scan(inp, taste)
    assert (sm.source, sm.reason) == ("replay", "fingerprint-mismatch")
    assert "tag:brand-new-tag" in sm.post.space["names"]


def test_embedding_dims_must_match_books_and_basis():
    inp = GOLDEN["inputs"]
    taste = copy.deepcopy(inp["taste"])
    taste["model"] = _app_save(inp, taste)
    dims = sum(n.startswith("emb:") for n in taste["model"]["features"])
    assert _scan(inp, taste, embedding_basis={"id": "b1", "k": dims}).reason == "fingerprint-match"
    assert _scan(inp, taste, embedding_basis={"id": "b1", "k": dims + 1}).reason == ("embedding-mismatch" if dims else "fingerprint-match")
    # A save that records its basis must match the current one (forward-compatible with savePosterior basis_id).
    if dims:  # basis re-fitted on/after the save day, and the save records no basis_id
        assert _scan(inp, taste, embedding_basis={"id": "b1", "k": dims, "fitted_on": inp["today"]}).reason == "embedding-mismatch"
        assert _scan(inp, taste, embedding_basis={"id": "b1", "k": dims, "fitted_on": "2026-01-01"}).reason == "fingerprint-match"
    taste["model"]["basis_id"] = "old"
    assert _scan(inp, taste, embedding_basis={"id": "new", "k": dims}).reason == "embedding-mismatch"
    del taste["model"]["basis_id"]
    # Books re-embedded with another k: the saved emb dims no longer match the books.
    books = copy.deepcopy(inp["books"])
    for b in books:
        b["embedding"] = [0.1] * (dims + 2)
    assert _scan(inp, taste, books=books).reason == "embedding-mismatch"


def _scores(inp, taste, books):
    sm = _scan(inp, taste, books=books)
    return sm, {s["id"]: s["prediction"]["pLike"] for s in F.score_books(books, inp["authors"], taste, inp["today"], sm)}


@pytest.mark.parametrize("command", ["tune hard-sf 0.2", "dismiss Orbit Rising"])
def test_reply_commands_change_scores_despite_older_saved_posterior(command):
    """A2: the app saved a posterior (with legacy A/B picks), then an email reply arrived.

    The old rule kept the save whenever saved.events >= replay events; the
    replay skipped legacy pairs, so it always had fewer events and neither a
    tune (no event) nor a dismiss (one event) could win. Now the fingerprint
    differs, the scan replays, and the reply moves the scores.
    """
    inp = GOLDEN["inputs"]
    taste = copy.deepcopy(inp["taste"])
    books = copy.deepcopy(inp["books"])
    taste["model"] = _app_save(inp, taste)
    before_sm, before = _scores(inp, taste, books)
    assert before_sm.source == "saved"

    res = F.apply_feedback_command(command, {"authors": copy.deepcopy(inp["authors"])}, taste, inp["today"], {"books": books})
    assert res["status"] == "applied"

    old_replay = M.build_model(books, inp["authors"], taste, legacy_pairs=[], today=inp["today"])
    assert taste["model"]["events"] >= old_replay.post.events  # the old rule would have kept the stale save

    after_sm, after = _scores(inp, taste, books)
    assert (after_sm.source, after_sm.reason) == ("replay", "fingerprint-mismatch")
    changed = [k for k in before if abs(before[k] - after[k]) > 1e-3]
    assert changed, "the reply did not reach the scores"
    if command.startswith("tune"):
        hard = [b["id"] for b in books if "hard-sf" in (b.get("tags") or [])]
        assert hard and all(after[k] < before[k] for k in hard)
    else:
        assert after["orbit-rising"] < before["orbit-rising"]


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


def test_themed_case_puts_theme_weight_in_tag_score():
    c = CASES["golden_themed"]
    by = {s["id"]: s for s in c["scored"]}
    assert by["orbit-rising"]["prediction"]["contributions"]["theme"] != 0
    for s in c["scored"]:
        assert sum(s["breakdown"].values()) == s["match_score"]


def test_saved_posterior_keeps_merged_theme_sources():
    """The saved path featurises theme_probs of merged keys like the replay (theme_sources)."""
    c = CASES["golden_themed"]
    replay = F.scan_model(c["books"], c["authors"], c["taste"], c["today"], themes=c["themes"])
    taste = {**c["taste"], "model": M.save_posterior(replay.post)}
    saved = F.scan_model(c["books"], c["authors"], taste, c["today"], themes=c["themes"])
    assert saved.source == "saved"
    j = saved.post.space["index"]["theme:generation-ships"]
    assert saved.vectors["middle-ground"][j] == 0.7  # gen-ark was merged into generation-ships


# ---- G1: predicted stars ± sd, the display that replaces the 0–100 score ----------

FORMAT_CASES = json.loads((ROOT / "data" / "fixtures" / "format_prediction.json").read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", FORMAT_CASES, ids=[c["text"] + "-" + str(i) for i, c in enumerate(FORMAT_CASES)])
def test_format_prediction_matches_ts_fixture(case):
    """Same fixture as scoring.test.ts formatPrediction: identical strings in app and feeds."""
    assert F.format_prediction(case["prediction"]) == case["text"]


def test_format_prediction_every_scored_book():
    c = CASES[sorted(CASES)[0]]
    for b in F.score_books(c["books"], c["authors"], c["taste"], c["today"]):
        text = F.format_prediction(b["prediction"])
        stars = float(text.split("★")[0])
        assert 0.5 <= stars <= 5
        assert " ± " in text
