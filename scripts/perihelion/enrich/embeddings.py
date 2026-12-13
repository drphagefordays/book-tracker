"""
Book text embeddings, reduced to K = 16 dimensions by PCA, for
`BookRecord.embedding` (the model's `emb:i` features and similarity.ts).

Pipeline
--------
1. Text. The Claude neutral description (`llm_profile.description`) when
   present, else the synopsis. Embedding an LLM-written, attribute-focused
   description instead of marketing copy is the KAR recipe (Xi et al. 2023,
   "Towards Open-World Recommendation with Knowledge Augmentation from Large
   Language Models", arXiv:2306.10933): the LLM turns noisy item text into
   knowledge the downstream encoder can use. Books with fewer than
   MIN_WORDS words of text get no embedding; similarity.ts and the model
   treat a missing embedding as "no evidence", which beats a vector built
   from a title alone.

2. Encoder.
   - sentence-transformers `all-MiniLM-L6-v2` when installed (Reimers &
     Gurevych 2019, "Sentence-BERT", EMNLP; MiniLM distillation: Wang et al.
     2020, NeurIPS). Chosen over larger models (all-mpnet-base-v2, ~5x
     slower) because the vector is cut to 16 PCA dims fitted on a few dozen
     to a few hundred books: the extra resolution of a bigger encoder is
     mostly discarded, while MiniLM runs on a laptop CPU in seconds and is
     ~80 MB. Outputs are L2-normalised (cosine geometry).
   - Otherwise a deterministic hashed TF-IDF: unigrams + bigrams, signed
     feature hashing into HASH_DIM buckets (Weinberger et al. 2009, "Feature
     Hashing for Large Scale Multitask Learning", ICML; the sign hash makes
     collisions cancel in expectation), sublinear tf 1 + ln(tf) and smoothed
     idf ln((1 + N)/(1 + df)) + 1 (Manning, Raghavan & Schütze 2008, IR book
     ch. 6), L2-normalised. idf is fitted with the basis and stored in it, so
     a new book is weighted exactly as the catalogue was.

3. PCA to K dims, fitted on the catalogue and saved to
   data/embedding_basis.json (mean, components, idf, scale). Later runs
   project new books with the saved basis, so existing vectors do not move
   when a book is added. The basis is refitted only when it is missing, the
   encoder changed, or --refit-basis is passed (the posterior is rebuilt by
   replay, so refitted axes are safe, but every book must then be
   re-projected, which the CLI does).
   - Fitted through the n x n Gram matrix (the "snapshot" method, Sirovich
     1987), because n (books) << D (384 or HASH_DIM). numpy.linalg.eigh when
     numpy is installed, else cyclic Jacobi (Golub & Van Loan 2013, §8.5),
     exact and dependency-free; fine to a few hundred books.
   - Sign convention: each component's largest-|loading| entry is positive,
     so numpy and Jacobi (and reruns) agree on axis direction.
   - Scale: scores are divided by s = sqrt(mean_i ||z_i||^2), so the
     catalogue's mean squared embedding norm is 1. The model's prior sd for
     emb features (0.15 stars per unit, posterior.ts) then means "a typical
     book's embedding moves its predicted rating by ~0.15★ before any
     evidence". No per-component whitening: that would blow up the noisy
     trailing components to the same size as the leading ones.
   - The stored basis is rounded (BASIS_DECIMALS) and every book is
     projected with the rounded basis, so re-projecting a book later gives
     bit-identical numbers (projection stability).
   - Embeddings are rounded to EMB_DECIMALS = 4: 1e-4 is far below the
     posterior's resolution (prior sd 0.15) and keeps books.json readable.

Thin data. With ~28 books PCA can only find ~27 directions and the top 16
are noisy; the model's emb prior is deliberately weak (0.15), so the
embedding matters only once ratings accumulate. Until then its main use is
similarity.ts (cosine, scale-free).
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections.abc import Sequence
from itertools import pairwise
from pathlib import Path
from typing import Any, Protocol

K = 16
"""PCA dims stored per book; matches the k the model and similarity.ts expect."""
HASH_DIM = 1024
"""Fallback buckets. ~1–3k distinct uni/bigrams per few dozen synopses; 1024
signed buckets keep collisions rare enough after the PCA cut, and the basis
file small (17 x 1024 floats)."""
MIN_WORDS = 5
"""Below this a 'synopsis' is a title or placeholder, not a description."""
EMB_DECIMALS = 4
BASIS_DECIMALS = 7
EIG_REL_FLOOR = 1e-9
"""Components with eigenvalue < EIG_REL_FLOOR * largest are numerical zero
(rank-deficient catalogue, n <= K); they are stored as zero vectors."""
ST_MODEL = "sentence-transformers/all-MiniLM-L6-v2"
HASHED_ID = f"hashed-tfidf-v1-{HASH_DIM}"
BASIS_SCHEMA = 1

Vec = list[float]

# ---------------------------------------------------------------- text

_TOKEN = re.compile(r"[a-z0-9]+(?:'[a-z]+)?")
# Function words carry no topical signal; a short list is enough because idf
# already down-weights what is common in this catalogue.
_STOP = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "for", "from", "had", "has",
    "have", "he", "her", "his", "i", "in", "into", "is", "it", "its", "of", "on", "or", "our",
    "she", "that", "the", "their", "them", "they", "this", "to", "was", "were", "which", "who",
    "will", "with", "you", "your", "book", "books", "novel", "novels", "new", "series",
})


def embedding_text(book: dict[str, Any]) -> str | None:
    """The text to embed: Claude's neutral description, else the synopsis (KAR)."""
    prof = book.get("llm_profile")
    desc = prof.get("description") if isinstance(prof, dict) else None
    for text in (desc, book.get("synopsis")):
        if isinstance(text, str) and len(text.split()) >= MIN_WORDS:
            return " ".join(text.split())
    return None


