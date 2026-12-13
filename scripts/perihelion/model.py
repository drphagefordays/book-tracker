"""
Bayesian preference model: a line-for-line mirror of web/lib/model
(math.ts, features.ts, posterior.ts). Zero dependencies.

The browser is where the reader's events happen; the weekly scan uses this
to rebuild the same posterior from data/*.json, or to score books with the
posterior the app saved (taste["model"]). Same inputs give the same numbers
to ~1e-12 (data/fixtures/model_golden.json, scripts/tests/test_model_parity.py).

Change web/lib/model and this file together, then regenerate the fixture:
    cd web && UPDATE_GOLDEN=1 npx vitest run lib/model/golden.test.ts

Methods and constants are justified in the TS comments; this file keeps
the same names in snake_case and only notes where Python differs from JS.

build_model resolves winner-only legacy A/B entries against LEGACY_PAIRS
unless legacy_pairs is given (as TS buildModel). save_posterior writes a
`fingerprint` of the replay inputs; fingerprint(build_model(...)) !=
taste["model"]["fingerprint"] means the saved posterior is stale.
Point-in-time evaluation (web/lib/model/asof.ts, evaluate.ts) is TS-only.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from datetime import date
from typing import Any, Callable, Iterable

Vec = list[float]
Mat = list[list[float]]

_M32 = 0xFFFFFFFF


# ---- math.ts ----------------------------------------------------------------


def js_round(x: float) -> float:
    """JS Math.round: half rounds up (Python's round() is half-to-even)."""
    return float(math.floor(x + 0.5))


def zeros(n: int) -> Vec:
    return [0.0] * n


def diag(v: Vec) -> Mat:
    return [[x if i == j else 0.0 for j in range(len(v))] for i, x in enumerate(v)]


def dot(a: Vec, b: Vec) -> float:
    s = 0.0
    for i in range(len(a)):
        s += a[i] * b[i]
    return s


def mat_vec(m: Mat, v: Vec) -> Vec:
    return [dot(row, v) for row in m]


def quad(m: Mat, a: Vec) -> float:
    return dot(a, mat_vec(m, a))


def sub(a: Vec, b: Vec) -> Vec:
    return [x - b[i] for i, x in enumerate(a)]


def clone_mat(m: Mat) -> Mat:
    return [r[:] for r in m]


def cholesky(m: Mat) -> Mat:
    n = len(m)
    low = [zeros(n) for _ in range(n)]
    for i in range(n):
        for j in range(i + 1):
            s = m[i][j]
            for k in range(j):
                s -= low[i][k] * low[j][k]
            if i == j:
                low[i][j] = math.sqrt(max(s, 1e-12))
            else:
                low[i][j] = s / low[j][j]
    return low


def log_det(m: Mat) -> float:
    low = cholesky(m)
    s = 0.0
    for i in range(len(low)):
        s += 2 * math.log(low[i][i])
    return s


def _erfc_poly(t: float) -> float:
    return -1.26551223 + t * (
        1.00002368
        + t
        * (
            0.37409196
            + t
            * (
                0.09678418
                + t
                * (
                    -0.18628806
                    + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))
                )
            )
        )
    )


def erfc(x: float) -> float:
    """Numerical Recipes erfcc (same fit as math.ts), not math.erfc, for parity."""
    z = abs(x)
    t = 1 / (1 + 0.5 * z)
    r = t * math.exp(-z * z + _erfc_poly(t))
    return r if x >= 0 else 2 - r


def erfcx(z: float) -> float:
    """exp(z²)·erfc(z) for z ≥ 0."""
    t = 1 / (1 + 0.5 * z)
    return t * math.exp(_erfc_poly(t))


SQRT2 = math.sqrt(2)


def norm_cdf(x: float) -> float:
    return 0.5 * erfc(-x / SQRT2)


def norm_pdf(x: float) -> float:
    return math.exp(-0.5 * x * x) / math.sqrt(2 * math.pi)


def mills_ratio(a: float) -> float:
    return math.sqrt(math.pi / 2) * erfcx(a / SQRT2)


TAIL_SERIES_FROM = 10
MIN_VAR_FRACTION = 1e-9


def _std_lower(a: float) -> tuple[float, float]:
    if a < 0:
        lam = norm_pdf(a) / norm_cdf(-a)
        return lam, 1 + a * lam - lam * lam
    lam = 1 / mills_ratio(a)
    if a >= TAIL_SERIES_FROM:
        u = 1 / (a * a)
        return lam, u * (1 + u * (-6 + u * (50 - 518 * u)))
    return lam, 1 - lam * (lam - a)


def _std_upper_interval(a: float, b: float) -> tuple[float, float]:
    e = math.exp(-0.5 * (b - a) * (b + a))
    denom = mills_ratio(a) - mills_ratio(b) * e
    lam = (1 - e) / denom
    return lam, 1 + (a - b * e) / denom - lam * lam


def _std_truncated(a: float, b: float) -> tuple[float, float]:
    lo_inf = not math.isfinite(a)
    hi_inf = not math.isfinite(b)
    if lo_inf and hi_inf:
        return 0.0, 1.0
    if hi_inf:
        return _std_lower(a)
    if lo_inf:
        lam, v = _std_lower(-b)
        return -lam, v
    if a >= 0:
        return _std_upper_interval(a, b)
    if b <= 0:
        lam, v = _std_upper_interval(-b, -a)
        return -lam, v
    z = norm_cdf(b) - norm_cdf(a)
    pa = norm_pdf(a)
    pb = norm_pdf(b)
    lam = (pa - pb) / z
    return lam, 1 + (a * pa - b * pb) / z - lam * lam


def truncated_moments(m: float, s: float, lo: float, hi: float) -> dict[str, float]:
    lam, var_std = _std_truncated((lo - m) / s, (hi - m) / s)
    var_std = min(1.0, max(var_std, MIN_VAR_FRACTION))
    return {"mean": m + s * lam, "variance": s * s * var_std}


def _imul(a: int, b: int) -> int:
    return ((a & _M32) * (b & _M32)) & _M32


def mulberry32(seed: int) -> Callable[[], float]:
    state = seed & _M32

    def rand() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & _M32
        t = state
        t = _imul(t ^ (t >> 15), t | 1)
        t = (t ^ ((t + _imul(t ^ (t >> 7), t | 61)) & _M32)) & _M32
        return ((t ^ (t >> 14)) & _M32) / 4294967296

    return rand


