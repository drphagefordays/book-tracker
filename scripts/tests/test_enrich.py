"""Tests for the weekly enrichment (scripts/enrich.py, scripts/perihelion/enrich/).

No network: Claude is a fake client, embeddings use the hashed fallback.
"""

from __future__ import annotations

import json
import math
import shutil
import sys
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import enrich
from perihelion.enrich import candidates as cand
from perihelion.enrich import claude as cl
from perihelion.enrich import embeddings as emb

TASTE = json.loads((ROOT / "data" / "fixtures" / "snapshot" / "taste.json").read_text(encoding="utf-8"))
TAGS = cl.tag_vocabulary(TASTE)
KEYS = [t["key"] for t in TAGS]

DESC = ("A crew of engineers races to stabilise a failing orbital habitat while a distant alien signal "
        "rewrites what they think the station is for. Patient, technical and quietly hopeful, it moves "
        "between tense repair work and long conversations about obligation, risk and the cost of keeping "
        "strangers alive far from home, across a few weeks of mounting pressure.")


def answer(**over):
    data = {
        "tag_probs": {k: (0.9 if k == "hard-sf" else 0.1) for k in KEYS},
        "description": DESC,
        "series": {"name": None, "number": None, "confidence": 0.2},
        "confidence": 0.7,
    }
    data.update(over)
    return data


def message(data=None, stop="end_turn", text=None, category=None, model="claude-opus-5-5", fallback=None):
    """A Messages API response. fallback=<model> mimics a server-side fallback:
    a declined `message` iteration, then a `fallback_message` one, and the
    top-level model naming the model that served."""
    body = text if text is not None else json.dumps(data if data is not None else answer())
    its = [NS(type="message")]
    content = [NS(type="thinking", thinking=""), NS(type="text", text=body)]
    if fallback:
        its.append(NS(type="fallback_message"))
        content.insert(0, NS(type="fallback", from_=NS(model=model), to=NS(model=fallback)))
        model = fallback
    return NS(stop_reason=stop, stop_details=NS(category=category) if stop == "refusal" else None,
              model=model, usage=NS(iterations=its), content=content)


class FakeBatches:
    def __init__(self, owner):
        self.owner = owner
        self.created = None
        self.polls = 0

    def create(self, requests):
        self.created = requests
        return NS(id="batch_1", processing_status="in_progress")

    def retrieve(self, bid):
        self.polls += 1
        return NS(id=bid, processing_status="ended" if self.polls >= 2 else "in_progress")

    def results(self, bid):
        # reversed: results may arrive in any order
        for r in reversed(self.created):
            yield NS(custom_id=r["custom_id"], result=NS(type="succeeded", message=self.owner.reply(r["params"])))


class FakeClient:
    """Stands in for anthropic.Anthropic(): records calls, answers by title."""

    def __init__(self, replies=None, default=None, direct=None):
        self.replies = replies or {}
        self.direct = direct or {}  # overrides for direct (fallback-enabled) calls only
        self.default = default
        self.calls = []
        self.messages = NS(create=self.create, batches=FakeBatches(self))
        self.beta = NS(messages=NS(create=self.beta_create))

    def reply(self, params):
        user = params["messages"][0]["content"]
        for title, msg in self.replies.items():
            if title in user:
                return msg
        if params["output_config"]["format"]["schema"] is cl.TASTE_SCHEMA:
            return message({"description": DESC})
        return self.default or message()

    def create(self, **params):
        self.calls.append(params)
        return self.reply(params)

    def beta_create(self, *, betas, fallbacks, **params):
        assert betas == [cl.FALLBACK_BETA] and fallbacks == "default"
        self.calls.append({**params, "betas": betas, "fallbacks": fallbacks})
        user = params["messages"][0]["content"]
        for title, msg in self.direct.items():
            if title in user:
                return msg
        return self.reply(params)


def no_ol(url):
    """Open Library stand-in for CLI tests: every author has no works."""
    return {"numFound": 0, "docs": []}


def book(i, title, synopsis, **kw):
    return {"id": f"b{i}", "title": title, "author": kw.pop("author", "A. Writer"), "synopsis": synopsis,
            "release_date": "2027-01-01", **kw}


# ---------------------------------------------------------------- claude: schema + validation


def test_schema_covers_vocabulary_and_is_closed():
    s = cl.book_schema(TAGS)
    assert set(s["properties"]["tag_probs"]["required"]) == set(TASTE["tag_weights"])
    assert s["additionalProperties"] is False
    assert s["properties"]["tag_probs"]["additionalProperties"] is False
    assert s["properties"]["series"]["additionalProperties"] is False


