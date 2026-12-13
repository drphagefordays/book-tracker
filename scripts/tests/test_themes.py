"""Open theme vocabulary (plan F): enrichment candidates, theme_probs, email `theme` replies, brief sections.

No network: Claude is the fake client from test_enrich, embeddings use the hashed fallback.
"""

from __future__ import annotations

import copy
import json
import math
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import enrich
from perihelion import feeds as F
from perihelion import model as M
from perihelion import scan_brief as SB
from perihelion import schema as S
from perihelion.enrich import claude as cl
from perihelion.enrich import embeddings as emb
from perihelion.enrich import themes as th
from test_enrich import DESC, FakeClient, answer, message, no_ol

GOLDEN = json.loads((ROOT / "data" / "fixtures" / "model_golden.json").read_text(encoding="utf-8"))
TH = GOLDEN["themed"]
INP = GOLDEN["inputs"]
TASTE = json.loads((ROOT / "data" / "fixtures" / "snapshot" / "taste.json").read_text(encoding="utf-8"))
# Proposal and migration tests pin their arithmetic on the base subgenres only:
# any extra slider in data/taste.json (6a1a1db added six frontier ones) is a
# custom theme that migration would add, which is correct but not what they test.
TASTE_BASE = {**TASTE, "tag_weights": {k: v for k, v in TASTE["tag_weights"].items() if k in M.BASE_TAGS}}


def _book(i, themes, tags=("space-opera",)):
    return {"id": f"b{i}", "title": f"Book {i}", "author": f"Author {i}", "release_date": "2027-01-01",
            "tags": list(tags), "llm_profile": {"description": DESC, "themes": themes}}


def _t(label, conf=0.8, desc=""):
    return {"label": label, "description": desc, "confidence": conf}


def _embedder(books):
    e = emb.HashedTfidfEmbedder()
    e.fit([DESC] + [t["label"] for b in books for t in b["llm_profile"]["themes"]])
    return e


# ---------------------------------------------------------------- claude output


def test_validate_themes_is_lenient_and_normalised():
    raw = [_t("  Generation   Ship. ", 0.9), _t("generation ship", 0.4), _t("x" * 3, "high"),
           {"label": 3}, _t("one two three four five six seven"), _t("Climate migration", 1.4, "people move")]
    out = cl.validate_themes(raw)
    assert out == [{"label": "climate migration", "description": "people move", "confidence": 1.0},
                   {"label": "generation ship", "description": "", "confidence": 0.9}]
    assert cl.validate_themes(None) == []
    assert len(cl.validate_themes([_t(f"theme {i}") for i in range(20)])) == cl.MAX_THEMES


def test_schema_asks_for_themes_and_profile_carries_them():
    s = cl.book_schema(cl.tag_vocabulary(TASTE))
    assert "themes" in s["required"] and s["properties"]["themes"]["items"]["additionalProperties"] is False
    prof = {**cl.validate_profile(answer(themes=[_t("generation ship")]), cl.tag_vocabulary(TASTE)), "input_hash": "h"}
    b: dict = {"id": "x"}
    cl.apply_profile(b, prof)
    assert b["llm_profile"]["themes"] == [{"label": "generation ship", "description": "", "confidence": 0.8}]
    assert b["llm_profile"]["prompt_version"] == "2026-12-12.2"
    assert S.validate("books", {"schema_version": 2, "updated_at": "", "books": [
        {**b, "author": "A", "title": "T", "release_date": "2027", "llm_profile": {**b["llm_profile"], "series": {"confidence": 0}}}]}) == []


# ---------------------------------------------------------------- clustering


def _naive_upgma(vs, thr):
    clusters = [[i] for i in range(len(vs))]

    def avg(a, b):
        return sum(th._cos(vs[i], vs[j]) for i in a for j in b) / (len(a) * len(b))

    while True:
        best = None
        for x in range(len(clusters)):
            for y in range(x + 1, len(clusters)):
                s = avg(clusters[x], clusters[y])
                if s >= thr and (best is None or s > best[0] + 1e-12):
                    best = (s, x, y)
        if best is None:
            return sorted(sorted(c) for c in clusters)
        _, x, y = best
        clusters[x] = clusters[x] + clusters[y]
        del clusters[y]


