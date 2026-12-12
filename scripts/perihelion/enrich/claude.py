"""
Claude enrichment: per-book subgenre probabilities, a neutral description,
series facts; and a HyDE taste query.

Uses the official `anthropic` SDK (optional; imported lazily by
`make_client`). Credentials come from `ant auth login` or ANTHROPIC_API_KEY;
`anthropic.Anthropic()` picks either up. Tests inject a fake client.

Per book (`profile_request`): Claude returns JSON constrained by
`book_schema(tags)` through structured outputs
(`output_config.format = json_schema`), at effort "medium": a short
classification-and-summary task that does not repay deeper thinking.
- tag_probs: for every subgenre in the app's vocabulary (taste.json
  `tag_weights`), P(a well-read SF reader would file the book under it).
  Multi-label, independent, not summing to 1. Hand tags are deliberately NOT
  sent, so the probabilities are independent evidence; features.ts blends
  them ½·hand + ½·p, and averaging is worth most when the two errors are
  independent.
- description: ~80 words, spoiler-free, neutral (themes, tone, pacing,
  setting, scale), no marketing superlatives. It is what gets embedded (KAR:
  Xi et al. 2023, arXiv:2306.10933) and the register the taste query is
  written in.
- series name/number, each with a confidence, and an overall confidence.
  Confidences are verbalised probabilities, which for RLHF models are better
  calibrated than token likelihoods (Tian et al. 2023, "Just Ask for
  Calibration", EMNLP) but still only rough; see SERIES_MIN_CONFIDENCE.

Only book-level public data leaves the machine: title, author, synopsis,
known series, imprint, release year. No ratings, notes, dates read, tiers or
anything else about the reader. The taste query sends the titles, authors
and synopses of the seed books, which is the minimum HyDE needs.

Stop reasons are checked before content is read: "refusal" raises
`Refused` (cached, so a refused book is not re-asked every week until its
inputs change); "max_tokens" raises `Truncated` (not cached, retried next
run). Output is validated (`validate_profile`) even though structured
outputs guarantee the shape: numeric bounds are not expressible in the
schema, and a schema-valid answer can still be nonsense.

Cache: data/enrich_cache.json, keyed by sha256(model, PROMPT_VERSION,
request inputs incl. the tag vocabulary). Changing the prompt, model,
vocabulary or a book's synopsis invalidates exactly the affected entries.

Batches (`run_batch`): `client.messages.batches.create`, poll
`batches.retrieve` until `processing_status == "ended"`, read
`batches.results(id)` keyed by custom_id (results arrive in any order).
50% cheaper, usually done within the hour, at most 24 h.

HyDE taste query (Gao et al. 2022, "Precise Zero-Shot Dense Retrieval
without Relevance Labels", arXiv:2212.10496): Claude writes the description
of a hypothetical book this reader would love, in the same register as the
per-book descriptions, from the reader's top-rated / boosted / liked books.
Embedding that document puts the query where real descriptions of such
books lie, which a bag of tags cannot. Stored in data/taste_query.json.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import time
from collections.abc import Callable, Iterable
from typing import Any

MODEL = "claude-opus-5-5"
PROMPT_VERSION = "2026-12-12.1"
"""Bump when the prompt or schema changes: it is part of every cache key."""
EFFORT = "medium"
MAX_TOKENS = 16000
"""Room for adaptive thinking plus ~300 output tokens; the answer itself is
short, but a cap hit truncates the JSON (stop_reason max_tokens)."""
SERIES_MIN_CONFIDENCE = 0.8
"""Series facts are written to a book only at or above this confidence, and
only where the book has none. A wrong series is worse than none: it creates
a phantom series:continuation feature and wrong release alerts. 0.8 keeps
only answers Claude marks as near-certain; verbalised confidence is
over-confident on average (Tian et al. 2023), so a lower bar would let
guesses through."""
DESC_WORDS = (25, 200)
"""Accepted description length. The prompt asks for ~80; outside this range
the answer is a failure (empty, a title echo, or runaway text)."""
TASTE_MAX_SEEDS = 12
"""Seed books sent to the HyDE prompt. More examples dilute the profile into
generic SF and lengthen the prompt; a dozen covers the reader's main modes."""
TASTE_MIN_SEEDS = 3
"""Below this, the reader has said too little to write a taste query from
ratings, so core-author books (the reader's own author picks) fill in."""
POLL_SECONDS = 60
CACHE_SCHEMA = 1