def gaussian(rand: Callable[[], float]) -> float:
    u = max(rand(), 1e-12)
    v = rand()
    return math.sqrt(-2 * math.log(u)) * math.cos(2 * math.pi * v)


def fnv1a(text: str) -> int:
    """FNV-1a over UTF-16 code units, like JS charCodeAt."""
    h = 2166136261
    data = text.encode("utf-16-le")
    for i in range(0, len(data), 2):
        h ^= data[i] | (data[i + 1] << 8)
        h = _imul(h, 16777619)
    return h & _M32


# ---- features.ts ------------------------------------------------------------

OWN_DECAY = 0.8
AUTHOR_TAG_WEIGHT = 0.35
AWARD_SCALE = 12
IMPRINT_SCALE = 4


def slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower())
    s = re.sub(r"^-", "", s, count=1)
    s = re.sub(r"-$", "", s, count=1)
    return s or "item"


def find_author(book: dict, authors: list[dict]) -> dict | None:
    aid = book.get("author_id") or slug(book.get("author", ""))
    name = book.get("author", "").lower()
    for a in authors:
        if (
            a.get("id") == aid
            or a.get("name", "").lower() == name
            or any(x.lower() == name for x in (a.get("aliases") or []))
        ):
            return a
    return None


def word_match(label: str, key: str) -> bool:
    esc = re.escape(key.lower())
    return re.search(f"(^|[^a-z0-9]){esc}($|[^a-z0-9])", label.lower()) is not None


AUTHOR_FEATURE_MIN_BOOKS = 2


def author_feature_key(book: dict, authors: list[dict]) -> str:
    """Plan J7 (features.ts authorFeatureKey)."""
    a = find_author(book, authors)
    return a["id"] if a else (book.get("author_id") or slug(book.get("author", "") or ""))


def author_feature_keys(books: list[dict], authors: list[dict]) -> list[str]:
    n: dict[str, int] = {}
    seen: set[str] = set()
    for b in books:
        if b["id"] in seen:
            continue
        seen.add(b["id"])
        k = author_feature_key(b, authors)
        if k:
            n[k] = n.get(k, 0) + 1
    return sorted(k for k, c in n.items() if c >= AUTHOR_FEATURE_MIN_BOOKS)


def build_feature_space(taste: dict, books: list[dict], themes: list[dict] | None = None, authors: list[dict] | None = None) -> dict:
    tags = sorted((taste.get("tag_weights") or {}).keys())
    author_keys = author_feature_keys(books, authors or [])
    theme_keys = theme_feature_keys(themes or [])
    theme_sources = {t["key"]: [t["key"], *t["merged_from"]] for t in (themes or []) if t["key"] in theme_keys}
    embedding_dims = 0
    for b in books:
        embedding_dims = max(embedding_dims, len(b.get("embedding") or []))
    names = (
        ["bias"]
        + [f"tag:{t}" for t in tags]
        + [f"theme:{t}" for t in theme_keys]
        + [
            "tier:core",
            "tier:watchlist",
            "honor:won",
            "honor:nominated",
            "pedigree",
            "imprint",
            "series:continuation",
        ]
        + [f"author:{a}" for a in author_keys]
        + [f"emb:{i}" for i in range(embedding_dims)]
    )
    return {
        "names": names,
        "index": {n: i for i, n in enumerate(names)},
        "tags": tags,
        "embedding_dims": embedding_dims,
        "themes": theme_keys,
        "theme_sources": theme_sources,
    }


def theme_value(book: dict, sources: list[str]) -> float:
    """themeValue: max clamped theme_probs over the theme's source keys."""
    p = book.get("theme_probs")
    if not p:
        return 0.0
    v = 0.0
    for k in sources:
        x = _finite_number(p.get(k))
        if x is not None:
            v = max(v, min(1.0, x))
    return v


_AWARD_BOOST_CACHE: dict[str, str] | None = None


def award_boost_of(key: str) -> str:
    """taste.award_boosts entry an honor's catalog key scores against (TS: awardInfo(key).boost).

    The only place this module reads the award catalog: scripts/award_catalog.py,
    which loads data/award_catalog.json (the same file web/lib/honors.ts imports).
    Unknown keys fall back to the key itself, like awardInfo().
    """
    global _AWARD_BOOST_CACHE
    if _AWARD_BOOST_CACHE is None:
        try:
            from award_catalog import AWARDS  # scripts/ on sys.path (scripts run from there)
        except ImportError:
            import importlib.util
            from pathlib import Path

            path = Path(__file__).resolve().parent.parent / "award_catalog.py"
            spec = importlib.util.spec_from_file_location("award_catalog", path)
            assert spec and spec.loader
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            AWARDS = mod.AWARDS
        _AWARD_BOOST_CACHE = {a["key"]: a["boost"] for a in AWARDS}
    return _AWARD_BOOST_CACHE.get(key, key)


def series_key_of(book: dict) -> str | None:
    return slug(book["series"]) if book.get("series") else None


def finished_series(books: list[dict], before: str | None = None) -> dict[str, set[str]]:
    """With `before`, only books with read_date strictly before it count (point-in-time)."""
    s: dict[str, set[str]] = {}
    for b in books:
        k = series_key_of(b)
        if not k or b.get("reading_status") != "read":
            continue
        if before is not None and not (b.get("read_date") and b["read_date"][:10] < before):
            continue
        s.setdefault(k, set()).add(b["id"])
    return s


def _finite_number(x: Any) -> float | None:
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        return None
    return float(x) if math.isfinite(x) else None


def tag_values(book: dict, author: dict | None) -> dict[str, float]:
    v: dict[str, float] = {}
    for i, tag in enumerate(book.get("tags") or []):
        v[tag] = max(v.get(tag, 0.0), math.pow(OWN_DECAY, i))
    for tag in (author or {}).get("tags") or []:
        v[tag] = v.get(tag, 0.0) + AUTHOR_TAG_WEIGHT
    p = book.get("tag_probs")
    if p:
        keys = list(dict.fromkeys([*v.keys(), *p.keys()]))
        for k in keys:
            pk = p.get(k)
            pk = 0.0 if pk is None else _finite_number(pk)
            v[k] = 0.5 * v.get(k, 0.0) + 0.5 * (max(0.0, min(1.0, pk)) if pk is not None else 0.0)
    return v


