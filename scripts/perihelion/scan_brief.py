"""
Scan brief: what the weekly scanner should look for next.

Writes api/scan-brief.json (for tools) and data/scan-brief.md (for the LLM
scanner that edits data/*.json on Tuesdays). Deterministic: a pure function
of (data/*.json, --today); no clock, no network, every list has a total order.

Sections
  data_gaps      tracked books missing pages / isbn / synopsis / tags / cover,
                 authors missing aliases / wikidata. Books ordered by match
                 score (the books the reader is likeliest to open first).
  look_for       every subgenre and the top authors, ranked by one Thompson
                 draw from the posterior seeded by the ISO week (B1), with
                 P(like), the sd of the utility and the expected bits of one
                 triage answer (see LOOK FOR below).
  new_authors    untracked authors from data/candidates.json with their
                 PageRank provenance (B2; optional file).
  announced_untracked  data/forthcoming.json rows the catalogue lacks
                 (B2; optional file written by the Open Library sweep, B3).
  recall         the last api/recall.json (scripts/recall_check.py, B6).
  award_season   awards announcing within AWARD_SEASON_WEEKS (award_catalog.award_season)
                 and the tracked books nominated for them.
  stale          books whose record may be out of date (see STALE_* below).
  series_watch   every series the app shows (explicit fields or cue phrases,
                 a port of web/lib/series.ts, H4) and what to do: look for the
                 next entry (never past a finale or planned size), confirm an
                 announced date, or nothing (complete); numbered gaps only for
                 series the reader is engaged with (B5).

LOOK FOR. The old ranking used the information of one *rating* alone; at the
prior every subgenre tied (≈0.154 bits) and the tie-break dropped the
reader's favourite subgenres. Now one draw w̃ ~ N(μ, Σ) per ISO week ranks
the probes by w̃ᵀx: Thompson sampling (Thompson 1933; Russo et al. 2018),
which balances "look where the reader is likely to be delighted" with "look
where the model is unsure" in one rule, and needs no tuning constant. The
probe x for subgenre t is a prototypical book (e_bias + e_tag:t); for an
author a new book by them, tagged like the author, with their tier.

The bits shown are context, not the rank: the mutual information between w
and one *triage* answer (pass / maybe / must, the ordinal probit the app
applies to upcoming books, NOISE["triage"] = 1.0, cuts −0.25 / 0.35),
computed exactly up to quadrature (triage_bits; BALD, Houlsby et al. 2011),
not the Gaussian proxy ½log₂(1 + xᵀΣx/s²). Upcoming books get triage
answers, not ratings, so this is what a scanned book can teach.

Where data is too thin: with no events w̃ is a draw from the slider prior, so
the order follows the sliders with weekly reshuffles (hard-sf beats
cozy-humanist-sf in ~74% of weeks with the shipped sliders), and the bits
differ by < 0.001 between subgenres. Both become informative once answers
and ratings shrink some directions more than others.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any

_SCRIPTS = Path(__file__).resolve().parents[1]
if str(_SCRIPTS) not in sys.path:  # award_catalog lives flat in scripts/
    sys.path.insert(0, str(_SCRIPTS))

if __package__ in (None, ""):  # run as a file: python scripts/perihelion/scan_brief.py
    from perihelion import model as M
    from perihelion.feeds import ScanModel, scan_model, score_books
    from perihelion.schema import is_backlist
else:
    from . import model as M
    from .feeds import ScanModel, scan_model, score_books
    from .schema import is_backlist

ROOT = _SCRIPTS.parent

#: Award season look-ahead requested by the weekly run: six weekly scans,
#: enough lead time to add longlisted books before the shortlist.
AWARD_SEASON_WEEKS = 6

#: A book in the watch window not re-reported for four weekly scans (a month)
#: is flagged. One missed week is normal (each scan sweeps a subset); four in
#: a row means the record may have drifted from the publisher's.
STALE_AFTER_DAYS = 28

#: Released books stay in the watch window this long, matching the scanner's
#: 90-day look-back sweep ("Recent (90d)" status, data/runs.json 2026-12-08).
RECENT_WINDOW_DAYS = 90

#: A partial release date ("2027", "2027-05") is flagged once its period
#: starts within this horizon. Publishers usually fix exact on-sale dates in
#: their seasonal catalogues about six months out; a convention, not a
#: fitted number.
PARTIAL_DATE_HORIZON_DAYS = 180

#: Statuses that claim a book is not out yet. If the date has passed and the
#: status still says one of these, the record needs a check.
ANNOUNCED_STATUSES = ("New Announcement", "Date Updated", "Announced", "Upcoming")

#: Fewer characters than this is not a usable synopsis (embeddings and the
#: Claude tagger need a sentence or two; a bare title echo is ~40 characters).
MIN_SYNOPSIS_CHARS = 60

#: How many items the Markdown shows per list (the JSON has them all).
MD_LIMIT = 10
#: How many authors look_for keeps (every subgenre is listed: there are ~11).
LOOK_FOR_N = 8
#: How many untracked candidate authors the brief hands to the scanner. Each
#: costs the scanner a search; ten a week is a budget, not a fitted number.
NEW_AUTHORS_N = 10
FRONTIER_N = 8
"""Frontier rows in the brief: as many as look_for's authors, one screen of things to try."""
FRONTIER_MAX_RATED = 3
"""Fewer rated books than this = little evidence (discovery.ts FRONTIER_MAX_RATED, plan F5)."""
FRONTIER_PRESENT = 0.5
"""A theme is on a book when its feature value is at least this (lib/themes THEME_PRESENT)."""

BOOK_FIELDS = ("pages", "isbn", "synopsis", "tags", "cover")
AUTHOR_FIELDS = ("aliases", "wikidata")


# ---- dates ---------------------------------------------------------------------------


def _day(s: str) -> date:
    return date.fromisoformat(s[:10])


def period_bounds(value: Any) -> tuple[date, date] | None:
    """(first day, last day) of a full or partial ISO date; None if unparseable."""
    if not isinstance(value, str):
        return None
    v = value.strip()
    try:
        if len(v) >= 10:
            d = date.fromisoformat(v[:10])
            return d, d
        if len(v) == 7:
            y, m = int(v[:4]), int(v[5:7])
            start = date(y, m, 1)
            end = (date(y + (m == 12), m % 12 + 1, 1)) - timedelta(days=1)
            return start, end
        if len(v) == 4:
            y = int(v)
            return date(y, 1, 1), date(y, 12, 31)
    except ValueError:
        return None
    return None


def is_released(value: Any, today: date) -> bool | None:
    """Out by today? Partial dates count as out once the whole period has passed (series.ts isReleased)."""
    b = period_bounds(value)
    return None if b is None else b[1] <= today


# ---- data gaps -----------------------------------------------------------------------


def book_missing(book: dict) -> list[str]:
    out: list[str] = []
    if not book.get("pages"):
        out.append("pages")
    if not (book.get("isbn") or book.get("isbn13")):
        out.append("isbn")
    if len((book.get("synopsis") or "").strip()) < MIN_SYNOPSIS_CHARS:
        out.append("synopsis")
    if not book.get("tags"):
        out.append("tags")
    if not book.get("cover_url"):
        out.append("cover")
    return out


def author_missing(author: dict) -> list[str]:
    out: list[str] = []
    if not author.get("aliases"):
        out.append("aliases")
    if not author.get("wikidata"):
        out.append("wikidata")
    return out


_TIER_ORDER = {"core": 0, "watchlist": 1, "discovered": 2, "muted": 3}


