"""
Candidate themes from the weekly enrichment (plan F3), and book theme_probs.

Claude names 3–8 free-text themes per book (claude.py, `llm_profile.themes`:
label, short description, confidence). This module turns those labels into a
small, growing vocabulary of *candidate* child themes in data/themes.json,
which the reader accepts, renames, merges or rejects (lib/model/themes.ts,
feeds.py `theme …`). Nothing here ever activates a theme.

Pipeline (deterministic: same books + themes.json + basis + encoder → same output):
  1. Items: distinct normalised labels (model.norm_label) with confidence
     ≥ MIN_CONFIDENCE, each with the books that named it. Text embedded =
     "label. description" (the description of its most confident use), with
     the encoder the embedding basis was fitted with (embeddings.py), in the
     encoder's full space, L2-normalised. Clustering in the full space, not
     the 16-dim PCA: the basis was fitted on book descriptions and centred on
     their mean, which distorts 3-word phrases.
  2. Agglomerative clustering, average linkage on cosine similarity (UPGMA:
     Sokal & Michener 1958), cut where the average similarity drops below
     LINK_COS. Average linkage, unlike single linkage, does not chain
     "generation ship" → "space colony" → "terraforming" into one blob;
     unlike complete linkage it tolerates one loose paraphrase. Computed
     with the nearest-neighbour chain (Murtagh 1983; Müllner 2011,
     arXiv:1109.2378), exact for average linkage (a reducible linkage),
     O(n²) time; ties go to the lower index, so the result is deterministic.
  3. A cluster is a candidate when:
       support   ≥ MIN_SUPPORT distinct books (plan F: k = 3; a theme seen in
                 one or two books cannot be learned from or browsed)
       cohesion  mean pairwise cosine of its labels ≥ COHESION_MIN
       distinct  its centroid's cosine to every existing theme (any status,
                 so a rejected theme is not proposed again) and every base
                 subgenre (label + description) is < DISTINCT_MAX.
     A cluster that matches an existing *candidate* (cos ≥ DISTINCT_MAX)
     refreshes that candidate's support/examples/aliases instead; one that
     matches an active/retired theme or a subgenre is dropped.
  4. Parent of a new candidate: the base subgenre with the largest summed
     feature value (model.tag_values: hand tags blended with tag_probs) over
     its books, the co-occurrence rule of the custom-theme migration
     (Heymann & Garcia-Molina 2006). The reader can override it on accept.
  5. theme_probs per book for every non-retired child theme: the highest
     confidence among the book's labels that either equal the theme's
     label/aliases/key (normalised) or have cosine ≥ ASSIGN_COS to its
     centroid. Only active themes become model features (features.ts); the
     rest is so an accept takes effect in the app at once.

Thresholds depend on the encoder (cosines of a sentence encoder and of
hashed TF-IDF live on different scales):
  sentence-transformers all-MiniLM-L6-v2: paraphrases of a short phrase score
    ≈ 0.7–0.9, related-but-distinct topics ≈ 0.4–0.6, unrelated < 0.2
    (Reimers & Gurevych 2019, Sentence-BERT, EMNLP, STS benchmarks). LINK 0.60
    merges near-synonyms ("generation ship", "multigenerational starship")
    and keeps related ideas apart ("generation ship" vs "space colonisation");
    DISTINCT 0.75 calls a cluster a paraphrase of an existing theme.
  hashed TF-IDF (stdlib fallback): purely lexical; two short phrases that
    share one of two content words score ≈ 0.3–0.5, so LINK 0.35 requires a
    shared content word, DISTINCT 0.5 most of them. Plurals and synonyms do
    not match ("ship" ≠ "ships"); install sentence-transformers for real use.
These are judgement calls with no labelled data yet: the brief lists every
candidate with its cohesion and nearest neighbour, so David's accept/reject
decisions over the first weeks are the data to tune them with.

Thin data: the shipped catalogue has ~28 books and no Claude themes yet; with
5 labels per book and MIN_SUPPORT 3, expect a handful of candidates at most
until the catalogue grows.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from typing import Any

from .. import model as M
from . import embeddings as emb

Vec = list[float]

MIN_CONFIDENCE = 0.5
"""Labels Claude gives below even odds are not counted (its own "probably not substantially about it")."""
MIN_SUPPORT = 3
"""Distinct books a cluster needs to become a candidate (plan F, k = 3)."""
MAX_ITEMS = 2000
"""Cap on distinct labels clustered (O(n²) memory: 2000² floats ≈ 32 MB in Python lists); the
most-used labels are kept. Far above today's catalogue (~28 books × ≤ 8 labels)."""
MAX_ALIASES = 8
"""Member labels stored as aliases of a candidate (matching and the brief), most used first."""
MAX_EXAMPLES = 5
LINK_COS = {"st": 0.60, "hashed": 0.35}
COHESION_MIN = {"st": 0.60, "hashed": 0.35}
"""Same as LINK_COS: a guard for clusters whose last merge passed but whose overall mean did not."""
DISTINCT_MAX = {"st": 0.75, "hashed": 0.50}
ASSIGN_COS = LINK_COS
"""A book label counts for a theme at the same similarity that would have clustered it there."""


