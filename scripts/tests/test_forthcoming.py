"""Tests for the Open Library forthcoming sweep (perihelion/enrich/forthcoming.py)
and its enrich.py step. No network: Open Library is a recorded-shape fixture
(fixtures/openlibrary_search.json) behind an injected `fetch`."""

from __future__ import annotations

import datetime as dt
import io
import json
import shutil
import sys
import urllib.error
import urllib.parse
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import enrich
from perihelion.enrich import candidates as cand
from perihelion.enrich import embeddings as emb
from perihelion.enrich import forthcoming as fc

OL = json.loads((Path(__file__).parent / "fixtures" / "openlibrary_search.json").read_text(encoding="utf-8"))
TODAY = "2026-12-12"
QUIET = lambda *_: None


class FakeOL:
    """fetch(url) stand-in: answers from the fixture by the author= query,
    records URLs, and can fail chosen authors."""

    def __init__(self, fail=None):
        self.urls: list[str] = []
        self.fail = fail or {}

    def __call__(self, url):
        self.urls.append(url)
        q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
        name = q["author"][0]
        if name in self.fail:
            err = self.fail[name]
            if isinstance(err, list):  # fail the first N calls, then answer
                if err:
                    raise err.pop(0)
            else:
                raise err
        return OL.get(name, {"numFound": 0, "docs": []})


AUTHORS = [
    {"id": "james-s-a-corey", "name": "James S. A. Corey", "tier": "core"},
    {"id": "adrian-tchaikovsky", "name": "Adrian Tchaikovsky", "tier": "core"},
    {"id": "ann-leckie", "name": "Ann Leckie", "tier": "core"},
    {"id": "peter-watts", "name": "Peter Watts", "tier": "watchlist"},
    {"id": "muted-person", "name": "Muted Person", "tier": "muted"},
]
CANDIDATES = [
    {"id": "vernor-vinge", "name": None, "tracked": False, "rank": 2},
    {"id": "ken-liu", "name": "Ken Liu", "tracked": False, "rank": 1},
    {"id": "peter-watts", "name": "Peter Watts", "tracked": True, "tier": "watchlist", "rank": 3},
]
CATALOGUE = [
    {"id": "james-s-a-corey-silence", "author": "James S. A. Corey", "title": "Silence", "isbn": "9780316575331"},
    {"id": "adrian-tchaikovsky-the-grave-of-perfection", "author": "Adrian Tchaikovsky",
     "title": "The Grave of Perfection"},
    {"id": "peter-watts-gremlin", "author": "Peter Watts", "title": "Gremlin", "isbn": "9781616964771"},
    {"id": "ken-liu-what-birds-have-vanished", "author": "Ken Liu", "title": "What Birds Have Vanished"},
]


# ---------------------------------------------------------------- ids mirror merge.ts


@pytest.mark.parametrize("raw,want", [
    ("9780316575331", "9780316575331"),
    ("978-1-61696-477-1", "9781616964771"),
    ("0-306-40615-2", "9780306406157"),   # ISBN-10 → 978 + recomputed EAN-13 check digit
    ("031657533X", "9780316575331"),      # X check digit on the ISBN-10 side
    ("12345", None), (None, None), (True, None),
])
def test_normalize_isbn13_mirrors_merge_ts(raw, want):
    assert fc.normalize_isbn13(raw) == want


def test_slug_mirrors_scoring_ts():
    assert fc.slugify("Ann Leckie") == "ann-leckie"
    assert fc.slugify("  ") == "item"
    assert fc.slug_book_id("Derek Künsken", "The Quantum Dawn") == "derek-k-nsken-the-quantum-dawn"
    assert fc.slug_book_id("James S. A. Corey", "Silence") == "james-s-a-corey-silence"


def test_catalogue_keys_are_strongest_first():
    assert fc.catalogue_keys({"author": "A", "title": "T", "isbn": "0-306-40615-2", "ol_work": " ol1w "}) == [
        "isbn:9780306406157", "ol:OL1W", "slug:a-t"]
    assert fc.catalogue_keys({"author": "A", "title": "T", "isbn13": "9780306406157", "isbn": "x"})[0] == \
        "isbn:9780306406157"


def test_ol_work_id():
    assert fc.ol_work_id("/works/OL123W") == "OL123W"
    assert fc.ol_work_id("/books/OL1M") is None and fc.ol_work_id(None) is None


# ---------------------------------------------------------------- dates


