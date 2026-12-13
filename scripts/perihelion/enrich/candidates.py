"""
Candidate generation: personalised PageRank over a book–author–award graph.

Graph (undirected, weighted; built by `build_graph`):
  book  — author   "wrote"        1.0
  book  — series   "in_series"    1.0   (series:<normalised name>)
  book  — award    "won"          1.0   (book honors, result won)
  book  — award    "nominated"    0.5   (book honors, result nominated)
  author — award   "pedigree"     0.5   (legacy book.awards strings: awards
                                        the author won for earlier work)
  author — author  "similar_to"   0.5
The 2:1 won/nominated and book-honor/pedigree ratios mirror the model's
priors (honor:won 0.3 vs honor:nominated 0.15 vs pedigree 0.15 in
posterior.ts), so the walk trusts the same evidence the model does.
similar_to is 0.5 because it is a hand-written, unweighted guess, weaker
than authorship. Award nodes are catalogue keys (data/award_catalog.json),
so "Arthur C. Clarke" pedigree and a `clarke` honor meet at one node.

Seeds (the teleport distribution, normalised to 1):
  rated books      weight rating − 3 for ratings ≥ 4 (4★ → 1, 5★ → 2)
  liked / boosted  weight 1
  core authors     weight 1 (the reader's own picks: strongest prior signal)
Watchlist authors are not seeds: they are what author expansion should rank.
With no ratings yet (today's data) the seeds are the core authors.

Personalised PageRank (Haveliwala 2002, "Topic-Sensitive PageRank", WWW;
Jeh & Widom 2003): π = α·s + (1 − α)·Pᵀπ, P the row-normalised weight
matrix, solved by power iteration. Random-walk-with-restart candidate
retrieval on a bipartite item graph is how Pixie serves Pinterest
(Eksombatchai et al. 2018, WWW).
- α = RESTART = 0.3: mean walk length 1/α ≈ 3.3 hops, enough for
  seed author → book → award → book or author → similar author → book, but
  local enough that the stationary mass still reflects the seeds. The
  classic 0.15 (damping 0.85; Page et al. 1999) is tuned for the web; on a
  graph of diameter ~4 it washes out the personalisation.
- Dangling nodes (no edges) send their mass back to the seeds, the standard
  fix that keeps π a distribution.
- Converges geometrically at rate (1 − α); TOL = 1e-12 in L1 takes ~80
  iterations, MAX_ITER = 500 is a safety bound.

Output (data/candidates.json): books that discovery may suggest (same rule
as discovery.ts isCandidate: not read/reading/dnf/rated/dismissed/
catalogued, author not muted) and non-seed, non-muted authors, ranked by π,
each with provenance: the in-neighbours that sent it the most mass,
(1 − α)·π(u)·w(u,v)/deg(u), as shares. Deterministic: nodes and edges are
iterated in sorted order and there is no randomness.

Limits. PPR rewards hubs (an award node touches many books); that is a
mild popularity prior here, which suits "well-regarded" discovery. Negative
evidence (dismissed, DNF, low ratings) cannot be expressed as teleport mass,
so those books are only filtered out, never used to push neighbours down;
the preference model handles dislikes when it ranks these candidates.
Stretch neighbours (plan J10, `stretch` in the payload). PPR walks the
author/award graph, so it stays near what the reader already reads. The
stretch list instead takes each 4★+ book (weight rating − 3) and its
STRETCH_KNN nearest candidate books by synopsis-embedding cosine, keeping
only candidates whose lead genre (tags[0]) is outside the reader's top
STRETCH_TOP_GENRES genres (genres weighted by those same seed weights) and
whose cosine is > STRETCH_MIN_COS. Score = Σ seed weight · cosine. It is
the item-kNN recipe (Sarwar et al. 2001, WWW; Deshpande & Karypis 2004)
pointed at what lies outside the profile: books whose content is close
to what you loved but filed under a genre you rarely read, where
serendipity is likeliest (Kotkov, Wang & Veijalainen 2016, KBS 111:180).
The app uses its ranks only to break model ties in the stretch lane.
Books without an embedding are skipped (no evidence).

With 28 books and 28 authors the graph is small and mostly reflects the
hand-written similar_to lists; it earns its keep once award ballots bring in
books the reader does not track yet.
"""

