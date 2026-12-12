"""Python mirror of web/lib/model must reproduce data/fixtures/model_golden.json to 1e-9."""

from __future__ import annotations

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