@pytest.mark.parametrize("raw,iso", [
    ("2027", "2027"), (2027, "2027"), ("2027-4", "2027-04"), ("2027-04-09", "2027-04-09"),
    ("Mar 2027", "2027-03"), ("March 2027", "2027-03"), ("Sept 2027", "2027-09"),
    ("March 3, 2027", "2027-03-03"), ("Mar. 3 2027", "2027-03-03"), ("Feb 9th, 2027", "2027-02-09"),
    ("9 February 2027", "2027-02-09"), (" May 18, 2027. ", "2027-05-18"),
    ("Spring 2027", None), ("20277", None), ("Feb 30, 2027", None), ("", None), (None, None),
    ("2027?", None), ("0099", None),
])
def test_parse_publish_date(raw, iso):
    p = fc.parse_publish_date(raw)
    assert (p.iso if p else None) == iso


def test_partial_dates_are_intervals():
    p = fc.parse_publish_date("Feb 2028")
    assert (p.start, p.end) == (dt.date(2028, 2, 1), dt.date(2028, 2, 29))
    y = fc.parse_publish_date("2027")
    assert (y.start, y.end) == (dt.date(2027, 1, 1), dt.date(2027, 12, 31))


def test_earliest_date_uses_tightest_upper_bound():
    assert fc.earliest_date(["2027", "Mar 2027"]).iso == "2027-03"        # finer date inside the year
    assert fc.earliest_date(["Mar 2027", "March 3, 2027"]).iso == "2027-03-03"
    assert fc.earliest_date(["Mar 2027"], 2011).iso == "2011"              # reissue of an old work
    assert fc.earliest_date(["junk"], None) is None
    assert fc.earliest_date([], 2027).iso == "2027"


def test_window_and_month_arithmetic():
    assert fc.window(TODAY) == (dt.date(2026, 11, 12), dt.date(2028, 6, 12))
    assert fc.add_months(dt.date(2026, 8, 31), 18) == dt.date(2028, 2, 29)  # clamped, leap year
    lo, hi = fc.window(TODAY)
    keep = lambda s: fc.in_window(fc.parse_publish_date(s), lo, hi)
    assert keep("2026")             # year interval overlaps the last 30 days
    assert not keep("2026-10")      # ended before today − 30 d
    assert keep("2026-11-12") and not keep("2026-11-11")
    assert keep("2028") and keep("2028-06-12") and not keep("2028-06-13") and not keep("2029")


# ---------------------------------------------------------------- authors


def test_sweep_authors_order_tiers_and_candidates():
    got = fc.sweep_authors(AUTHORS, CANDIDATES)
    assert [(a["id"], a["source"]) for a in got] == [
        ("adrian-tchaikovsky", "core"), ("ann-leckie", "core"), ("james-s-a-corey", "core"),
        ("peter-watts", "watchlist"), ("ken-liu", "candidate"), ("vernor-vinge", "candidate")]
    assert got[-1]["name"] == "Vernor Vinge"  # no name in candidates.json: de-slugged id


def test_sweep_authors_cap(monkeypatch):
    monkeypatch.setattr(fc, "MAX_AUTHORS", 2)
    assert len(fc.sweep_authors(AUTHORS, CANDIDATES)) == 2


def test_candidates_payload_names_authors():
    books = [{"id": "b1", "author": "Neal Stephenson", "author_id": "neal-stephenson", "title": "X"}]
    authors = [{"id": "neal-stephenson", "name": "Neal Stephenson", "tier": "core", "similar_to": ["cory-doctorow"]},
               {"id": "x", "name": "X", "tier": "watchlist", "similar_to": []}]
    out = cand.generate(books, authors, [], {"feedback_history": []}, TODAY)
    row = next(r for r in out["authors"] if r["id"] == "cory-doctorow")
    assert row["name"] is None and row["tracked"] is False


# ---------------------------------------------------------------- sweep


def run_sweep(fetch=None, sleep=None, catalogue=CATALOGUE):
    slept: list[float] = []
    fetch = fetch or FakeOL(fail={"Ann Leckie": fc.FetchError("HTTP 404")})
    out = fc.sweep(catalogue, AUTHORS, CANDIDATES, TODAY, fetch=fetch, sleep=sleep or slept.append, log=QUIET)
    return out, fetch, slept