def test_average_linkage_equals_naive_upgma():
    rand = M.mulberry32(7)
    for trial in range(20):
        centers = [th._l2([M.gaussian(rand) for _ in range(6)]) for _ in range(3)]
        vs = [th._l2([c + 0.35 * M.gaussian(rand) for c in centers[k % 3]]) for k in range(12)]
        for thr in (0.3, 0.6, 0.85):
            assert th.average_linkage(vs, thr) == _naive_upgma(vs, thr), (trial, thr)


def test_average_linkage_edge_cases():
    assert th.average_linkage([], 0.5) == []
    assert th.average_linkage([[1.0, 0.0]], 0.5) == [[0]]
    assert th.average_linkage([[1.0, 0.0], [1.0, 0.0], [0.0, 1.0]], 0.9) == [[0, 1], [2]]
    assert th.cohesion([[1.0, 0.0], [0.0, 1.0]], [0, 1]) == 0.0


# ---------------------------------------------------------------- candidates


def _catalogue():
    return [
        _book(1, [_t("generation ship", 0.9, "a voyage across centuries"), _t("hard science fiction", 0.9)]),
        _book(2, [_t("generation ship", 0.8), _t("hard science fiction", 0.8), _t("pirate queen", 0.9)]),
        _book(3, [_t("generation ship", 0.7), _t("hard science fiction", 0.7), _t("pirate queen", 0.9)]),
        _book(4, [_t("generation ship", 0.3), _t("lonely lighthouse", 0.9)]),  # below MIN_CONFIDENCE
    ]


def test_propose_makes_candidates_with_support_cohesion_and_distinctness():
    books = _catalogue()
    e = _embedder(books)
    out, st = th.propose(books, [], TASTE_BASE, None, e, None, "2026-12-12")
    keys = {t["key"]: t for t in out["themes"]}
    assert set(keys) == {"generation-ship"}  # pirate queen: 2 books; hard SF: a base subgenre
    g = keys["generation-ship"]
    assert g["status"] == "candidate" and g["support"] == 3 and g["source"] == "enrichment"
    assert g["parent"] == "space-opera" and g["examples"] == ["b1", "b2", "b3"]
    assert g["description"] == "a voyage across centuries"
    assert st["dropped_known"] == 1 and st["dropped_support"] >= 1 and st["new"] == 1
    assert S.validate("themes", out) == []
    # Deterministic and order-independent.
    again, _ = th.propose(list(reversed(books)), [], TASTE_BASE, None, e, None, "2026-12-12")
    assert again == out


def test_known_themes_are_refreshed_or_dropped_never_reproposed_or_activated():
    books = _catalogue()
    e = _embedder(books)
    first, _ = th.propose(books, [], TASTE_BASE, None, e, None, "2026-12-12")
    books.append(_book(5, [_t("generation ship", 0.9)]))
    second, st = th.propose(books, [], TASTE_BASE, first, e, None, "2026-12-19")
    g = next(t for t in second["themes"] if t["key"] == "generation-ship")
    assert st["refreshed"] == 1 and g["support"] == 4 and g["added"] == "2026-12-12" and g["status"] == "candidate"
    # Rejected in the log: not proposed again, not refreshed.
    taste = copy.deepcopy(TASTE_BASE)
    taste["feedback_history"].insert(0, {"date": "2026-12-13", "action": "theme-reject", "target": "generation-ship",
                                         "theme": {"decision": "reject", "key": "generation-ship"}})
    third, st3 = th.propose(books, [], taste, first, e, None, "2026-12-19")
    assert [t["key"] for t in third["themes"]] == ["generation-ship"] and st3["dropped_known"] >= 1
    assert all(t["status"] != "active" for t in third["themes"])