def encoder_kind(embedder: Any) -> str:
    return "hashed" if str(getattr(embedder, "id", "")).startswith("hashed") else "st"


def _l2(v: Vec) -> Vec:
    n = math.sqrt(math.fsum(x * x for x in v))
    return [x / n for x in v] if n > 0 else list(v)


def _cos(a: Vec, b: Vec) -> float:
    return math.fsum(x * y for x, y in zip(a, b))


def _mean_dir(vs: Sequence[Vec], ws: Sequence[float] | None = None) -> Vec:
    ws = ws or [1.0] * len(vs)
    d = len(vs[0])
    return _l2([math.fsum(w * v[i] for v, w in zip(vs, ws)) for i in range(d)])


# ---------------------------------------------------------------- items


def collect_items(books: list[dict[str, Any]], min_confidence: float = MIN_CONFIDENCE) -> list[dict[str, Any]]:
    """Distinct normalised labels → {label, text, books {id: confidence}}, sorted by label."""
    items: dict[str, dict[str, Any]] = {}
    for b in sorted(books, key=lambda x: x["id"]):
        prof = b.get("llm_profile")
        for t in (prof.get("themes") if isinstance(prof, dict) else None) or []:
            conf = t.get("confidence")
            if not isinstance(conf, (int, float)) or isinstance(conf, bool) or conf < min_confidence:
                continue
            n = M.norm_label(str(t.get("label") or ""))
            if not n:
                continue
            it = items.setdefault(n, {"label": n, "books": {}, "best": (-1.0, ""), "desc": ""})
            it["books"][b["id"]] = max(it["books"].get(b["id"], 0.0), float(conf))
            # Description of the most confident use; ties keep the first book id.
            if float(conf) > it["best"][0]:
                it["best"] = (float(conf), b["id"])
                it["desc"] = str(t.get("description") or "")
    out: list[dict[str, Any]] = []
    for n in sorted(items):
        it = items[n]
        text = f"{n}. {it['desc']}".strip() if it["desc"] else n
        out.append({"label": n, "text": text, "books": dict(sorted(it["books"].items()))})
    if len(out) > MAX_ITEMS:
        keep = sorted(out, key=lambda i: (-len(i["books"]), i["label"]))[:MAX_ITEMS]
        out = sorted(keep, key=lambda i: i["label"])
    return out


# ---------------------------------------------------------------- clustering


