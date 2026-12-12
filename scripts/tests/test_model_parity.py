"""Python mirror of web/lib/model must reproduce data/fixtures/model_golden.json to 1e-9."""

from __future__ import annotations

import copy
import json
import math
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from perihelion import model as M  # noqa: E402

GOLDEN = json.loads((ROOT / "data" / "fixtures" / "model_golden.json").read_text(encoding="utf-8"))
INP = GOLDEN["inputs"]
TOL = 1e-9

SNAKE = {"bookId": "book_id", "utilityVar": "utility_var", "pLike": "p_like"}


def snake(x):
    """TS camelCase keys in the fixture → the Python mirror's snake_case."""
    if isinstance(x, dict):
        return {SNAKE.get(k, k): snake(v) for k, v in x.items()}
    if isinstance(x, list):
        return [snake(v) for v in x]
    return x


def assert_close(a, b, at="$"):
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool):
        assert abs(a - b) <= TOL * max(1.0, abs(a), abs(b)), f"{at}: {a} != {b}"
    elif isinstance(a, list):
        assert isinstance(b, list) and len(a) == len(b), f"{at}: length"
        for i, (x, y) in enumerate(zip(a, b)):
            assert_close(x, y, f"{at}[{i}]")
    elif isinstance(a, dict):
        assert isinstance(b, dict) and sorted(a) == sorted(b), f"{at}: keys {sorted(a)} != {sorted(b)}"
        for k in a:
            assert_close(a[k], b[k], f"{at}.{k}")
    else:
        assert a == b, f"{at}: {a!r} != {b!r}"


def run(**kw):
    return M.build_model(INP["books"], INP["authors"], INP["taste"], legacy_pairs=INP["legacy_pairs"], **kw)


def snapshot(m):
    return {
        "mean": m.post.mean,
        "cov": m.post.cov,
        "rating_mean": m.post.rating_mean,
        "as_of": m.post.as_of,
        "events": m.post.events,
        "predictions": {b["id"]: M.predict(m.post, m.vectors[b["id"]]) for b in INP["books"]},
    }


def unbig(x):
    return math.inf if x >= 1e308 else -math.inf if x <= -1e308 else x


def test_math_helpers():
    g = GOLDEN["math"]
    for x, y in g["erfc"]:
        assert_close(M.erfc(x), y, f"erfc({x})")
    for x, y in g["erfcx"]:
        assert_close(M.erfcx(x), y, f"erfcx({x})")
    for x, y in g["norm_cdf"]:
        assert_close(M.norm_cdf(x), y, f"norm_cdf({x})")
    for t in g["truncated"]:
        got = M.truncated_moments(*[unbig(a) for a in t["args"]])
        assert_close(got, {"mean": t["mean"], "variance": t["variance"]}, f"truncated{t['args']}")
    for s, h in g["fnv1a"]:
        assert M.fnv1a(s) == h
    rand = M.mulberry32(M.fnv1a("perihelion-golden"))
    assert_close([rand() for _ in range(5)], g["mulberry32"], "mulberry32")


def test_award_boost_lookup_matches_ts_catalog():
    assert M.award_boost_of("hugo") == "Hugo"
    assert M.award_boost_of("international-booker") == "Booker"
    assert M.award_boost_of("unknown-prize") == "unknown-prize"


def test_features_and_vectors():
    m = run()
    assert m.post.space["names"] == GOLDEN["features"]
    for bid, vec in GOLDEN["vectors"].items():
        assert_close(m.vectors[bid], vec, f"vectors.{bid}")
    known = set(m.post.space["tags"])
    for b in INP["books"]:
        assert M.defining_tags(b, M.find_author(b, INP["authors"]), known) == GOLDEN["defining_tags"][b["id"]]


def test_observations():
    obs = M.derive_observations(INP["books"], INP["taste"], INP["legacy_pairs"])
    assert_close(obs, snake(GOLDEN["observations"]), "observations")


def test_posterior_and_predictions():
    m = run()
    assert_close(snapshot(m), snake(GOLDEN["posterior"]), "posterior")
    assert_close(M.contributions(m.post, m.vectors["deep-lattice"]), GOLDEN["contributions"], "contributions")
    assert_close(M.tag_weight_view(m.post, INP["taste"]), GOLDEN["tag_weight_view"], "tag_weight_view")
    assert_close(M.save_posterior(m.post), GOLDEN["saved"], "saved")