def data_gaps(scored: list[dict], authors: list[dict]) -> dict:
    books = []
    for b in scored:
        if b.get("tier") == "muted" or b.get("user_signal") == "dismissed":
            continue
        miss = book_missing(b)
        if miss:
            books.append({"id": b["id"], "title": b.get("title", ""), "author": b.get("author", ""), "match_score": b["match_score"], "missing": miss})
    books.sort(key=lambda g: (-g["match_score"], g["id"]))
    auth = []
    for a in authors:
        if a.get("tier") == "muted":
            continue
        miss = author_missing(a)
        if miss:
            auth.append({"id": a["id"], "name": a.get("name", ""), "tier": a.get("tier"), "missing": miss})
    auth.sort(key=lambda g: (_TIER_ORDER.get(g["tier"], 9), g["name"].lower(), g["id"]))
    counts = {f: sum(f in g["missing"] for g in books) for f in BOOK_FIELDS}
    counts.update({f"author_{f}": sum(f in g["missing"] for g in auth) for f in AUTHOR_FIELDS})
    return {"books": books, "authors": auth, "counts": counts}


# ---- look for: Thompson draw + triage information ------------------------------------


def iso_week(today: date) -> str:
    """ISO 8601 week, e.g. "2026-W50" (same string as isoWeek in web/lib/similarity.ts)."""
    y, w, _ = today.isocalendar()
    return f"{y}-W{w:02d}"


def _h(ps: list[float]) -> float:
    return -sum(p * math.log2(p) for p in ps if p > 0)


def _triage_probs(u: float, s2: float) -> list[float]:
    """P(pass), P(maybe), P(must) for latent utility u: ordinal probit with the model's cuts."""
    sd = math.sqrt(s2)
    lo = M.norm_cdf((M.TRIAGE_CUTS["pass_below"] - u) / sd)
    hi = M.norm_cdf((M.TRIAGE_CUTS["must_above"] - u) / sd)
    return [lo, max(0.0, hi - lo), 1.0 - hi]


#: Trapezoid nodes for E_u[·] over u ~ N(m, v): z on [−QUAD_Z, QUAD_Z] with step
#: QUAD_H. The trapezoidal rule converges geometrically for smooth integrands
#: that decay like a Gaussian (Trefethen & Weideman 2014, SIAM Review 56(3)),
#: and the mass beyond 8 sd is < 1e-15; at h = 0.1 the error is far below the
#: 1e-4 rounding the brief reports.
QUAD_Z, QUAD_H = 8.0, 0.1
_NODES = [(-QUAD_Z + i * QUAD_H) for i in range(round(2 * QUAD_Z / QUAD_H) + 1)]
_WEIGHTS = [QUAD_H * M.norm_pdf(z) * (0.5 if i in (0, len(_NODES) - 1) else 1.0) for i, z in enumerate(_NODES)]


def triage_bits(m: float, v: float, noise_sd: float = M.NOISE["triage"]) -> float:
    """Mutual information (bits) between a triage answer and w: BALD for the ordinal triage likelihood.

    The app's triage answer is an ordinal probit on u = xᵀw (posterior.ts
    applyObservation: pass below −0.25, must above 0.35, maybe between,
    noise NOISE.triage = 1.0). With u ~ N(m, v) under the posterior,

        I(Y; w) = H[ E_u P(Y|u) ] − E_u H[ P(Y|u) ]     (Houlsby et al. 2011, BALD)

    The marginal is closed form (noise variance s² + v); the expected
    conditional entropy is a 1-D Gaussian integral done by the trapezoid
    rule above. Exact up to quadrature, unlike the Gaussian proxy
    ½log₂(1 + v/s²), which ignores that answers far from the cuts teach
    little. Upcoming books get triage answers, not ratings, so this, not
    rating information, is what a scanned book can teach.
    """
    if not v > 1e-12:
        return 0.0
    s2 = noise_sd * noise_sd
    marginal = _triage_probs(m, s2 + v)
    sv = math.sqrt(v)
    cond = 0.0
    for z, w in zip(_NODES, _WEIGHTS):
        cond += w * _h(_triage_probs(m + sv * z, s2))
    return max(0.0, _h(marginal) - cond)


def thompson_draw(post: M.Posterior, week: str) -> M.Vec:
    """One posterior sample w̃ = μ + L z, L Lᵀ = Σ, z ~ N(0, I) from mulberry32(fnv1a("brief:" + week)).

    Thompson sampling (Thompson 1933, Biometrika 25; Russo, Van Roy, Kazerouni,
    Osband & Wen 2018, "A Tutorial on Thompson Sampling", FnT ML 11(1)):
    ranking probes by a draw from the posterior picks each direction with the
    probability that it is the best one, so likely favourites lead most weeks
    (exploit) while uncertain subgenres still surface in some weeks (explore).
    Seeded per ISO week (guide principle 5): the same brief all week, a
    fresh draw next week.
    """
    rand = M.mulberry32(M.fnv1a(f"brief:{week}"))
    z = [M.gaussian(rand) for _ in post.mean]
    low = M.cholesky(post.cov)
    return [post.mean[i] + sum(low[i][k] * z[k] for k in range(i + 1)) for i in range(len(z))]


def _r4(x: float) -> float:
    return M.js_round(x * 10000) / 10000


def _probe_row(post: M.Posterior, x: M.Vec, wt: M.Vec) -> dict[str, float]:
    p = M.predict(post, x)
    return {
        "draw": _r4(M.dot(wt, x)),
        "p_like": _r4(p["p_like"]),
        "utility": _r4(p["utility"]),
        "utility_sd": _r4(math.sqrt(p["utility_var"])),
        "bits": _r4(triage_bits(p["utility"], p["utility_var"])),
    }


def look_for(m: ScanModel, books: list[dict], authors: list[dict], taste: dict, today: date, n: int = LOOK_FOR_N) -> dict:
    """Subgenres (all) and authors (top n) ranked by one weekly Thompson draw.

    Each probe is a feature vector x: a prototypical book of subgenre t
    (e_bias + e_tag:t) or a new book by an author, tagged like them, with
    their tier. Rank = w̃ᵀx (descending), ties by key. Shown with it:
    P(like) and the sd of the utility xᵀw under the posterior, and the
    expected bits of one triage answer (triage_bits).

    Thin data: with no events w̃ is a draw from the slider prior (tag sd
    0.25 around TAG_SCALE·(slider − mean slider)), so the order mostly
    follows the sliders with week-to-week reshuffles among close ones. The
    bits barely differ at the prior; they are context, not the rank.
    """
    post = m.post
    idx = post.space["index"]
    weights = taste.get("tag_weights") or {}
    known = set(weights)
    week = iso_week(today)
    wt = thompson_draw(post, week)
    carried: dict[str, int] = {t: 0 for t in known}
    for b in books:
        author = M.find_author(b, authors)
        for t in M.defining_tags(b, author, known):
            carried[t] += 1

    subgenres = []
    for t in sorted(known):
        j = idx.get(f"tag:{t}")
        if j is None:
            continue
        x = M.zeros(len(post.space["names"]))
        x[idx["bias"]] = 1.0
        x[j] = 1.0
        subgenres.append({"tag": t, "label": weights[t].get("label", t), **_probe_row(post, x, wt), "catalogue_books": carried.get(t, 0)})
    subgenres.sort(key=lambda s: (-s["draw"], s["tag"]))

    tracked: dict[str, int] = {}
    for b in books:
        a = M.find_author(b, authors)
        if a:
            tracked[a["id"]] = tracked.get(a["id"], 0) + 1
    people = []
    for a in authors:
        if a.get("tier") == "muted":
            continue
        probe = {"id": f"__brief__:{a['id']}", "title": "", "author": a.get("name", ""), "author_id": a["id"], "tags": list(a.get("tags") or [])}
        x = m.features_of(probe)
        people.append({"id": a["id"], "name": a.get("name", ""), "tier": a.get("tier"), **_probe_row(post, x, wt), "tracked_books": tracked.get(a["id"], 0)})
    people.sort(key=lambda s: (-s["draw"], s["name"].lower(), s["id"]))
    return {
        "week": week,
        "seed": f"brief:{week}",
        "method": "thompson",
        "bits": "triage-ordinal-probit",
        "subgenres": subgenres,
        "authors": people[:n],
    }