def test_sweep_end_to_end_on_fixture():
    out, _, _ = run_sweep()
    assert out["schema_version"] == 1 and out["source"] == "openlibrary" and out["generated"] == TODAY
    assert out["window"] == {"from": "2026-11-12", "to": "2028-06-12"}
    assert out["authors_checked"] == 5
    assert out["authors_failed"] == [{"author_id": "ann-leckie", "error": "FetchError: HTTP 404"}]
    assert out["dropped"] == {
        "no_date": 1,
        "no_work": 0,
        "other_author": 1,
        "other_language": 0,
        "out_of_window": 1,
    }
    rows = [(b["release_date"], b["title"], b["author_id"], b.get("matched_existing_id"), b.get("isbn13"))
            for b in out["books"]]
    assert rows == [
        ("2027-02-09", "The Grave of Perfection: A Novel", "adrian-tchaikovsky",
         "adrian-tchaikovsky-the-grave-of-perfection", None),        # subtitle slug; 2 ISBNs → none given
        ("2027-04", "Shared Horizons", "adrian-tchaikovsky", None, "9781035000020"),  # co-authored, once
        ("2027-05-04", "What Birds Have Vanished", "ken-liu", "ken-liu-what-birds-have-vanished", "9781982100001"),
        ("2027-05-18", "Silence", "james-s-a-corey", "james-s-a-corey-silence", "9780316575331"),  # ISBN-10 → 13
        ("2027-06-15", "Gremlin", "peter-watts", "peter-watts-gremlin", "9781616964771"),
        ("2028", "Untitled Captive's War 3", "james-s-a-corey", None, None),  # 'James S.A. Corey' spelling
    ]
    grave = out["books"][0]
    assert grave["ol_work"] == "OL40000010W"  # the dated duplicate work wins over the year-only one
    assert grave["source_url"] == "https://openlibrary.org/works/OL40000010W"
    assert set(grave) == {"title", "author", "author_id", "release_date", "ol_work", "source_url",
                          "matched_existing_id"}
    assert out["gaps"] == [
        {"id": "adrian-tchaikovsky-the-grave-of-perfection", "ol_work": "OL40000010W"},
        {"id": "james-s-a-corey-silence", "ol_work": "OL40000001W"},
        {"id": "ken-liu-what-birds-have-vanished", "ol_work": "OL40000040W", "isbn13": "9781982100001"},
        {"id": "peter-watts-gremlin", "ol_work": "OL40000030W"},
    ]
    assert fc.summarize(out) == {"authors_checked": 5, "authors_failed": 1, "books": 6, "untracked": 2,
                                 "matched": 4, "gaps": 4}


def test_sweep_is_polite_and_well_formed_requests():
    _, fetch, slept = run_sweep()
    assert len(fetch.urls) == 6 and slept == [fc.REQUEST_DELAY] * 5  # a pause between every request
    assert fc.REQUEST_DELAY >= 1.0
    q = urllib.parse.parse_qs(urllib.parse.urlparse(fetch.urls[0]).query)
    assert fetch.urls[0].startswith("https://openlibrary.org/search.json?")
    assert q["sort"] == ["new"] and q["limit"] == [str(fc.SEARCH_LIMIT)] and q["language"] == ["eng"]
    assert q["fields"] == [fc.FIELDS] and fc.FIELDS.startswith("key,title,author_name,first_publish_year,publish_date,isbn,edition_key")
    assert "language" in fc.FIELDS.split(",")


def test_language_filtering_and_url_overrides():
    q_swe = urllib.parse.parse_qs(urllib.parse.urlparse(fc.search_url("Ann Leckie", language="swe")).query)
    assert q_swe["language"] == ["swe"]
    q_all = urllib.parse.parse_qs(urllib.parse.urlparse(fc.search_url("Ann Leckie", language="all")).query)
    assert "language" not in q_all

    lo, hi = fc.window(TODAY)
    author = {"id": "brandon-sanderson", "name": "Brandon Sanderson", "aliases": []}
    docs = [
        {"key": "/works/OL900001W", "title": "Wind and Truth", "author_name": ["Brandon Sanderson"],
         "publish_date": ["2027-03-01"], "language": ["eng"]},
        {"key": "/works/OL900002W", "title": "Rüzgar ve Hakikat", "author_name": ["Brandon Sanderson"],
         "publish_date": ["2027-03-01"], "language": ["tur"]},
        {"key": "/works/OL900003W", "title": "El día de la Trilla", "author_name": ["Brandon Sanderson"],
         "publish_date": ["2027-03-01"]},
        {"key": "/works/OL900004W", "title": "Bosque Oscuro / the Dark Forest", "author_name": ["Brandon Sanderson"],
         "publish_date": ["2027-03-01"], "language": ["eng", "spa"]},
        {"key": "/works/OL900005W", "title": "Elantris (Edition anniversaire)", "author_name": ["Brandon Sanderson"],
         "publish_date": ["2027-03-01"]},
    ]
    kept_eng, drops_eng = fc.works_in_window(docs, author, lo, hi, language="eng")
    assert [b["title"] for b in kept_eng] == ["Wind and Truth"]
    assert drops_eng["other_language"] == 4

    kept_all, drops_all = fc.works_in_window(docs, author, lo, hi, language="all")
    assert len(kept_all) == 5 and drops_all["other_language"] == 0

    # Nordic alias matching (nor accepts nob/nno; ice accepts isl)
    assert fc.matches_language({"title": "Vind og sannhet", "language": ["nob"]}, "nor")
    assert fc.matches_language({"title": "Vindur", "language": ["isl"]}, "ice")
    assert not fc.matches_language({"title": "Vind og sannhet", "language": ["nob"]}, "swe")