def tokens(text: str) -> list[str]:
    words = [w for w in _TOKEN.findall(text.lower()) if w not in _STOP]
    return words + [f"{a} {b}" for a, b in pairwise(words)]


def _hash(term: str) -> tuple[int, float]:
    # blake2b, not hash(): Python's str hash is salted per process.
    h = int.from_bytes(hashlib.blake2b(term.encode("utf-8"), digest_size=8).digest(), "big")
    return h % HASH_DIM, (1.0 if (h >> 63) & 1 else -1.0)


def _l2(v: Vec) -> Vec:
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v] if n > 0 else v


# ---------------------------------------------------------------- encoders


class Embedder(Protocol):
    id: str
    dim: int

    def embed(self, texts: Sequence[str]) -> list[Vec]: ...
    def fit(self, texts: Sequence[str]) -> None: ...
    def state(self) -> dict[str, Any]: ...
    def load_state(self, state: dict[str, Any]) -> None: ...


class HashedTfidfEmbedder:
    """Deterministic stdlib fallback (see module docstring)."""

    id = HASHED_ID
    dim = HASH_DIM

    def __init__(self, idf: Sequence[float] | None = None) -> None:
        self.idf: list[float] | None = list(idf) if idf is not None else None

    def fit(self, texts: Sequence[str]) -> None:
        n = len(texts)
        df = [0] * HASH_DIM
        for t in texts:
            for b in {_hash(term)[0] for term in tokens(t)}:
                df[b] += 1
        self.idf = [round(math.log((1 + n) / (1 + d)) + 1, BASIS_DECIMALS) for d in df]

    def _tf(self, text: str) -> Vec:
        counts: dict[str, int] = {}
        for term in tokens(text):
            counts[term] = counts.get(term, 0) + 1
        v = [0.0] * HASH_DIM
        for term in sorted(counts):  # fixed order: float sums are order-sensitive
            b, sign = _hash(term)
            v[b] += sign * (1.0 + math.log(counts[term]))
        return v

    def embed(self, texts: Sequence[str]) -> list[Vec]:
        if self.idf is None:
            raise RuntimeError("HashedTfidfEmbedder.embed before fit (idf missing)")
        idf = self.idf
        return [_l2([x * w for x, w in zip(self._tf(t), idf)]) for t in texts]

    def state(self) -> dict[str, Any]:
        return {"idf": self.idf}

    def load_state(self, state: dict[str, Any]) -> None:
        if state.get("idf") is not None:
            self.idf = list(state["idf"])


class SentenceTransformerEmbedder:
    """sentence-transformers encoder (imported lazily)."""

    def __init__(self, model_name: str = ST_MODEL) -> None:
        from sentence_transformers import SentenceTransformer  # optional extra

        self._model = SentenceTransformer(model_name)
        self.id = f"st:{model_name}"
        self.dim = int(self._model.get_sentence_embedding_dimension())

    def fit(self, texts: Sequence[str]) -> None:  # pretrained: nothing to fit
        return None

    def embed(self, texts: Sequence[str]) -> list[Vec]:
        out = self._model.encode(list(texts), normalize_embeddings=True, show_progress_bar=False)
        return [[float(x) for x in row] for row in out]

    def state(self) -> dict[str, Any]:
        return {}

    def load_state(self, state: dict[str, Any]) -> None:
        return None