class EnrichError(Exception):
    """Claude's answer could not be used for this book."""


class Refused(EnrichError):
    pass


class Truncated(EnrichError):
    pass


class InvalidProfile(EnrichError):
    pass


# ---------------------------------------------------------------- vocabulary


def tag_vocabulary(taste: dict[str, Any]) -> list[dict[str, str]]:
    """The app's subgenre tags (taste.json tag_weights), sorted by key."""
    tw = taste.get("tag_weights") or {}
    return [
        {"key": k, "label": str(v.get("label", k)), "description": str(v.get("description", ""))}
        for k, v in sorted(tw.items())
    ]


# ---------------------------------------------------------------- schemas


def _nullable(t: str) -> dict[str, Any]:
    return {"anyOf": [{"type": t}, {"type": "null"}]}


def book_schema(tags: list[dict[str, str]]) -> dict[str, Any]:
    keys = [t["key"] for t in tags]
    return {
        "type": "object",
        "properties": {
            "tag_probs": {
                "type": "object",
                "properties": {k: {"type": "number"} for k in keys},
                "required": keys,
                "additionalProperties": False,
            },
            "description": {"type": "string"},
            "series": {
                "type": "object",
                "properties": {
                    "name": _nullable("string"),
                    "number": _nullable("number"),
                    "confidence": {"type": "number"},
                },
                "required": ["name", "number", "confidence"],
                "additionalProperties": False,
            },
            "confidence": {"type": "number"},
        },
        "required": ["tag_probs", "description", "series", "confidence"],
        "additionalProperties": False,
    }


TASTE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"description": {"type": "string"}},
    "required": ["description"],
    "additionalProperties": False,
}


# ---------------------------------------------------------------- prompts

DESCRIPTION_STYLE = (
    "About 80 words, plain and neutral: premise, setting, scale, themes, tone and pacing. "
    "No spoilers beyond the opening premise, no marketing language or superlatives, "
    "no praise, no award mentions, no comparison to other books."
)

BOOK_SYSTEM = f"""You catalogue science-fiction books for a recommender system.
For the book given, return:
- tag_probs: for EVERY subgenre listed, the probability (0 to 1) that a well-read
  SF reader would file this book under it. Subgenres are independent (a book can be
  0.9 for two of them); do not make them sum to 1. Use about 0.5 when the
  information given cannot decide.
- description: {DESCRIPTION_STYLE} Use what you reliably know about the book and
  the text given; if you do not know the book, describe only what the given text
  supports, and say less rather than invent.
- series: the series name and the book's number in it only if you are confident;
  otherwise null. confidence is your probability that both are right.
- confidence: your probability that you know this specific book (not just the author).
"""


def _book_inputs(book: dict[str, Any], tags: list[dict[str, str]]) -> dict[str, Any]:
    """Everything that goes into the request: book-level public data only."""
    year = str(book.get("release_date") or "")[:4]
    return {
        "book": {
            "title": book.get("title"),
            "author": book.get("author"),
            "synopsis": book.get("synopsis") or "",
            "known_series": book.get("series"),
            "known_series_number": book.get("series_number"),
            "imprint": book.get("imprint"),
            "release_year": year or None,
        },
        "subgenres": tags,
    }


def _user_text(inputs: dict[str, Any]) -> str:
    sub = "\n".join(f"- {t['key']}: {t['label']}. {t['description']}" for t in inputs["subgenres"])
    book = json.dumps(inputs["book"], ensure_ascii=False, indent=1)
    return f"Subgenres:\n{sub}\n\nBook:\n{book}"