def test_until_replay_and_today_drift():
    assert_close(snapshot(run(until=INP["until"])), snake(GOLDEN["until"]), "until")
    assert_close(snapshot(run(today=INP["today"])), snake(GOLDEN["today"]), "today")


def test_predict_saved_matches_full_posterior():
    m = run()
    saved = M.save_posterior(m.post)
    x = m.vectors["new-sky"]
    p = M.predict_saved(saved, m.post.space["names"], x)
    assert p["rating"] == pytest.approx(M.predict(m.post, x)["rating"], abs=1e-4)


def test_cov_stays_symmetric_and_positive_definite():
    m = run()
    cov = m.post.cov
    n = len(cov)
    assert all(cov[i][j] == cov[j][i] for i in range(n) for j in range(n))
    low = M.cholesky(cov)
    assert all(low[i][i] > 1e-6 for i in range(n))


# ---- Audit fixes (Dec 2026): book residual, legacy pairs, tag reference, fingerprint ----

SCORE_TS = json.loads((ROOT / "scripts" / "tests" / "fixtures" / "score_books_ts.json").read_text(encoding="utf-8"))


def test_pair_noise_matches_ts():
    for k, sd in GOLDEN["math"]["pair_noise_sd"]:
        assert_close(M.pair_noise_sd(k), sd, f"pair_noise_sd({k})")
    assert M.RATING_INCONSISTENCY**2 + M.BOOK_RESIDUAL**2 == pytest.approx(M.NOISE["rating"] ** 2)


def test_duel_ordered_by_ratings_is_dropped():
    obs = M.derive_observations(INP["books"], INP["taste"], INP["legacy_pairs"])
    pairs = [o for o in obs if o["kind"] == "pair"]
    assert not any("low-tide" in (o["a"].get("book_id"), o["b"].get("book_id")) for o in pairs)
    both_books = [o for o in pairs if o["a"].get("book_id") and o["b"].get("book_id")]
    assert len(both_books) == 1  # the unrated catalogue pair is kept
    m = run()
    assert M.book_sides_of(both_books[0], m.vectors) == 2


def test_legacy_pairs_equal_ts_and_are_the_default():
    assert M.LEGACY_PAIRS == SCORE_TS["legacy_pairs"]
    taste = copy.deepcopy(INP["taste"])
    taste["feedback_history"] = [{"date": "2026-05-01", "action": "matchup", "target": M.LEGACY_PAIRS[2]["a"]["title"]}]
    default = M.build_model(INP["books"], INP["authors"], taste)
    assert [o["kind"] for o in default.observations].count("pair") == 1
    assert default.legacy_pairs == M.LEGACY_PAIRS
    none = M.build_model(INP["books"], INP["authors"], taste, legacy_pairs=[])
    assert [o["kind"] for o in none.observations].count("pair") == 0


def test_custom_theme_does_not_move_other_priors():
    taste = copy.deepcopy(INP["taste"])
    taste["tag_weights"]["solarpunk-heists"] = {"label": "Solarpunk heists", "weight": 1.25}
    s0 = M.build_feature_space(INP["taste"], INP["books"])
    s1 = M.build_feature_space(taste, INP["books"])
    m0, _ = M.prior_for(s0, INP["taste"])
    m1, _ = M.prior_for(s1, taste)
    for n in s0["names"]:
        assert m1[s1["index"][n]] == m0[s0["index"][n]], n
    assert M.reference_tag_weight({"tag_weights": {"custom": {"weight": 1.8}}}) == 1.0


def test_fingerprint_matches_ts_and_detects_change():
    m = run()
    assert M.fingerprint(m) == GOLDEN["saved"]["fingerprint"]
    assert m.post.fingerprint == GOLDEN["saved"]["fingerprint"]
    books = copy.deepcopy(INP["books"])
    for b in books:
        if b["id"] == "orbit-down":
            b["rating"] = 4.5
    changed = M.build_model(books, INP["authors"], INP["taste"], legacy_pairs=INP["legacy_pairs"])
    assert M.fingerprint(changed) != M.fingerprint(m)
    assert M.fingerprint_text(["bias"], {"b": 1.1, "a": -0.0000001}, [], []) == '["perihelion-model-v1",["bias"],[["a",0],["b",1100000]],[],[]]'