def choose_embedder(prefer: str = "auto", model_name: str = ST_MODEL, log=print) -> Embedder:
    """sentence-transformers when installed (and prefer != 'hashed'), else hashed TF-IDF."""
    if prefer != "hashed":
        try:
            return SentenceTransformerEmbedder(model_name)
        except ImportError:
            if prefer == "st":
                raise
            log("  sentence-transformers not installed; using the hashed TF-IDF fallback "
                "(pip install sentence-transformers for better embeddings)")
    return HashedTfidfEmbedder()


def embedder_for_basis(basis: dict[str, Any], prefer: str = "auto", log=print) -> Embedder:
    """Rebuild the encoder a saved basis was fitted with, if it is still available."""
    eid = basis.get("embedder", {}).get("id", "")
    if eid == HASHED_ID and prefer != "st":
        return HashedTfidfEmbedder(basis["embedder"].get("idf"))
    if eid.startswith("st:") and prefer != "hashed":
        try:
            return SentenceTransformerEmbedder(eid[3:])
        except ImportError:
            log("  basis was fitted with sentence-transformers, which is not installed; refitting")
    return choose_embedder(prefer, log=log)


# ---------------------------------------------------------------- eigen


def jacobi_eigh(a: Sequence[Sequence[float]], tol: float = 1e-12, max_sweeps: int = 100) -> tuple[Vec, list[Vec]]:
    """Eigen-decomposition of a symmetric matrix by cyclic Jacobi rotations
    (Golub & Van Loan 2013, Matrix Computations, §8.5.3). Returns
    (eigenvalues, eigenvectors as rows), sorted by descending eigenvalue."""
    n = len(a)
    m = [list(map(float, row)) for row in a]
    v = [[1.0 if i == j else 0.0 for j in range(n)] for i in range(n)]
    scale = sum(m[i][i] ** 2 for i in range(n)) or 1.0
    for _ in range(max_sweeps):
        off = sum(m[i][j] ** 2 for i in range(n) for j in range(i + 1, n))
        if off <= tol * tol * scale:
            break
        for p in range(n - 1):
            for q in range(p + 1, n):
                apq = m[p][q]
                if abs(apq) < 1e-300:
                    continue
                theta = (m[q][q] - m[p][p]) / (2 * apq)
                t = (1.0 if theta >= 0 else -1.0) / (abs(theta) + math.sqrt(theta * theta + 1))
                c = 1 / math.sqrt(t * t + 1)
                s = t * c
                for k in range(n):
                    mkp, mkq = m[k][p], m[k][q]
                    m[k][p] = c * mkp - s * mkq
                    m[k][q] = s * mkp + c * mkq
                for k in range(n):
                    mpk, mqk = m[p][k], m[q][k]
                    m[p][k] = c * mpk - s * mqk
                    m[q][k] = s * mpk + c * mqk
                for k in range(n):
                    vkp, vkq = v[k][p], v[k][q]
                    v[k][p] = c * vkp - s * vkq
                    v[k][q] = s * vkp + c * vkq
    vals = [m[i][i] for i in range(n)]
    order = sorted(range(n), key=lambda i: (-vals[i], i))
    return [vals[i] for i in order], [[v[k][i] for k in range(n)] for i in order]


def _eigh(gram: list[Vec]) -> tuple[Vec, list[Vec]]:
    try:
        import numpy as np  # optional
    except ImportError:
        return jacobi_eigh(gram)
    w, u = np.linalg.eigh(np.array(gram, dtype=float))
    order = sorted(range(len(w)), key=lambda i: (-float(w[i]), i))
    return [float(w[i]) for i in order], [[float(x) for x in u[:, i]] for i in order]


# ---------------------------------------------------------------- PCA


def fit_pca(vectors: Sequence[Vec], k: int = K) -> dict[str, Any]:
    """PCA basis (mean, k components, eigenvalues, scale), rounded for storage."""
    n = len(vectors)
    if n < 2:
        raise ValueError("PCA needs at least 2 embedded books")
    d = len(vectors[0])
    mean = [sum(v[j] for v in vectors) / n for j in range(d)]
    xc = [[x - mu for x, mu in zip(v, mean)] for v in vectors]
    nz = [[(j, x) for j, x in enumerate(row) if x != 0.0] for row in xc]
    gram = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(i, n):
            row_j = xc[j]
            g = sum(x * row_j[c] for c, x in nz[i])
            gram[i][j] = gram[j][i] = g
    vals, vecs = _eigh(gram)
    top = vals[0] if vals and vals[0] > 0 else 0.0
    comps: list[Vec] = []
    eig: list[float] = []
    for r in range(k):
        lam = vals[r] if r < len(vals) else 0.0
        if top <= 0 or lam < EIG_REL_FLOOR * top:
            comps.append([0.0] * d)
            eig.append(0.0)
            continue
        u = vecs[r]
        comp = [0.0] * d
        for i in range(n):
            if u[i] != 0.0:
                for c, x in nz[i]:
                    comp[c] += u[i] * x
        comp = _l2(comp)
        big = max(range(d), key=lambda j: (abs(comp[j]), -j))
        if comp[big] < 0:
            comp = [-x for x in comp]
        comps.append(comp)
        eig.append(lam / n)  # variance along the component
    total = sum(sum(x * x for x in row) for row in xc) / n
    mean_r = [round(x, BASIS_DECIMALS) for x in mean]
    comps_r = [[round(x, BASIS_DECIMALS) for x in c] for c in comps]
    retained = sum(eig)
    scale = math.sqrt(retained) if retained > 0 else 1.0
    return {
        "k": k,
        "mean": mean_r,
        "components": comps_r,
        "variance": [round(x, 10) for x in eig],
        "explained_variance_ratio": round(retained / total, 6) if total > 0 else 0.0,
        "scale": round(scale, BASIS_DECIMALS),
    }