def cache_key(inputs: dict[str, Any], model: str = MODEL, kind: str = "book") -> str:
    body = json.dumps({"kind": kind, "model": model, "prompt_version": PROMPT_VERSION, "inputs": inputs},
                      sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def _params(system: str, user: str, schema: dict[str, Any], model: str) -> dict[str, Any]:
    # Thinking is omitted: on claude-opus-5-5 that runs adaptive thinking, and
    # effort is the control. No temperature (rejected on current models).
    return {
        "model": model,
        "max_tokens": MAX_TOKENS,
        "system": system,
        "messages": [{"role": "user", "content": user}],
        "output_config": {"format": {"type": "json_schema", "schema": schema}, "effort": EFFORT},
    }


def profile_request(book: dict[str, Any], tags: list[dict[str, str]], model: str = MODEL) -> tuple[str, dict[str, Any]]:
    """(cache key, messages.create params) for one book."""
    inputs = _book_inputs(book, tags)
    return cache_key(inputs, model), _params(BOOK_SYSTEM, _user_text(inputs), book_schema(tags), model)


# ---------------------------------------------------------------- responses


def _get(obj: Any, name: str, default: Any = None) -> Any:
    return obj.get(name, default) if isinstance(obj, dict) else getattr(obj, name, default)


def message_json(message: Any) -> dict[str, Any]:
    """Parse a structured-output message, checking stop_reason first."""
    stop = _get(message, "stop_reason")
    if stop == "refusal":
        details = _get(message, "stop_details")
        raise Refused(f"refused ({_get(details, 'category') or 'no category'})")
    if stop == "max_tokens":
        raise Truncated("hit max_tokens before finishing the JSON")
    text = next((_get(b, "text") for b in _get(message, "content") or [] if _get(b, "type") == "text"), None)
    if text is None:
        raise InvalidProfile(f"no text block (stop_reason {stop!r})")
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise InvalidProfile(f"not JSON: {e}") from e
    if not isinstance(data, dict):
        raise InvalidProfile("JSON is not an object")
    return data


def _prob(x: Any, what: str) -> float:
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x):
        raise InvalidProfile(f"{what} is not a finite number: {x!r}")
    return min(1.0, max(0.0, float(x)))


def validate_profile(data: dict[str, Any], tags: list[dict[str, str]]) -> dict[str, Any]:
    """Check and normalise a book answer; raises InvalidProfile."""
    keys = [t["key"] for t in tags]
    tp = data.get("tag_probs")
    if not isinstance(tp, dict) or set(tp) != set(keys):
        raise InvalidProfile("tag_probs must have exactly the vocabulary's keys")
    tag_probs = {k: round(_prob(tp[k], f"tag_probs.{k}"), 3) for k in keys}
    desc = data.get("description")
    if not isinstance(desc, str):
        raise InvalidProfile("description missing")
    desc = " ".join(desc.split())
    n = len(desc.split())
    if not DESC_WORDS[0] <= n <= DESC_WORDS[1]:
        raise InvalidProfile(f"description has {n} words")
    s = data.get("series")
    if not isinstance(s, dict):
        raise InvalidProfile("series missing")
    name = s.get("name")
    name = " ".join(name.split()) if isinstance(name, str) and name.strip() else None
    num = s.get("number")
    if num is not None and (isinstance(num, bool) or not isinstance(num, (int, float))
                            or not math.isfinite(num) or num <= 0):
        num = None
    if isinstance(num, float) and num.is_integer():
        num = int(num)
    return {
        "tag_probs": tag_probs,
        "description": desc,
        "series": {"name": name, "number": num, "confidence": round(_prob(s.get("confidence"), "series.confidence"), 3)},
        "confidence": round(_prob(data.get("confidence"), "confidence"), 3),
    }


# ---------------------------------------------------------------- cache


def empty_cache() -> dict[str, Any]:
    return {"schema_version": CACHE_SCHEMA, "entries": {}}


def load_cache(path) -> dict[str, Any]:
    try:
        c = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return empty_cache()
    if c.get("schema_version") != CACHE_SCHEMA or not isinstance(c.get("entries"), dict):
        return empty_cache()
    return c