def feature_vector(
    book: dict,
    space: dict,
    authors: list[dict],
    taste: dict,
    award_boost: Callable[[str], str],
    read_series: dict[str, set[str]],
) -> Vec:
    x = zeros(len(space["names"]))
    index = space["index"]

    def put(name: str, value: Any) -> None:
        i = index.get(name)
        if i is not None:
            f = _finite_number(value)
            x[i] = f if f is not None else 0.0

    put("bias", 1)
    author = find_author(book, authors)
    for tag, value in tag_values(book, author).items():
        put(f"tag:{tag}", value)
    for t in space.get("themes") or []:
        put(f"theme:{t}", theme_value(book, (space.get("theme_sources") or {}).get(t, [t])))

    tier = (author or {}).get("tier") if author and author.get("tier") is not None else None
    if tier is None:
        tier = book.get("tier") if book.get("tier") is not None else "discovered"
    if tier == "core":
        put("tier:core", 1)
    if tier == "watchlist":
        put("tier:watchlist", 1)
    # Plan J7: author's own effect (features.ts featureVector).
    put(f"author:{author['id'] if author else (book.get('author_id') or slug(book.get('author', '') or ''))}", 1)

    boosts = taste.get("award_boosts") or {}
    won = 0.0
    nom = 0.0
    for h in book.get("honors") or []:
        raw = boosts.get(award_boost(h.get("award")))
        boost = float(raw if raw is not None else 5) / AWARD_SCALE
        if h.get("result") == "won":
            won = max(won, boost)
        else:
            nom = max(nom, boost * (0.5 if h.get("stage") == "longlist" else 1))
    put("honor:won", won)
    put("honor:nominated", nom)

    pedigree = 0.0
    for label in book.get("awards") or []:
        for k, v in boosts.items():
            if word_match(label, k):
                pedigree = max(pedigree, float(v) / AWARD_SCALE)
    put("pedigree", pedigree)

    imprint = 0.0
    for k, v in (taste.get("imprint_boosts") or {}).items():
        if book.get("imprint") and word_match(book["imprint"], k):
            imprint = max(imprint, float(v) / IMPRINT_SCALE)
    put("imprint", imprint)

    sk = series_key_of(book)
    done = read_series.get(sk) if sk else None
    if done and any(i != book["id"] for i in done):
        put("series:continuation", 1)

    e = book.get("embedding") or []
    for i in range(min(len(e), space["embedding_dims"])):
        put(f"emb:{i}", e[i])
    return x


def defining_tags(book: dict, author: dict | None, known: Iterable[str]) -> list[str]:
    known_set = set(known)
    out: list[str] = []
    for t in [*(book.get("tags") or []), *((author or {}).get("tags") or [])]:
        if t in known_set and t not in out:
            out.append(t)
    return out


# ---- posterior.ts -------------------------------------------------------------

TAG_SCALE = 0.5
RATING_PRIOR_MEAN = 3.8
RATING_PRIOR_COUNT = 3
LIKE_THRESHOLD = 3.75
NOISE = {"rating": 0.8, "triage": 1.0, "signal": 1.2, "dnf_base": 1.2, "dnf_per_progress": 1.2, "pair": 0.8}
# Rating noise = reader inconsistency (0.6★, Amatriain et al. 2009) + the book's own residual appeal.
RATING_INCONSISTENCY = 0.6
BOOK_RESIDUAL = math.sqrt(NOISE["rating"] * NOISE["rating"] - RATING_INCONSISTENCY * RATING_INCONSISTENCY)
TRIAGE_CUTS = {"pass_below": -0.25, "must_above": 0.35}
BOOST_ABOVE = 0.2
DISMISS_BELOW = -0.1
DNF_DEFAULT_PROGRESS = 0.3
PRIOR_SD = {"bias": 0.3, "tag": 0.25, "theme": 0.15, "tier": 0.3, "honor": 0.2, "pedigree": 0.15, "imprint": 0.1, "series": 0.3, "emb": 0.15, "author": 0.3}
PRIOR_MEAN = {
    "tier:core": 0.5,
    "tier:watchlist": 0.25,
    "honor:won": 0.3,
    "honor:nominated": 0.15,
    "pedigree": 0.15,
    "imprint": 0.05,
    "series:continuation": 0.3,
}
DRIFT_PER_DAY = 1 / 730
VZ_FLOOR = 1e-6
DIAG_FLOOR = 1e-12
SLIDER_ACTIONS = ["tune"]
_EPOCH = "1970-01-01"
BASE_TAGS = [
    "alien-biology-uplift",
    "climate-sf",
    "cosmology",
    "cozy-humanist-sf",
    "first-contact",
    "hard-sf",
    "near-future-tech",
    "political-imperial-sf",
    "post-human-ai",
    "space-opera",
    "speculative-history",
]
NEUTRAL_TAG_WEIGHT = 1.0

# The deck's four archetype pairs (web/lib/model/archetypes.ts LEGACY_PAIRS):
# legacy A/B log entries name only the winner and resolve against these.
LEGACY_PAIRS = [
    {
        "a": {"title": "Deep-Time Megastructures", "tags": ["hard-sf", "cosmology", "space-opera"]},
        "b": {"title": "Imperial Diplomatic Intrigue", "tags": ["political-imperial-sf", "space-opera"]},
    },
    {
        "a": {"title": "Radical Alien Cognition", "tags": ["alien-biology-uplift", "first-contact", "hard-sf"]},
        "b": {"title": "Humanist Found-Family SF", "tags": ["cozy-humanist-sf", "first-contact"]},
    },
    {
        "a": {"title": "Climate & Planetary Systems", "tags": ["climate-sf", "near-future-tech"]},
        "b": {"title": "Post-Human AI & Infosec", "tags": ["post-human-ai", "near-future-tech"]},
    },
    {
        "a": {"title": "Widescreen Space Opera", "tags": ["space-opera", "cosmology"]},
        "b": {"title": "Hard Engineering & Ideas", "tags": ["hard-sf", "speculative-history"]},
    },
]