def test_request_params_follow_the_api_contract():
    key, p = cl.profile_request(book(1, "T", "s " * 10), TAGS)
    assert p["model"] == "claude-opus-5-5"
    assert p["output_config"]["format"]["type"] == "json_schema"
    assert p["output_config"]["effort"] == "medium"
    assert "thinking" not in p and "temperature" not in p
    assert len(key) == 64


def test_request_sends_book_level_data_only():
    b = book(1, "Title", "A synopsis about ships.", rating=5, user_note="secret note", read_date="2026-01-01",
             tags=["hard-sf"], user_signal="liked", tier="core")
    _, p = cl.profile_request(b, TAGS)
    user = p["messages"][0]["content"]
    for leak in ("secret note", "2026-01-01", "liked", "rating", "core"):
        assert leak not in user


def test_validate_clamps_and_normalises():
    a = answer(tag_probs={**{k: 0.5 for k in KEYS}, "hard-sf": 1.7, "cosmology": -0.2},
               series={"name": "  Merlin ", "number": 2.0, "confidence": 0.95})
    v = cl.validate_profile(a, TAGS)
    assert v["tag_probs"]["hard-sf"] == 1.0 and v["tag_probs"]["cosmology"] == 0.0
    assert v["series"] == {"name": "Merlin", "number": 2, "confidence": 0.95}


@pytest.mark.parametrize("bad", [
    answer(tag_probs={k: 0.5 for k in KEYS[:-1]}),
    answer(tag_probs={**{k: 0.5 for k in KEYS}, "extra": 0.5}),
    answer(tag_probs={**{k: 0.5 for k in KEYS}, "hard-sf": "high"}),
    answer(tag_probs={**{k: 0.5 for k in KEYS}, "hard-sf": float("nan")}),
    answer(description="Too short."),
    answer(confidence=None),
    answer(series="Merlin"),
])
def test_validate_rejects_bad_answers(bad):
    with pytest.raises(cl.InvalidProfile):
        cl.validate_profile(bad, TAGS)


def test_stop_reason_checked_before_content():
    with pytest.raises(cl.Refused):
        cl.message_json(message(stop="refusal", text="{not json", category="cyber"))
    with pytest.raises(cl.Truncated):
        cl.message_json(message(stop="max_tokens", text='{"tag_probs": {'))
    with pytest.raises(cl.InvalidProfile):
        cl.message_json(message(text="not json"))


# ---------------------------------------------------------------- claude: runs, cache, batch


def test_refusal_is_cached_and_not_retried_truncation_is_retried():
    books = [book(1, "Refused One", "x " * 10), book(2, "Cut Off", "y " * 10), book(3, "Fine", "z " * 10)]
    client = FakeClient({"Refused One": message(stop="refusal"), "Cut Off": message(stop="max_tokens")})
    cache = cl.empty_cache()
    out, st = cl.enrich_books(books, TAGS, cache, "2026-12-12", client, log=lambda *_: None)
    assert set(out) == {"b3"} and st["refused"] == 1 and st["failed"] == 1 and st["ok"] == 1
    client2 = FakeClient()
    out2, st2 = cl.enrich_books(books, TAGS, cache, "2026-12-19", client2, log=lambda *_: None)
    assert len(client2.calls) == 1 and "Cut Off" in client2.calls[0]["messages"][0]["content"]
    assert set(out2) == {"b2", "b3"} and st2["cached"] == 2


def test_cache_hit_makes_no_call_and_inputs_change_invalidates():
    books = [book(1, "Same", "a synopsis of a ship " * 2)]
    cache = cl.empty_cache()
    cl.enrich_books(books, TAGS, cache, "d", FakeClient(), log=lambda *_: None)
    c2 = FakeClient()
    out, st = cl.enrich_books(books, TAGS, cache, "d", c2, log=lambda *_: None)
    assert c2.calls == [] and st["cached"] == 1 and out["b1"]["description"] == DESC
    books[0]["synopsis"] = "a different synopsis entirely now"
    cl.enrich_books(books, TAGS, cache, "d", c2, log=lambda *_: None)
    assert len(c2.calls) == 1


