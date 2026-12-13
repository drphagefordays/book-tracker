#!/usr/bin/env python3
"""
Weekly enrichment: Claude profiles, embeddings, taste query, candidates.

Runs weekly in GitHub Actions (.github/workflows/enrich.yml, with the
ANTHROPIC_API_KEY repository secret); the Claude cloud sandbox cannot reach
api.anthropic.com or Hugging Face. To run it by hand:

    ant auth login        # or set ANTHROPIC_API_KEY
    pip install anthropic sentence-transformers   # both optional
    python3 scripts/enrich.py --only-new

Steps, in order (each later step uses the earlier ones' output):
  0. Backlist sweep (plan B7): SF books first published in the 365 days
     before --today (tracked authors' works on Open Library, Wikidata award
     ballots, OL's science-fiction subject feed), deduplicated against the
     catalogue, ranked by expected information for the preference model and
     appended to data/books.json with origin "backlist" (at most 40 a run).
     They are calibration material, never upcoming releases. Running first
     lets steps 1-2 profile and embed them in the same run. --backlist runs
     just this step; --no-backlist skips it.
  1. Claude profiles per book (tag_probs, llm_profile, series gaps), cached
     in data/enrich_cache.json. Skipped with --no-claude, or without the
     `anthropic` package or credentials (cached profiles are still applied).
  2. Embeddings of the neutral description (else synopsis), PCA'd with the
     saved data/embedding_basis.json (fitted when missing/incompatible or
     with --refit-basis).
  2b. Themes (plan F3): Claude's free-text themes clustered into candidate
     child themes → data/themes.json (never activated here; David accepts
     them), custom tag_weights themes migrated into it, and books[].theme_probs
     for every non-retired child theme.
  3. HyDE taste query → data/taste_query.json (text from Claude, cached;
     re-projected whenever the basis changes).
  4. Candidates by personalised PageRank → data/candidates.json.
  5. Forthcoming sweep: Open Library search for announced books by core,
     watchlist and untracked candidate authors → data/forthcoming.json
     (never books.json; the scanner verifies). --forthcoming-only runs just
     this step (reading the last data/candidates.json).

--dry-run makes no API calls (cached answers only) and writes nothing.
--no-network makes no network calls at all: implies --no-claude and skips
the forthcoming sweep (the sentence-transformers encoder may still load a
model from its local cache; use --embedder hashed to be sure).
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from perihelion import schema
from perihelion.enrich import backlist as bl
from perihelion.enrich import candidates as cand
from perihelion.enrich import claude as cl
from perihelion.enrich import embeddings as emb
from perihelion.enrich import forthcoming as fc
from perihelion.enrich import themes as th

DATA = Path(__file__).resolve().parent.parent / "data"
TASTE_QUERY_SCHEMA = 1
BATCH_HINT = 20
"""Above this many uncached books, suggest --batch (half price, up to 24 h)."""


def _read(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _write(path: Path, data: Any) -> None:
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def run(argv: list[str] | None = None, *, data_dir: Path = DATA, client: Any = None,
        api_errors: tuple[type[BaseException], ...] = (), embedder: Any = None,
        sleep=None, fetch=None, log=print) -> dict[str, Any]:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--today", help="ISO date for stamps (default: today)")
    ap.add_argument("--only-new", action="store_true",
                    help="only books without a Claude profile / embedding")
    ap.add_argument("--no-claude", action="store_true", help="skip Claude (cached profiles still apply)")
    ap.add_argument("--batch", action="store_true", help="use the Message Batches API (50%% cost, slower)")
    ap.add_argument("--dry-run", action="store_true", help="no API calls, no writes")
    ap.add_argument("--refit-basis", action="store_true", help="refit the PCA basis on the whole catalogue")
    ap.add_argument("--embedder", choices=["auto", "st", "hashed"], default="auto",
                    help="auto: sentence-transformers if installed, else hashed TF-IDF")
    ap.add_argument("--no-network", action="store_true",
                    help="no network calls: implies --no-claude, skips the backlist and forthcoming sweeps")
    ap.add_argument("--forthcoming-only", action="store_true",
                    help="only the Open Library forthcoming sweep (writes data/forthcoming.json)")
    ap.add_argument("--backlist", action="store_true",
                    help="only the backlist sweep: add last year's SF books to data/books.json for calibration")
    ap.add_argument("--no-backlist", action="store_true", help="skip the backlist sweep in a full run")
    ap.add_argument("--backlist-max", type=int, default=bl.MAX_ADD,
                    help=f"most backlist books added per run (default {bl.MAX_ADD})")
    args = ap.parse_args(argv)
    today = args.today or dt.datetime.now(dt.timezone.utc).astimezone().date().isoformat()
    if args.no_network:
        args.no_claude = True
    fc_kw: dict[str, Any] = {"log": log}
    if sleep:
        fc_kw["sleep"] = sleep
    # One response per URL per run: the backlist and forthcoming sweeps ask
    # Open Library the same author query (forthcoming.search_url).
    base_fetch = fetch or fc.http_get_json
    memo: dict[str, Any] = {}

    def shared_fetch(url: str) -> Any:
        if url not in memo:
            memo[url] = base_fetch(url)
        return memo[url]

    fc_kw["fetch"] = shared_fetch

    books_path = data_dir / "books.json"
    books_data = _read(books_path)
    books: list[dict[str, Any]] = books_data["books"]
    authors = _read(data_dir / "authors.json")["authors"]
    fc_path = data_dir / "forthcoming.json"
    if args.forthcoming_only:
        cand_path = data_dir / "candidates.json"
        cand_authors = (_read(cand_path).get("authors") or []) if cand_path.exists() else []
        return {"forthcoming": _forthcoming(args, books, authors, cand_authors, today, fc_path, fc_kw, log)}
    taste = _read(data_dir / "taste.json")
    themes_path = data_dir / "themes.json"
    if args.backlist:
        added = _backlist(args, books_data, authors, taste, today, themes_path, fc_kw, log)
        if added.get("added") and not args.dry_run:
            books_data["updated_at"] = dt.datetime.now(dt.timezone.utc).astimezone().isoformat(timespec="seconds")
            _write(books_path, books_data)
            log(f"Wrote {books_path}")
        return {"backlist": added}
    awards = _read(data_dir / "award_catalog.json")["awards"]
    before = json.dumps(books, sort_keys=True)
    summary: dict[str, Any] = {}

    # 0. Backlist sweep (appends to books; written with the other book changes below)
    if args.no_backlist:
        summary["backlist"] = {"skipped": "--no-backlist"}
    else:
        summary["backlist"] = _backlist(args, books_data, authors, taste, today, themes_path, fc_kw, log)

    # 1. Claude profiles
    tags = cl.tag_vocabulary(taste)
    cache_path = data_dir / "enrich_cache.json"
    cache = cl.load_cache(cache_path)
    use_claude = not args.no_claude and not args.dry_run
    if use_claude and client is None:
        client, api_errors = cl.make_client(log)
    if not use_claude:
        client = None
    targets = [b for b in books if not (args.only_new and b.get("llm_profile"))]
    log(f"Claude profiles: {len(targets)} book(s) to check against {len(tags)} subgenres")
    kw = {"sleep": sleep} if sleep else {}
    profiles, st = cl.enrich_books(targets, tags, cache, today, client, batch=args.batch,
                                   api_errors=api_errors, log=log, **kw)
    if st["requested"] > BATCH_HINT and not args.batch:
        log(f"  tip: {st['requested']} uncached books; --batch halves the cost")
    changed_books = 0
    for b in books:
        if b["id"] in profiles and cl.apply_profile(b, profiles[b["id"]]):
            changed_books += 1
    summary["claude"] = {**st, "books_changed": changed_books}
    log(f"  {st}")

    # 2. Embeddings
    basis_path = data_dir / "embedding_basis.json"
    basis = emb.load_basis(basis_path)
    if embedder is None:
        embedder = emb.embedder_for_basis(basis, args.embedder, log) if basis else emb.choose_embedder(args.embedder, log=log)
    old_basis_id = (basis or {}).get("id")
    basis, est = emb.embed_books(books, embedder, basis, today, refit=args.refit_basis,
                                 only_new=args.only_new, log=log)
    summary["embeddings"] = {**est, "basis": (basis or {}).get("id"), "embedder": embedder.id}
    log(f"Embeddings: {summary['embeddings']}")

    # 2b. Themes: candidates + migration → themes.json; theme_probs on books
    old_themes = _read(themes_path) if themes_path.exists() else None
    new_themes = None
    if basis:
        new_themes, tst = th.propose(books, authors, taste, old_themes, embedder, basis, today)
        tst["books_with_theme_probs_changed"] = th.assign_theme_probs(books, authors, taste, new_themes, embedder)
        if old_themes is not None and json.dumps({**new_themes, "updated_at": ""}, sort_keys=True) == json.dumps(
                {**old_themes, "updated_at": ""}, sort_keys=True):
            new_themes = None  # unchanged: keep the file (and its updated_at) as is
        elif new_themes is not None:
            new_themes["updated_at"] = today
        summary["themes"] = tst
    else:
        summary["themes"] = {"skipped": "no embedding basis"}
    log(f"Themes: {summary['themes']}")

    # 3. HyDE taste query
    tq_path = data_dir / "taste_query.json"
    old_tq = _read(tq_path) if tq_path.exists() else None
    seeds = cl.taste_seeds(books, authors, taste)
    text, key = cl.taste_query_text(seeds, cache, today, client, api_errors=api_errors, log=log)
    if text is None and old_tq and old_tq.get("text"):
        text, key = old_tq["text"], old_tq.get("input_hash")  # keep last week's query
    taste_query = None
    if text and basis:
        vec = emb.embed_texts(embedder, [text], basis)[0]
        taste_query = {
            "schema_version": TASTE_QUERY_SCHEMA,
            "generated": today if not old_tq or old_tq.get("text") != text else old_tq.get("generated", today),
            "method": "hyde",
            "model": cl.MODEL,
            "prompt_version": cl.PROMPT_VERSION,
            "input_hash": key,
            "seed_ids": [b["id"] for b in seeds],
            "text": text,
            "embedder": embedder.id,
            "basis_id": basis["id"],
            "embedding": vec,
        }
    summary["taste_query"] = {"seeds": len(seeds), "written": bool(taste_query),
                              "basis_changed": old_basis_id != (basis or {}).get("id")}
    log(f"Taste query: {summary['taste_query']}")

    # 4. Candidates
    payload = cand.generate(books, authors, awards, taste, today)
    summary["candidates"] = {"books": len(payload["books"]), "authors": len(payload["authors"]),
                             "seeds": len(payload["seeds"])}
    log(f"Candidates: {summary['candidates']}")

    # 5. Forthcoming sweep (Open Library); writes only data/forthcoming.json
    summary["forthcoming"] = _forthcoming(args, books, authors, payload["authors"], today, fc_path, fc_kw, log)

    if args.dry_run:
        log("Dry run: nothing written.")
        return summary
    if json.dumps(books, sort_keys=True) != before:
        books_data["updated_at"] = dt.datetime.now(dt.timezone.utc).astimezone().isoformat(timespec="seconds")
        _write(books_path, books_data)
        log(f"Wrote {books_path}")
    if basis:
        emb.save_basis(basis_path, basis)
    if use_claude or cache_path.exists():
        cl.save_cache(cache_path, cache)
    if taste_query:
        _write(tq_path, taste_query)
    if new_themes is not None:
        _write(themes_path, new_themes)
        log(f"Wrote {themes_path}")
    _write(data_dir / "candidates.json", payload)
    return summary


def _backlist(args, books_data, authors, taste, today, themes_path: Path, kw: dict[str, Any], log) -> dict[str, Any]:
    """Run the backlist sweep unless offline/dry and append the picks to
    books_data["books"] after a schema check (schema.py, the B4 rules): any
    problem with the new records drops them all and says why."""
    if args.no_network or args.dry_run:
        log("Backlist: skipped (" + ("--no-network" if args.no_network else "--dry-run") + ")")
        return {"skipped": True}
    log("Backlist: Open Library + Wikidata, books first published in the last 365 days")
    themes = _read(themes_path) if themes_path.exists() else None
    out = bl.sweep(books_data["books"], authors, taste, today, themes=themes,
                   max_add=max(0, args.backlist_max), **kw)
    st = out["stats"]
    if out["added"]:
        trial = {**books_data, "books": books_data["books"] + out["added"]}
        problems = schema.validate("books", trial) + schema.duplicate_problems(trial["books"])
        if problems:
            for p in problems[:10]:
                log(f"  schema: {p}")
            log("  backlist records failed the schema check; nothing added")
            return {**st, "added": 0, "schema_problems": len(problems)}
        books_data["books"].extend(out["added"])
    log(f"  added {st.get('added', 0)} (candidates {st.get('candidates', 0)}, already tracked "
        f"{st.get('matched_catalogue', 0)}, pending before {st.get('pending_before', 0)})")
    return {k: v for k, v in st.items() if k != "failed"} | {"failed": len(st.get("failed", []))}


def _forthcoming(args, books, authors, cand_authors, today, path: Path, kw: dict[str, Any], log) -> dict[str, Any]:
    """Run the sweep unless offline/dry; write forthcoming.json only when at
    least one author answered (a fully failed sweep keeps last week's file)."""
    if args.no_network or args.dry_run:
        log("Forthcoming: skipped (" + ("--no-network" if args.no_network else "--dry-run") + ")")
        return {"skipped": True}
    log("Forthcoming: querying Open Library (about 1 request per second)")
    out = fc.sweep(books, authors, cand_authors, today, **kw)
    st = fc.summarize(out)
    log(f"  {st}")
    for g in out["gaps"]:
        log(f"  catalogue gap fillable from OL: {g}")
    if out["authors_checked"] == 0:
        log("  no author answered; keeping the previous forthcoming.json")
        return {**st, "written": False}
    _write(path, out)
    log(f"Wrote {path}")
    return {**st, "written": True}


def main() -> int:
    run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