from __future__ import annotations

import re
from typing import Any

RESTART = 0.3
TOL = 1e-12
MAX_ITER = 500
W_WROTE = 1.0
W_SERIES = 1.0
W_WON = 1.0
W_NOMINATED = 0.5
W_PEDIGREE = 0.5
W_SIMILAR = 0.5
TOP_BOOKS = 50
TOP_AUTHORS = 20
PROVENANCE_N = 3
STRETCH_KNN = 5
STRETCH_TOP_GENRES = 3
STRETCH_MIN_COS = 0.0
TOP_STRETCH = 30
SCHEMA = 1


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def _author_id(book: dict[str, Any], by_name: dict[str, str]) -> str:
    return book.get("author_id") or by_name.get(book.get("author") or "", "") or _slug(book.get("author") or "unknown")


def award_key_for_label(label: str, awards: list[dict[str, Any]]) -> str | None:
    """Catalogue key for a legacy pedigree string ("Arthur C. Clarke" → clarke)."""
    lo = label.strip().lower()
    for a in awards:
        if lo in {str(a.get(f, "")).lower() for f in ("boost", "short", "label", "key")}:
            return a["key"]
    return None


Graph = dict[str, dict[str, tuple[float, str]]]


def build_graph(books: list[dict[str, Any]], authors: list[dict[str, Any]], awards: list[dict[str, Any]]) -> Graph:
    """Adjacency: node → {neighbour: (weight, edge kind)}. Parallel edges keep the max weight."""
    g: Graph = {}

    def edge(u: str, v: str, w: float, kind: str, rev_kind: str | None = None) -> None:
        for a, b, k in ((u, v, kind), (v, u, rev_kind or kind)):
            cur = g.setdefault(a, {}).get(b)
            if cur is None or w > cur[0]:
                g[a][b] = (w, k)

    by_name = {a["name"]: a["id"] for a in authors}
    for a in authors:
        g.setdefault(f"author:{a['id']}", {})
        for other in a.get("similar_to") or []:
            edge(f"author:{a['id']}", f"author:{other}", W_SIMILAR, "similar_to")
    award_keys = {a["key"] for a in awards}
    for b in books:
        bn, an = f"book:{b['id']}", f"author:{_author_id(b, by_name)}"
        edge(bn, an, W_WROTE, "written_by", "wrote")
        if b.get("series"):
            edge(bn, f"series:{_slug(b['series'])}", W_SERIES, "in_series", "has_book")
        for h in b.get("honors") or []:
            if h.get("award") in award_keys:
                won = h.get("result") == "won"
                edge(bn, f"award:{h['award']}", W_WON if won else W_NOMINATED,
                     "won" if won else "nominated", "winner" if won else "nominee")
        for label in b.get("awards") or []:
            k = award_key_for_label(str(label), awards)
            if k:
                edge(an, f"award:{k}", W_PEDIGREE, "pedigree", "pedigree_of")
    return g


def personalized_pagerank(g: Graph, seeds: dict[str, float], alpha: float = RESTART,
                          tol: float = TOL, max_iter: int = MAX_ITER) -> dict[str, float]:
    nodes = sorted(g)
    s = {n: w for n, w in seeds.items() if n in g and w > 0}
    total = sum(s.values())
    if total <= 0:
        return {n: 0.0 for n in nodes}
    s = {n: w / total for n, w in s.items()}
    deg = {n: sum(w for w, _ in g[n].values()) for n in nodes}
    nbrs = {n: sorted(g[n].items()) for n in nodes}
    pi = {n: s.get(n, 0.0) for n in nodes}
    for _ in range(max_iter):
        nxt = {n: alpha * s.get(n, 0.0) for n in nodes}
        dangling = 0.0
        for u in nodes:
            pu = pi[u]
            if pu == 0.0:
                continue
            if deg[u] == 0:
                dangling += pu
                continue
            f = (1 - alpha) * pu / deg[u]
            for v, (w, _) in nbrs[u]:
                nxt[v] += f * w
        if dangling:
            for n, w in s.items():
                nxt[n] += (1 - alpha) * dangling * w
        diff = sum(abs(nxt[n] - pi[n]) for n in nodes)
        pi = nxt
        if diff < tol:
            break
    return pi