def average_linkage(vectors: Sequence[Vec], threshold: float) -> list[list[int]]:
    """Average-linkage clusters of unit vectors whose merge similarity is ≥ threshold.

    Nearest-neighbour chain (Murtagh 1983): follow nearest neighbours until two
    clusters are each other's nearest (reciprocal), merge them if their average
    similarity ≥ threshold, else freeze both (average linkage is reducible, so a
    pair below the cut never gets closer). Similarity of a merged cluster to k by
    Lance–Williams: (n_a·s_ak + n_b·s_bk)/(n_a + n_b). Ties: lowest index.
    Returns clusters as sorted index lists, ordered by their smallest index.
    """
    n = len(vectors)
    if n == 0:
        return []
    sim = [[_cos(vectors[i], vectors[j]) if i != j else -math.inf for j in range(n)] for i in range(n)]
    size = [1] * n
    members: dict[int, list[int]] = {i: [i] for i in range(n)}
    alive = set(range(n))
    frozen: set[int] = set()

    def nearest(a: int, prefer: int | None) -> tuple[int, float]:
        best, bs = -1, -math.inf
        for k in range(n):
            if k == a or k not in alive or k in frozen:
                continue
            s = sim[a][k]
            if s > bs or (s == bs and k == prefer):
                best, bs = k, s
        return best, bs

    chain: list[int] = []
    while len(alive - frozen) > 1:
        if not chain:
            chain = [min(alive - frozen)]
        a = chain[-1]
        prev = chain[-2] if len(chain) > 1 else None
        b, s = nearest(a, prev)
        if b == prev:  # reciprocal nearest neighbours
            chain.pop()
            chain.pop()
            if s < threshold:
                # No pair involving a or b can reach the cut later (reducibility): set both aside.
                frozen.update((a, b))
                chain = []
                continue
            lo, hi = min(a, b), max(a, b)
            for k in alive:
                if k in (lo, hi):
                    continue
                v = (size[lo] * sim[lo][k] + size[hi] * sim[hi][k]) / (size[lo] + size[hi])
                sim[lo][k] = sim[k][lo] = v
            size[lo] += size[hi]
            members[lo] = sorted(members[lo] + members.pop(hi))
            alive.discard(hi)
            chain = [x for x in chain if x in alive]
        else:
            chain.append(b)
    return sorted((sorted(members[i]) for i in alive), key=lambda m: m[0])


def cohesion(vectors: Sequence[Vec], idx: Sequence[int]) -> float:
    """Mean pairwise cosine of the cluster's labels (1.0 for a single label)."""
    if len(idx) < 2:
        return 1.0
    s = [_cos(vectors[i], vectors[j]) for a, i in enumerate(idx) for j in idx[a + 1:]]
    return math.fsum(s) / len(s)


# ---------------------------------------------------------------- vocabulary


def theme_text(t: dict[str, Any]) -> str:
    label = str(t.get("label") or t.get("key") or "")
    desc = str(t.get("description") or "")
    return f"{label}. {desc}" if desc else label


def _existing(themes_file: dict[str, Any] | None, taste: dict[str, Any], books, authors) -> list[dict[str, Any]]:
    """Every theme the file and log know (resolved), plus base subgenres as kind 'base'."""
    out: list[dict[str, Any]] = []
    for t in M.resolve_themes(themes_file, taste, books, authors):
        out.append({**t, "kind": "theme"})
    for k, v in sorted((taste.get("tag_weights") or {}).items()):
        if k in M.BASE_TAGS:
            out.append({"key": k, "label": v.get("label", k), "description": v.get("description", ""),
                        "aliases": [], "kind": "base"})
    return out


def _names(e: dict[str, Any]) -> set[str]:
    """Normalised key, label and aliases: an exact name match is a match whatever the cosine."""
    out = {M.norm_label(str(e.get("key") or "")), M.norm_label(str(e.get("label") or ""))}
    out |= {M.norm_label(a) for a in e.get("aliases") or [] if isinstance(a, str)}
    return out - {""}


def _centroids(embedder: Any, entries: list[dict[str, Any]]) -> list[Vec]:
    """Direction of each entry: mean of the embeddings of its label, label + description and
    aliases (re-embedded every run, so a refit basis or new encoder never leaves a stale
    centroid). The bare label counts on its own so a long description does not dilute it."""
    texts: list[str] = []
    spans: list[tuple[int, int]] = []
    for e in entries:
        start = len(texts)
        texts.append(str(e.get("label") or e.get("key") or ""))
        if e.get("description"):
            texts.append(theme_text(e))
        texts += [a for a in e.get("aliases") or [] if isinstance(a, str) and a.strip()]
        spans.append((start, len(texts)))
    vs = [_l2(v) for v in embedder.embed(texts)] if texts else []
    return [_mean_dir(vs[a:b]) for a, b in spans]