def test_cache_key_depends_on_model_prompt_version_and_vocabulary(monkeypatch):
    b = book(1, "T", "s " * 10)
    k1, _ = cl.profile_request(b, TAGS)
    assert cl.profile_request(b, TAGS, model="other")[0] != k1
    assert cl.profile_request(b, TAGS[:-1])[0] != k1
    monkeypatch.setattr(cl, "PROMPT_VERSION", "next")
    assert cl.profile_request(b, TAGS)[0] != k1


def test_no_client_uses_cache_only():
    out, st = cl.enrich_books([book(1, "T", "s " * 10)], TAGS, cl.empty_cache(), "d", None)
    assert out == {} and st["pending"] == 1


def test_api_errors_are_logged_and_skipped():
    class Boom(Exception):
        pass

    def create(**_):
        raise Boom("overloaded")

    client = NS(messages=NS(create=create))
    out, st = cl.enrich_books([book(1, "T", "s " * 10)], TAGS, cl.empty_cache(), "d", client,
                              api_errors=(Boom,), log=lambda *_: None)
    assert out == {} and st["failed"] == 1


def test_batch_path_submits_polls_and_keys_results_by_custom_id():
    books = [book(i, f"Book {i}", f"synopsis number {i} about ships") for i in range(3)]
    client = FakeClient({"Book 1": message(stop="refusal")})
    cache = cl.empty_cache()
    slept = []
    out, st = cl.enrich_books(books, TAGS, cache, "d", client, batch=True, sleep=slept.append,
                              poll_seconds=5, log=lambda *_: None)
    reqs = client.messages.batches.created
    assert len(reqs) == 3
    assert all(cl.valid_custom_id(r["custom_id"]) for r in reqs)
    assert all(r["params"]["output_config"]["effort"] == "medium" for r in reqs)
    # the Batches API rejects `fallbacks`: batch params never carry it
    assert all("fallbacks" not in r["params"] and "betas" not in r["params"] for r in reqs)
    assert slept == [5]  # one in_progress poll, then ended
    # the batch refusal was re-asked once directly (with fallbacks) and refused again
    assert len(client.calls) == 1 and client.calls[0]["fallbacks"] == "default" and "Book 1" in client.calls[0]["messages"][0]["content"]
    assert set(out) == {"b0", "b2"} and st["refused"] == 1
    assert len(cache["entries"]) == 3


# ---------------------------------------------------------------- claude: refusal fallbacks (C9)


def test_direct_requests_enable_server_side_fallbacks():
    client = FakeClient()
    cl.enrich_books([book(1, "T", "s " * 10)], TAGS, cl.empty_cache(), "d", client, log=lambda *_: None)
    (call,) = client.calls
    assert call["betas"] == ["server-side-fallback-2026-07-01"] and call["fallbacks"] == "default"
    assert call["model"] == "claude-opus-5-5"


def test_fallback_served_profile_is_recorded_and_cache_key_unchanged():
    b = book(1, "Hot Zone", "s " * 10)
    client = FakeClient(direct={"Hot Zone": message(fallback="claude-opus-4-8")})
    cache = cl.empty_cache()
    out, st = cl.enrich_books([b], TAGS, cache, "d", client, log=lambda *_: None)
    key, _ = cl.profile_request(b, TAGS)
    e = cache["entries"][key]  # keyed by the requested model, as before fallbacks
    assert e["model"] == "claude-opus-5-5" and e["served_by"] == "claude-opus-4-8" and e["fallback"] is True
    assert st["ok"] == 1 and st["fallback"] == 1
    assert out["b1"]["served_by"] == "claude-opus-4-8"
    cl.apply_profile(b, out["b1"])
    assert b["llm_profile"]["model"] == "claude-opus-5-5" and b["llm_profile"]["served_by"] == "claude-opus-4-8"
    # next run: cache hit carries the same provenance, no call
    c2 = FakeClient()
    out2, _ = cl.enrich_books([b], TAGS, cache, "d", c2)
    assert c2.calls == [] and out2["b1"]["served_by"] == "claude-opus-4-8"


def test_unfallen_profile_has_no_served_by():
    b = book(1, "T", "s " * 10)
    cache = cl.empty_cache()
    out, st = cl.enrich_books([b], TAGS, cache, "d", FakeClient(), log=lambda *_: None)
    (e,) = cache["entries"].values()
    assert e["served_by"] == "claude-opus-5-5" and e["fallback"] is False and st["fallback"] == 0
    cl.apply_profile(b, out["b1"])
    assert "served_by" not in out["b1"] and "served_by" not in b["llm_profile"]