# ---- frontier and candidate themes (plan F5) -------------------------------------------


def frontier(m: ScanModel, books: list[dict], authors: list[dict], taste: dict, today: date,
             themes: list[dict], n: int = FRONTIER_N) -> dict:
    """Themes and authors with little evidence (< FRONTIER_MAX_RATED rated books), ranked by
    the same weekly Thompson draw as look_for (one draw per week: Thompson 1933; Russo et al. 2018).

    Probes: an active child theme = e_bias + e_tag:parent + e_theme:key (a book fully in it;
    a migrated tag-backed theme = e_bias + e_tag:key); an author = a new book by them tagged
    like them (as look_for). A new theme's draw spreads by its prior sd 0.15 around the
    parent's, so under-evidenced themes outrank their parent in some weeks: the nudge
    toward new kinds of books. "because you like <parent>" only when the parent's posterior
    mean is above average. Thin data: with no ratings every tracked author is frontier and
    the author rows are look_for's order; theme rows exist only once themes are accepted.
    """
    post = m.post
    idx = post.space["index"]
    weights = taste.get("tag_weights") or {}
    wt = thompson_draw(post, iso_week(today))
    rated_books = [b for b in books if (b.get("rating") or 0) > 0]
    rated_x = [m.features_of(b) for b in rated_books]
    all_x = [m.features_of(b) for b in books]
    rows: list[dict] = []
    for t in themes:
        if t.get("status") != "active":
            continue
        feat = f"theme:{t['key']}" if t["feature"] == "theme" else f"tag:{t['key']}"
        j = idx.get(feat)
        if j is None:
            continue
        rated = sum(1 for x in rated_x if x[j] >= FRONTIER_PRESENT)
        if rated >= FRONTIER_MAX_RATED:
            continue
        x = M.zeros(len(post.space["names"]))
        x[idx["bias"]] = 1.0
        x[j] = 1.0
        parent = t.get("parent")
        pj = idx.get(f"tag:{parent}") if parent else None
        if pj is not None and t["feature"] == "theme":
            x[pj] = 1.0
        why = ""
        if parent:
            plabel = (weights.get(parent) or {}).get("label", parent)
            why = f"because you like {plabel}" if pj is not None and post.mean[pj] > 0 else f"a kind of {plabel}"
        rows.append({"kind": "theme", "key": t["key"], "label": t.get("label", t["key"]), "parent": parent,
                     "rated": rated, "catalogue_books": sum(1 for x2 in all_x if x2[j] >= FRONTIER_PRESENT),
                     "why": why, **_probe_row(post, x, wt)})
    rated_by: dict[str, int] = {}
    for b in rated_books:
        a = M.find_author(b, authors)
        if a:
            rated_by[a["id"]] = rated_by.get(a["id"], 0) + 1
    for a in authors:
        if a.get("tier") == "muted" or rated_by.get(a["id"], 0) >= FRONTIER_MAX_RATED:
            continue
        probe = {"id": f"__brief__:{a['id']}", "title": "", "author": a.get("name", ""), "author_id": a["id"], "tags": list(a.get("tags") or [])}
        rows.append({"kind": "author", "key": a["id"], "label": a.get("name", ""), "parent": None,
                     "rated": rated_by.get(a["id"], 0), "catalogue_books": None,
                     "why": "new author for you" if not rated_by.get(a["id"]) else f"only {rated_by[a['id']]} rated",
                     **_probe_row(post, m.features_of(probe), wt)})
    rows.sort(key=lambda r: (-r["draw"], r["kind"], r["key"]))
    return {"week": iso_week(today), "seed": f"brief:{iso_week(today)}", "max_rated": FRONTIER_MAX_RATED,
            "rows": rows[:n], "themes_considered": sum(1 for r in rows if r["kind"] == "theme")}


def theme_candidates(themes: list[dict], books: list[dict]) -> list[dict]:
    """Candidate themes awaiting David's decision (never auto-activated), most supported first."""
    titles = {b["id"]: b.get("title", b["id"]) for b in books}
    out = []
    for t in themes:
        if t.get("status") != "candidate":
            continue
        out.append({
            "key": t["key"], "label": t.get("label", t["key"]), "parent": t.get("parent"),
            "support": t.get("support") or 0, "cohesion": t.get("cohesion"), "nearest": t.get("nearest"),
            "nearest_cos": t.get("nearest_cos"), "aliases": t.get("aliases") or [], "added": t.get("added"),
            "examples": [titles.get(i, i) for i in t.get("examples") or []],
        })
    out.sort(key=lambda r: (-r["support"], r["key"]))
    return out


# ---- new names for the scanner (B2) --------------------------------------------------


def _name_from_slug(slug: str) -> str:
    return " ".join(w.capitalize() for w in slug.split("-") if w)


def _node_label(node: str, names: dict[str, str]) -> str:
    kind, _, key = node.partition(":")
    if kind == "author":
        return names.get(key) or _name_from_slug(key)
    return f"{kind} {key}" if key else node


def new_authors(candidates: dict | None, authors: list[dict], n: int = NEW_AUTHORS_N) -> list[dict]:
    """Untracked authors from data/candidates.json (personalised PageRank, weekly-enrichment), by rank.

    candidates.json authors carry {id, score, tracked, tier, rank,
    provenance:[{via, edge, share}], name?}; only tracked=false rows are new.
    The display name is the row's ``name`` (enrichment writes it, I7); older
    files without one fall back to a de-slugged id, which is only a guess.
    """
    if not candidates:
        return []
    names = {a["id"]: a.get("name", a["id"]) for a in authors}
    # Labels for provenance hops through other untracked authors use their stored names too.
    labels = {r["id"]: str(r["name"]).strip() for r in candidates.get("authors") or [] if r.get("id") and r.get("name")}
    labels.update(names)
    out = []
    for r in candidates.get("authors") or []:
        if r.get("tracked") or not r.get("id") or r["id"] in names:
            continue
        out.append(
            {
                "id": r["id"],
                "name": (str(r.get("name")).strip() if r.get("name") else "") or _name_from_slug(r["id"]),
                "rank": r.get("rank"),
                "score": r.get("score"),
                "provenance": [
                    {"via": p.get("via"), "label": _node_label(str(p.get("via", "")), labels), "edge": p.get("edge"), "share": p.get("share")}
                    for p in r.get("provenance") or []
                ],
            }
        )
    out.sort(key=lambda r: (r["rank"] if isinstance(r["rank"], int) else 10**9, r["id"]))
    return out[:n]


def announced_untracked(forthcoming: dict | None, m: ScanModel, authors: list[dict], today: date) -> dict | None:
    """Books from data/forthcoming.json (Open Library sweep, B3) that the catalogue lacks.

    Rows with matched_existing_id are already tracked and skipped, as are
    muted authors. Each row is scored as a probe book by its author (no tags:
    the author's tags stand in) so the scanner can verify the likeliest first.
    """
    if not forthcoming:
        return None
    by_id = {a["id"]: a for a in authors}
    rows = []
    for r in forthcoming.get("books") or []:
        if r.get("matched_existing_id") or not r.get("title"):
            continue
        a = by_id.get(r.get("author_id") or "") or M.find_author({"author": r.get("author", ""), "author_id": r.get("author_id")}, authors)
        if a and a.get("tier") == "muted":
            continue
        probe = {"id": f"__forthcoming__:{r.get('ol_work') or r['title']}", "title": r["title"], "author": r.get("author", ""), "author_id": (a or {}).get("id") or r.get("author_id")}
        p = m.predict(probe)
        rows.append(
            {
                "title": r["title"],
                "author": r.get("author", ""),
                "author_id": r.get("author_id"),
                "release_date": r.get("release_date"),
                "isbn13": r.get("isbn13"),
                "ol_work": r.get("ol_work"),
                "source_url": r.get("source_url"),
                "p_like": _r4(p["p_like"]),
            }
        )
    rows.sort(key=lambda r: (-r["p_like"], str(r.get("release_date") or "9999"), r["title"].lower()))
    gen = forthcoming.get("generated")
    try:
        age = (today - _day(gen)).days if gen else None
    except ValueError:
        age = None
    return {"generated": gen, "age_days": age, "source": forthcoming.get("source"), "authors_checked": forthcoming.get("authors_checked"), "books": rows}