def _parent(book_ids: Sequence[str], books_by_id: dict[str, dict], authors, taste) -> str | None:
    tags = taste.get("tag_weights") or {}
    score: dict[str, float] = {}
    for bid in book_ids:
        b = books_by_id.get(bid)
        if not b:
            continue
        for k, v in M.tag_values(b, M.find_author(b, authors)).items():
            if k in M.BASE_TAGS and k in tags and v > 0:
                score[k] = score.get(k, 0.0) + v
    best = None
    for k in M.BASE_TAGS:
        if score.get(k, 0.0) > 0 and (best is None or score[k] > score[best] + 1e-12):
            best = k
    return best


def _r4(x: float) -> float:
    return round(x, 4) + 0.0


def propose(
    books: list[dict[str, Any]],
    authors: list[dict[str, Any]],
    taste: dict[str, Any],
    themes_file: dict[str, Any] | None,
    embedder: Any,
    basis: dict[str, Any] | None,
    today: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """New themes.json (input untouched) and stats. Adds candidates and migrated custom
    themes, refreshes existing candidates; never changes a status or an active entry."""
    kind = encoder_kind(embedder)
    link, coh_min, dmax = LINK_COS[kind], COHESION_MIN[kind], DISTINCT_MAX[kind]
    file: dict[str, Any] = {"schema_version": 2, "updated_at": today, "themes": []}
    if themes_file:
        file = {**themes_file, "themes": [dict(t) for t in themes_file.get("themes") or []]}
    entries: list[dict[str, Any]] = file["themes"]
    by_key = {t["key"]: t for t in entries}
    stats: dict[str, Any] = {"items": 0, "clusters": 0, "new": 0, "refreshed": 0, "dropped_support": 0,
             "dropped_cohesion": 0, "dropped_known": 0, "migrated": 0, "encoder": kind}

    # F1: custom tag_weights themes become explicit entries (tag-backed, predictions unchanged).
    for t in M.resolve_themes(themes_file, taste, books, authors):
        if t.get("source") == "migration" and t["key"] not in by_key:
            e = {k: v for k, v in t.items() if k not in ("merged_from", "decided")}
            entries.append(e)
            by_key[e["key"]] = e
            stats["migrated"] += 1

    items = collect_items(books)
    stats["items"] = len(items)
    if not items:
        return _finish(file, today, stats)
    vecs = [_l2(v) for v in embedder.embed([i["text"] for i in items])]
    known = _existing(file, taste, books, authors)
    cents = _centroids(embedder, known) if known else []
    books_by_id = {b["id"]: b for b in books}

    for idx in average_linkage(vecs, link):
        cluster_books: dict[str, float] = {}
        for i in idx:
            for bid, c in items[i]["books"].items():
                cluster_books[bid] = max(cluster_books.get(bid, 0.0), c)
        if len(cluster_books) < MIN_SUPPORT:
            stats["dropped_support"] += 1
            continue
        stats["clusters"] += 1
        coh = cohesion(vecs, idx)
        if coh < coh_min:
            stats["dropped_cohesion"] += 1
            continue
        weights = [float(len(items[i]["books"])) for i in idx]
        c = _mean_dir([vecs[i] for i in idx], weights)
        near_i, near_cos = -1, -math.inf
        member_names = {items[i]["label"] for i in idx}
        for j, kc in enumerate(cents):
            s = 1.0 if member_names & _names(known[j]) else _cos(c, kc)
            if s > near_cos:
                near_i, near_cos = j, s
        ranked_labels = sorted(idx, key=lambda i: (-len(items[i]["books"]), -sum(items[i]["books"].values()), items[i]["label"]))
        examples = [b for b, _ in sorted(cluster_books.items(), key=lambda x: (-x[1], x[0]))][:MAX_EXAMPLES]
        if near_i >= 0 and near_cos >= dmax:
            hit = known[near_i]
            target = by_key.get(hit["key"]) if hit["kind"] == "theme" else None
            if target is not None and target.get("status") == "candidate" and not target.get("merged_into"):
                target["support"] = len(cluster_books)
                target["examples"] = examples
                target["cohesion"] = _r4(coh)
                al = list(target.get("aliases") or [])
                for i in ranked_labels:
                    lab = items[i]["label"]
                    if lab not in al and lab != M.norm_label(target.get("label", "")) and len(al) < MAX_ALIASES:
                        al.append(lab)
                target["aliases"] = al
                stats["refreshed"] += 1
            else:
                stats["dropped_known"] += 1
            continue
        top = items[ranked_labels[0]]
        key = M.theme_key(top["label"])
        n = 2
        while key in by_key or key in (taste.get("tag_weights") or {}):
            key = f"{M.theme_key(top['label'])}-{n}"
            n += 1
        desc = top["text"][len(top["label"]) + 2:] if top["text"] != top["label"] else ""
        entry: dict[str, Any] = {
            "key": key,
            "label": top["label"],
            "parent": _parent(list(cluster_books), books_by_id, authors, taste),
            **({"description": desc} if desc else {}),
            "aliases": [items[i]["label"] for i in ranked_labels[1:MAX_ALIASES + 1]],
            "status": "candidate",
            "added": today,
            "support": len(cluster_books),
            "source": "enrichment",
            "cohesion": _r4(coh),
            **({"nearest": known[near_i]["key"], "nearest_cos": _r4(near_cos)} if near_i >= 0 else {}),
            "examples": examples,
        }
        if basis and len(basis.get("mean") or []) == len(c):
            entry["centroid"] = emb.project(c, basis)
            entry["centroid_basis_id"] = basis.get("id")
        entries.append(entry)
        by_key[key] = entry
        known.append({**entry, "kind": "theme"})
        cents.append(c)
        stats["new"] += 1
    return _finish(file, today, stats)


def _finish(file: dict[str, Any], today: str, stats: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    file["themes"] = sorted(file["themes"], key=lambda t: t["key"])
    file.setdefault("schema_version", 2)
    file.setdefault("updated_at", today)
    return file, stats


def assign_theme_probs(
    books: list[dict[str, Any]],
    authors: list[dict[str, Any]],
    taste: dict[str, Any],
    themes_file: dict[str, Any] | None,
    embedder: Any,
) -> int:
    """Set books[].theme_probs (in place) for every non-retired child theme with its own
    feature; returns how many books changed. A book with none loses the key."""
    kind = encoder_kind(embedder)
    themes = [t for t in M.resolve_themes(themes_file, taste, books, authors)
              if t.get("status") != "retired" and t.get("feature") == "theme"]
    names = [_names(t) for t in themes]
    cents = _centroids(embedder, themes) if themes else []
    labels: list[tuple[str, str, float]] = []  # (book id, label, confidence)
    for b in books:
        prof = b.get("llm_profile")
        for t in (prof.get("themes") if isinstance(prof, dict) else None) or []:
            conf = t.get("confidence")
            if isinstance(conf, (int, float)) and not isinstance(conf, bool) and conf >= MIN_CONFIDENCE:
                labels.append((b["id"], str(t.get("label") or ""), float(conf)))
    distinct = sorted({M.norm_label(lab) for _, lab, _ in labels} - {""})
    lvec = dict(zip(distinct, (_l2(v) for v in embedder.embed(distinct)))) if distinct and themes else {}
    probs: dict[str, dict[str, float]] = {}
    for bid, lab, conf in labels:
        n = M.norm_label(lab)
        if not n:
            continue
        for t, nm, c in zip(themes, names, cents):
            if n in nm or _cos(lvec[n], c) >= ASSIGN_COS[kind]:
                p = probs.setdefault(bid, {})
                p[t["key"]] = max(p.get(t["key"], 0.0), round(conf, 3))
    changed = 0
    for b in books:
        new = dict(sorted(probs.get(b["id"], {}).items()))
        if new:
            if b.get("theme_probs") != new:
                b["theme_probs"] = new
                changed += 1
        elif "theme_probs" in b:
            del b["theme_probs"]
            changed += 1
    return changed