def pair_noise_sd(book_sides: int) -> float:
    """pairNoiseSd: √(NOISE.pair² + k·BOOK_RESIDUAL²) for k catalogue-book sides (0–2)."""
    k = max(0, min(2, int(math.floor(book_sides))))
    return math.sqrt(NOISE["pair"] * NOISE["pair"] + k * BOOK_RESIDUAL * BOOK_RESIDUAL)


def group_of(name: str) -> str:
    return name.split(":")[0]


def _round6(x: float) -> float:
    return js_round(x * 1e6) / 1e6


def slider_weights(taste: dict) -> dict[str, float]:
    w = {k: float(v["weight"]) for k, v in (taste.get("tag_weights") or {}).items()}
    for f in taste.get("feedback_history") or []:
        if not f.get("deltas") or f.get("action") in SLIDER_ACTIONS:
            continue
        for k, d in f["deltas"].items():
            if k in w:
                w[k] -= float(d)
    for k in list(w):
        w[k] = max(0.2, min(2.0, _round6(w[k])))
    return w


def reference_tag_weight(taste: dict) -> float:
    """Mean slider over the base vocabulary present (custom themes never move it), else 1."""
    w = slider_weights(taste)
    base = [t for t in BASE_TAGS if t in w]
    if not base:
        return NEUTRAL_TAG_WEIGHT
    s = 0.0
    for t in base:
        s += w[t]
    return s / len(base)


def mean_tag_weight(taste: dict) -> float:
    """Deprecated name of reference_tag_weight."""
    return reference_tag_weight(taste)


def prior_for(space: dict, taste: dict) -> tuple[Vec, Vec]:
    weights = slider_weights(taste)
    wbar = reference_tag_weight(taste)
    n = len(space["names"])
    mean = zeros(n)
    variance = zeros(n)
    for i, name in enumerate(space["names"]):
        g = group_of(name)
        sd = PRIOR_SD.get(g, 0.2)
        variance[i] = sd * sd
        if g == "tag":
            mean[i] = TAG_SCALE * (weights.get(name[4:], wbar) - wbar)
        else:
            mean[i] = PRIOR_MEAN.get(name, 0.0)
    return mean, variance


# Plan J14: correlated tag prior (posterior.ts priorCovariance; see the comment there).
TAG_KERNEL_WEIGHT = 0.5
TAG_KERNEL_PSEUDO = 2


def prior_covariance(space: dict, variance: Vec, vectors) -> list[list[float]]:
    n = len(variance)
    cov = [[variance[i] if i == j else 0.0 for j in range(n)] for i in range(n)]
    tag_idx = [i for i, name in enumerate(space["names"]) if group_of(name) == "tag"]
    if len(tag_idx) < 2 or TAG_KERNEL_WEIGHT <= 0:
        return cov
    k = len(tag_idx)
    cross = [[0.0] * k for _ in range(k)]
    for x in vectors:
        for a in range(k):
            xa = x[tag_idx[a]]
            if xa == 0:
                continue
            for b in range(a, k):
                xb = x[tag_idx[b]]
                if xb != 0:
                    cross[a][b] += xa * xb
    for a in range(k):
        for b in range(a + 1, k):
            if cross[a][b] == 0:
                continue
            o = cross[a][b] / math.sqrt((cross[a][a] + TAG_KERNEL_PSEUDO) * (cross[b][b] + TAG_KERNEL_PSEUDO))
            i, j = tag_idx[a], tag_idx[b]
            c = TAG_KERNEL_WEIGHT * o * math.sqrt(variance[i] * variance[j])
            cov[i][j] = c
            cov[j][i] = c
    return cov


def _day(iso: str | None) -> str | None:
    return iso[:10] if iso and len(iso) >= 10 else None


def _newer(x: tuple[str, int] | None, y: tuple[str, int] | None) -> bool:
    """(date, index in feedback_history); lower index = newer on the same day."""
    if x is None:
        return False
    if y is None:
        return True
    return x[0] > y[0] or (x[0] == y[0] and x[1] < y[1])


def _legacy_loser(log: list[dict], i: int) -> str | None:
    for j in (i - 1, i + 1):
        if 0 <= j < len(log):
            g = log[j]
            if g.get("action") == "matchup-soften" and _day(g.get("date")) == _day(log[i].get("date")):
                return g.get("target")
    return None


_RANK = {"rating": 0, "triage": 1, "boost": 2, "dismiss": 3, "dnf": 4, "pair": 5}