# ---- award season --------------------------------------------------------------------


def award_watch(books: list[dict], today: date, weeks: int = AWARD_SEASON_WEEKS) -> list[dict]:
    from award_catalog import award_season

    out = []
    for entry in award_season(today.isoformat(), weeks):
        nominees = []
        for b in books:
            for h in b.get("honors") or []:
                if h.get("award") != entry["key"] or h.get("result") == "won":
                    continue
                if h.get("year") is not None and int(h["year"]) < today.year - 1:
                    continue
                nominees.append({"id": b["id"], "title": b.get("title", ""), "year": h.get("year"), "stage": h.get("stage")})
        nominees.sort(key=lambda x: x["id"])
        out.append({**entry, "tracked_nominees": nominees})
    return out


# ---- stale ---------------------------------------------------------------------------


def stale_books(scored: list[dict], today: date) -> list[dict]:
    out = []
    for b in scored:
        if b.get("tier") == "muted" or b.get("user_signal") == "dismissed":
            continue
        bounds = period_bounds(b.get("release_date"))
        reasons: list[str] = []
        in_window = bounds is None or (today - bounds[1]).days <= RECENT_WINDOW_DAYS
        last = b.get("last_reported")
        if in_window:
            try:
                age = (today - _day(last)).days if last else None
            except ValueError:
                age = None
            if age is None:
                reasons.append("never re-reported")
            elif age > STALE_AFTER_DAYS:
                reasons.append(f"not re-reported for {age} days")
        if bounds is not None and bounds[1] <= today and b.get("status") in ANNOUNCED_STATUSES:
            reasons.append(f"release date passed but status is still {b.get('status')!r}")
        rd = str(b.get("release_date") or "")
        if bounds is not None and len(rd.strip()) < 10 and bounds[1] >= today and (bounds[0] - today).days <= PARTIAL_DATE_HORIZON_DAYS:
            reasons.append(f"only a partial release date ({rd.strip()})")
        if bounds is None:
            reasons.append("no usable release date")
        if reasons:
            out.append({"id": b["id"], "title": b.get("title", ""), "author": b.get("author", ""), "release_date": b.get("release_date"), "match_score": b["match_score"], "reasons": reasons})
    out.sort(key=lambda s: (-s["match_score"], s["id"]))
    return out


# ---- series detection (mirror of web/lib/series.ts) -------------------------------
#
# H4: the app groups series by explicit fields *and* by cue phrases in the
# title and synopsis (series.ts detectSeries / seriesIndex / seriesStatus); the
# brief used explicit fields only and ignored planned size and finales, so a
# finished trilogy still said "look for #4". This is a line-by-line port of the
# TS rules. The cue precisions are the TS hand-set ordinal judgements (Hearst
# 1992, COLING: high-precision lexical templates, each trusted by how rarely it
# fires by accident); with 28 books and no labelled blurbs they cannot be
# fitted, so they are copied, not re-derived. Parity with the TS code is
# pinned by scripts/tests/fixtures/series_ts.json (gen_series_ts.ts).
#
# Regex dialect: JS regexes without the u flag have ASCII \b, \w and \d but a
# Unicode \s (and `.` stops at \n, \r, U+2028, U+2029). Python patterns below
# use re.ASCII (ASCII \b), spell \w / \d as ASCII classes, and use _S for
# exactly JS's \s set, so both engines see the same characters.

#: Same confidences as series.ts SERIES_CUES (see the TS table for why each).
SERIES_CUES = {
    "numberedNoun": 0.95,
    "bracketed": 0.9,
    "ordinalNoun": 0.9,
    "openingNoun": 0.9,
    "numbered": 0.8,
    "opening": 0.75,
    "launches": 0.8,
    "sequelResolved": 0.8,
    "aNovel": 0.6,
    "ordinalArticle": 0.6,
    "ordinalBare": 0.4,
    "sequelUnresolved": 0.35,
}
#: A detection must reach this to count as a series (series.ts SERIES_MIN_CONFIDENCE).
SERIES_MIN_CONFIDENCE = 0.5

_NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]
_ORDINAL_WORDS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth"]
_FINAL_WORDS = ["final", "last", "concluding", "closing"]
_SIZE_NOUNS = {"duology": 2, "trilogy": 3, "tetralogy": 4, "quartet": 4, "quintet": 5, "sextet": 6, "septet": 7, "octet": 8}

_S_CHARS = "\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
_S = f"[{_S_CHARS}]"  # JS \s
_JS_SPACE = "\t\n\v\f\r \u00a0\u1680" + "".join(map(chr, range(0x2000, 0x200B))) + "\u2028\u2029\u202f\u205f\u3000\ufeff"  # String.prototype.trim
_WORD = "A-Za-z0-9_"  # JS \w (no u flag)
_F = re.ASCII


def _ci(w: str) -> str:
    return f"[{w[0].upper()}{w[0]}]{w[1:]}"


def _alt(ws: list[str]) -> str:
    return "|".join(_ci(w) for w in ws)


_ROMAN = "X{0,1}(?:IX|IV|V?I{1,3}|V)|X"
_NUM = f"(?P<num>[0-9]+(?:\\.[0-9]+)?|{_alt(_NUMBER_WORDS)}|{_ROMAN})"
_ORD = f"(?P<ord>{_alt(_ORDINAL_WORDS)}|{_alt(_FINAL_WORDS)}|[0-9]+(?:st|nd|rd|th))"
_W = f"[A-Z0-9][{_WORD}'’\\-]*"
_JOIN = "(?:of|the|and|in|a|an|to|at|on|for|de|von|van)"
_NAME = f"(?P<name>{_W}(?:{_S}+(?:{_JOIN}{_S}+)?{_W})*)"
_POSSESSIVE = f"(?:(?!The{_S})(?:{_W}{_S}+)*{_W}['’]s{_S}+)?"
_DESC_BEFORE = f"(?:(?!an?{_S})[a-z][{_WORD}\\-]*{_S}+){{0,2}}"
_DESC_AFTER = f"(?:[a-z][{_WORD}\\-]*{_S}+){{0,2}}"
_NOUN = f"(?P<noun>series|saga|sequence|cycle|chronicles|universe|novella line|line|{'|'.join(_SIZE_NOUNS)})\\b"
_ARTICLE = f"(?P<art>(?:the|his|her|their|its){_S}+)?"
_TAIL = f"{_ARTICLE}{_POSSESSIVE}{_DESC_BEFORE}{_NAME}(?:{_S}+{_DESC_AFTER}{_NOUN})?"
_ENTRY = f"(?:{_alt(['book', 'volume', 'part', 'installment', 'instalment', 'entry', 'novel', 'novella', 'episode', 'title', 'adventure'])}|[Vv]ol\\.)"