def test_custom_themes_are_migrated_into_the_file():
    taste = copy.deepcopy(TASTE_BASE)
    taste["tag_weights"]["space-pirates"] = {"label": "Space pirates", "weight": 1.25}
    books = [_book(1, [], tags=("space-pirates", "space-opera"))]
    out, st = th.propose(books, [], taste, None, _embedder([_book(9, [_t("x y")])]), None, "2026-12-12")
    assert st["migrated"] == 1
    assert out["themes"] == [{"key": "space-pirates", "label": "Space pirates", "parent": "space-opera", "aliases": [],
                              "status": "active", "added": TASTE["updated_at"][:10], "support": 1, "feature": "tag",
                              "source": "migration"}]
    assert S.validate("themes", out) == []


def test_theme_probs_for_non_retired_child_themes():
    books = _catalogue()
    e = _embedder(books)
    file, _ = th.propose(books, [], TASTE_BASE, None, e, None, "2026-12-12")
    n = th.assign_theme_probs(books, [], TASTE_BASE, file, e)
    probs = {b["id"]: b.get("theme_probs") for b in books}
    assert probs == {"b1": {"generation-ship": 0.9}, "b2": {"generation-ship": 0.8}, "b3": {"generation-ship": 0.7}, "b4": None}
    assert n == 3
    assert th.assign_theme_probs(books, [], TASTE_BASE, file, e) == 0  # idempotent
    # Retired → removed.
    taste = copy.deepcopy(TASTE_BASE)
    taste["feedback_history"].insert(0, {"date": "2026-12-13", "action": "theme-reject", "target": "generation-ship",
                                         "theme": {"decision": "reject", "key": "generation-ship"}})
    assert th.assign_theme_probs(books, [], taste, file, e) == 3
    assert all("theme_probs" not in b for b in books)


def test_cli_writes_candidates_from_claude_themes(tmp_path):
    for name in ("books.json", "authors.json", "taste.json", "award_catalog.json", "themes.json"):
        shutil.copy(ROOT / "data" / "fixtures" / "snapshot" / name, tmp_path / name)
    themed = message(answer(themes=[_t("generation ship", 0.9, "multigenerational voyage"), _t("found family", 0.6)]))
    client = FakeClient(default=themed)
    s = enrich.run(["--today", "2026-12-12"], data_dir=tmp_path, client=client, embedder=emb.HashedTfidfEmbedder(),
                   fetch=no_ol, sleep=lambda _s: None, log=lambda *_: None)
    assert s["themes"]["new"] >= 1
    out = json.loads((tmp_path / "themes.json").read_text(encoding="utf-8"))
    assert S.validate("themes", out) == []
    assert {t["key"] for t in out["themes"]} >= {"generation-ship"}
    # Proposals never auto-activate; sliders migrated from taste.json are active by design.
    assert all(t["status"] == "candidate" for t in out["themes"] if t.get("source") != "migration")
    books = json.loads((tmp_path / "books.json").read_text(encoding="utf-8"))["books"]
    assert all(b["theme_probs"].get("generation-ship") == 0.9 for b in books)
    # The model ignores candidates: scores equal a model without themes.
    taste = json.loads((tmp_path / "taste.json").read_text(encoding="utf-8"))
    a = M.build_model(books, [], taste)
    b = M.build_model(books, [], taste, themes=out)
    assert a.post.space["names"] == b.post.space["names"]


# ---------------------------------------------------------------- email replies


def _cmd(args):
    t = args["theme"]
    d = args["decision"]
    if d == "accept":
        return f"theme accept {t}" + (f" under {args['parent']}" if args.get("parent") else "")
    if d == "reject":
        return f"theme reject {t}"
    if d == "rename":
        return f"theme rename {t} to {args['label']}" if args.get("label") else f"theme rename {t}"
    return f"theme merge {t} into {args['into']}"