def test_sweep_is_deterministic():
    a, _, _ = run_sweep()
    b, _, _ = run_sweep()
    assert json.dumps(a) == json.dumps(b)


def test_ol_work_key_matches_catalogue_without_isbn():
    cat = [{"id": "x", "author": "Someone Else", "title": "Other", "ol_work": "ol40000002w"}]
    out, _, _ = run_sweep(catalogue=cat)
    hit = next(b for b in out["books"] if b["ol_work"] == "OL40000002W")
    assert hit["matched_existing_id"] == "x"
    assert not any(g["id"] == "x" for g in out["gaps"])  # nothing to fill


def test_retryable_error_is_retried_once_after_backoff():
    fetch = FakeOL(fail={"Peter Watts": [fc.FetchError("HTTP 503", retryable=True, retry_after=12)],
                         "Ann Leckie": [fc.FetchError("HTTP 429", retryable=True),
                                        fc.FetchError("HTTP 429", retryable=True)]})
    out, _, slept = run_sweep(fetch=fetch)
    assert 12 in slept and fc.RETRY_DELAY in slept           # Retry-After honoured; else the default
    assert out["authors_checked"] == 5                        # Watts recovered
    assert [f["author_id"] for f in out["authors_failed"]] == ["ann-leckie"]  # failed twice: skipped


def test_retry_after_is_capped():
    fetch = FakeOL(fail={"Peter Watts": [fc.FetchError("HTTP 429", retryable=True, retry_after=3600)]})
    _, _, slept = run_sweep(fetch=fetch)
    assert max(slept) == fc.RETRY_AFTER_MAX


def test_malformed_response_is_isolated():
    def fetch(url):
        if "Peter+Watts" in url:
            return {"error": "no docs"}
        if "Ken+Liu" in url:
            raise ValueError("boom")
        return OL.get(urllib.parse.parse_qs(urllib.parse.urlparse(url).query)["author"][0], {"docs": []})

    out, _, _ = run_sweep(fetch=fetch)
    assert {f["author_id"] for f in out["authors_failed"]} == {"peter-watts", "ken-liu"}
    assert out["authors_checked"] == 4 and any(b["title"] == "Silence" for b in out["books"])


# ---------------------------------------------------------------- http


class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_http_get_json_sends_generic_user_agent(monkeypatch):
    seen = {}

    def urlopen(req, timeout):
        seen["ua"] = req.get_header("User-agent")
        seen["timeout"] = timeout
        return _Resp(b'{"docs": []}')

    monkeypatch.setattr(fc.urllib.request, "urlopen", urlopen)
    assert fc.http_get_json(fc.search_url("Ann Leckie")) == {"docs": []}
    assert seen["ua"] == fc.USER_AGENT and seen["timeout"] == fc.TIMEOUT
    assert "@" not in fc.USER_AGENT and "david" not in fc.USER_AGENT.lower()


def test_http_get_json_classifies_errors(monkeypatch):
    def raise_(e):
        def urlopen(req, timeout):
            raise e
        return urlopen

    hdrs = {"Retry-After": "7"}
    monkeypatch.setattr(fc.urllib.request, "urlopen",
                        raise_(urllib.error.HTTPError("u", 429, "slow", hdrs, None)))  # type: ignore[arg-type]
    with pytest.raises(fc.FetchError) as e:
        fc.http_get_json("https://openlibrary.org/search.json")
    assert e.value.retryable and e.value.retry_after == 7.0
    monkeypatch.setattr(fc.urllib.request, "urlopen", raise_(urllib.error.HTTPError("u", 404, "nf", {}, None)))  # type: ignore[arg-type]
    with pytest.raises(fc.FetchError) as e:
        fc.http_get_json("https://openlibrary.org/search.json")
    assert not e.value.retryable
    monkeypatch.setattr(fc.urllib.request, "urlopen", raise_(urllib.error.URLError("offline")))
    with pytest.raises(fc.FetchError) as e:
        fc.http_get_json("https://openlibrary.org/search.json")
    assert e.value.retryable
    monkeypatch.setattr(fc.urllib.request, "urlopen", lambda req, timeout: _Resp(b"<html>"))
    with pytest.raises(fc.FetchError):
        fc.http_get_json("https://openlibrary.org/search.json")