_RE = {
    "numbered": re.compile(f"\\b{_ENTRY}{_S}+#?{_NUM}(?:{_S}+and{_S}+[a-z]+)?,?{_S}+(?:in|of){_S}+{_TAIL}", _F),
    "ordinal": re.compile(f"\\b{_ORD}{_S}+(?:full-length{_S}+)?(?P<entry>{_ENTRY}){_S}+(?:in|of){_S}+{_TAIL}", _F),
    "opening": re.compile(f"\\b(?:{_alt(['opening', 'inaugural', 'debut'])}){_S}+{_ENTRY}{_S}+(?:in|of){_S}+{_TAIL}", _F),
    "launches": re.compile(
        f"\\b(?:{_alt(['launches', 'begins', 'starts', 'opens'])}|[Kk]icks off){_S}+(?:the|a|an){_S}+(?:new{_S}+|brand-new{_S}+)?"
        f"{_POSSESSIVE}{_DESC_BEFORE}{_NAME}{_S}+{_DESC_AFTER}{_NOUN}",
        _F,
    ),
    "bracketed": re.compile(
        f"\\({_S}*{_NAME}{_S}*(?:,{_S}*|{_S}+)(?:#|{_ci('book')}{_S}+|{_ci('volume')}{_S}+|[Vv]ol\\.{_S}*){_NUM}{_S}*\\)", _F
    ),
    "aNovel": re.compile(f"(?:^|[{_S_CHARS}(—–:\\-])(?P<paren>\\()?[Aa]n?{_S}+(?P<name>(?:{_W}{_S}+){{1,3}})Novel(?:la)?\\b", _F),
    "sequel": re.compile(f"\\b[Ss]equel to{_S}+(?P<rest>[^\\n\\r\\u2028\\u2029]{{1,120}})", _F),
}
_SEQUEL_TITLE = re.compile(f"^(?:the{_S}+)?{_NAME}", _F)

#: Words that make "A ___ Novel" a blurb adjective, not a series (series.ts A_NOVEL_STOP; keep in sync).
_A_NOVEL_STOP = set(
    (
        "new major standalone stand-alone debut first final hugo nebula locus clarke award award-winning "
        "bestselling best-selling sunday york times usa today gripping brilliant stunning thrilling "
        "groundbreaking breathtaking dazzling graphic short brand brand-new science fiction fantasy sf "
        "historical literary mystery thriller gothic space epic hard climate dystopian horror romance "
        "spy crime post-apocalyptic military original classic powerful timely"
    ).split(" ")
)
_NAME_STOP = set(_NUMBER_WORDS) | {"i", "it", "this", "that", "these", "those"}
_NAME_NOUN_SUFFIX = re.compile(f"{_S}(?:Saga|Series|Cycle|Sequence|Chronicles|Trilogy|Duology|Quartet|Quintet|Tetralogy)\\Z", _F)
_NAME_SIZE_SUFFIX = re.compile(f"{_S}(Duology|Trilogy|Tetralogy|Quartet|Quintet|Sextet)\\Z", _F)
_SIZE_IN_TEXT = [(k, re.compile(f"\\b{k}\\b", _F | re.IGNORECASE)) for k in _SIZE_NOUNS]
_FINAL_CUE = re.compile(
    "\\b(?:finale|final (?:book|volume|novel|installment|instalment|entry|chapter)|"
    "concluding (?:volume|book|novel|installment)|last (?:book|volume|novel) in)\\b",
    _F | re.IGNORECASE,
)


def _jsnum(x: float) -> float | int:
    """JSON number as JS writes it: 3, not 3.0."""
    return int(x) if float(x).is_integer() else x


def _roman_value(s: str) -> int | None:
    v = {"I": 1, "V": 5, "X": 10}
    if not re.fullmatch("[IVX]+", s):
        return None
    total = 0
    for i, c in enumerate(s):
        nxt = v[s[i + 1]] if i + 1 < len(s) else 0
        total += -v[c] if v[c] < nxt else v[c]
    return total


def parse_series_number(token: str) -> float | int | None:
    """"3", "2.5", "three", "III" → number (series.ts parseSeriesNumber)."""
    t = token.strip()
    if re.fullmatch("[0-9]+(?:\\.[0-9]+)?", t):
        return _jsnum(float(t))
    if t.lower() in _NUMBER_WORDS:
        return _NUMBER_WORDS.index(t.lower()) + 1
    return _roman_value(t)


def _parse_ordinal(token: str) -> int | None:
    t = token.lower()
    if t in _ORDINAL_WORDS:
        return _ORDINAL_WORDS.index(t) + 1
    m = re.fullmatch("([0-9]+)(?:st|nd|rd|th)", t)
    return int(m.group(1)) if m else None


def _clean_name(raw: str) -> str | None:
    name = re.sub(f"{_S}+", " ", raw.strip(_JS_SPACE))
    name = re.sub("[,:;]+\\Z", "", name)
    name = re.sub(f"{_S}+Series\\Z", "", name)
    if not name or name.lower() in _NAME_STOP or re.fullmatch("[0-9]+", name):
        return None
    return name


def _size_of(noun: str | None, name: str, text: str) -> int | None:
    n = (noun or "").lower()
    if n in _SIZE_NOUNS:
        return _SIZE_NOUNS[n]
    m = _NAME_SIZE_SUFFIX.search(name)
    if m:
        return _SIZE_NOUNS[m.group(1).lower()]
    # "the acclaimed Tyrant Philosophers quintet" may sit outside the matched span.
    return next((_SIZE_NOUNS[k] for k, rx in _SIZE_IN_TEXT if rx.search(text)), None)


def _from_tail(g: dict, cue: str, with_noun: float, without: float, text: str) -> dict | None:
    name = _clean_name(g.get("name") or "")
    if not name:
        return None
    has_noun = bool(g.get("noun")) or bool(_NAME_NOUN_SUFFIX.search(name))
    return {"name": name, "confidence": with_noun if has_noun else without, "source": "pattern", "cue": cue, "size": _size_of(g.get("noun"), name, text)}


def _detect_in_text(text: str, book: dict, books: list[dict] | None) -> list[dict]:
    out: list[dict] = []
    g = {k: (m.groupdict() if m else None) for k, m in ((k, rx.search(text)) for k, rx in _RE.items())}
    if g["numbered"]:
        c = _from_tail(g["numbered"], "numbered", SERIES_CUES["numberedNoun"], SERIES_CUES["numbered"], text)
        if c:
            out.append({**c, "number": parse_series_number(g["numbered"]["num"])})
    o = g["ordinal"]
    if o:
        # "the second novella in X" counts novellas, not positions in the main sequence.
        n = None if re.fullmatch("novella", o.get("entry") or "", re.IGNORECASE) else _parse_ordinal(o["ord"])
        is_final = o["ord"].lower() in _FINAL_WORDS
        art = (o.get("art") or "").strip().lower()
        c = _from_tail(o, "ordinal", SERIES_CUES["ordinalNoun"], SERIES_CUES["ordinalArticle"] if art == "the" else SERIES_CUES["ordinalBare"], text)
        if c:
            out.append({**c, "number": n, "final": True if is_final else None})
    if g["opening"]:
        c = _from_tail(g["opening"], "opening", SERIES_CUES["openingNoun"], SERIES_CUES["opening"], text)
        if c:
            out.append({**c, "number": 1})
    if g["launches"]:
        c = _from_tail(g["launches"], "launches", SERIES_CUES["launches"], SERIES_CUES["launches"], text)
        if c:
            out.append({**c, "number": 1})
    br = g["bracketed"]
    if br:
        name = _clean_name(br.get("name") or "")
        if name:
            out.append({"name": name, "number": parse_series_number(br["num"]), "confidence": SERIES_CUES["bracketed"], "source": "pattern", "cue": "bracketed", "size": _size_of(None, name, text)})
    an = g["aNovel"]
    if an:
        words = (an.get("name") or "").split()
        name = _clean_name(an.get("name") or "")
        if name and not any(w.lower() in _A_NOVEL_STOP for w in words):
            out.append({"name": name, "confidence": SERIES_CUES["aNovel"], "source": "pattern", "cue": "a-novel"})
    sq = g["sequel"]
    if sq:
        rest = sq["rest"]
        others = sorted((b for b in (books or []) if b.get("id") != book.get("id") and b.get("title")), key=lambda b: -len(b["title"]))
        hit = next((b for b in others if b["title"] in rest), None)
        prev = detect_series(hit, None) if hit else None
        if hit and prev and prev["confidence"] >= SERIES_MIN_CONFIDENCE:
            pn = prev.get("number")
            out.append({
                "name": prev["name"],
                "number": pn + 1 if isinstance(pn, (int, float)) and float(pn).is_integer() else None,
                "confidence": min(SERIES_CUES["sequelResolved"], prev["confidence"]),
                "source": "pattern",
                "cue": "sequel",
                "sequelTo": hit["title"],
            })
        else:
            t = _SEQUEL_TITLE.search(rest)
            title = _clean_name(t.group("name")) if t and t.group("name") else None
            if title:
                out.append({"name": title, "number": 2, "confidence": SERIES_CUES["sequelUnresolved"], "source": "pattern", "cue": "sequel", "sequelTo": title})
    return out