def derive_observations(books: list[dict], taste: dict, legacy_pairs: list[dict] | None = None) -> list[dict]:
    """Same rules as deriveObservations; observations use key book_id (TS: bookId)."""
    legacy_pairs = legacy_pairs or []
    fallback = _day(taste.get("updated_at")) or _EPOCH
    log = taste.get("feedback_history") or []
    by_id: dict[str, dict] = {}
    by_title: dict[str, dict] = {}
    for b in books:
        by_id[b["id"]] = b
        by_title.setdefault(b["title"].lower(), b)
    log_of: dict[str, list[tuple[str, tuple[str, int]]]] = {}
    for idx, f in enumerate(log):
        b = by_id.get(f["book_id"]) if f.get("book_id") else None
        if b is None:
            b = by_title.get((f.get("target") or "").lower())
        if b is None:
            continue
        log_of.setdefault(b["id"], []).append((f.get("action"), (_day(f.get("date")) or fallback, idx)))

    def latest(book_id: str, actions: list[str]) -> tuple[str, int] | None:
        best = None
        for action, hit in log_of.get(book_id, []):
            if action in actions and _newer(hit, best):
                best = hit
        return best

    out: list[dict] = []
    for b in books:
        bid = b["id"]
        if (b.get("rating") or 0) > 0:
            hit = latest(bid, ["rate", "catalog"])
            out.append(
                {
                    "kind": "rating",
                    "book_id": bid,
                    "value": float(b["rating"]),
                    "date": hit[0] if hit else (_day(b.get("read_date")) or fallback),
                }
            )
            continue
        if b.get("reading_status") == "dnf":
            if b.get("pages") and b.get("current_page"):
                progress = max(0.0, min(1.0, b["current_page"] / b["pages"]))
            else:
                progress = DNF_DEFAULT_PROGRESS
            hit = latest(bid, ["dnf"])
            out.append(
                {
                    "kind": "dnf",
                    "book_id": bid,
                    "progress": progress,
                    "date": _day(b.get("dnf_date")) or (hit[0] if hit else fallback),
                }
            )
            continue
        sig = b.get("user_signal")
        if sig == "liked":
            cal = latest(bid, ["calibrate-must"])
            boost = latest(bid, ["boost"])
            if cal and not _newer(boost, cal):
                out.append({"kind": "triage", "book_id": bid, "choice": "must", "date": cal[0]})
            else:
                out.append({"kind": "boost", "book_id": bid, "date": boost[0] if boost else fallback})
        elif sig == "dismissed":
            cal = latest(bid, ["calibrate-pass"])
            dismiss = latest(bid, ["dismiss"])
            if cal and not _newer(dismiss, cal):
                out.append({"kind": "triage", "book_id": bid, "choice": "pass", "date": cal[0]})
            else:
                out.append({"kind": "dismiss", "book_id": bid, "date": dismiss[0] if dismiss else fallback})
        elif sig == "seen" and b.get("reading_status") != "read":
            hit = latest(bid, ["calibrate-radar"])
            out.append({"kind": "triage", "book_id": bid, "choice": "radar", "date": hit[0] if hit else fallback})

    def rating_of(side: dict) -> float:
        b = by_id.get(side["book_id"]) if side.get("book_id") else None
        return float(b.get("rating") or 0) if b else 0.0

    for i, f in enumerate(log):
        if f.get("action") != "matchup":
            continue
        d = _day(f.get("date")) or fallback
        if f.get("pair"):
            p = f["pair"]
            ra = rating_of(p["a"])
            rb = rating_of(p["b"])
            if ra > 0 and rb > 0 and ra != rb:
                continue  # the ratings already order this duel (see deriveObservations)
            out.append({"kind": "pair", "date": d, "a": p["a"], "b": p["b"], "winner": p["winner"]})
            continue
        loser = _legacy_loser(log, i)
        target = f.get("target")
        m = next(
            (
                p
                for p in legacy_pairs
                if (p["a"]["title"] == target and (loser is None or p["b"]["title"] == loser))
                or (p["b"]["title"] == target and (loser is None or p["a"]["title"] == loser))
            ),
            None,
        )
        if m:
            out.append(
                {
                    "kind": "pair",
                    "date": d,
                    "a": {"title": m["a"]["title"], "tags": m["a"]["tags"]},
                    "b": {"title": m["b"]["title"], "tags": m["b"]["tags"]},
                    "winner": "a" if m["a"]["title"] == target else "b",
                }
            )

    def key(o: dict) -> str:
        return o["book_id"] if "book_id" in o else f"{o['a']['title']}|{o['b']['title']}|{o['winner']}"

    return sorted(out, key=lambda o: (o["date"], _RANK[o["kind"]], key(o)))


class Posterior:
    """Mirror of the TS Posterior (camelCase fields → snake_case)."""

    def __init__(self, space: dict, mean: Vec, cov: Mat, prior_variance: Vec) -> None:
        self.space = space
        self.mean = mean
        self.cov = cov
        self.prior_variance = prior_variance
        self.rating_mean = RATING_PRIOR_MEAN
        self.rating_sum = 0.0
        self.rating_count = 0
        self.as_of = _EPOCH
        self.events = 0
        self.fingerprint: str | None = None


def update_linear(post: Posterior, a: Vec, s: float, lo: float, hi: float) -> None:
    sa = mat_vec(post.cov, a)
    v = dot(a, sa)
    if not (v > 1e-12) or not math.isfinite(v):
        return
    m = dot(a, post.mean)
    if not math.isfinite(m):
        return
    s2 = v + s * s
    if lo == hi:
        ez = m + (v / s2) * (lo - m)
        vz = v - (v * v) / s2
    else:
        t = truncated_moments(m, math.sqrt(s2), lo, hi)
        ez = m + (v / s2) * (t["mean"] - m)
        vz = v - (v / s2) * (v / s2) * (s2 - t["variance"])
    if not math.isfinite(ez) or not math.isfinite(vz):
        return
    vz = max(vz, VZ_FLOOR * v)
    shift = (ez - m) / v
    shrink = (v - vz) / (v * v)
    n = len(a)
    for i in range(n):
        post.mean[i] += sa[i] * shift
    for i in range(n):
        ki = shrink * sa[i]
        row = post.cov[i]
        for j in range(i, n):
            c = row[j] - ki * sa[j]
            row[j] = c
            post.cov[j][i] = c
        if row[i] < DIAG_FLOOR:
            row[i] = DIAG_FLOOR


def _parse_day(s: str) -> date | None:
    # JS Date.parse(`${s}T00:00:00Z`) accepts exactly YYYY-MM-DD here.
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s or ""):
        return None
    try:
        return date.fromisoformat(s)
    except ValueError:
        return None


def _days_between(a: str, b: str) -> int:
    ta = _parse_day(a)
    tb = _parse_day(b)
    if ta is None or tb is None:
        return 0
    return max(0, (tb - ta).days)


def drift(post: Posterior, to_date: str) -> None:
    if post.as_of == _EPOCH:
        post.as_of = to_date
        return
    d = _days_between(post.as_of, to_date)
    if d > 0:
        for i in range(len(post.cov)):
            post.cov[i][i] += post.prior_variance[i] * DRIFT_PER_DAY * d
    if to_date > post.as_of:
        post.as_of = to_date


def rating_mean_of(values: list[float]) -> float:
    s = 0.0
    for r in values:
        s += r
    return (RATING_PRIOR_MEAN * RATING_PRIOR_COUNT + s) / (RATING_PRIOR_COUNT + len(values))


def _recentre(post: Posterior, nxt: float) -> None:
    i = post.space["index"]["bias"]
    post.mean[i] -= nxt - post.rating_mean
    post.rating_mean = nxt


class Model:
    def __init__(
        self,
        post: Posterior,
        vectors: dict[str, Vec],
        observations: list[dict],
        features_of,
        side_vector,
        sliders: dict[str, float] | None = None,
        legacy_pairs: list[dict] | None = None,
    ):
        self.post = post
        self.vectors = vectors
        self.observations = observations
        self.features_of = features_of
        self.side_vector = side_vector
        self.sliders = sliders or {}
        self.legacy_pairs = legacy_pairs or []
        self.themes: list[dict] = []