def test_refusal_after_fallback_chain_still_raises_and_is_cached():
    b = book(1, "Declined", "s " * 10)
    client = FakeClient(direct={"Declined": message(stop="refusal", category="bio", fallback="claude-opus-4-8")})
    cache = cl.empty_cache()
    out, st = cl.enrich_books([b], TAGS, cache, "d", client, log=lambda *_: None)
    (e,) = cache["entries"].values()
    assert out == {} and st["refused"] == 1 and st["fallback"] == 1
    assert "bio" in e["refused"] and e["fallback"] is True


def test_cache_entries_from_before_fallbacks_stay_valid():
    b = book(1, "Old", "s " * 10)
    key, _ = cl.profile_request(b, TAGS)
    prof = cl.validate_profile(answer(), TAGS)
    cache = cl.empty_cache()
    cache["entries"][key] = {"book_id": "b1", "model": cl.MODEL, "prompt_version": cl.PROMPT_VERSION,
                             "created": "2026-12-01", "profile": prof}  # the pre-C9 entry shape
    client = FakeClient()
    out, st = cl.enrich_books([b], TAGS, cache, "d", client)
    assert client.calls == [] and st["cached"] == 1 and out["b1"]["input_hash"] == key
    assert "served_by" not in out["b1"]


def test_create_message_uses_extra_body_on_sdks_without_typed_fallbacks():
    seen = {}

    def create(*, model, max_tokens, system, messages, output_config, betas, extra_body=None):
        seen.update(betas=betas, extra_body=extra_body)
        return message()

    client = NS(beta=NS(messages=NS(create=create)), messages=NS(create=None))
    _, params = cl.profile_request(book(1, "T", "s " * 10), TAGS)
    cl.create_message(client, params)
    assert seen == {"betas": [cl.FALLBACK_BETA], "extra_body": {"fallbacks": "default"}}


def test_create_message_without_beta_namespace_is_a_plain_request():
    calls = []
    client = NS(messages=NS(create=lambda **p: calls.append(p) or message()))
    _, params = cl.profile_request(book(1, "T", "s " * 10), TAGS)
    cl.create_message(client, params)
    assert calls == [params]


def test_served_meta_tolerates_missing_usage():
    assert cl.served_meta(NS(model="m", usage=None)) == {"fallback": False, "served_by": "m"}
    assert cl.served_meta({"model": "m", "usage": {"iterations": [{"type": "fallback_message"}]}}) == \
        {"fallback": True, "served_by": "m"}
    assert cl.served_meta(NS()) == {"fallback": False}


def test_taste_query_uses_fallbacks_and_records_served_model():
    seeds = [book(1, "Seed", "s " * 10)]
    client = FakeClient()
    client.direct = {"Seed": message({"description": DESC}, fallback="claude-opus-4-8")}
    cache = cl.empty_cache()
    text, key = cl.taste_query_text(seeds, cache, "d", client)
    assert text == " ".join(DESC.split()) and client.calls[0]["fallbacks"] == "default"
    assert cache["entries"][key]["served_by"] == "claude-opus-4-8" and cache["entries"][key]["fallback"] is True


def test_batch_refusal_rescued_by_direct_fallback():
    books = [book(i, f"Book {i}", f"synopsis number {i} about ships") for i in range(2)]
    client = FakeClient({"Book 1": message(stop="refusal")}, direct={"Book 1": message(fallback="claude-opus-4-8")})
    cache = cl.empty_cache()
    out, st = cl.enrich_books(books, TAGS, cache, "d", client, batch=True, sleep=lambda s: None,
                              log=lambda *_: None)
    assert set(out) == {"b0", "b1"} and st["refused"] == 0 and st["fallback"] == 1 and st["ok"] == 2
    assert len(client.calls) == 1 and out["b1"]["served_by"] == "claude-opus-4-8"


def test_batch_errored_results_are_not_cached():
    books = [book(1, "E", "s " * 10)]
    client = FakeClient()

    def results(bid):
        for r in client.messages.batches.created:
            yield NS(custom_id=r["custom_id"], result=NS(type="errored", error=NS(type="api_error")))

    client.messages.batches.results = results
    cache = cl.empty_cache()
    out, st = cl.enrich_books(books, TAGS, cache, "d", client, batch=True, sleep=lambda s: None,
                              log=lambda *_: None)
    assert out == {} and st["failed"] == 1 and cache["entries"] == {}


