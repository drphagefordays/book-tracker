"""Email reply commands (feeds.apply_feedback_command): events, not tag nudges (B5, B7)."""

from __future__ import annotations

import copy

import pytest
from perihelion import feeds as F
from perihelion import model as M

TODAY = "2026-12-12"


def state():
    authors = {
        "authors": [
            {"id": "martha-wells", "name": "Martha Wells", "tier": "watchlist", "affinity": 4, "tags": ["space-opera", "post-human-ai"], "aliases": ["M. Wells"]},
            {"id": "ted-chiang", "name": "Ted Chiang", "tier": "core", "affinity": 5, "tags": ["first-contact"]},
        ]
    }
    taste = {
        "email_threshold": 73,
        "tag_weights": {
            "space-opera": {"label": "Space Opera", "weight": 1.2},
            "post-human-ai": {"label": "Post-Human & AI Minds", "weight": 1.0},
            "first-contact": {"label": "First Contact", "weight": 1.1},
        },
        "feedback_history": [{"date": "2026-12-01", "action": "init", "target": "taste-profile"}],
    }
    books = {"books": [{"id": "murderbot-9", "title": "System Collapse II", "author": "Martha Wells", "author_id": "martha-wells", "tags": ["space-opera"]}]}
    return authors, taste, books


def apply(cmd, a, t, b):
    return F.apply_feedback_command(cmd, a, t, TODAY, b)


def test_promote_moves_tier_and_logs_author_move_without_touching_weights():
    a, t, b = state()
    before = copy.deepcopy(t["tag_weights"])
    r = apply("promote Martha Wells", a, t, b)
    assert r["status"] == "applied"
    mw = a["authors"][0]
    assert (mw["tier"], mw["affinity"]) == ("core", 5)
    assert t["tag_weights"] == before  # B5: no nudges
    head = t["feedback_history"][0]  # newest first, like signals.ts logged()
    assert head["action"] == "author-move" and head["target"] == "Martha Wells" and head["date"] == TODAY
    assert "deltas" not in head


@pytest.mark.parametrize("cmd", ["promote Martha Wells", "watch Ted Chiang", "mute Martha Wells", "add New Person", "boost System Collapse II", "dismiss murderbot-9", "tune space-opera 1.5"])
def test_every_command_is_idempotent(cmd):
    a, t, b = state()
    first = apply(cmd, a, t, b)
    assert first["status"] == "applied"
    snap = copy.deepcopy((a, t, b))
    second = apply(cmd, a, t, b)
    assert second["status"] == "noop"
    assert (a, t, b) == snap


def test_add_unknown_author_invents_no_tags():
    a, t, b = state()
    apply("add Becky Chambers", a, t, b)
    new = a["authors"][-1]
    assert new == {"id": "becky-chambers", "name": "Becky Chambers", "tier": "core", "affinity": 5, "tags": [], "notable_works": [], "similar_to": []}
    assert t["feedback_history"][0]["action"] == "author-add"


def test_add_existing_author_promotes_and_watch_by_alias():
    a, t, b = state()
    apply("add Martha Wells", a, t, b)
    assert a["authors"][0]["tier"] == "core"
    apply("watch M. Wells", a, t, b)
    assert a["authors"][0]["tier"] == "watchlist"
    assert len(a["authors"]) == 2


def test_mute_unknown_author_adds_muted():
    a, t, b = state()
    apply("mute: Someone Else", a, t, b)
    assert a["authors"][-1]["tier"] == "muted" and a["authors"][-1]["affinity"] == 1


def test_boost_and_dismiss_are_model_observations():
    a, t, b = state()
    apply('boost "System Collapse II"', a, t, b)
    book = b["books"][0]
    assert book["user_signal"] == "liked"
    assert t["feedback_history"][0]["book_id"] == "murderbot-9"
    obs = M.derive_observations(b["books"], t)
    assert obs == [{"kind": "boost", "book_id": "murderbot-9", "date": TODAY}]
    apply("dismiss System Collapse II", a, t, b)
    obs = M.derive_observations(b["books"], t)
    assert obs == [{"kind": "dismiss", "book_id": "murderbot-9", "date": TODAY}]


def test_unknown_book_is_ignored():
    a, t, b = state()
    snap = copy.deepcopy((a, t, b))
    assert apply("boost Nope", a, t, b)["status"] == "ignored"
    assert (a, t, b) == snap


def test_tune_sets_slider_and_records_deltas_like_record_tune():
    a, t, b = state()
    r = apply("tune Space Opera to 1.53", a, t, b)  # by label; snaps to the 0.05 slider step
    assert r["status"] == "applied"
    assert t["tag_weights"]["space-opera"]["weight"] == 1.55
    head = t["feedback_history"][0]
    assert head == {"date": TODAY, "action": "tune", "target": "space-opera", "note": "Tuned Space Opera", "deltas": {"space-opera": 0.35}}
    apply("tune post-human-ai 0.8", a, t, b)  # same day: merges into one entry
    head = t["feedback_history"][0]
    assert head["deltas"] == {"space-opera": 0.35, "post-human-ai": -0.2}
    assert head["target"] == "sliders"
    assert len(t["feedback_history"]) == 2
    # Tune entries are prior edits: slider_weights keeps the new values.
    assert M.slider_weights(t)["space-opera"] == 1.55


def test_tune_clamps_and_rejects_unknown():
    a, t, b = state()
    apply("tune first-contact 9", a, t, b)
    assert t["tag_weights"]["first-contact"]["weight"] == 2.0
    assert apply("tune nonsense 1.0", a, t, b)["status"] == "ignored"
    assert apply("tune space-opera", a, t, b)["status"] == "ignored"


def test_unrecognized_command():
    a, t, b = state()
    assert apply("hello there", a, t, b)["status"] == "ignored"


def test_author_moves_do_not_change_tag_posterior_means_beyond_tier():
    """A move changes x (tier feature) but adds no observation: the posterior is the prior."""
    a, t, b = state()
    apply("promote Martha Wells", a, t, b)
    assert M.derive_observations(b["books"], t) == []