def seeds_from(books: list[dict[str, Any]], authors: list[dict[str, Any]], taste: dict[str, Any]) -> dict[str, float]:
    boosted = {e.get("book_id") for e in taste.get("feedback_history") or []
               if e.get("action") == "boost" and e.get("book_id")}
    seeds: dict[str, float] = {}
    for b in books:
        if b.get("user_signal") == "dismissed" or b.get("reading_status") == "dnf":
            continue
        r = b.get("rating") or 0
        w = r - 3 if r >= 4 else 0.0
        if b["id"] in boosted or b.get("user_signal") == "liked":
            w = max(w, 1.0)
        if w > 0:
            seeds[f"book:{b['id']}"] = float(w)
    for a in authors:
        if a.get("tier") == "core":
            seeds[f"author:{a['id']}"] = 1.0
    return seeds


def is_candidate_book(book: dict[str, Any], muted: set[str], by_name: dict[str, str]) -> bool:
    """Mirror of web/lib/discovery.ts isCandidate."""
    if book.get("reading_status") in ("read", "reading", "dnf"):
        return False
    if (book.get("rating") or 0) > 0 or book.get("user_signal") == "dismissed" or book.get("is_cataloged"):
        return False
    return _author_id(book, by_name) not in muted and book.get("tier") != "muted"


def _provenance(g: Graph, pi: dict[str, float], node: str, seeds: dict[str, float], alpha: float) -> list[dict[str, Any]]:
    deg = {u: sum(w for w, _ in g[u].values()) for u in g[node]}
    contrib = []
    for u in sorted(g[node]):
        w_uv, kind = g[u][node]
        if deg[u] > 0:
            contrib.append((u, kind, (1 - alpha) * pi[u] * w_uv / deg[u]))
    tot = sum(c for _, _, c in contrib) + alpha * seeds.get(node, 0.0)
    contrib.sort(key=lambda t: (-t[2], t[0]))
    return [{"via": u, "edge": k, "share": round(c / tot, 3)} for u, k, c in contrib[:PROVENANCE_N] if tot > 0]


def _cos(a: list[float], b: list[float]) -> float:
    if len(a) != len(b):
        return 0.0
    d = sum(x * y for x, y in zip(a, b))
    na = sum(x * x for x in a) ** 0.5
    nb = sum(y * y for y in b) ** 0.5
    return d / (na * nb) if na > 0 and nb > 0 else 0.0


def stretch_neighbours(books: list[dict[str, Any]], authors: list[dict[str, Any]]) -> dict[str, Any]:
    """Plan J10: embedding neighbours of 4★+ books whose lead genre lies outside the top genres."""
    by_name = {a["name"]: a["id"] for a in authors}
    muted = {a["id"] for a in authors if a.get("tier") == "muted"}
    seeds = [(b, (b.get("rating") or 0) - 3) for b in sorted(books, key=lambda b: b["id"])
             if (b.get("rating") or 0) >= 4 and b.get("embedding")]
    genre_w: dict[str, float] = {}
    for b in books:
        r = b.get("rating") or 0
        if r >= 4:
            for t in b.get("tags") or []:
                genre_w[t] = genre_w.get(t, 0.0) + (r - 3)
    top = [t for t, _ in sorted(genre_w.items(), key=lambda kv: (-kv[1], kv[0]))[:STRETCH_TOP_GENRES]]
    pool = [b for b in sorted(books, key=lambda b: b["id"])
            if b.get("embedding") and is_candidate_book(b, muted, by_name)
            and (b.get("tags") or [None])[0] not in top]
    score: dict[str, float] = {}
    via: dict[str, list[tuple[float, str]]] = {}
    for s, w in seeds:
        near = sorted(((_cos(s["embedding"], c["embedding"]), c["id"]) for c in pool),
                      key=lambda t: (-t[0], t[1]))[:STRETCH_KNN]
        for c, cid in near:
            if c > STRETCH_MIN_COS:
                score[cid] = score.get(cid, 0.0) + w * c
                via.setdefault(cid, []).append((w * c, s["id"]))
    rows = sorted(score.items(), key=lambda kv: (-kv[1], kv[0]))[:TOP_STRETCH]
    return {
        "top_genres": top,
        "books": [{"id": cid, "rank": i, "score": round(v, 6),
                   "via": [bid for _, bid in sorted(via[cid], key=lambda t: (-t[0], t[1]))[:PROVENANCE_N]]}
                  for i, (cid, v) in enumerate(rows, 1)],
    }