def test_apply_profile_fills_series_gaps_only_when_confident():
    prof = {**cl.validate_profile(answer(series={"name": "Merlin", "number": 3, "confidence": 0.9}), TAGS),
            "input_hash": "h"}
    b = {"id": "x"}
    assert set(cl.apply_profile(b, prof)) == {"tag_probs", "llm_profile", "series", "series_number"}
    assert b["series"] == "Merlin" and b["series_number"] == 3
    assert cl.apply_profile(b, prof) == []  # idempotent
    kept = {"id": "y", "series": "Hand Series"}
    cl.apply_profile(kept, prof)
    assert kept["series"] == "Hand Series" and "series_number" not in kept
    low = {**prof, "series": {"name": "Guess", "number": 1, "confidence": 0.79}}
    c = {"id": "z"}
    cl.apply_profile(c, low)
    assert "series" not in c


def test_taste_seeds_order_and_fallback():
    books = [book(1, "A", "s", rating=5), book(2, "B", "s", rating=4), book(3, "C", "s", rating=3),
             book(4, "D", "s", user_signal="liked"), book(5, "E", "s", user_signal="dismissed", rating=5),
             book(6, "F", "s", author_id="core-a")]
    taste = {"feedback_history": [{"action": "boost", "book_id": "b3"}]}
    authors = [{"id": "core-a", "name": "Core A", "tier": "core"}]
    ids = [b["id"] for b in cl.taste_seeds(books, authors, taste)]
    assert ids == ["b1", "b2", "b3", "b4"]  # enough seeds: no core fallback
    only_core = cl.taste_seeds([book(6, "F", "s", author_id="core-a"), book(7, "G", "s")], authors, {})
    assert [b["id"] for b in only_core] == ["b6"]


def test_taste_query_is_cached():
    seeds = [book(1, "Liked", "a long synopsis about ships and stars")]
    cache = cl.empty_cache()
    c = FakeClient()
    text, key = cl.taste_query_text(seeds, cache, "d", c)
    assert text == " ".join(DESC.split()) and len(c.calls) == 1
    assert "Liked" in c.calls[0]["messages"][0]["content"]
    text2, key2 = cl.taste_query_text(seeds, cache, "d", c)
    assert text2 == text and key2 == key and len(c.calls) == 1


# ---------------------------------------------------------------- embeddings

CORPUS = [
    "Generation ship crew discovers alien ruins orbiting a dying star in deep time.",
    "Rogue AI ship mind negotiates with a galactic empire over the fate of colonies.",
    "Climate refugees rebuild a flooded city with seawalls, kelp farms and cooperatives.",
    "First contact with a silicon species forces linguists to rethink grammar entirely.",
    "A cosy tea shop on a space station hosts travellers and found family.",
    "Engineers terraform Mars over centuries while politics fractures the settlements.",
    "Uploaded minds fight for personhood in a post-human solar system economy.",
    "An imperial ambassador untangles succession intrigue in a poetic alien court.",
]


def test_embedding_text_prefers_claude_description():
    b = {"synopsis": "Marketing copy with five words plus.", "llm_profile": {"description": DESC}}
    assert emb.embedding_text(b) == " ".join(DESC.split())
    assert emb.embedding_text({"synopsis": "Too short"}) is None
    assert emb.embedding_text({"synopsis": "This one is long enough."}) == "This one is long enough."


def test_hashed_embedder_is_deterministic_and_unit_norm():
    e1, e2 = emb.HashedTfidfEmbedder(), emb.HashedTfidfEmbedder()
    e1.fit(CORPUS)
    e2.fit(list(CORPUS))
    v1, v2 = e1.embed(CORPUS), e2.embed(CORPUS)
    assert v1 == v2
    assert all(abs(math.sqrt(sum(x * x for x in v)) - 1) < 1e-12 for v in v1)
    # hashes are process-independent (blake2b): pin one bucket
    assert emb._hash("ship") == emb._hash("ship") and 0 <= emb._hash("ship")[0] < emb.HASH_DIM
    # state round-trips
    e3 = emb.HashedTfidfEmbedder(e1.state()["idf"])
    assert e3.embed(CORPUS[:1]) == v1[:1]


def test_jacobi_matches_known_eigensystem():
    a = [[4.0, 1.0, 0.0], [1.0, 3.0, 1.0], [0.0, 1.0, 2.0]]
    vals, vecs = emb.jacobi_eigh(a)
    for lam, v in zip(vals, vecs):
        av = [sum(a[i][j] * v[j] for j in range(3)) for i in range(3)]
        assert all(abs(av[i] - lam * v[i]) < 1e-10 for i in range(3))
    assert vals == sorted(vals, reverse=True)
    assert abs(sum(vals) - 9.0) < 1e-10