def _micro(x: float) -> int:
    return int(js_round(x * 1e6))  # int() also turns -0.0 into 0


def _side_canon(s: dict) -> list:
    return [s["title"], s.get("book_id") or "", list(s.get("tags") or [])]


def _observation_canon(o: dict) -> list:
    k = o["kind"]
    if k == "rating":
        return [k, o["date"], o["book_id"], _micro(o["value"])]
    if k == "triage":
        return [k, o["date"], o["book_id"], o["choice"]]
    if k == "dnf":
        return [k, o["date"], o["book_id"], _micro(o["progress"])]
    if k == "pair":
        return [k, o["date"], _side_canon(o["a"]), _side_canon(o["b"]), o["winner"]]
    return [k, o["date"], o["book_id"]]


def fingerprint_text(names: list[str], sliders: dict[str, float], observations: list[dict], legacy_pairs: list[dict]) -> str:
    """fingerprintText: compact JSON of integers and strings, byte-identical to JSON.stringify."""
    keys = sorted(sliders)
    data = [
        "perihelion-model-v1",
        list(names),
        [[k, _micro(sliders[k])] for k in keys],
        [_observation_canon(o) for o in observations],
        [[[p["a"]["title"], list(p["a"]["tags"])], [p["b"]["title"], list(p["b"]["tags"])]] for p in legacy_pairs],
    ]
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def fingerprint(model: Model) -> str:
    """FNV-1a hex of the replay inputs; compare with taste["model"]["fingerprint"] to detect a stale saved posterior."""
    text = fingerprint_text(model.post.space["names"], model.sliders, model.observations, model.legacy_pairs)
    return f"{fnv1a(text):08x}"


def build_model(
    books: list[dict],
    authors: list[dict],
    taste: dict,
    award_boost: Callable[[str], str] = award_boost_of,
    legacy_pairs: list[dict] | None = None,
    until: str | None = None,
    today: str | None = None,
    themes: dict | None = None,
) -> Model:
    """themes: data/themes.json (resolved with the taste log; active child themes become features)."""
    return replay_model(books, authors, taste, award_boost, legacy_pairs, until, today, themes=themes)


def replay_model(
    books: list[dict],
    authors: list[dict],
    taste: dict,
    award_boost: Callable[[str], str] = award_boost_of,
    legacy_pairs: list[dict] | None = None,
    until: str | None = None,
    today: str | None = None,
    visit: Callable[[dict, Posterior, int, dict[str, Vec]], None] | None = None,
    themes: dict | None = None,
) -> Model:
    resolved = resolve_themes(themes, taste, books, authors)
    space = build_feature_space(taste, books, resolved, authors)
    read_series = finished_series(books)

    def features_of(b: dict) -> Vec:
        return feature_vector(b, space, authors, taste, award_boost, read_series)

    vectors = {b["id"]: features_of(b) for b in books}

    def side_vector(side: dict) -> Vec:
        v = vectors.get(side["book_id"]) if side.get("book_id") else None
        if v is not None:
            return v
        x = zeros(len(space["names"]))
        x[space["index"]["bias"]] = 1.0
        for i, t in enumerate(side.get("tags") or []):
            j = space["index"].get(f"tag:{t}")
            if j is not None:
                x[j] = max(x[j], math.pow(OWN_DECAY, i))
        return x

    if legacy_pairs is None:
        legacy_pairs = LEGACY_PAIRS
    all_obs = derive_observations(books, taste, legacy_pairs)
    observations = [o for o in all_obs if o["date"] <= until] if until else all_obs
    mean, variance = prior_for(space, taste)
    post = Posterior(space, mean[:], prior_covariance(space, variance, vectors.values()), variance)
    for k, o in enumerate(observations):
        drift(post, o["date"])
        if visit:
            visit(o, post, k, vectors)
        apply_observation(post, o, vectors, side_vector)
        post.events += 1
    if today:
        drift(post, today)
    model = Model(post, vectors, observations, features_of, side_vector, slider_weights(taste), legacy_pairs)
    model.themes = resolved
    post.fingerprint = fingerprint(model)
    return model


def book_sides_of(o: dict, vectors: dict[str, Vec]) -> int:
    """Sides of a pair that resolve to a catalogue book (each carries a book residual)."""
    return sum(1 for s in (o["a"], o["b"]) if s.get("book_id") and s["book_id"] in vectors)


def apply_observation(post: Posterior, o: dict, vectors: dict[str, Vec], side_vector) -> None:
    kind = o["kind"]
    if kind == "pair":
        xa = side_vector(o["a"])
        xb = side_vector(o["b"])
        d = sub(xa, xb) if o["winner"] == "a" else sub(xb, xa)
        update_linear(post, d, pair_noise_sd(book_sides_of(o, vectors)), 0, math.inf)
        return
    x = vectors.get(o["book_id"])
    if x is None:
        return
    if kind == "rating":
        post.rating_sum += o["value"]
        post.rating_count += 1
        _recentre(post, (RATING_PRIOR_MEAN * RATING_PRIOR_COUNT + post.rating_sum) / (RATING_PRIOR_COUNT + post.rating_count))
        y = o["value"] - post.rating_mean
        update_linear(post, x, NOISE["rating"], y, y)
    elif kind == "triage":
        if o["choice"] == "pass":
            update_linear(post, x, NOISE["triage"], -math.inf, TRIAGE_CUTS["pass_below"])
        elif o["choice"] == "must":
            update_linear(post, x, NOISE["triage"], TRIAGE_CUTS["must_above"], math.inf)
        else:
            update_linear(post, x, NOISE["triage"], TRIAGE_CUTS["pass_below"], TRIAGE_CUTS["must_above"])
    elif kind == "boost":
        update_linear(post, x, NOISE["signal"], BOOST_ABOVE, math.inf)
    elif kind == "dismiss":
        update_linear(post, x, NOISE["signal"], -math.inf, DISMISS_BELOW)
    elif kind == "dnf":
        update_linear(post, x, NOISE["dnf_base"] + NOISE["dnf_per_progress"] * o["progress"], -math.inf, 0)


