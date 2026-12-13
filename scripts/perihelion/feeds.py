"""
Weekly-scan scoring and email reply commands (scanner-feeds).

Two jobs, both pure functions of the data:

1. ``score_books``: the Python twin of ``scoreBooks`` in web/lib/scoring.ts.
   Books are scored with the Bayesian preference model
   (scripts/perihelion/model.py, a line-for-line mirror of web/lib/model):
   ``match_score = round(100 · P(rating ≥ 3.75★))`` and the same
   ``triggers_email`` rule, ``matched_tags`` (definingTags, B1) and the same
   ordered breakdown. scripts/tests/test_feeds_scoring.py pins it against a
   fixture produced by the TS code (scripts/tests/fixtures/score_books_ts.json).

2. ``apply_feedback_command``: email reply commands (promote / watch / add /
   mute <Author>, boost / dismiss <Book>, tune <subgenre> <weight>). Each one
   does what the matching recorder in web/lib/signals.ts (or recordTune in
   web/lib/taste-history.ts) does: set state, prepend one FeedbackEntry
   (newest first, as the app does). None of them nudges ``tag_weights`` (B5)
   or invents author tags (B7); only ``tune`` edits a slider, and it records
   the change as ``deltas`` on a "tune" entry exactly like a slider drag, so
   the model's prior stays reconstructible. Every command is idempotent:
   replaying the same reply leaves the data unchanged and logs nothing.

Zero dependencies; deterministic given (data, today).
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from datetime import date
from typing import Any

from . import model as M

# ---- scoring (mirror of web/lib/scoring.ts) ---------------------------------------

#: Mirror of DEFAULT_EMAIL_THRESHOLD in web/lib/scoring.ts. 73 ≈ 100·Φ(0.5/0.8):
#: once the model is sure of a book only the 0.8★ rating noise is left, and
#: the email fires for books predicted half a star above the 3.75★ like line
#: (≈ 4.25★). Used when taste.json has no email_threshold.
DEFAULT_EMAIL_THRESHOLD = 73

#: Mirror of FRESH_HONOR_DAYS (scoring.ts): an honor is news for one weekly cycle.
FRESH_HONOR_DAYS = 7

_ISO_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


def _iso_day(s: Any) -> date | None:
    """JS ``new Date(`${s}T00:00:00`)`` is valid only for a bare YYYY-MM-DD."""
    if not isinstance(s, str) or not _ISO_DAY.fullmatch(s):
        return None
    try:
        return date.fromisoformat(s)
    except ValueError:
        return None


def days_until(iso: Any, ref: str | None) -> int | None:
    """Mirror of daysUntil (scoring.ts): None for partial or missing dates."""
    if not iso or not isinstance(iso, str) or len(iso) < 10 or not ref:
        return None
    a, b = _iso_day(iso), _iso_day(ref)
    if a is None or b is None:
        return None
    return (a - b).days


def has_fresh_honor(book: dict, today_iso: str) -> bool:
    """Mirror of hasFreshHonor: an honor detected (else announced) in the last 7 days."""
    for h in book.get("honors") or []:
        d = days_until(h.get("detected") or h.get("announced"), today_iso)
        if d is not None and -FRESH_HONOR_DAYS <= d <= 0:
            return True
    return False


def _r3(x: float) -> float:
    """JS Math.round(x * 1000) / 1000."""
    return M.js_round(x * 1000) / 1000


BREAKDOWN_STEPS: list[tuple[str, tuple[str, ...]]] = [
    ("tierBase", ("bias", "tier")),
    ("tagScore", ("tag", "theme", "emb")),
    ("awardScore", ("honor", "pedigree")),
    ("imprintScore", ("imprint",)),
    ("affinityBonus", ("series",)),
]


def breakdown_from_contributions(contrib: dict[str, float], rating_mean: float, sd: float, match_score: int) -> dict[str, int]:
    """Mirror of breakdownFromContributions: ordered attribution of match_score in whole points."""
    out = {k: 0 for k in ("tierBase", "affinityBonus", "tagScore", "awardScore", "imprintScore", "launchBonus", "feedbackBonus")}
    u = 0.0
    prev = 0
    for i, (key, groups) in enumerate(BREAKDOWN_STEPS):
        add = 0.0
        for g in groups:
            add += contrib.get(g, 0.0)
        u += add
        if i == len(BREAKDOWN_STEPS) - 1:
            cum = match_score
        else:
            cum = int(M.js_round(100 * M.norm_cdf((rating_mean + u - M.LIKE_THRESHOLD) / sd)))
        out[key] = cum - prev
        prev = cum
    return out


class ScanModel:
    """The posterior the scan scores with, plus how to featurise a book for it.

    source: "replay" (rebuilt from data/*.json, exactly what the app's
    scoreBooks computes from the same data) or "saved" (taste.json `model`,
    written by the app on sync). reason: why that source was chosen (see
    SAVED_MODEL_REASONS); fingerprint: the replay's fingerprint (model.py).
    """

    def __init__(
        self,
        post: M.Posterior,
        features_of: Callable[[dict], M.Vec],
        vectors: dict[str, M.Vec],
        source: str,
        reason: str = "",
        fingerprint: str = "",
    ) -> None:
        self.post = post
        self.features_of = features_of
        self.vectors = vectors
        self.source = source
        self.reason = reason
        self.fingerprint = fingerprint

    def vector(self, book: dict) -> M.Vec:
        v = self.vectors.get(book.get("id", ""))
        return v if v is not None else self.features_of(book)

    def predict(self, book: dict) -> dict[str, float]:
        return M.predict(self.post, self.vector(book))

    def info(self) -> dict[str, Any]:
        """The `model` block of upcoming.json / digest-latest.json / scan-brief.json."""
        return {
            "source": self.source,
            "reason": self.reason,
            "events": self.post.events,
            "as_of": self.post.as_of,
            "fingerprint": self.fingerprint,
        }


def _saved_space(names: list[str], theme_sources: dict[str, list[str]] | None = None) -> dict:
    themes = [n[6:] for n in names if n.startswith("theme:")]
    return {
        "names": list(names),
        "index": {n: i for i, n in enumerate(names)},
        "tags": [n[4:] for n in names if n.startswith("tag:")],
        "embedding_dims": sum(1 for n in names if n.startswith("emb:")),
        "themes": themes,
        # Merged keys count for their target (resolve_themes); taken from the replay's space.
        "theme_sources": {t: (theme_sources or {}).get(t, [t]) for t in themes},
    }


def posterior_from_saved(saved: dict, today_iso: str | None,
                         theme_sources: dict[str, list[str]] | None = None) -> M.Posterior:
    """Rebuild a Posterior from taste.json `model` and drift it to today.

    The saved posterior has no prior variances, but they are a pure function
    of the feature names (PRIOR_SD per group, posterior.ts priorFor), so the
    random-walk drift Σ += q·Δt (Kalman; Glicko) from `as_of` to today is
    the same one the app would apply if it rebuilt the model today.
    """
    names = list(saved["features"])
    space = _saved_space(names, theme_sources)
    prior_var = [M.PRIOR_SD.get(M.group_of(n), 0.2) ** 2 for n in names]
    post = M.Posterior(space, [float(x) for x in saved["mean"]], [[float(x) for x in r] for r in saved["cov"]], prior_var)
    post.rating_mean = float(saved.get("rating_mean", M.RATING_PRIOR_MEAN))
    post.as_of = saved.get("as_of") or "1970-01-01"
    post.events = int(saved.get("events") or 0)
    if today_iso:
        M.drift(post, today_iso)
    return post


def _valid_saved(saved: Any) -> bool:
    if not isinstance(saved, dict):
        return False
    names, mean, cov = saved.get("features"), saved.get("mean"), saved.get("cov")
    if not isinstance(names, list) or not names or "bias" not in names:
        return False
    n = len(names)
    return (
        isinstance(mean, list)
        and len(mean) == n
        and isinstance(cov, list)
        and len(cov) == n
        and all(isinstance(r, list) and len(r) == n for r in cov)
        and all(isinstance(x, (int, float)) and math.isfinite(x) for x in mean)
    )


#: Why scan_model chose its source (ScanModel.reason). "fingerprint-match" is
#: the only reason the saved posterior is used.
SAVED_MODEL_REASONS = (
    "fingerprint-match",  # saved: same replay inputs as the data → same posterior
    "no-saved-model",  # replay: taste.json has no `model`
    "invalid-saved-model",  # replay: `model` is malformed (shapes, non-finite)
    "fingerprint-missing",  # replay: saved before fingerprints existed (or empty)
    "embedding-mismatch",  # replay: emb:* dims differ from the books / embedding_basis.json
    "fingerprint-mismatch",  # replay: data changed since the save (reply command, new rating, slider…)
)


def _emb_dims(names: list[str]) -> int:
    return sum(1 for n in names if isinstance(n, str) and n.startswith("emb:"))


def _saved_staleness(saved: Any, replay: M.Model, embedding_basis: dict | None) -> str:
    """The reason to distrust taste["model"], or "fingerprint-match" when it can be used."""
    if saved is None:
        return "no-saved-model"
    if not _valid_saved(saved):
        return "invalid-saved-model"
    fp = saved.get("fingerprint")
    if not isinstance(fp, str) or not fp:
        return "fingerprint-missing"
    dims = _emb_dims(saved["features"])
    if dims != replay.post.space["embedding_dims"]:
        return "embedding-mismatch"
    if embedding_basis is not None:
        k = embedding_basis.get("k")
        if isinstance(k, int) and dims and dims != k:
            return "embedding-mismatch"
        # A save that records its basis must match the current one (forward-compatible:
        # savePosterior does not write basis_id yet). Without it, a basis fitted on or
        # after the day of the save means the book embeddings may have been rewritten
        # under the saved emb:* weights; the replay is always correct, so be conservative.
        sid, bid = saved.get("basis_id"), embedding_basis.get("id")
        if sid and bid:
            if sid != bid:
                return "embedding-mismatch"
        elif dims and str(embedding_basis.get("fitted_on") or "") >= str(saved.get("as_of") or "9999"):
            return "embedding-mismatch"
    if fp != M.fingerprint(replay):
        return "fingerprint-mismatch"
    return "fingerprint-match"


def scan_model(
    books: list[dict],
    authors: list[dict],
    taste: dict,
    today_iso: str,
    embedding_basis: dict | None = None,
    legacy_pairs: list[dict] | None = None,
    themes: dict | None = None,
) -> ScanModel:
    """The model the weekly scan scores with.

    Replays the events in data/*.json from the slider prior (build_model,
    with the deck's LEGACY_PAIRS like the app; no events = the prior), and
    uses the posterior the app saved (taste["model"]) only when it is
    provably the same posterior: its `fingerprint` equals the replay's
    (model.fingerprint hashes feature names, sliders, every observation and
    the legacy pairs), and its emb:* dimensions match the books and, when
    data/embedding_basis.json exists, the basis' k (A2).

    Why not "saved when it has seen at least as many events" (the old rule):
    a `tune` reply changes the sliders, not the event count, and the app's
    saved model counted legacy A/B picks the Python replay used to skip, so
    a stale save kept winning and email replies never reached the scores.
    With equal fingerprints the two posteriors agree to the 1e-6 rounding of
    savePosterior, so nothing is lost by preferring the replay otherwise.

    embedding_basis: parsed data/embedding_basis.json or None.
    legacy_pairs: the archetype pairs legacy A/B entries resolve against
    (default model.LEGACY_PAIRS, the app's archetypes.ts); tests pass the
    golden pairs.
    """
    pairs = M.LEGACY_PAIRS if legacy_pairs is None else legacy_pairs
    replay = M.build_model(books, authors, taste, legacy_pairs=pairs, today=today_iso, themes=themes)
    fp = replay.post.fingerprint or M.fingerprint(replay)
    saved = taste.get("model")
    reason = _saved_staleness(saved, replay, embedding_basis)
    if reason == "fingerprint-match":
        post = posterior_from_saved(saved, today_iso, replay.post.space.get("theme_sources"))
        read_series = M.finished_series(books)

        def features_of(b: dict) -> M.Vec:
            return M.feature_vector(b, post.space, authors, taste, M.award_boost_of, read_series)

        return ScanModel(post, features_of, {b["id"]: features_of(b) for b in books}, "saved", reason, fp)
    return ScanModel(replay.post, replay.features_of, replay.vectors, "replay", reason, fp)


def email_threshold(taste: dict) -> float:
    """``Number(taste.email_threshold ?? DEFAULT_EMAIL_THRESHOLD)``."""
    t = taste.get("email_threshold")
    return float(DEFAULT_EMAIL_THRESHOLD if t is None else t)


#: Displayed stars are clamped to the rating scale (mirror of STARS_MIN / STARS_MAX).
STARS_MIN = 0.5
STARS_MAX = 5.0


def _one_decimal(x: float) -> str:
    """JS ``(Math.round(x * 10) / 10).toFixed(1)``: half rounds up, unlike round()."""
    return f"{M.js_round(x * 10) / 10:.1f}"


def format_prediction(prediction: dict | None) -> str:
    """Mirror of ``formatPrediction`` (web/lib/scoring.ts, plan G1 / D1).

    Predicted stars ± predictive sd, one decimal each ("4.2★ ± 0.6"), stars
    clamped to [0.5, 5], sd ≥ 0; no prediction → "—". This is what the
    digest, RSS, iCal and Markdown text show; ``match_score`` stays internal
    (sorting, email threshold). Pinned by data/fixtures/format_prediction.json.
    """
    if not prediction:
        return "—"
    rating = prediction.get("rating")
    if not isinstance(rating, (int, float)) or not math.isfinite(rating):
        return "—"
    sd = prediction.get("sd")
    sd = max(0.0, float(sd)) if isinstance(sd, (int, float)) and math.isfinite(sd) else 0.0
    stars = max(STARS_MIN, min(STARS_MAX, float(rating)))
    return f"{_one_decimal(stars)}★ ± {_one_decimal(sd)}"


def score_books(
    books: list[dict],
    authors: list[dict],
    taste: dict,
    today_iso: str,
    model: ScanModel | None = None,
) -> list[dict]:
    """Mirror of scoreBooks (web/lib/scoring.ts). Returns new dicts; inputs are not mutated.

    match_score    round(100 · pLike)
    triggers_email not muted, not dismissed, not backlist (plan B7), and (core
                   author, match_score ≥ threshold, or an honor detected in the
                   last 7 days)
    matched_tags   definingTags (own tags in order, then the author's)
    breakdown      breakdown_from_contributions (TS ScoreBreakdown keys)
    prediction     {rating, sd, pLike, utility, contributions}, rounded to 1e-3
    """
    m = model or scan_model(books, authors, taste, today_iso)
    known = set((taste.get("tag_weights") or {}).keys())
    threshold = email_threshold(taste)
    out: list[dict] = []
    for book in books:
        author = M.find_author(book, authors)
        tier = (author or {}).get("tier") if author and author.get("tier") is not None else None
        if tier is None:
            tier = book.get("tier") if book.get("tier") is not None else "discovered"
        x = m.vector(book)
        p = M.predict(m.post, x)
        contrib = M.contributions(m.post, x)
        match_score = int(M.js_round(100 * p["p_like"]))
        triggers = (
            tier != "muted"
            and book.get("user_signal") != "dismissed"
            and book.get("origin") != "backlist"
            and (tier == "core" or match_score >= threshold or has_fresh_honor(book, today_iso))
        )
        scored = dict(book)
        scored.update(
            {
                "match_score": match_score,
                "tier": tier,
                "days_until_release": days_until(book.get("release_date"), today_iso),
                "triggers_email": triggers,
                "matched_tags": M.defining_tags(book, author, known),
                "breakdown": breakdown_from_contributions(contrib, m.post.rating_mean, p["sd"], match_score),
                "prediction": {
                    "rating": _r3(p["rating"]),
                    "sd": _r3(p["sd"]),
                    "pLike": _r3(p["p_like"]),
                    "utility": _r3(p["utility"]),
                    "contributions": {k: _r3(v) for k, v in contrib.items()},
                },
            }
        )
        out.append(scored)
    return out


# ---- email reply commands ---------------------------------------------------------

AUTHOR_ACTIONS = {"promote": "core", "add": "core", "watch": "watchlist", "mute": "muted"}
BOOK_ACTIONS = {"boost": "liked", "dismiss": "dismissed"}

#: Slider granularity in the taste drawer (step 0.05); a tune reply snaps to it
#: so an emailed value lands on a position the slider can show.
TUNE_STEP = 0.05
#: Slider range (posterior.ts sliderWeights clamps to the same 0.2–2.0).
TUNE_MIN, TUNE_MAX = 0.2, 2.0

_COMMAND = re.compile(
    r"^\s*(promote|watch|add|mute|boost|dismiss|tune|theme)\s*[:\-]?\s+(.+?)\s*$",
    re.IGNORECASE,
)
_THEME_ARG = re.compile(r"^(accept|reject|rename|merge)\s+(.+)$", re.IGNORECASE)
_THEME_SPLIT = {
    "accept": re.compile(r"^(.+?)\s+(?:under|parent)\s+(.+)$", re.IGNORECASE),
    "rename": re.compile(r"^(.+?)\s+(?:to|as|=)\s+(.+)$", re.IGNORECASE),
    "merge": re.compile(r"^(.+?)\s+(?:into|with|->|=>)\s+(.+)$", re.IGNORECASE),
}
_TUNE_ARG = re.compile(r"^(.+?)\s*(?:=|to|:)?\s*(-?\d+(?:\.\d+)?)$", re.IGNORECASE)


def affinity_for_tier(tier: str) -> int:
    """Mirror of affinityForTier (signals.ts)."""
    return 5 if tier == "core" else 4 if tier == "watchlist" else 1


def _slugify(text: str) -> str:
    """Mirror of slugify (scoring.ts)."""
    return re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", text.lower())) or "item"


def _result(status: str, message: str, entry: dict | None = None) -> dict:
    return {"status": status, "message": message, "entry": entry}


def _log(taste: dict, entry: dict) -> dict:
    """Prepend, newest first, like logged() in signals.ts (derive_observations relies on the order)."""
    taste["feedback_history"] = [entry, *(taste.get("feedback_history") or [])]
    return entry


def _find_author(authors: list[dict], name: str) -> dict | None:
    aid = _slugify(name)
    low = name.lower()
    for a in authors:
        if a.get("id") == aid or a.get("name", "").lower() == low or any(x.lower() == low for x in a.get("aliases") or []):
            return a
    return None


def _find_book(books: list[dict], ref: str) -> dict | None:
    low = ref.strip().strip("\"'“”‘’").lower()
    for b in books:
        if b.get("id") == low:
            return b
    for b in books:
        if b.get("title", "").lower() == low:
            return b
    return None


def _author_command(action: str, name: str, authors_data: dict, taste: dict, today_iso: str) -> dict:
    tier = AUTHOR_ACTIONS[action]
    authors = authors_data.setdefault("authors", [])
    existing = _find_author(authors, name)
    if existing is None:
        # recordAddAuthor: tags empty unless given (B7). The weekly enrichment fills them.
        authors.append(
            {
                "id": _slugify(name),
                "name": name,
                "tier": tier,
                "affinity": affinity_for_tier(tier),
                "tags": [],
                "notable_works": [],
                "similar_to": [],
            }
        )
        entry = _log(taste, {"date": today_iso, "action": "author-add", "target": name, "note": f"Added {name} to {tier} (email reply)"})
        return _result("applied", f"Applied: {action} -> {name} (added to {tier})", entry)
    if existing.get("tier") == tier:
        return _result("noop", f"No change: {existing['name']} is already {tier}")
    old = existing.get("tier")
    existing["tier"] = tier
    existing["affinity"] = affinity_for_tier(tier)
    entry = _log(
        taste,
        {
            "date": today_iso,
            "action": "author-move",
            "target": existing["name"],
            "note": f"Moved {existing['name']} from {old} to {tier} (email reply)",
        },
    )
    return _result("applied", f"Applied: {action} -> {existing['name']} ({old} -> {tier})", entry)


def _book_command(action: str, ref: str, books_data: dict | None, taste: dict, today_iso: str) -> dict:
    books = (books_data or {}).get("books") or []
    book = _find_book(books, ref)
    if book is None:
        return _result("ignored", f"Ignored: no tracked book matches {ref!r}")
    signal = BOOK_ACTIONS[action]
    # Idempotent: a reply sets the signal, it never toggles (unlike the app's boost button).
    if book.get("user_signal") == signal:
        return _result("noop", f"No change: {book['title']!r} is already {signal}")
    book["user_signal"] = signal
    verb = "Boosted" if action == "boost" else "Dismissed"
    entry = _log(
        taste,
        {"date": today_iso, "action": action, "target": book["title"], "book_id": book["id"], "note": f'{verb} "{book["title"]}" (email reply)'},
    )
    return _result("applied", f"Applied: {action} -> {book['title']}", entry)


def _tune_command(arg: str, taste: dict, today_iso: str) -> dict:
    m = _TUNE_ARG.match(arg)
    if not m:
        return _result("ignored", f"Ignored: tune needs a subgenre and a weight, e.g. 'tune hard-sf 1.4' (got {arg!r})")
    ref, value = m.group(1).strip().lower(), float(m.group(2))
    weights = taste.get("tag_weights") or {}
    key = next((k for k in sorted(weights) if k.lower() == ref or str(weights[k].get("label", "")).lower() == ref), None)
    if key is None:
        return _result("ignored", f"Ignored: no subgenre {m.group(1).strip()!r}")
    target = max(TUNE_MIN, min(TUNE_MAX, M.js_round(value / TUNE_STEP) * TUNE_STEP))
    target = M.js_round(target * 100) / 100
    current = float(weights[key].get("weight", 1.0))
    change = M.js_round((target - current) * 1000) / 1000
    if change == 0:
        return _result("noop", f"No change: {key} is already {target:.2f}")
    weights[key]["weight"] = target
    taste["feedback_history"] = _record_tune(taste.get("feedback_history") or [], key, weights[key].get("label", key), change, today_iso)
    return _result("applied", f"Applied: tune {key} {current:.2f} -> {target:.2f}", taste["feedback_history"][0])


def _record_tune(history: list[dict], tag: str, label: str, change: float, today_iso: str) -> list[dict]:
    """Mirror of recordTune (web/lib/taste-history.ts): same-day tunes merge into one entry."""
    if change == 0:
        return history
    if history:
        head, rest = history[0], history[1:]
        if head.get("action") == "tune" and head.get("date") == today_iso and head.get("deltas"):
            deltas = dict(head["deltas"])
            deltas[tag] = M.js_round((deltas.get(tag, 0) + change) * 1000) / 1000
            if deltas[tag] == 0:
                del deltas[tag]
            tags = list(deltas)
            merged = {
                **head,
                "target": tags[0] if len(tags) == 1 else "sliders",
                "note": f"Tuned {len(tags)} subgenre slider{'' if len(tags) == 1 else 's'}",
                "deltas": deltas,
            }
            return [merged, *rest]
    return [{"date": today_iso, "action": "tune", "target": tag, "note": f"Tuned {label}", "deltas": {tag: M.js_round(change * 1000) / 1000}}, *history]


def _unquote(text: str) -> str:
    return text.strip().strip("\"'“”‘’").strip()


def _theme_command(arg: str, taste: dict, today_iso: str, books_data: dict | None, authors_data: dict,
                   themes_data: dict | None) -> dict:
    """theme accept|reject|rename|merge …: the same log entry as recordThemeDecision (signals.ts),
    built by model.theme_decision_entry (TS themeDecisionEntry; golden-tested)."""
    m = _THEME_ARG.match(arg)
    if not m:
        return _result("ignored", "Ignored: theme needs accept|reject|rename|merge and a theme, "
                                  f"e.g. 'theme accept solarpunk' (got {arg!r})")
    decision, rest = m.group(1).lower(), m.group(2).strip()
    args: dict[str, str] = {"decision": decision, "theme": _unquote(rest)}
    split = _THEME_SPLIT.get(decision)
    sm = split.match(rest) if split else None
    if decision == "accept" and sm:
        args["theme"], args["parent"] = _unquote(sm.group(1)), _resolve_tag(taste, _unquote(sm.group(2)))
    elif decision == "rename":
        if not sm:
            return _result("ignored", f"Ignored: rename needs 'theme rename <theme> to <label>' (got {arg!r})")
        args["theme"], args["label"] = _unquote(sm.group(1)), _unquote(sm.group(2))
    elif decision == "merge":
        if not sm:
            return _result("ignored", f"Ignored: merge needs 'theme merge <theme> into <theme>' (got {arg!r})")
        args["theme"], args["into"] = _unquote(sm.group(1)), _resolve_tag(taste, _unquote(sm.group(2)))
    themes = M.resolve_themes(themes_data, taste, (books_data or {}).get("books") or [], authors_data.get("authors") or [])
    entry, reason = M.theme_decision_entry(themes, taste, args, today_iso)
    if entry is None:
        status = "noop" if "already" in reason else "ignored"
        return _result(status, f"{'No change' if status == 'noop' else 'Ignored'}: {reason}")
    _log(taste, entry)
    return _result("applied", f"Applied: {entry['note']}", entry)


def _resolve_tag(taste: dict, ref: str) -> str:
    """A subgenre named by key or label → its key (else the text unchanged, for theme lookup)."""
    weights = taste.get("tag_weights") or {}
    low = ref.lower()
    return next((k for k in sorted(weights) if k.lower() == low or str(weights[k].get("label", "")).lower() == low), ref)


def apply_feedback_command(
    command: str,
    authors_data: dict,
    taste_data: dict,
    today_iso: str,
    books_data: dict | None = None,
    themes_data: dict | None = None,
) -> dict:
    """Apply one email reply command; mutates the data dicts in place.

    Returns {"status": "applied" | "noop" | "ignored", "message", "entry"}.

      promote|add <Author>   tier core     (author-move, or author-add with no tags)
      watch <Author>         tier watchlist
      mute <Author>          tier muted
      boost <Book title|id>  user_signal liked      (model: probit u > 0.2)
      dismiss <Book title|id> user_signal dismissed (model: probit u < −0.1)
      tune <subgenre> <w>    set the slider to w (0.2–2.0, step 0.05), logged as a tune with deltas
      theme accept <theme> [under <subgenre>]   activate a candidate theme (plan F4)
      theme reject <theme>                      retire it
      theme rename <theme> to <label>           change its label (key stays)
      theme merge <theme> into <theme|subgenre> fold it into another (keys mapped)
        Themes are named by key, label or alias (data/themes.json, themes_data).
        Logged as theme-* entries with a `theme` record, identical to the app's
        recordThemeDecision; no prediction moves until books with the theme are rated.

    Tier moves are not taste observations (tier is a model feature), so they
    log "author-move" and touch no tag weights (B5). Idempotent: a command
    whose end state already holds is a no-op and logs nothing.
    """
    m = _COMMAND.match(command or "")
    if not m:
        return _result("ignored", f"Ignored unrecognized command: {command}")
    action, arg = m.group(1).lower(), m.group(2).strip()
    if action in AUTHOR_ACTIONS:
        return _author_command(action, arg, authors_data, taste_data, today_iso)
    if action in BOOK_ACTIONS:
        return _book_command(action, arg, books_data, taste_data, today_iso)
    if action == "theme":
        return _theme_command(arg, taste_data, today_iso, books_data, authors_data, themes_data)
    return _tune_command(arg, taste_data, today_iso)