def project(vec: Vec, basis: dict[str, Any]) -> Vec:
    """(x − mean) · components / scale, rounded: the stored per-book embedding."""
    mean, s = basis["mean"], basis["scale"] or 1.0
    xc = [x - mu for x, mu in zip(vec, mean)]
    out = []
    for comp in basis["components"]:
        z = math.fsum(a * b for a, b in zip(xc, comp)) / s
        out.append(round(z, EMB_DECIMALS) + 0.0)  # + 0.0 turns -0.0 into 0.0
    return out


def basis_id(basis: dict[str, Any]) -> str:
    body = {k: v for k, v in basis.items() if k not in ("id", "fitted_on", "n_books")}
    return hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()[:12]


def fit_basis(embedder: Embedder, texts: Sequence[str], today: str, k: int = K) -> dict[str, Any]:
    """Fit encoder state (idf) and PCA on the catalogue texts; returns the basis to save."""
    embedder.fit(texts)
    pca = fit_pca(embedder.embed(texts), k)
    basis = {
        "schema_version": BASIS_SCHEMA,
        "embedder": {"id": embedder.id, "dim": embedder.dim, **embedder.state()},
        **pca,
        "fitted_on": today,
        "n_books": len(texts),
    }
    basis["id"] = basis_id(basis)
    return basis


def basis_compatible(basis: dict[str, Any] | None, embedder: Embedder, k: int = K) -> bool:
    if not basis or basis.get("schema_version") != BASIS_SCHEMA or basis.get("k") != k:
        return False
    e = basis.get("embedder", {})
    if e.get("id") != embedder.id or e.get("dim") != embedder.dim:
        return False
    return len(basis.get("mean", [])) == embedder.dim


def embed_texts(embedder: Embedder, texts: Sequence[str], basis: dict[str, Any]) -> list[Vec]:
    return [project(v, basis) for v in embedder.embed(texts)] if texts else []


def load_basis(path: Path) -> dict[str, Any] | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def save_basis(path: Path, basis: dict[str, Any]) -> None:
    path.write_text(json.dumps(basis, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")


def embed_books(
    books: list[dict[str, Any]],
    embedder: Embedder,
    basis: dict[str, Any] | None,
    today: str,
    refit: bool = False,
    only_new: bool = False,
    log=print,
) -> tuple[dict[str, Any] | None, dict[str, int]]:
    """Set `embedding` on books in place. Returns (basis to save, stats).

    Refits the basis when asked, when none is saved, or when the saved one
    belongs to another encoder; a refit re-projects every book (otherwise
    old and new vectors would live on different axes)."""
    texts = {b["id"]: t for b in books if (t := embedding_text(b))}
    stats = {"embedded": 0, "skipped_no_text": len(books) - len(texts), "refit": 0}
    if refit or not basis_compatible(basis, embedder):
        if len(texts) < 2:
            log("  fewer than 2 books with text; no embedding basis fitted")
            return basis, stats
        ids = sorted(texts)
        basis = fit_basis(embedder, [texts[i] for i in ids], today)
        stats["refit"] = 1
        only_new = False
        for b in books:  # a vector on the old axes would be silently wrong now
            if b["id"] not in texts:
                b.pop("embedding", None)
        log(f"  fitted {basis['k']}-dim PCA basis {basis['id']} on {len(ids)} books with {embedder.id} "
            f"(explains {basis['explained_variance_ratio']:.0%} of variance)")
    else:
        assert basis is not None
        embedder.load_state(basis["embedder"])
    todo = [b for b in books if b["id"] in texts and not (only_new and len(b.get("embedding") or []) == basis["k"])]
    vecs = embed_texts(embedder, [texts[b["id"]] for b in todo], basis)
    for b, v in zip(todo, vecs):
        b["embedding"] = v
    stats["embedded"] = len(todo)
    return basis, stats