def predict(post: Posterior, x: Vec) -> dict[str, float]:
    m = dot(post.mean, x)
    v = max(0.0, quad(post.cov, x))
    sd = math.sqrt(v + NOISE["rating"] * NOISE["rating"])
    raw = post.rating_mean + m
    return {
        "utility": m,
        "utility_var": v,
        "rating": max(0.5, min(5.0, raw)),
        "sd": sd,
        "p_like": norm_cdf((raw - LIKE_THRESHOLD) / sd),
    }


def contributions(post: Posterior, x: Vec) -> dict[str, float]:
    out: dict[str, float] = {}
    for i, name in enumerate(post.space["names"]):
        g = group_of(name)
        out[g] = out.get(g, 0.0) + post.mean[i] * x[i]
    return out


def tag_weight_view(post: Posterior, taste: dict) -> dict[str, dict[str, float]]:
    wbar = reference_tag_weight(taste)
    out: dict[str, dict[str, float]] = {}
    for t in post.space["tags"]:
        i = post.space["index"][f"tag:{t}"]
        w = wbar + post.mean[i] / TAG_SCALE
        out[t] = {
            "weight": js_round(max(0.2, min(2.0, w)) * 100) / 100,
            "sd": js_round((math.sqrt(post.cov[i][i]) / TAG_SCALE) * 1000) / 1000,
        }
    return out


def theme_view(post: Posterior) -> dict[str, dict[str, float]]:
    """themeView: each child theme's deviation from its parent on the slider scale."""
    out: dict[str, dict[str, float]] = {}
    for t in post.space.get("themes") or []:
        i = post.space["index"][f"theme:{t}"]
        d = js_round((post.mean[i] / TAG_SCALE) * 100) / 100
        out[t] = {"delta": d + 0.0, "sd": js_round((math.sqrt(post.cov[i][i]) / TAG_SCALE) * 1000) / 1000}
    return out


def save_posterior(post: Posterior) -> dict:
    return {
        "features": post.space["names"][:],
        "mean": [_round6(x) for x in post.mean],
        "cov": [[_round6(x) for x in row] for row in post.cov],
        "rating_mean": _round6(post.rating_mean),
        "as_of": post.as_of,
        "events": post.events,
        "fingerprint": post.fingerprint or "",
    }


def predict_saved(saved: dict, names: list[str], x: Vec) -> dict[str, float]:
    """Score a feature vector (over `names`) with a posterior the app saved (taste["model"]).

    Features the saved posterior lacks are ignored; ones it has but `names`
    lacks count as 0. This is how the weekly scan scores without replaying.
    """
    idx = {n: i for i, n in enumerate(saved["features"])}
    xs = zeros(len(saved["features"]))
    for j, n in enumerate(names):
        i = idx.get(n)
        if i is not None:
            xs[i] = x[j]
    space = {"names": saved["features"], "index": idx, "tags": [], "embedding_dims": 0}
    post = Posterior(space, list(saved["mean"]), [list(r) for r in saved["cov"]], zeros(len(xs)))
    post.rating_mean = saved["rating_mean"]
    return predict(post, xs)


# ---- themes.ts ----------------------------------------------------------------

THEME_ACTIONS = ["theme-accept", "theme-reject", "theme-rename", "theme-merge"]


def norm_label(text: str) -> str:
    """normLabel: NFKD, combining marks dropped, lower-case, non-alphanumerics → single spaces."""
    s = unicodedata.normalize("NFKD", text)
    s = re.sub("[\u0300-\u036f]", "", s).lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def theme_key(label: str) -> str:
    return norm_label(label).replace(" ", "-") or "theme"


def _hand_tag_values(book: dict, authors: list[dict]) -> dict[str, float]:
    v: dict[str, float] = {}
    for i, t in enumerate(book.get("tags") or []):
        v[t] = max(v.get(t, 0.0), math.pow(0.8, i))
    aid = book.get("author_id") or ""
    name = (book.get("author") or "").lower()
    author = next(
        (a for a in authors
         if (aid and a.get("id") == aid) or a.get("name", "").lower() == name
         or any(x.lower() == name for x in (a.get("aliases") or []))),
        None,
    )
    for t in (author or {}).get("tags") or []:
        v[t] = v.get(t, 0.0) + 0.35
    return v


def co_occurrence_parent(key: str, taste: dict, books: list[dict], authors: list[dict]) -> str | None:
    tags = taste.get("tag_weights") or {}
    parents = [t for t in BASE_TAGS if t in tags and t != key]
    score: dict[str, float] = {}
    for b in books:
        v = _hand_tag_values(b, authors)
        xk = v.get(key, 0.0)
        if xk <= 0:
            continue
        for p in parents:
            if v.get(p, 0.0) > 0:
                score[p] = score.get(p, 0.0) + xk * v[p]
    best: str | None = None
    for p in parents:
        if score.get(p, 0.0) > 0 and (best is None or score[p] > score[best] + 1e-12):
            best = p
    return best


def _decisions_of(taste: dict) -> list[tuple[dict, str]]:
    out = []
    for idx, f in enumerate(taste.get("feedback_history") or []):
        rec = f.get("theme")
        if f.get("action") not in THEME_ACTIONS or not isinstance(rec, dict) or not isinstance(rec.get("key"), str):
            continue
        out.append((rec, _day(f.get("date")) or _EPOCH, idx))
    out.sort(key=lambda x: (x[1], -x[2]))
    return [(r, d) for r, d, _ in out]