def test_finished_series_before():
    books = [
        {"id": "s1", "series": "Saga", "reading_status": "read", "read_date": "2026-02-01"},
        {"id": "s2", "series": "Saga", "reading_status": "read"},
    ]
    assert M.finished_series(books) == {"saga": {"s1", "s2"}}
    assert M.finished_series(books, "2026-02-02") == {"saga": {"s1"}}
    assert M.finished_series(books, "2026-02-01") == {}


# ---- themes (plan F): child-theme features, resolution, decisions ----------------------

TH = GOLDEN["themed"]


def themed_model(**kw):
    return M.build_model(INP["books"], INP["authors"], TH["taste"], legacy_pairs=INP["legacy_pairs"],
                         themes=TH["themes_file"], today=INP["today"], **kw)


def test_themes_resolve_like_ts():
    m = themed_model()
    assert_close(m.themes, TH["resolved"], "resolved")
    assert M.resolve_themes(TH["themes_file"], TH["taste"], INP["books"], INP["authors"]) == m.themes


def test_themed_features_posterior_and_view_match_ts():
    m = themed_model()
    assert m.post.space["names"] == TH["features"]
    for bid, vec in TH["vectors"].items():
        assert_close(m.vectors[bid], vec, f"vectors.{bid}")
    assert_close(snapshot(m), snake(TH["posterior"]), "themed.posterior")
    assert_close(M.contributions(m.post, m.vectors["low-tide"]), TH["contributions"], "themed.contributions")
    assert_close(M.theme_view(m.post), TH["theme_view"], "theme_view")
    assert_close(M.save_posterior(m.post), TH["saved"], "themed.saved")
    assert M.fingerprint(m) == TH["saved"]["fingerprint"]


def test_theme_decision_entries_match_ts():
    themes = M.resolve_themes(TH["themes_file"], TH["taste"], INP["books"], INP["authors"])
    for case in TH["decisions"]:
        entry, reason = M.theme_decision_entry(themes, TH["taste"], case["args"], "2026-12-12")
        assert entry == case["entry"], case["args"]
        assert reason == case["reason"], case["args"]


def test_adding_an_active_theme_changes_no_prediction_mean():
    """A new active child theme (prior mean 0) leaves every posterior mean unchanged while no
    observed book carries it; books without it keep sd and pLike too."""
    taste = copy.deepcopy(INP["taste"])
    books = copy.deepcopy(INP["books"])
    for b in books:
        b.pop("theme_probs", None)
        # Only in an A/B pair with each other (x_a − x_b has theme 0): no evidence on the theme.
        if b["id"] in ("orbit-rising", "new-sky"):
            b["theme_probs"] = {"fresh": 0.9}
    base = M.build_model(books, INP["authors"], taste, legacy_pairs=INP["legacy_pairs"], today=INP["today"])
    themes = {"schema_version": 2, "updated_at": "", "themes": [
        {"key": "fresh", "label": "Fresh", "parent": "space-opera", "status": "active", "added": "2026-12-01"}]}
    new = M.build_model(books, INP["authors"], taste, legacy_pairs=INP["legacy_pairs"], today=INP["today"], themes=themes)
    assert "theme:fresh" in new.post.space["names"]
    for b in books:
        p0 = M.predict(base.post, base.vectors[b["id"]])
        p1 = M.predict(new.post, new.vectors[b["id"]])
        assert abs(p0["rating"] - p1["rating"]) < 1e-12, b["id"]
        if b["id"] not in ("orbit-rising", "new-sky"):
            assert abs(p0["sd"] - p1["sd"]) < 1e-12 and abs(p0["p_like"] - p1["p_like"]) < 1e-12
        else:
            assert p1["sd"] > p0["sd"]  # honest extra uncertainty on the new theme


def test_migrated_custom_theme_keeps_its_tag_feature():
    taste = copy.deepcopy(INP["taste"])
    taste["tag_weights"]["solar-sails"] = {"label": "Solar sails", "weight": 1.25}
    a = M.build_model(INP["books"], INP["authors"], taste, legacy_pairs=INP["legacy_pairs"])
    b = M.build_model(INP["books"], INP["authors"], taste, legacy_pairs=INP["legacy_pairs"],
                      themes={"schema_version": 2, "updated_at": "", "themes": []})
    assert a.post.space["names"] == b.post.space["names"]
    assert a.post.mean == b.post.mean
    mig = next(t for t in b.themes if t["key"] == "solar-sails")
    assert mig["feature"] == "tag" and mig["source"] == "migration" and mig["parent"] == "climate-sf"