def series_key(name: str) -> str:
    """series.ts seriesKey = slugify (= model.slug)."""
    return M.slug(name)


def loose_series_key(name: str) -> str:
    """seriesKey minus a leading "the-" and a trailing generic noun (series.ts looseSeriesKey)."""
    k = re.sub("^the-", "", series_key(name))
    return re.sub("-(series|saga|cycle|sequence|chronicles|universe|trilogy|duology|quartet|quintet)$", "", k)


def _explicit_number(book: dict) -> float | int | None:
    n = book.get("series_number")
    return n if isinstance(n, (int, float)) and not isinstance(n, bool) else None


def detect_series(book: dict, books: list[dict] | None = None) -> dict | None:
    """Best series guess (series.ts detectSeries). Keys with no value are left out, as in the TS JSON."""
    text = "\n".join([book.get("title") or "", book.get("synopsis") or ""])
    cands = sorted(_detect_in_text(text, book, books), key=lambda c: -c["confidence"])  # stable, like Array.sort
    is_final = bool(_FINAL_CUE.search(book.get("synopsis") or ""))
    if book.get("series"):
        out: dict[str, Any] = {"name": book["series"], "number": _explicit_number(book), "confidence": 1, "source": "explicit", "cue": "explicit"}
        same = next((c for c in cands if loose_series_key(c["name"]) == loose_series_key(book["series"])), None)
        if same:
            if out["number"] is None and same.get("number") is not None:
                out["number"] = same["number"]
            if same.get("size"):
                out["size"] = same["size"]
        if is_final or (same and same.get("final")):
            out["final"] = True
    else:
        if not cands:
            return None
        out = dict(cands[0])
        if _explicit_number(book) is not None:
            out["number"] = _explicit_number(book)
        if is_final:
            out["final"] = True
    return {k: v for k, v in out.items() if v is not None}


def series_of(book: dict, books: list[dict] | None = None) -> dict | None:
    """Explicit, or detected with confidence ≥ SERIES_MIN_CONFIDENCE (series.ts seriesOf)."""
    s = detect_series(book, books)
    return s if s and s["confidence"] >= SERIES_MIN_CONFIDENCE else None


def series_index(books: list[dict]) -> list[dict]:
    """series.ts seriesIndex: [{key, name, explicit, members: [(book, info)] in reading order}], by name.

    TS sorts groups by localeCompare; this sorts by (casefold, name), which can
    differ for names that differ only in punctuation. series_watch re-sorts, so
    the group order never reaches the brief.
    """
    groups: dict[str, dict] = {}
    for b in books:
        s = series_of(b, books)
        if not s:
            continue
        k = series_key(s["name"])
        cur = groups.get(k)
        if cur is None:
            groups[k] = {"key": k, "name": s["name"], "explicit": s["source"] == "explicit", "members": [(b, s)]}
        else:
            cur["members"].append((b, s))
            if not cur["explicit"] and s["source"] == "explicit":  # prefer the scanner's spelling
                cur.update(name=s["name"], explicit=True)
    for g in groups.values():
        g["members"].sort(key=lambda bs: (bs[1].get("number", 999), str(bs[0].get("release_date") or "9999"), str(bs[0].get("id"))))
    return sorted(groups.values(), key=lambda g: (g["name"].casefold(), g["name"]))


def _released(value: Any, today: date) -> bool | None:
    """series.ts isReleased (string rules; identical to is_released for valid dates)."""
    if not isinstance(value, str) or not value:
        return None
    d = value.strip()
    t = today.isoformat()
    if re.match("[0-9]{4}-[0-9]{2}-[0-9]{2}", d):
        return d[:10] <= t
    if re.fullmatch("[0-9]{4}-[0-9]{2}", d):
        return f"{d}-31" <= t
    if re.fullmatch("[0-9]{4}", d):
        return f"{d}-12-31" <= t
    return None


def _status(members: list[tuple[dict, dict]], today: date) -> dict:
    size: float | None = None
    final_number = final_book = latest = None
    for b, s in members:
        if s.get("size"):
            size = max(size or 0, s["size"])
        if s.get("number") is not None:
            latest = max(latest or 0, s["number"])
        if s.get("final"):
            final_book, final_number = b, s.get("number")
    if size is None and final_number is not None and float(final_number).is_integer():
        size = final_number
    upcoming = [(b, s) for b, s in members if _released(b.get("release_date"), today) is False]
    upcoming.sort(key=lambda bs: str(bs[0].get("release_date") or ""))
    nxt = None
    if upcoming:
        b, s = upcoming[0]
        nxt = {"book": b["id"], "number": s.get("number"), "date": b.get("release_date"), "final": b is final_book or (size is not None and s.get("number") == size)}
        nxt = {k: v for k, v in nxt.items() if v is not None}
    if final_book is not None:
        final_out = _released(final_book.get("release_date"), today) is True
    elif size is None:
        final_out = False
    else:
        final_out = size in {s.get("number") for b, s in members if _released(b.get("release_date"), today) is True}
    state = "complete" if final_out else "next-announced" if nxt else "ongoing"
    out = {"state": state, "size": size, "next": nxt, "latestNumber": latest}
    return {k: v for k, v in out.items() if v is not None}


def series_status(series: str, books: list[dict], today: date) -> dict:
    """series.ts seriesStatus (next.book is the id). complete: the finale (cue or planned size) is out."""
    k = series_key(series)
    g = next((g for g in series_index(books) if g["key"] == k), None)
    return _status(g["members"] if g else [], today)


# ---- series watch --------------------------------------------------------------------


def _num(b: dict) -> float | None:
    n = b.get("series_number")
    return float(n) if isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n) else None


_STATE_ORDER = {"watch": 0, "next-announced": 1, "complete": 2}