# ---------------------------------------------------------------- enrich.py step


@pytest.fixture
def data_dir(tmp_path):
    for name in ("books.json", "authors.json", "taste.json", "award_catalog.json"):
        shutil.copy(ROOT / "data" / "fixtures" / "snapshot" / name, tmp_path / name)
    return tmp_path


def test_cli_forthcoming_only_writes_only_forthcoming(data_dir):
    (data_dir / "candidates.json").write_text(json.dumps({"authors": [
        {"id": "ken-liu", "name": "Ken Liu", "tracked": False, "rank": 1}]}))
    before = {p.name: p.read_bytes() for p in data_dir.iterdir()}
    fetch = FakeOL()
    s = enrich.run(["--today", TODAY, "--forthcoming-only"], data_dir=data_dir, fetch=fetch,
                   sleep=lambda s: None, log=QUIET)
    after = {p.name: p.read_bytes() for p in data_dir.iterdir()}
    assert set(after) - set(before) == {"forthcoming.json"}
    assert all(after[k] == v for k, v in before.items())  # books.json untouched
    out = json.loads(after["forthcoming.json"])
    n_tracked = sum(1 for a in json.loads(before["authors.json"])["authors"] if a["tier"] in ("core", "watchlist"))
    assert len(fetch.urls) == n_tracked + 1 and s["forthcoming"]["authors_checked"] == n_tracked + 1
    by_title = {b["title"]: b for b in out["books"]}
    # real catalogue ids: matched by ISBN-10→13, by subtitle slug, and by slug for the candidate author
    assert by_title["Silence"]["matched_existing_id"] == "james-s-a-corey-silence"
    assert by_title["The Grave of Perfection: A Novel"]["matched_existing_id"] == \
        "adrian-tchaikovsky-the-grave-of-perfection"
    assert by_title["What Birds Have Vanished"]["matched_existing_id"] == "ken-liu-what-birds-have-vanished"
    assert "matched_existing_id" not in by_title["Shared Horizons"]


def test_cli_full_run_includes_forthcoming_step(data_dir):
    fetch = FakeOL()
    s = enrich.run(["--today", TODAY, "--no-claude"], data_dir=data_dir, fetch=fetch, sleep=lambda s: None,
                   embedder=emb.HashedTfidfEmbedder(), log=QUIET)
    assert s["forthcoming"]["written"] and (data_dir / "forthcoming.json").exists()
    cands = json.loads((data_dir / "candidates.json").read_text(encoding="utf-8"))
    untracked = [a for a in cands["authors"] if not a["tracked"]]
    tracked = sum(1 for a in json.loads((data_dir / "authors.json").read_text(encoding="utf-8"))["authors"]
                  if a["tier"] in ("core", "watchlist"))
    # The backlist step (plan B7) runs first and asks the same author URLs; the
    # run shares one response per URL, so each author is fetched once.
    author_urls = [u for u in fetch.urls if "author=" in u]
    assert len(author_urls) == len(set(author_urls)) == tracked + len(untracked)
    assert s["backlist"]["requests"] == tracked + 1 + 1  # authors, the SPARQL ballot query, one subject page


def test_cli_no_network_and_dry_run_skip_the_sweep(data_dir):
    def fetch(url):
        raise AssertionError("network used")

    s = enrich.run(["--today", TODAY, "--no-network"], data_dir=data_dir, fetch=fetch,
                   embedder=emb.HashedTfidfEmbedder(), log=QUIET)
    assert s["forthcoming"] == {"skipped": True} and s["claude"]["requested"] == 0
    assert not (data_dir / "forthcoming.json").exists()
    s = enrich.run(["--today", TODAY, "--forthcoming-only", "--dry-run"], data_dir=data_dir, fetch=fetch, log=QUIET)
    assert s["forthcoming"] == {"skipped": True}


def test_cli_all_authors_failing_keeps_previous_file(data_dir):
    (data_dir / "forthcoming.json").write_text('{"previous": true}\n')

    def fetch(url):
        raise fc.FetchError("network: offline")

    s = enrich.run(["--today", TODAY, "--forthcoming-only"], data_dir=data_dir, fetch=fetch,
                   sleep=lambda s: None, log=QUIET)
    assert s["forthcoming"]["written"] is False and s["forthcoming"]["authors_checked"] == 0
    assert (data_dir / "forthcoming.json").read_text(encoding="utf-8") == '{"previous": true}\n'