def save_cache(path, cache: dict[str, Any]) -> None:
    entries = dict(sorted(cache["entries"].items()))
    path.write_text(json.dumps({**cache, "entries": entries}, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def _store(cache, key, book_id, today, model, *, profile=None, refused=None) -> None:
    e: dict[str, Any] = {"book_id": book_id, "model": model, "prompt_version": PROMPT_VERSION, "created": today}
    if profile is not None:
        e["profile"] = profile
    else:
        e["refused"] = refused
    cache["entries"][key] = e


# ---------------------------------------------------------------- per-book runs


def _handle(message: Any, tags) -> dict[str, Any]:
    return validate_profile(message_json(message), tags)


def enrich_books(
    books: list[dict[str, Any]],
    tags: list[dict[str, str]],
    cache: dict[str, Any],
    today: str,
    client: Any = None,
    *,
    batch: bool = False,
    model: str = MODEL,
    api_errors: tuple[type[BaseException], ...] = (),
    sleep: Callable[[float], None] = time.sleep,
    poll_seconds: float = POLL_SECONDS,
    log: Callable[[str], None] = print,
) -> tuple[dict[str, dict[str, Any]], dict[str, int]]:
    """Profiles for books, from the cache or Claude. client=None means cache only
    (dry run / no credentials). Returns ({book_id: profile + meta}, stats)."""
    stats = {"cached": 0, "requested": 0, "ok": 0, "refused": 0, "failed": 0, "pending": 0}
    out: dict[str, dict[str, Any]] = {}
    todo: list[tuple[dict[str, Any], str, dict[str, Any]]] = []
    for b in books:
        key, params = profile_request(b, tags, model)
        hit = cache["entries"].get(key)
        if hit is not None:
            stats["cached"] += 1
            if "profile" in hit:
                out[b["id"]] = {**hit["profile"], "input_hash": key}
        else:
            todo.append((b, key, params))
    if client is None:
        stats["pending"] = len(todo)
        return out, stats

    def record(b, key, message) -> None:
        try:
            prof = _handle(message, tags)
        except Refused as e:
            stats["refused"] += 1
            _store(cache, key, b["id"], today, model, refused=str(e))
            log(f"  [refused ] {b.get('title')}: {e}")
            return
        except EnrichError as e:
            stats["failed"] += 1
            log(f"  [failed  ] {b.get('title')}: {e}")
            return
        stats["ok"] += 1
        _store(cache, key, b["id"], today, model, profile=prof)
        out[b["id"]] = {**prof, "input_hash": key}

    stats["requested"] = len(todo)
    if batch and todo:
        by_id = {f"b{key[:40]}": (b, key) for b, key, _ in todo}
        reqs = [{"custom_id": f"b{key[:40]}", "params": params} for _, key, params in todo]
        for cid, result in run_batch(client, reqs, sleep=sleep, poll_seconds=poll_seconds, log=log):
            if cid not in by_id:
                continue
            b, key = by_id.pop(cid)
            rtype = _get(result, "type")
            if rtype == "succeeded":
                record(b, key, _get(result, "message"))
            else:
                stats["failed"] += 1
                log(f"  [{rtype:8}] {b.get('title')}")
        stats["failed"] += len(by_id)  # no result line at all
        return out, stats

    for b, key, params in todo:
        try:
            message = client.messages.create(**params)
        except api_errors as e:  # SDK already retried 429/5xx twice
            stats["failed"] += 1
            log(f"  [api err ] {b.get('title')}: {type(e).__name__}: {e}")
            continue
        record(b, key, message)
    return out, stats


def run_batch(
    client: Any,
    requests: list[dict[str, Any]],
    *,
    sleep: Callable[[float], None] = time.sleep,
    poll_seconds: float = POLL_SECONDS,
    log: Callable[[str], None] = print,
) -> Iterable[tuple[str, Any]]:
    """Submit a Message Batch, wait for it, yield (custom_id, result)."""
    created = client.messages.batches.create(requests=requests)
    bid = _get(created, "id")
    log(f"  batch {bid}: {len(requests)} requests submitted")
    while True:
        status = client.messages.batches.retrieve(bid)
        if _get(status, "processing_status") == "ended":
            break
        sleep(poll_seconds)
    for item in client.messages.batches.results(bid):
        yield _get(item, "custom_id"), _get(item, "result")


def apply_profile(book: dict[str, Any], prof: dict[str, Any], model: str = MODEL) -> list[str]:
    """Write a profile onto a book in place. Returns the fields that changed.
    Series facts fill gaps only (never overwrite scanner/hand data)."""
    changed = []
    if book.get("tag_probs") != prof["tag_probs"]:
        book["tag_probs"] = dict(prof["tag_probs"])
        changed.append("tag_probs")
    llm = {
        "description": prof["description"],
        "confidence": prof["confidence"],
        "series": prof["series"],
        "model": model,
        "prompt_version": PROMPT_VERSION,
        "input_hash": prof["input_hash"],
    }
    if book.get("llm_profile") != llm:
        book["llm_profile"] = llm
        changed.append("llm_profile")
    s = prof["series"]
    if s["name"] and s["confidence"] >= SERIES_MIN_CONFIDENCE and not book.get("series"):
        book["series"] = s["name"]
        changed.append("series")
        if s["number"] is not None and book.get("series_number") is None:
            book["series_number"] = s["number"]
            changed.append("series_number")
    return changed


# ---------------------------------------------------------------- HyDE taste query


def taste_seeds(books: list[dict[str, Any]], authors: list[dict[str, Any]], taste: dict[str, Any],
                limit: int = TASTE_MAX_SEEDS) -> list[dict[str, Any]]:
    """Books that define the reader's taste, strongest first.

    Order: rating (≥ 4★, higher first), then boosted / liked, then (only if
    fewer than TASTE_MIN_SEEDS so far) books by core authors. Ties by id,
    so the choice is deterministic."""
    boosted = {e.get("book_id") for e in taste.get("feedback_history") or []
               if e.get("action") == "boost" and e.get("book_id")}
    by_id = {b["id"]: b for b in books}
    usable = [b for b in books if b.get("user_signal") != "dismissed" and b.get("reading_status") != "dnf"]
    rated = sorted((b for b in usable if (b.get("rating") or 0) >= 4), key=lambda b: (-b["rating"], b["id"]))
    seeds = [b["id"] for b in rated]
    for b in sorted(usable, key=lambda b: b["id"]):
        if b["id"] not in seeds and (b["id"] in boosted or b.get("user_signal") == "liked"):
            seeds.append(b["id"])
    if len(seeds) < TASTE_MIN_SEEDS:
        core = {a["id"] for a in authors if a.get("tier") == "core"}
        core_names = {a["name"] for a in authors if a.get("tier") == "core"}
        for b in sorted(usable, key=lambda b: b["id"]):
            if b["id"] not in seeds and (b.get("author_id") in core or b.get("author") in core_names):
                seeds.append(b["id"])
    return [by_id[i] for i in seeds[:limit]]


TASTE_SYSTEM = f"""You help a science-fiction recommender. Given books one reader loves,
write the description of ONE hypothetical new book this reader would love most:
the common thread of their taste (ideas, scale, tone, pacing, setting), not a
summary of the examples. Write it exactly like a catalogue description: {DESCRIPTION_STYLE}
Do not name the example books or their authors."""


def taste_request(seeds: list[dict[str, Any]], model: str = MODEL) -> tuple[str, dict[str, Any]]:
    from .embeddings import (
        embedding_text,  # local import: keeps claude.py importable alone
    )

    examples = [
        {"title": b.get("title"), "author": b.get("author"), "about": embedding_text(b) or b.get("synopsis") or ""}
        for b in seeds
    ]
    inputs = {"examples": examples}
    user = "Books this reader loves:\n" + json.dumps(examples, ensure_ascii=False, indent=1)
    return cache_key(inputs, model, kind="taste"), _params(TASTE_SYSTEM, user, TASTE_SCHEMA, model)


def taste_query_text(seeds, cache, today, client=None, *, model: str = MODEL,
                     api_errors: tuple[type[BaseException], ...] = (), log=print) -> tuple[str | None, str | None]:
    """(hypothetical document, cache key), from the cache or Claude; (None, key) if unavailable."""
    if not seeds:
        return None, None
    key, params = taste_request(seeds, model)
    hit = cache["entries"].get(key)
    if hit is not None:
        return (hit.get("profile") or {}).get("description"), key
    if client is None:
        return None, key
    try:
        data = message_json(client.messages.create(**params))
    except Refused as e:
        _store(cache, key, "taste-query", today, model, refused=str(e))
        log(f"  taste query refused: {e}")
        return None, key
    except EnrichError as e:
        log(f"  taste query failed: {e}")
        return None, key
    except api_errors as e:
        log(f"  taste query API error: {type(e).__name__}: {e}")
        return None, key
    desc = data.get("description")
    if not isinstance(desc, str) or not DESC_WORDS[0] <= len(desc.split()) <= DESC_WORDS[1]:
        log("  taste query: unusable description")
        return None, key
    desc = " ".join(desc.split())
    _store(cache, key, "taste-query", today, model, profile={"description": desc})
    return desc, key


# ---------------------------------------------------------------- client


def make_client(log=print) -> tuple[Any, tuple[type[BaseException], ...]]:
    """(anthropic.Anthropic(), API error classes) or (None, ()) when unavailable."""
    try:
        import anthropic  # optional extra
    except ImportError:
        log("  anthropic not installed; skipping Claude enrichment (pip install anthropic)")
        return None, ()
    try:
        client = anthropic.Anthropic()
    except Exception as e:  # noqa: BLE001 - missing credentials surface differently across SDK versions
        log(f"  no Anthropic credentials ({e}); run `ant auth login` or set ANTHROPIC_API_KEY")
        return None, ()
    return client, (anthropic.APIStatusError, anthropic.APIConnectionError)


_ID_OK = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


def valid_custom_id(cid: str) -> bool:
    """Batch custom_id format the API accepts."""
    return bool(_ID_OK.match(cid))