def series_watch(scored: list[dict], authors: list[dict], today: date) -> list[dict]:
    """Every series the app shows (explicit or detected, series_index) and what the scanner should do.

    state: watch (nothing announced: look for #latest+1, or for any next
    entry when numbers are unknown; never past a known finale or planned size),
    next-announced (confirm the date), complete (the finale or the size-th
    entry is out: nothing to look for). missing_numbers (catalogue lacks #k
    below the latest) only for engaged series (a book read or rated, B5).
    Order: watch, next-announced, complete; then engaged, core author, best
    match, key.
    """
    out = []
    for g in series_index(scored):
        members = g["members"]
        books = [b for b, _ in members]
        if all(b.get("tier") == "muted" for b in books):
            continue
        st = _status(members, today)
        numbers = [s["number"] for _, s in members if s.get("number") is not None]
        latest = max(numbers) if numbers else None
        finished = sum(b.get("reading_status") == "read" for b in books)
        rated = sum(isinstance(b.get("rating"), (int, float)) and not isinstance(b.get("rating"), bool) and b["rating"] > 0 for b in books)
        core = any(b.get("tier") == "core" for b in books)
        # B5: numbered gaps are backlist the reader only needs if they are
        # reading the series (read or rated a book in it).
        engaged = finished > 0 or rated > 0
        whole = {int(n) for n in numbers if float(n).is_integer()}
        missing = [n for n in range(1, int(latest)) if n not in whole] if latest is not None and engaged else []
        size = st.get("size")
        has_final = any(s.get("final") for _, s in members)
        entry: dict[str, Any] = {
            "key": g["key"],
            "name": g["name"],
            "source": "explicit" if g["explicit"] else "detected",
            # Weakest member detection: 1 when every book is explicit; a cue's hand-set precision otherwise.
            "confidence": min(s["confidence"] for _, s in members),
            "author": books[0].get("author", ""),
            "books": [b["id"] for b in books],
            "latest_number": _jsnum(latest) if latest is not None else None,
            "size": _jsnum(size) if size is not None else None,
            "finished": finished,
            "rated": rated,
            "engaged": engaged,
            "core_author": core,
            "best_match": max(b.get("match_score", 0) for b in books),
            "missing_numbers": missing,
        }
        if st["state"] == "complete":
            entry["state"] = "complete"
        elif st.get("next"):
            n = st["next"]
            nb = next(b for b in books if b["id"] == n["book"])
            entry.update({"state": "next-announced", "next": {"id": nb["id"], "title": nb.get("title", ""), "number": n.get("number"), "release_date": nb.get("release_date"), "final": n["final"]}})
        else:
            # Ongoing. Look for #latest+1 unless that would pass a known
            # finale or planned size (then the finale's record needs a date,
            # which `stale` already flags) or the numbers are unknown.
            nxt_n = math.floor(latest) + 1 if latest is not None else None
            finale_known = has_final or (size is not None and nxt_n is not None and nxt_n > size)
            entry.update({"state": "watch", "look_for_number": None if finale_known else nxt_n, "finale_known": finale_known})
        out.append(entry)
    out.sort(key=lambda s: (_STATE_ORDER[s["state"]], not s["engaged"], not s["core_author"], -s["best_match"], s["key"]))
    return out


# ---- brief ---------------------------------------------------------------------------


def build_brief(
    books: list[dict],
    authors: list[dict],
    taste: dict,
    today_iso: str,
    model: ScanModel | None = None,
    scored: list[dict] | None = None,
    extras: dict | None = None,
) -> dict:
    """The brief. extras = load_extras(root): optional candidates, forthcoming, recall, embedding_basis."""
    ex = extras or {}
    today = _day(today_iso)
    m = model or scan_model(books, authors, taste, today_iso, embedding_basis=ex.get("embedding_basis"), themes=ex.get("themes"))
    s = scored if scored is not None else score_books(books, authors, taste, today_iso, m)
    themes = M.resolve_themes(ex.get("themes"), taste, books, authors)
    # Backlist books (origin "backlist", plan B7) are calibration material added
    # by enrich.py, not releases: no data-gap, stale-date or award-season rows
    # for the scanner. Series detection still sees them (a backlist #1 tells
    # the series watch what the reader may have started).
    rel_books = [b for b in books if not is_backlist(b)]
    rel_scored = [b for b in s if not is_backlist(b)]
    return {
        "schema_version": 2,
        "today": today.isoformat(),
        "model": {**m.info(), "rating_mean": _r4(m.post.rating_mean)},
        "data_gaps": data_gaps(rel_scored, authors),
        "look_for": look_for(m, books, authors, taste, today),
        "frontier": frontier(m, books, authors, taste, today, themes),
        "theme_candidates": theme_candidates(themes, books),
        "new_authors": new_authors(ex.get("candidates"), authors),
        "announced_untracked": announced_untracked(ex.get("forthcoming"), m, authors, today),
        "recall": recall_summary(ex.get("recall")),
        "award_season": award_watch(rel_books, today),
        "stale": stale_books(rel_scored, today),
        "backlist": backlist_summary(books),
        "series_watch": series_watch(s, authors, today),
        "constants": {
            "award_season_weeks": AWARD_SEASON_WEEKS,
            "stale_after_days": STALE_AFTER_DAYS,
            "recent_window_days": RECENT_WINDOW_DAYS,
            "partial_date_horizon_days": PARTIAL_DATE_HORIZON_DAYS,
            "rating_noise_sd": M.NOISE["rating"],
            "triage_noise_sd": M.NOISE["triage"],
            "triage_cuts": dict(M.TRIAGE_CUTS),
        },
    }


def backlist_summary(books: list[dict]) -> dict:
    """Backlist books in the catalogue (plan B7) and how many still wait for any answer."""
    bl = [b for b in books if is_backlist(b)]
    pending = [b for b in bl if not (b.get("user_signal") or b.get("reading_status") or (b.get("rating") or 0) > 0)]
    return {"count": len(bl), "pending": len(pending)}


def recall_summary(recall: dict | None) -> dict | None:
    """The last api/recall.json (scripts/recall_check.py), trimmed for the brief."""
    if not recall:
        return None
    return {k: recall.get(k) for k in ("generated", "reference", "n", "hits", "recall", "wilson95")} | {"misses": (recall.get("misses") or [])[:MD_LIMIT]}