def resolve_themes(file: dict | None, taste: dict, books: list[dict] | None = None,
                   authors: list[dict] | None = None) -> list[dict]:
    """resolveThemes: themes.json + migrated custom tags + logged decisions, sorted by key."""
    books = books or []
    authors = authors or []
    tags = taste.get("tag_weights") or {}
    by_key: dict[str, dict] = {}
    for e in (file or {}).get("themes") or []:
        k = e.get("key") if isinstance(e, dict) else None
        if not isinstance(k, str) or not k or k in by_key or k in BASE_TAGS:
            continue
        parent = e.get("parent")
        t = dict(e)
        t["parent"] = parent if parent and parent in tags and parent != k else None
        t["aliases"] = list(e.get("aliases") or [])
        t["feature"] = "tag" if k in tags else "theme"
        t["merged_from"] = []
        by_key[k] = t
    fallback = _day(taste.get("updated_at")) or _EPOCH
    for key in sorted(tags):
        if key in BASE_TAGS or key in by_key:
            continue
        dates = sorted(
            _day(f.get("date")) or fallback
            for f in taste.get("feedback_history") or []
            if f.get("target") == key or key in (f.get("deltas") or {})
        )
        t = {"key": key, "label": tags[key].get("label") or key}
        if tags[key].get("description"):
            t["description"] = tags[key]["description"]
        t.update({
            "parent": co_occurrence_parent(key, taste, books, authors),
            "aliases": [],
            "status": "active",
            "added": dates[0] if dates else fallback,
            "support": sum(1 for b in books if _hand_tag_values(b, authors).get(key, 0.0) > 0),
            "feature": "tag",
            "source": "migration",
            "merged_from": [],
        })
        by_key[key] = t

    for rec, d in _decisions_of(taste):
        hit = by_key.get(rec["key"])
        if hit is None:
            continue
        t = hit
        dec = rec.get("decision")
        if dec == "accept":
            if t.get("merged_into"):
                continue
            t["status"] = "active"
            p = rec.get("parent")
            if p and p in tags and p != t["key"]:
                t["parent"] = p
            t["decided"] = d
        elif dec == "reject":
            if t["feature"] == "tag":
                continue
            t["status"] = "retired"
            t["decided"] = d
        elif dec == "rename":
            label = rec.get("label")
            if isinstance(label, str) and label.strip():
                old = t.get("label")
                t["label"] = label.strip()
                if old and old not in t["aliases"]:
                    t["aliases"].append(old)
                t["decided"] = d
        elif dec == "merge":
            into = rec.get("into")
            if not into or into == t["key"] or t["feature"] == "tag" or t.get("merged_into"):
                continue
            target = by_key.get(into)
            if target is None and into not in tags:
                continue
            if target is not None and (target.get("merged_into") or target["key"] == t["key"]):
                continue
            was_active = t.get("status") == "active"
            t["status"] = "retired"
            t["merged_into"] = into
            t["decided"] = d
            if target is not None:
                for a in [t["key"], t.get("label"), *t["aliases"]]:
                    if a and a not in target["aliases"] and a != target.get("label"):
                        target["aliases"].append(a)
                for k in [t["key"], *t["merged_from"]]:
                    if k not in target["merged_from"]:
                        target["merged_from"].append(k)
                if was_active and target.get("status") == "candidate":
                    target["status"] = "active"
                target["decided"] = d
    return [by_key[k] for k in sorted(by_key)]


def theme_feature_keys(themes: list[dict]) -> list[str]:
    return [t["key"] for t in themes if t.get("status") == "active" and t.get("feature") == "theme"]


def find_theme(themes: list[dict], text: str) -> dict | None:
    n = norm_label(text)
    if not n:
        return None
    for test in (
        lambda t: t["key"] == text,
        lambda t: norm_label(t["key"]) == n,
        lambda t: norm_label(t.get("label") or "") == n,
        lambda t: any(norm_label(a) == n for a in t["aliases"]),
    ):
        for t in themes:
            if test(t):
                return t
    return None


def theme_decision_entry(themes: list[dict], taste: dict, args: dict, today: str) -> tuple[dict | None, str]:
    """themeDecisionEntry: (log entry or None, reason). args: decision, theme, label?, into?, parent?"""
    t = find_theme(themes, args.get("theme") or "")
    if t is None:
        return None, f'unknown theme "{args.get("theme")}"'
    tags = taste.get("tag_weights") or {}
    dec = args.get("decision")
    if dec == "accept":
        raw = args.get("parent")
        parent = raw if raw and raw in tags else None
        if raw and not parent:
            return None, f'unknown parent "{raw}"'
        if t.get("merged_into"):
            return None, f'"{t["label"]}" was merged into {t["merged_into"]}'
        if t.get("status") == "active" and (not parent or parent == t.get("parent")):
            return None, f'"{t["label"]}" is already active'
        rec = {"decision": "accept", "key": t["key"]}
        if parent:
            rec["parent"] = parent
        note = f'Accepted theme "{t["label"]}"' + (f" under {tags[parent]['label']}" if parent else "")
        return {"date": today, "action": "theme-accept", "target": t["key"], "theme": rec, "note": note}, ""
    if dec == "reject":
        if t["feature"] == "tag":
            return None, f'"{t["label"]}" is a slider; remove the slider instead'
        if t.get("status") == "retired":
            return None, f'"{t["label"]}" is already retired'
        return {"date": today, "action": "theme-reject", "target": t["key"],
                "theme": {"decision": "reject", "key": t["key"]}, "note": f'Rejected theme "{t["label"]}"'}, ""
    if dec == "rename":
        label = (args.get("label") or "").strip()
        if not label:
            return None, "rename needs a new label"
        if label == t["label"]:
            return None, f'"{t["label"]}" already has that label'
        return {"date": today, "action": "theme-rename", "target": t["key"],
                "theme": {"decision": "rename", "key": t["key"], "label": label},
                "note": f'Renamed theme "{t["label"]}" to "{label}"'}, ""
    if dec == "merge":
        if t["feature"] == "tag":
            return None, f'"{t["label"]}" is a slider; it cannot be merged'
        if t.get("merged_into"):
            return None, f'"{t["label"]}" was already merged into {t["merged_into"]}'
        raw = (args.get("into") or "").strip()
        into = None if raw in tags else find_theme(themes, raw)
        into_key = raw if raw in tags else (into["key"] if into else None)
        if not into_key:
            return None, f'unknown theme "{raw}"'
        if into_key == t["key"]:
            return None, "cannot merge a theme into itself"
        if into and into.get("merged_into"):
            return None, f'"{into["label"]}" was merged into {into["merged_into"]}'
        into_label = into["label"] if into else (tags.get(into_key) or {}).get("label") or into_key
        return {"date": today, "action": "theme-merge", "target": t["key"],
                "theme": {"decision": "merge", "key": t["key"], "into": into_key},
                "note": f'Merged theme "{t["label"]}" into "{into_label}"'}, ""
    return None, f"unknown decision {dec!r}"