def test_numpy_and_jacobi_give_the_same_basis(monkeypatch):
    pytest.importorskip("numpy")
    e = emb.HashedTfidfEmbedder()
    e.fit(CORPUS)
    vecs = e.embed(CORPUS)
    with_np = emb.fit_pca(vecs, k=4)
    monkeypatch.setattr(emb, "_eigh", lambda g: emb.jacobi_eigh(g))
    pure = emb.fit_pca(vecs, k=4)
    for c1, c2 in zip(with_np["components"], pure["components"]):
        assert max(abs(a - b) for a, b in zip(c1, c2)) < 1e-5  # same axes, same signs


def test_pca_scale_and_rank_deficiency():
    e = emb.HashedTfidfEmbedder()
    e.fit(CORPUS)
    basis = emb.fit_pca(e.embed(CORPUS), k=16)
    # n = 8 books: at most 7 non-zero directions; the rest are zero vectors
    nonzero = [c for c in basis["components"] if any(c)]
    assert len(nonzero) == 7
    zs = [emb.project(v, basis) for v in e.embed(CORPUS)]
    assert all(len(z) == 16 and z[7:] == [0.0] * 9 for z in zs)
    msn = sum(sum(x * x for x in z) for z in zs) / len(zs)
    assert abs(msn - 1) < 1e-3  # catalogue mean squared norm is 1 (prior-scale contract)


def test_projection_is_stable_across_runs_and_new_books():
    books = [{"id": f"b{i}", "synopsis": t} for i, t in enumerate(CORPUS)]
    e = emb.HashedTfidfEmbedder()
    basis, st = emb.embed_books(books, e, None, "2026-12-05", log=lambda *_: None)
    assert st["refit"] == 1 and st["embedded"] == 8
    first = {b["id"]: list(b["embedding"]) for b in books}
    saved = json.loads(json.dumps(basis))  # what goes to disk
    # next week: a new book arrives, basis is reused, old vectors are identical
    books2 = json.loads(json.dumps(books)) + [{"id": "new", "synopsis": "Alien linguists decode a starship's grammar."}]
    e2 = emb.embedder_for_basis(saved, log=lambda *_: None)
    basis2, st2 = emb.embed_books(books2, e2, saved, "2026-12-12", only_new=True, log=lambda *_: None)
    assert st2 == {"embedded": 1, "skipped_no_text": 0, "refit": 0} and basis2["id"] == basis["id"]
    assert all(b["embedding"] == first[b["id"]] for b in books2 if b["id"] != "new")
    # re-projecting everything with the saved basis reproduces the vectors exactly
    books3 = json.loads(json.dumps(books))
    emb.embed_books(books3, emb.embedder_for_basis(saved, log=lambda *_: None), saved, "x", log=lambda *_: None)
    assert {b["id"]: b["embedding"] for b in books3} == first


def test_refit_on_encoder_change_drops_stale_vectors():
    books = [{"id": f"b{i}", "synopsis": t} for i, t in enumerate(CORPUS)] + [{"id": "short", "embedding": [1.0] * 16}]
    other = {"schema_version": 1, "k": 16, "embedder": {"id": "st:some-model", "dim": 384}, "mean": [0.0] * 384}
    basis, st = emb.embed_books(books, emb.HashedTfidfEmbedder(), other, "d", log=lambda *_: None)
    assert st["refit"] == 1 and basis["embedder"]["id"] == emb.HASHED_ID
    assert "embedding" not in books[-1]


def test_basis_id_is_content_hash():
    e = emb.HashedTfidfEmbedder()
    b1 = emb.fit_basis(e, CORPUS, "2026-01-01")
    b2 = emb.fit_basis(emb.HashedTfidfEmbedder(), CORPUS, "2026-02-02")
    assert b1["id"] == b2["id"]


# ---------------------------------------------------------------- candidates

AWARDS = json.loads((ROOT / "data" / "award_catalog.json").read_text(encoding="utf-8"))["awards"]