def _read_optional(path: Path) -> dict | None:
    """Parsed JSON, or None if the file is missing or unreadable (every extra is optional)."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def load_extras(root: Path) -> dict:
    """Optional inputs: data/candidates.json, data/forthcoming.json, data/embedding_basis.json, data/themes.json, api/recall.json."""
    return {
        "candidates": _read_optional(root / "data" / "candidates.json"),
        "forthcoming": _read_optional(root / "data" / "forthcoming.json"),
        "embedding_basis": _read_optional(root / "data" / "embedding_basis.json"),
        "themes": _read_optional(root / "data" / "themes.json"),
        "recall": _read_optional(root / "api" / "recall.json"),
    }


def _more(n: int) -> list[str]:
    return [f"- …and {n - MD_LIMIT} more (api/scan-brief.json)"] if n > MD_LIMIT else []


def render_markdown(brief: dict) -> str:
    L: list[str] = [
        f"# Scan brief — {brief['today']}",
        "",
        "Generated by `scripts/perihelion/scan_brief.py` from data/*.json. What the weekly scan should look for next.",
        f"Model: {brief['model']['source']}, {brief['model']['events']} events (as of {brief['model']['as_of']}).",
    ]
    bl = brief.get("backlist") or {}
    if bl.get("count"):
        L.append(
            f"Backlist: {bl['count']} books with `origin: \"backlist\"` ({bl['pending']} unanswered) were added by "
            "`scripts/enrich.py --backlist` as calibration material (published in the last year). Leave them in "
            "books.json, do not track them as releases and do not change their dates or status."
        )
    L += [
        "",
        f"## Look for (Thompson draw, {brief['look_for']['week']})",
        "",
        "Ranked by one posterior draw seeded by the ISO week (Thompson sampling): likely favourites lead, uncertain ones rotate in.",
        "P(like) = P(≥3.75★); ± = sd of the predicted utility (★); bits = expected information from one triage answer on such a book.",
        "",
        "Subgenres:",
    ]
    for s in brief["look_for"]["subgenres"]:
        L.append(f"- **{s['label']}** (`{s['tag']}`) — P(like) {s['p_like']:.2f}, ±{s['utility_sd']:.2f}★, {s['bits']:.3f} bits, {s['catalogue_books']} tracked books")
    L += ["", "Authors:"]
    for a in brief["look_for"]["authors"]:
        L.append(f"- **{a['name']}** ({a['tier']}) — P(like) {a['p_like']:.2f}, ±{a['utility_sd']:.2f}★, {a['bits']:.3f} bits, {a['tracked_books']} tracked books")
    if brief["model"]["events"] < 20:
        L += ["", "_Few events yet: the draw is mostly the slider prior, so the order follows the sliders with weekly reshuffles._"]

    fr = brief["frontier"]
    L += ["", f"## Frontier (fewer than {fr['max_rated']} rated books, same draw)", "",
          "Themes and authors the model knows little about, ranked by this week's draw: look for their books."]
    L.append("")
    for r in fr["rows"]:
        what = "theme" if r["kind"] == "theme" else "author"
        why = f" — {r['why']}" if r.get("why") else ""
        L.append(f"- **{r['label']}** ({what}, {r['rated']} rated){why}; P(like) {r['p_like']:.2f}, ±{r['utility_sd']:.2f}★")
    if not fr["rows"]:
        L.append("- *(nothing: every theme and author has enough ratings)*")

    tc = brief["theme_candidates"]
    L += ["", "## Candidate themes awaiting a decision", "",
          "Proposed by the weekly enrichment (clusters of Claude's free-text themes); never active until accepted.",
          "Reply `theme accept <key> [under <subgenre>]`, `theme reject <key>`, `theme rename <key> to <label>` or `theme merge <key> into <key>`.", ""]
    for c in tc[:MD_LIMIT]:
        near = f"; nearest {c['nearest']} ({c['nearest_cos']:.2f})" if c.get("nearest") and isinstance(c.get("nearest_cos"), (int, float)) else ""
        ex = f"; e.g. {', '.join(c['examples'][:3])}" if c["examples"] else ""
        L.append(f"- **{c['label']}** (`{c['key']}`, under {c.get('parent') or '—'}) — {c['support']} books{near}{ex}")
    L += _more(len(tc)) or ([] if tc else ["- *(none)*"])

    L += ["", "## New authors to check", "", "Untracked authors the candidate graph reaches (data/candidates.json); look for their upcoming books. Shares = where the PageRank mass came from."]
    L.append("")
    for a in brief["new_authors"]:
        via = ", ".join(f"{p['label']} ({p['edge']}, {p['share']:.0%})" for p in a["provenance"] if isinstance(p.get("share"), (int, float)))
        L.append(f"- **{a['name']}** (`{a['id']}`, rank {a['rank']})" + (f" — via {via}" if via else ""))
    if not brief["new_authors"]:
        L.append("- *(none: data/candidates.json missing or has no untracked authors)*")

    L += ["", "## Announced, not tracked", ""]
    au = brief["announced_untracked"]
    if au is None:
        L.append("- *(data/forthcoming.json missing)*")
    else:
        checked = au.get("authors_checked")
        n_checked = len(checked) if isinstance(checked, list) else checked
        L.append(f"From {au.get('source') or 'the forthcoming sweep'} ({au.get('generated')}, {n_checked} authors checked). Verify each and add it to data/books.json if real.")
        L.append("")
        for b in au["books"][:MD_LIMIT]:
            isbn = f", ISBN {b['isbn13']}" if b.get("isbn13") else ""
            src = f" <{b['source_url']}>" if b.get("source_url") else ""
            L.append(f"- {b['title']} — {b['author']} ({b.get('release_date') or 'date?'}{isbn}), P(like) {b['p_like']:.2f}{src}")
        L += _more(len(au["books"])) or ([] if au["books"] else ["- *(nothing new)*"])

    rc = brief["recall"]
    if rc is not None:
        L += ["", "## Recall (last check)", ""]
        if rc.get("n"):
            lo, hi = rc.get("wilson95") or [0, 1]
            L.append(f"{rc['hits']}/{rc['n']} reference books tracked (recall {rc['recall']:.2f}, 95% Wilson {lo:.2f}–{hi:.2f}); reference {rc.get('reference')}, checked {rc.get('generated')}.")
        else:
            L.append(f"No in-scope reference books (reference {rc.get('reference')}, checked {rc.get('generated')}).")
        for x in rc["misses"]:
            L.append(f"- missed: {x.get('title')} — {x.get('author')} ({x.get('release_date') or 'date?'})")

    L += ["", "## Series watch", ""]
    sw = brief["series_watch"]
    for s in sw[:MD_LIMIT]:
        of = f" of {s['size']}" if s.get("size") else ""
        if s["state"] == "watch":
            if s.get("look_for_number"):
                what = f"look for an announcement of #{s['look_for_number']}{of}"
            elif s.get("finale_known"):
                what = f"finale in the catalogue (#{s.get('latest_number') or '?'}{of}) but undated: find its date"
            else:
                what = "look for an announcement of the next entry"
        elif s["state"] == "complete":
            what = f"complete ({s.get('latest_number') or s.get('size') or '?'}{of}): nothing to look for"
        else:
            n = s["next"]
            fin = ", the finale" if n.get("final") else ""
            what = f"next: {n['title']} ({n['release_date']}{fin}) — confirm the date"
        if s.get("source") == "detected":
            what += f" [detected from blurbs, confidence {s['confidence']:.2f}]"
        miss = s["missing_numbers"]
        gap = ""
        if miss:
            shown = ", #".join(str(n) for n in miss[:5])
            gap = f"; catalogue lacks #{shown}" + (f" (+{len(miss) - 5} more)" if len(miss) > 5 else "")
        L.append(f"- **{s['name']}** ({s['author']}) — {what}{gap}")
    L += _more(len(sw)) or ([] if sw else ["- *(no series)*"])

    L += ["", "## Award season (next 6 weeks)", ""]
    for a in brief["award_season"]:
        ev = ", ".join(f"{e['kind']} {e['month']}" for e in a["events"])
        nom = f"; tracked nominees: {', '.join(n['title'] for n in a['tracked_nominees'])}" if a["tracked_nominees"] else ""
        L.append(f"- **{a['label']}** — {ev}{nom}")
    if not brief["award_season"]:
        L.append("- *(nothing expected)*")

    L += ["", "## Stale records", ""]
    st = brief["stale"]
    for s in st[:MD_LIMIT]:
        L.append(f"- {s['title']} — {s['author']} ({s['release_date']}): {'; '.join(s['reasons'])}")
    L += _more(len(st)) or ([] if st else ["- *(none)*"])

    g = brief["data_gaps"]
    L += ["", "## Data gaps", "", "Counts: " + ", ".join(f"{k} {v}" for k, v in g["counts"].items()), "", "Books (highest match first):"]
    for b in g["books"][:MD_LIMIT]:
        L.append(f"- {b['title']} — {b['author']}: {', '.join(b['missing'])}")
    L += _more(len(g["books"]))
    L += ["", "Authors:"]
    for a in g["authors"][:MD_LIMIT]:
        L.append(f"- {a['name']} ({a['tier']}): {', '.join(a['missing'])}")
    L += _more(len(g["authors"]))
    return "\n".join(L) + "\n"


def write_brief(brief: dict, api_dir: Path, data_dir: Path) -> None:
    api_dir.mkdir(parents=True, exist_ok=True)
    data_dir.mkdir(parents=True, exist_ok=True)
    (api_dir / "scan-brief.json").write_text(json.dumps(brief, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (data_dir / "scan-brief.md").write_text(render_markdown(brief), encoding="utf-8")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Write the weekly scan brief (api/scan-brief.json, data/scan-brief.md).")
    ap.add_argument("--today", default=date.today().isoformat(),  # noqa: DTZ011 (reader-local date)
                    help="ISO date the brief is for (default: today)")
    ap.add_argument("--root", default=str(ROOT), help="Repository root holding data/ and api/")
    args = ap.parse_args(argv)
    root = Path(args.root)
    load = lambda p: json.loads((root / "data" / p).read_text(encoding="utf-8"))
    books = load("books.json").get("books", [])
    authors = load("authors.json").get("authors", [])
    taste = load("taste.json")
    brief = build_brief(books, authors, taste, args.today, extras=load_extras(root))
    write_brief(brief, root / "api", root / "data")
    print(f"Wrote scan brief for {args.today}: {len(brief['stale'])} stale, {len(brief['series_watch'])} series, {len(brief['data_gaps']['books'])} books with gaps.")


if __name__ == "__main__":
    main()
