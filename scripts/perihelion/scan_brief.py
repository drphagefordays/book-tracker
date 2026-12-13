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
  series_watch   explicit series and their next instalment: announced (check
                 the date) or not yet (look for an announcement); numbered
                 gaps only for series the reader is engaged with (B5).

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
else:
    from . import model as M
    from .feeds import ScanModel, scan_model, score_books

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
    provenance:[{via, edge, share}]}; only tracked=false rows are new. The
    id is a slug (no display name is stored), so the name is a best guess.
    """
    if not candidates:
        return []
    names = {a["id"]: a.get("name", a["id"]) for a in authors}
    out = []
    for r in candidates.get("authors") or []:
        if r.get("tracked") or not r.get("id") or r["id"] in names:
            continue
        out.append(
            {
                "id": r["id"],
                "name": _name_from_slug(r["id"]),
                "rank": r.get("rank"),
                "score": r.get("score"),
                "provenance": [
                    {"via": p.get("via"), "label": _node_label(str(p.get("via", "")), names), "edge": p.get("edge"), "share": p.get("share")}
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


# ---- series --------------------------------------------------------------------------


def _num(b: dict) -> float | None:
    n = b.get("series_number")
    return float(n) if isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n) else None


def series_watch(scored: list[dict], authors: list[dict], today: date) -> list[dict]:
    """Explicit series (book.series, slug-keyed as in the model) and their next instalment.

    missing_numbers (catalogue lacks #k below the latest) only for engaged
    series (a book read or rated); order: watch first, engaged, core author,
    best match, key.
    """
    groups: dict[str, list[dict]] = {}
    for b in scored:
        k = M.series_key_of(b)
        if k:
            groups.setdefault(k, []).append(b)
    out = []
    for key, members in groups.items():
        members.sort(key=lambda b: (_num(b) if _num(b) is not None else 999, str(b.get("release_date") or "9999"), b["id"]))
        if all(b.get("tier") == "muted" for b in members):
            continue
        name = members[0].get("series", key)
        numbers = [n for n in (_num(b) for b in members) if n is not None]
        latest = max(numbers) if numbers else None
        upcoming = [b for b in members if is_released(b.get("release_date"), today) is False]
        upcoming.sort(key=lambda b: (period_bounds(b.get("release_date"))[0], b["id"]))  # type: ignore[index]
        finished = sum(b.get("reading_status") == "read" for b in members)
        rated = sum(isinstance(b.get("rating"), (int, float)) and not isinstance(b.get("rating"), bool) and b["rating"] > 0 for b in members)
        core = any(b.get("tier") == "core" for b in members)
        # B5: numbered gaps are backlist the reader only needs if they are
        # reading the series (read or rated a book in it). Otherwise the
        # scanner looks for the next instalment only.
        engaged = finished > 0 or rated > 0
        whole = {int(n) for n in numbers if float(n).is_integer()}
        missing = [n for n in range(1, int(latest)) if n not in whole] if latest is not None and engaged else []
        entry: dict[str, Any] = {
            "key": key,
            "name": name,
            "author": members[0].get("author", ""),
            "books": [b["id"] for b in members],
            "latest_number": latest,
            "finished": finished,
            "rated": rated,
            "engaged": engaged,
            "core_author": core,
            "best_match": max(b["match_score"] for b in members),
            "missing_numbers": missing,
        }
        if upcoming:
            nxt = upcoming[0]
            entry.update({"state": "next-announced", "next": {"id": nxt["id"], "title": nxt.get("title", ""), "number": _num(nxt), "release_date": nxt.get("release_date")}})
        else:
            entry.update({"state": "watch", "look_for_number": (math.floor(latest) + 1) if latest is not None else None})
        out.append(entry)
    out.sort(key=lambda s: (s["state"] != "watch", not s["engaged"], not s["core_author"], -s["best_match"], s["key"]))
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
    return {
        "schema_version": 2,
        "today": today.isoformat(),
        "model": {**m.info(), "rating_mean": _r4(m.post.rating_mean)},
        "data_gaps": data_gaps(s, authors),
        "look_for": look_for(m, books, authors, taste, today),
        "frontier": frontier(m, books, authors, taste, today, themes),
        "theme_candidates": theme_candidates(themes, books),
        "new_authors": new_authors(ex.get("candidates"), authors),
        "announced_untracked": announced_untracked(ex.get("forthcoming"), m, authors, today),
        "recall": recall_summary(ex.get("recall")),
        "award_season": award_watch(books, today),
        "stale": stale_books(s, today),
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
        if s["state"] == "watch":
            num = f" #{s['look_for_number']}" if s.get("look_for_number") else ""
            what = f"look for an announcement of{num}"
        else:
            n = s["next"]
            what = f"next: {n['title']} ({n['release_date']}) — confirm the date"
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
    (api_dir / "scan-brief.json").write_text(json.dumps(brief, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    (data_dir / "scan-brief.md").write_text(render_markdown(brief), encoding="utf-8", newline="\n")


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