def generate(books: list[dict[str, Any]], authors: list[dict[str, Any]], awards: list[dict[str, Any]],
             taste: dict[str, Any], today: str) -> dict[str, Any]:
    """The candidates.json payload."""
    g = build_graph(books, authors, awards)
    seeds = seeds_from(books, authors, taste)
    tot = sum(seeds.values()) or 1.0
    norm_seeds = {k: v / tot for k, v in seeds.items()}
    pi = personalized_pagerank(g, seeds)
    by_name = {a["name"]: a["id"] for a in authors}
    muted = {a["id"] for a in authors if a.get("tier") == "muted"}
    tiers = {a["id"]: a.get("tier") for a in authors}
    # Display name per author id: authors.json first, then the byline of a
    # catalogued book. Untracked similar_to ids may have neither (name None);
    # forthcoming.py then falls back to the de-slugged id.
    names = {a["id"]: a["name"] for a in authors if a.get("name")}
    for b in sorted(books, key=lambda b: b["id"]):
        if b.get("author"):
            names.setdefault(_author_id(b, by_name), b["author"])

    book_rows: list[dict[str, Any]] = []
    for b in books:
        n = f"book:{b['id']}"
        if n in seeds or not is_candidate_book(b, muted, by_name) or pi.get(n, 0) <= 0:
            continue
        book_rows.append({"id": b["id"], "score": pi[n]})
    book_rows.sort(key=lambda r: (-r["score"], r["id"]))
    author_rows: list[dict[str, Any]] = []
    for n, p in pi.items():
        if n.startswith("author:") and n not in seeds and p > 0:
            aid = n[len("author:"):]
            if aid not in muted:
                author_rows.append({"id": aid, "name": names.get(aid), "score": p,
                                    "tracked": aid in tiers, "tier": tiers.get(aid)})
    author_rows.sort(key=lambda r: (-r["score"], r["id"]))

    def finish(rows, prefix, limit):
        out = []
        for rank, r in enumerate(rows[:limit], 1):
            node = f"{prefix}:{r['id']}"
            out.append({**r, "rank": rank, "score": round(r["score"], 6),
                        "provenance": _provenance(g, pi, node, norm_seeds, RESTART)})
        return out

    return {
        "schema_version": SCHEMA,
        "generated": today,
        "method": "personalized-pagerank",
        "params": {"restart": RESTART, "weights": {"wrote": W_WROTE, "in_series": W_SERIES, "won": W_WON,
                                                   "nominated": W_NOMINATED, "pedigree": W_PEDIGREE,
                                                   "similar_to": W_SIMILAR}},
        "graph": {"nodes": len(g), "edges": sum(len(v) for v in g.values()) // 2},
        "seeds": [{"node": k, "weight": round(v, 6)} for k, v in sorted(norm_seeds.items())],
        "books": finish(book_rows, "book", TOP_BOOKS),
        "authors": finish(author_rows, "author", TOP_AUTHORS),
        "stretch": stretch_neighbours(books, authors),
    }