def test_email_theme_replies_write_the_same_entries_as_the_app():
    """Parity with TS themeDecisionEntry (golden `themed.decisions`, produced by recordThemeDecision's core)."""
    for case in TH["decisions"]:
        taste = copy.deepcopy(TH["taste"])
        books = {"books": copy.deepcopy(INP["books"])}
        authors = {"authors": copy.deepcopy(INP["authors"])}
        r = F.apply_feedback_command(_cmd(case["args"]), authors, taste, "2026-12-12", books, TH["themes_file"])
        if case["entry"] is None:
            assert r["status"] in ("noop", "ignored") and r["entry"] is None, case["args"]
            assert len(taste["feedback_history"]) == len(TH["taste"]["feedback_history"])
            if case["args"].get("label") is not None or case["args"]["decision"] != "rename":
                assert case["reason"] in r["message"], (case["args"], r["message"])
        else:
            assert r["status"] == "applied", (case["args"], r["message"])
            assert r["entry"] == case["entry"], case["args"]
            assert taste["feedback_history"][0] == case["entry"]


def test_email_theme_reply_parsing_and_idempotence():
    themes = {"schema_version": 2, "updated_at": "", "themes": [
        {"key": "solarpunk", "label": "Solarpunk", "parent": None, "status": "candidate", "added": "2026-12-01"}]}
    taste = copy.deepcopy(TASTE_BASE)
    authors = {"authors": []}
    books = {"books": []}
    r = F.apply_feedback_command('Theme: accept "Solarpunk" under Climate & Ecological SF', authors, taste, "2026-12-12", books, themes)
    assert r["status"] == "applied" and r["entry"]["theme"] == {"decision": "accept", "key": "solarpunk", "parent": "climate-sf"}
    again = F.apply_feedback_command("theme accept solarpunk", authors, taste, "2026-12-12", books, themes)
    assert again["status"] == "noop"
    assert F.apply_feedback_command("theme frobnicate x", authors, taste, "2026-12-12", books, themes)["status"] == "ignored"
    assert F.apply_feedback_command("theme rename solarpunk", authors, taste, "2026-12-12", books, themes)["status"] == "ignored"
    assert S.validate("taste", taste) == []
    # The accepted theme is a model feature now; no prediction mean moved (no theme_probs anywhere).
    m = M.build_model([], [], taste, themes=themes)
    assert "theme:solarpunk" in m.post.space["names"]


# ---------------------------------------------------------------- brief


def test_brief_lists_frontier_and_candidate_themes():
    books = copy.deepcopy(INP["books"])
    brief = SB.build_brief(books, INP["authors"], TH["taste"], "2026-12-12", extras={"themes": TH["themes_file"]})
    fr = brief["frontier"]
    kinds = {(r["kind"], r["key"]) for r in fr["rows"]}
    assert ("theme", "solarpunk") in kinds or fr["themes_considered"] >= 2
    solar = next(r for r in SB.frontier(F.scan_model(books, INP["authors"], TH["taste"], "2026-12-12", themes=TH["themes_file"]),
                                        books, INP["authors"], TH["taste"], SB._day("2026-12-12"),
                                        M.resolve_themes(TH["themes_file"], TH["taste"], books, INP["authors"]), n=50)["rows"]
                 if r["key"] == "solarpunk")
    assert solar["why"] in ("because you like Climate", "a kind of Climate") and solar["rated"] < 3
    assert [c["key"] for c in brief["theme_candidates"]] == ["xeno-linguistics"]
    md = SB.render_markdown(brief)
    assert "## Candidate themes awaiting a decision" in md and "Xenolinguistics" in md and "## Frontier" in md
    # Same inputs → same brief.
    assert SB.build_brief(books, INP["authors"], TH["taste"], "2026-12-12", extras={"themes": TH["themes_file"]}) == brief
    assert all(math.isfinite(r["draw"]) for r in fr["rows"])