def test_ppr_is_a_distribution_and_matches_closed_form():
    # path a - b - c, seed a: solve π = α s + (1-α) Pᵀ π exactly
    g = {"a": {"b": (1.0, "e")}, "b": {"a": (1.0, "e"), "c": (1.0, "e")}, "c": {"b": (1.0, "e")}}
    pi = cand.personalized_pagerank(g, {"a": 1.0}, alpha=0.3)
    al = 0.3
    # equations: pa = al + (1-al) pb/2 ; pb = (1-al)(pa + pc) ; pc = (1-al) pb/2
    pb = (1 - al) * al / (1 - (1 - al) ** 2)
    pa = al + (1 - al) * pb / 2
    pc = (1 - al) * pb / 2
    assert abs(pi["a"] - pa) < 1e-10 and abs(pi["b"] - pb) < 1e-10 and abs(pi["c"] - pc) < 1e-10
    assert abs(sum(pi.values()) - 1) < 1e-10


def test_ppr_dangling_mass_returns_to_seeds():
    g = {"a": {"b": (1.0, "e")}, "b": {"a": (1.0, "e")}, "z": {}}
    pi = cand.personalized_pagerank(g, {"a": 1.0, "z": 1.0})
    assert abs(sum(pi.values()) - 1) < 1e-10


def test_ppr_ranks_award_neighbours_and_filters_non_candidates():
    authors = [
        {"id": "seed", "name": "Seed Author", "tier": "core", "similar_to": ["sim"]},
        {"id": "sim", "name": "Similar Author", "tier": "watchlist"},
        {"id": "far", "name": "Far Author", "tier": "watchlist"},
        {"id": "mute", "name": "Muted Author", "tier": "muted", "similar_to": ["seed"]},
    ]
    books = [
        {"id": "s1", "author_id": "seed", "author": "Seed Author", "title": "S1", "rating": 5,
         "reading_status": "read", "honors": [{"award": "hugo", "result": "won"}]},
        {"id": "s2", "author_id": "seed", "author": "Seed Author", "title": "S2"},
        {"id": "hugo-peer", "author_id": "far", "author": "Far Author", "title": "H",
         "honors": [{"award": "hugo", "result": "nominated"}]},
        {"id": "sim1", "author_id": "sim", "author": "Similar Author", "title": "Sim1"},
        {"id": "far2", "author_id": "far", "author": "Far Author", "title": "F2"},
        {"id": "muted1", "author_id": "mute", "author": "Muted Author", "title": "M"},
        {"id": "gone", "author_id": "seed", "author": "Seed Author", "title": "G", "user_signal": "dismissed"},
    ]
    out = cand.generate(books, authors, AWARDS, {}, "2026-12-12")
    ids = [b["id"] for b in out["books"]]
    assert "s1" not in ids and "muted1" not in ids and "gone" not in ids
    assert ids[0] == "s2"  # same author as the 5★ seed
    assert ids.index("hugo-peer") < ids.index("far2")  # award edge pulls it up
    assert [b["rank"] for b in out["books"]] == list(range(1, len(ids) + 1))
    hp = next(b for b in out["books"] if b["id"] == "hugo-peer")
    assert hp["provenance"][0]["via"] == "award:hugo"
    assert {a["id"] for a in out["authors"]} == {"sim", "far"}  # seed and muted excluded
    assert out == cand.generate(books, authors, AWARDS, {}, "2026-12-12")  # deterministic


def test_legacy_award_strings_map_to_catalogue_keys():
    assert cand.award_key_for_label("Arthur C. Clarke", AWARDS) == "clarke"
    assert cand.award_key_for_label("Hugo", AWARDS) == "hugo"
    assert cand.award_key_for_label("Nonexistent Prize", AWARDS) is None


# ---------------------------------------------------------------- CLI end to end


@pytest.fixture
def data_dir(tmp_path):
    for name in ("books.json", "authors.json", "taste.json", "award_catalog.json"):
        shutil.copy(ROOT / "data" / "fixtures" / "snapshot" / name, tmp_path / name)
    return tmp_path


def test_cli_end_to_end_with_fake_client(data_dir):
    client = FakeClient()
    quiet = lambda *_: None
    s = enrich.run(["--today", "2026-12-12"], data_dir=data_dir, client=client,
                   embedder=emb.HashedTfidfEmbedder(), fetch=no_ol, sleep=lambda s: None, log=quiet)
    n = len(json.loads((ROOT / "data" / "fixtures" / "snapshot" / "books.json").read_text(encoding="utf-8"))["books"])
    assert s["claude"]["ok"] == n and len(client.calls) == n + 1  # + taste query
    books = json.loads((data_dir / "books.json").read_text(encoding="utf-8"))["books"]
    assert all(set(b["tag_probs"]) == set(KEYS) for b in books)
    assert all(b["llm_profile"]["description"] == " ".join(DESC.split()) for b in books)
    assert all(len(b["embedding"]) == 16 for b in books)
    tq = json.loads((data_dir / "taste_query.json").read_text(encoding="utf-8"))
    basis = json.loads((data_dir / "embedding_basis.json").read_text(encoding="utf-8"))
    assert tq["basis_id"] == basis["id"] and len(tq["embedding"]) == 16
    assert json.loads((data_dir / "candidates.json").read_text(encoding="utf-8"))["method"] == "personalized-pagerank"
    # second run: everything cached, nothing requested, books unchanged
    before = (data_dir / "books.json").read_text(encoding="utf-8")
    c2 = FakeClient()
    s2 = enrich.run(["--today", "2026-12-19", "--only-new"], data_dir=data_dir, client=c2,
                    embedder=emb.HashedTfidfEmbedder(), fetch=no_ol, sleep=lambda s: None, log=quiet)
    assert c2.calls == [] and s2["embeddings"]["refit"] == 0
    assert (data_dir / "books.json").read_text(encoding="utf-8") == before


def test_cli_dry_run_writes_nothing_and_calls_nothing(data_dir):
    client = FakeClient()
    before = {p.name: p.read_text(encoding="utf-8") for p in data_dir.iterdir()}
    s = enrich.run(["--today", "2026-12-12", "--dry-run"], data_dir=data_dir, client=client,
                   embedder=emb.HashedTfidfEmbedder(), log=lambda *_: None)
    assert client.calls == [] and s["claude"]["pending"] > 0
    assert {p.name: p.read_text(encoding="utf-8") for p in data_dir.iterdir()} == before


def test_cli_no_claude_still_embeds_and_ranks(data_dir):
    client = FakeClient()
    s = enrich.run(["--today", "2026-12-12", "--no-claude"], data_dir=data_dir, client=client,
                   embedder=emb.HashedTfidfEmbedder(), fetch=no_ol, sleep=lambda s: None, log=lambda *_: None)
    assert client.calls == [] and s["embeddings"]["embedded"] > 0
    assert not (data_dir / "taste_query.json").exists()
    assert (data_dir / "candidates.json").exists()


def test_cli_batch_flag_uses_batches(data_dir):
    client = FakeClient()
    enrich.run(["--today", "2026-12-12", "--batch"], data_dir=data_dir, client=client,
               embedder=emb.HashedTfidfEmbedder(), fetch=no_ol, sleep=lambda s: None, log=lambda *_: None)
    assert client.messages.batches.created and len(client.calls) == 1  # only the taste query is direct


def test_stretch_neighbours_reach_outside_top_genres():
    """Plan J10: kNN of 4★+ books by embedding, lead genre outside the top genres."""
    authors = [{"id": "a", "name": "A", "tier": "core"}, {"id": "m", "name": "M", "tier": "muted"}]
    books = [
        {"id": "loved", "author_id": "a", "author": "A", "title": "L", "rating": 5, "reading_status": "read",
         "tags": ["hard-sf"], "embedding": [1.0, 0.0, 0.0]},
        {"id": "same-genre", "author_id": "a", "author": "A", "title": "S", "tags": ["hard-sf"],
         "embedding": [0.99, 0.1, 0.0]},
        {"id": "near-other", "author_id": "b", "author": "B", "title": "N", "tags": ["climate-sf", "hard-sf"],
         "embedding": [0.9, 0.3, 0.0]},
        {"id": "far-other", "author_id": "c", "author": "C", "title": "F", "tags": ["space-opera"],
         "embedding": [-1.0, 0.0, 0.0]},
        {"id": "muted-other", "author_id": "m", "author": "M", "title": "X", "tags": ["climate-sf"],
         "embedding": [1.0, 0.0, 0.0]},
        {"id": "no-emb", "author_id": "b", "author": "B", "title": "E", "tags": ["climate-sf"]},
    ]
    st = cand.stretch_neighbours(books, authors)
    assert st["top_genres"] == ["hard-sf"]
    assert [b["id"] for b in st["books"]] == ["near-other"]  # same-genre: top genre; far: cos < 0; muted; no embedding
    assert st["books"][0]["via"] == ["loved"] and st["books"][0]["rank"] == 1
    assert cand.generate(books, authors, AWARDS, {}, "2026-12-12")["stretch"] == st
