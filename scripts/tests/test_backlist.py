"""Backlist sweep (plan B7): scripts/perihelion/enrich/backlist.py, its enrich.py
step, and the feeds/brief/ledger consumers that must not treat backlist books
as upcoming releases. Network replaced by fixtures (fabricated, see _note)."""

from __future__ import annotations

import json
import shutil
import urllib.parse
from pathlib import Path

import build_feeds as BF
import enrich
import pytest
from perihelion import feeds as F
from perihelion import model as M
from perihelion import scan_brief, schema
from perihelion.enrich import backlist as bl
from perihelion.enrich import forthcoming as fc

REPO = Path(__file__).resolve().parents[2]
FIX = json.loads((Path(__file__).parent / "fixtures" / "backlist_sources.json").read_text(encoding="utf-8"))
CASES = json.loads((REPO / "data" / "fixtures" / "backlist_cases.json").read_text(encoding="utf-8"))
TODAY = "2026-12-13"
LO, HI = bl.window(TODAY)
QUIET = lambda *_: None

AUTHORS = [
    {"id": "ann-leckie", "name": "Ann Leckie", "tier": "core", "affinity": 5, "tags": ["space-opera", "post-human-ai"]},
    {"id": "adrian-tchaikovsky", "name": "Adrian Tchaikovsky", "tier": "watchlist", "affinity": 4,
     "tags": ["alien-biology-uplift"]},
    {"id": "muted-writer", "name": "Muted Writer", "tier": "muted", "affinity": 1, "tags": []},
]
CATALOGUE = [
    {"id": "adrian-tchaikovsky-the-grave-of-perfection", "author": "Adrian Tchaikovsky", "author_id": "adrian-tchaikovsky",
     "title": "The Grave of Perfection", "release_date": "2026-11-10", "tags": ["alien-biology-uplift"]},
]


class FakeNet:
    """fetch(url): OL author / subject searches and the WDQS query from the fixture."""

    def __init__(self, fail: set[str] | None = None):
        self.urls: list[str] = []
        self.fail = fail or set()

    def __call__(self, url: str):
        self.urls.append(url)
        q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
        if url.startswith(bl.SPARQL_URL):
            if "sparql" in self.fail:
                raise fc.FetchError("HTTP 400")
            return FIX["sparql"]
        if "author" in q:
            if q["author"][0] in self.fail:
                raise fc.FetchError("HTTP 404")
            return FIX["authors"].get(q["author"][0], {"numFound": 0, "docs": []})
        page = int(q["page"][0])
        pages = FIX["subject_pages"]
        return pages[page - 1] if page <= len(pages) else {"numFound": 0, "docs": []}


def taste() -> dict:
    t = json.loads((REPO / "data" / "fixtures" / "snapshot" / "taste.json").read_text(encoding="utf-8"))
    t["feedback_history"] = []
    t.pop("model", None)
    return t


# ---------------------------------------------------------------- window, dates, tags


@pytest.mark.parametrize("raw,ok", [
    ("2026", True),          # 347 of 365 days inside
    ("2025", False),         # 18 of 365 days inside
    ("2025-12", True),       # 19 of 31
    ("2026-12", False),      # 13 of 31: may be later this month
    ("2026-12-13", True), ("2026-12-14", False), ("2025-12-13", True), ("2025-12-12", False),
])
def test_mostly_in_window(raw, ok):
    assert bl.mostly_in_window(fc.parse_publish_date(raw), LO, HI) is ok


def test_wikidata_date_precision():
    assert bl.wikidata_date("2026-03-10T00:00:00Z", "11").iso == "2026-03-10"
    assert bl.wikidata_date("2026-03-01T00:00:00Z", "10").iso == "2026-03"
    assert bl.wikidata_date("+2026-01-01T00:00:00Z", 9).iso == "2026"
    assert bl.wikidata_date("2026-01-01T00:00:00Z", "8") is None
    assert bl.wikidata_date(None, "11") is None


def test_subject_tags_map_count_and_cap():
    assert bl.subject_tags(["Science fiction", "Space opera", "Interstellar travel", "Artificial intelligence"]) == \
        ["space-opera", "post-human-ai"]
    assert bl.subject_tags(["Science fiction", "Fiction"]) == []
    many = ["Climate change", "Ecology", "Robots", "Time travel", "First contact", "Cosmology"]
    tags = bl.subject_tags(many)
    assert tags[0] == "climate-sf" and len(tags) == bl.MAX_TAGS
    assert all(t in M.BASE_TAGS for _, t in bl.SUBJECT_TAGS)


# ---------------------------------------------------------------- sources


def test_author_rows_keep_last_year_only():
    a = fc.sweep_authors(AUTHORS, None)[0]
    assert a["id"] == "ann-leckie"
    rows = bl.author_rows(FIX["authors"]["Ann Leckie"]["docs"], a, LO, HI)
    # reissue (first published 2013), next year's book and the fuzzy "Anne Leckie" match are dropped
    assert [r["title"] for r in rows] == ["Radiant Station"]
    r = rows[0]
    assert r["release_date"] == "2026-03-03" and r["ol_work"] == "OL5000001W"
    assert r["tags"] == ["space-opera", "post-human-ai"]
    assert r["cover_url"] == "https://covers.openlibrary.org/b/id/14000001-L.jpg" and r["pages"] == 412


def test_subject_rows_filter_noise():
    idx = bl.author_index(AUTHORS)
    rows, dropped = bl.subject_rows(FIX["subject_pages"][0]["docs"], idx, LO, HI)
    titles = {r["title"] for r in rows}
    # self-published single edition, juvenile and thinly-shelved titles are dropped; the 1971 reissue is out of window
    assert titles == {"Radiant Station: A Novel", "Tidewater Protocol", "Quiet Signals"}
    assert dropped == 2  # Kindle Quest IV (1 edition), Robot Pals (juvenile)
    tw = next(r for r in rows if r["title"] == "Tidewater Protocol")
    assert tw["author_id"] == "mira-okonjo" and tw["tags"][0] == "climate-sf"
    leckie = next(r for r in rows if r["title"].startswith("Radiant"))
    assert leckie["author"] == "Ann Leckie" and leckie["author_id"] == "ann-leckie"


def test_subject_thresholds():
    base = {"subject": ["Science fiction"], "edition_count": 2, "readinglog_count": 10}
    assert bl._subject_ok(base)
    assert not bl._subject_ok({**base, "edition_count": 1})
    assert not bl._subject_ok({**base, "readinglog_count": 9})
    assert bl._subject_ok({**base, "readinglog_count": 0, "ratings_count": 3})
    assert not bl._subject_ok({**base, "subject": ["Comic books, strips, etc."]})


def test_ballot_rows_sf_novels_in_window():
    rows = bl.ballot_rows(FIX["sparql"]["results"]["bindings"], bl.author_index(AUTHORS), LO, HI)
    by = {r["title"]: r for r in rows}
    # short story, fantasy category, Booker, and a 2025 book are dropped
    assert set(by) == {"The Lantern Fleet", "Stars of Ash"}
    lf = by["The Lantern Fleet"]
    assert lf["wikidata"] == "Q99000001" and lf["_isbns"] == ["9781099000041"]
    assert lf["release_date"] == "2026-01-20"
    honors = {(h["award"], h["result"]) for h in lf["honors"]}
    assert honors == {("nebula", "won"), ("clarke", "nominated")}  # the win replaced the nebula nomination
    clarke = next(h for h in lf["honors"] if h["award"] == "clarke")
    assert clarke["stage"] == "shortlist" and clarke["year"] == 2026 and clarke["source"].endswith("Q99000001")
    sa = by["Stars of Ash"]
    assert sa["author_id"] == "ann-leckie" and sa["release_date"] == "2026-04"


def test_sparql_query_shape():
    url = bl.sparql_url(TODAY)
    q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
    assert q["format"] == ["json"]
    text = q["query"][0]
    assert "YEAR(?when) >= 2025" in text and '"2025-12-13T00:00:00Z"^^xsd:dateTime' in text
    assert "hugo award" in text and "booker" not in text and "world fantasy" not in text


def test_subject_url_shape():
    q = urllib.parse.parse_qs(urllib.parse.urlparse(bl.subject_url(TODAY, 2)).query)
    assert q["q"] == ["subject_key:science_fiction first_publish_year:[2025 TO 2026] language:eng"]
    assert q["sort"] == ["new"] and q["page"] == ["2"] and q["fields"] == [fc.FIELDS]


# ---------------------------------------------------------------- dedupe and records


def test_merge_rows_dedupes_across_sources_and_against_catalogue():
    idx = bl.author_index(AUTHORS)
    a = fc.sweep_authors(AUTHORS, None)
    rows = []
    for au in a:
        rows += bl.author_rows(FIX["authors"].get(au["name"], {}).get("docs", []), au, LO, HI)
    rows += bl.subject_rows(FIX["subject_pages"][0]["docs"], idx, LO, HI)[0]
    rows += bl.ballot_rows(FIX["sparql"]["results"]["bindings"], idx, LO, HI)
    fresh, matched = bl.merge_rows(rows, CATALOGUE)
    titles = sorted(g["title"] for g in fresh)
    assert titles == ["Quiet Signals", "Radiant Station", "Spiderlight Redux", "Stars of Ash", "The Lantern Fleet",
                      "Tidewater Protocol"]
    assert matched == 1  # The Grave of Perfection is tracked
    rs = next(g for g in fresh if g["title"] == "Radiant Station")
    assert rs["_sources"] == ["author", "subject"] and rs["source"] == "author"
    assert rs["tags"] == ["space-opera", "post-human-ai", "political-imperial-sf"]  # subject row adds one
    # a catalogue book with the Wikidata id or the ISBN also matches
    cat = CATALOGUE + [{"id": "x", "author": "Z", "title": "Other", "release_date": "2026", "wikidata": "Q99000001"},
                       {"id": "y", "author": "Z", "title": "Other 2", "release_date": "2026", "isbn": "9781099000031"}]
    fresh2, matched2 = bl.merge_rows(rows, cat)
    assert matched2 == 3 and {g["title"] for g in fresh2} == set(titles) - {"The Lantern Fleet", "Tidewater Protocol"}


def test_records_are_schema_valid_backlist_books():
    rows = bl.ballot_rows(FIX["sparql"]["results"]["bindings"], bl.author_index(AUTHORS), LO, HI)
    fresh, _ = bl.merge_rows(rows, [])
    recs = [bl.to_record(g, TODAY) for g in fresh]
    data = {"schema_version": 2, "updated_at": "", "books": CATALOGUE + recs}
    assert schema.validate("books", data) == [] and schema.duplicate_problems(data["books"]) == []
    r = next(x for x in recs if x["title"] == "The Lantern Fleet")
    assert r["origin"] == "backlist" and r["status"] == "Backlist" and schema.is_backlist(r)
    assert r["id"] == "priya-raman-the-lantern-fleet" and r["isbn13"] == "9781099000041"
    assert all(h["detected"] == TODAY for h in r["honors"]) and r["url"].endswith("Q99000001")
    assert r["last_reported"] == TODAY and r["source_name"] == bl.SOURCE_NAMES["award"]
    assert schema.validate("books", {**data, "books": [{**r, "origin": "nope"}]})  # origin is an enum


# ---------------------------------------------------------------- information (parity with TS)


@pytest.mark.parametrize("case", CASES["books"], ids=lambda c: c["book"]["id"])
def test_could_have_read_parity(case):
    assert schema.is_backlist(case["book"]) is case["is_backlist"]
    assert bl.could_have_read(case["book"], CASES["today"]) is case["could_have_read"]
    assert bl.could_have_read(case["book"], None) is case["could_have_read_no_today"]


@pytest.mark.parametrize("case", CASES["read_chance"], ids=lambda c: c["name"])
def test_read_chance_parity(case):
    books = [c["book"] for c in CASES["books"]]
    got = bl.read_chance(books, {"feedback_history": case["history"]}, CASES["today"])
    assert got == pytest.approx(case["expected"], abs=1e-12)


@pytest.mark.parametrize("case", CASES["card_bits"], ids=lambda c: f"{c['m']}-{c['v']}-{c['rho']}")
def test_card_bits_parity(case):
    # TS: 20-node Gauss–Hermite; Python: scan_brief's trapezoid rule. Both ~1e-6 accurate.
    assert bl.card_bits(case["m"], case["v"], case["rho"]) == pytest.approx(case["expected"], abs=1e-5)


def test_card_shrink_is_the_answer_averaged_update():
    # Gaussian part: exact 1/S²; triage part: between 0 and the Gaussian bound.
    v = 0.3
    assert bl.card_shrink(0.0, v, 1.0) == pytest.approx(1 / (v + 0.64))
    t = bl.card_shrink(0.0, v, 0.0)
    assert 0 < t < 1 / (v + 1.0)
    assert bl.card_shrink(0.0, v, 0.25) == pytest.approx(0.25 / (v + 0.64) + 0.75 * t)
    assert scan_brief.triage_bits(0.0, v) < bl.card_bits(0.0, v, 0.25)  # a rating teaches more


def test_rank_spreads_and_respects_trust():
    t = taste()
    model = M.build_model(CATALOGUE, AUTHORS, t, today=TODAY)
    twin = {"id": "a", "author": "X", "author_id": "x", "title": "A", "release_date": "2026", "tags": ["hard-sf"]}
    recs = [twin, {**twin, "id": "b", "title": "B"},
            {**twin, "id": "c", "title": "C", "tags": ["cozy-humanist-sf"]}]
    picks = bl.rank(recs, [1.0, 1.0, 1.0], model, 0.25, 3)
    order = [recs[i]["id"] for i, _ in picks]
    assert order[0] == "a"  # tie on bits: id order
    assert order[1] == "c"  # the twin of the first pick now teaches less than a new subgenre
    assert picks[2][1] < picks[0][1]
    picks = bl.rank(recs, [0.6, 1.0, 1.0], model, 0.25, 1)
    assert recs[picks[0][0]]["id"] == "b"  # same book, more trusted source first
    assert bl.rank(recs, [1, 1, 1], model, 0.25, 3) == bl.rank(recs, [1, 1, 1], model, 0.25, 3)


# ---------------------------------------------------------------- sweep


def test_sweep_end_to_end():
    net = FakeNet()
    sleeps: list[float] = []
    out = bl.sweep(CATALOGUE, AUTHORS, taste(), TODAY, fetch=net, sleep=sleeps.append, log=QUIET)
    added = out["added"]
    st = out["stats"]
    titles = {r["title"] for r in added}
    assert titles == {"Quiet Signals", "Radiant Station", "Spiderlight Redux", "Stars of Ash", "The Lantern Fleet",
                      "Tidewater Protocol"}
    assert "Muted Book" not in titles  # muted author (not even queried)
    assert not any("Muted" in u for u in net.urls)
    assert st["matched_catalogue"] == 1 and st["added"] == 6 and st["failed"] == []
    # polite: one delay between every two requests (2 authors + SPARQL + 1 subject page)
    assert st["requests"] == len(net.urls) == 4 and sleeps == [fc.REQUEST_DELAY] * 3
    assert all(r["origin"] == "backlist" for r in added)
    assert st["read_chance"] == 0.25
    # deterministic
    again = bl.sweep(CATALOGUE, AUTHORS, taste(), TODAY, fetch=FakeNet(), sleep=lambda s: None, log=QUIET)
    assert again["added"] == added


def test_sweep_caps_and_pending_limit():
    out = bl.sweep(CATALOGUE, AUTHORS, taste(), TODAY, fetch=FakeNet(), sleep=lambda s: None, log=QUIET, max_add=2)
    assert len(out["added"]) == 2
    pending = [{"id": f"p{i}", "author": "P", "title": f"P{i}", "release_date": "2026", "origin": "backlist"}
               for i in range(bl.MAX_PENDING - 1)]
    pending.append({"id": "answered", "author": "P", "title": "Q", "release_date": "2026", "origin": "backlist",
                    "user_signal": "dismissed"})
    out = bl.sweep(CATALOGUE + pending, AUTHORS, taste(), TODAY, fetch=FakeNet(), sleep=lambda s: None, log=QUIET)
    assert out["stats"]["pending_before"] == bl.MAX_PENDING - 1 and len(out["added"]) == 1


def test_sweep_isolates_failures():
    out = bl.sweep(CATALOGUE, AUTHORS, taste(), TODAY, fetch=FakeNet(fail={"Ann Leckie", "sparql"}),
                   sleep=lambda s: None, log=QUIET)
    assert {f["request"] for f in out["stats"]["failed"]} == {"author:ann-leckie", "wikidata:ballots"}
    titles = {r["title"] for r in out["added"]}
    assert "Spiderlight Redux" in titles and "Tidewater Protocol" in titles
    assert "The Lantern Fleet" not in titles


def test_sweep_sources_selectable():
    out = bl.sweep(CATALOGUE, AUTHORS, taste(), TODAY, fetch=FakeNet(), sleep=lambda s: None, log=QUIET,
                   sources=("author",))
    assert {r["title"] for r in out["added"]} == {"Radiant Station", "Spiderlight Redux"}


# ---------------------------------------------------------------- enrich.py step


@pytest.fixture()
def data_dir(tmp_path):
    d = tmp_path / "data"
    shutil.copytree(REPO / "data" / "fixtures" / "snapshot", d, ignore=shutil.ignore_patterns("fixtures"))
    return d


def test_enrich_backlist_only_writes_books(data_dir):
    before = {p.name: p.read_bytes() for p in data_dir.iterdir()}
    s = enrich.run(["--today", TODAY, "--backlist"], data_dir=data_dir, fetch=FakeNet(), sleep=lambda s: None, log=QUIET)
    after = {p.name: p.read_bytes() for p in data_dir.iterdir()}
    assert set(after) == set(before)
    assert [k for k in after if after[k] != before[k]] == ["books.json"]
    books = json.loads(after["books.json"])["books"]
    new = [b for b in books if schema.is_backlist(b)]
    assert len(new) == s["backlist"]["added"] > 0
    assert books[: len(books) - len(new)] == json.loads(before["books.json"])["books"]  # existing books untouched
    _data, problems = schema.check_dir(data_dir)
    assert problems == []
    # a second run finds nothing new
    s2 = enrich.run(["--today", TODAY, "--backlist"], data_dir=data_dir, fetch=FakeNet(), sleep=lambda s: None, log=QUIET)
    assert s2["backlist"]["added"] == 0


def test_enrich_backlist_offline_and_dry(data_dir):
    def boom(url):
        raise AssertionError("network")
    before = (data_dir / "books.json").read_bytes()
    for flag in ("--no-network", "--dry-run"):
        s = enrich.run(["--today", TODAY, "--backlist", flag], data_dir=data_dir, fetch=boom, log=QUIET)
        assert s["backlist"] == {"skipped": True}
    assert (data_dir / "books.json").read_bytes() == before


def test_enrich_full_run_can_skip_backlist(data_dir):
    from perihelion.enrich import embeddings as emb
    s = enrich.run(["--today", TODAY, "--no-claude", "--no-backlist"], data_dir=data_dir, fetch=FakeNet(),
                   sleep=lambda s: None, embedder=emb.HashedTfidfEmbedder(), log=QUIET)
    assert s["backlist"] == {"skipped": "--no-backlist"}
    s = enrich.run(["--today", TODAY, "--no-claude"], data_dir=data_dir, fetch=FakeNet(), sleep=lambda s: None,
                   embedder=emb.HashedTfidfEmbedder(), log=QUIET)
    assert s["backlist"]["added"] > 0
    books = json.loads((data_dir / "books.json").read_text(encoding="utf-8"))["books"]
    # step 0 runs before the Claude/embedding steps, so this run already saw the new books
    assert any(schema.is_backlist(b) for b in books)
    assert s["embeddings"]


# ---------------------------------------------------------------- consumers: never an upcoming release


@pytest.fixture()
def repo(tmp_path, monkeypatch):
    shutil.copytree(REPO / "data" / "fixtures" / "snapshot", tmp_path / "data", ignore=shutil.ignore_patterns("fixtures"))
    monkeypatch.setattr(BF, "ROOT", tmp_path)
    monkeypatch.setattr(BF, "DATA_DIR", tmp_path / "data")
    monkeypatch.setattr(BF, "API_DIR", tmp_path / "api")
    p = tmp_path / "data" / "books.json"
    data = json.loads(p.read_text(encoding="utf-8"))
    authors = json.loads((tmp_path / "data" / "authors.json").read_text(encoding="utf-8"))["authors"]
    core = next(a for a in authors if a["tier"] == "core")
    data["books"].append({
        "id": "backlist-core-book", "author": core["name"], "author_id": core["id"], "title": "Backlist Core Book",
        "release_date": "2026-11-20", "status": "Backlist", "origin": "backlist", "tags": ["hard-sf"],
        "honors": [{"award": "hugo", "category": "Best Novel", "year": 2026, "result": "won", "detected": "2026-12-11"}],
        "url": "https://openlibrary.org/works/OL1W", "last_reported": "2026-12-10",
    })
    p.write_text(json.dumps(data, indent=2))
    return tmp_path


def test_build_feeds_keeps_backlist_out_of_release_outputs(repo):
    BF.main(["--today", "2026-12-12"])
    read = lambda p: json.loads((repo / p).read_text(encoding="utf-8"))
    up = read("api/upcoming.json")
    assert "backlist-core-book" not in {b["id"] for b in up["books"]} and up["backlist_count"] == 1
    digest = read("api/digest-latest.json")
    assert "backlist-core-book" not in {b["id"] for b in digest["top_upcoming"]}
    assert all(a["book_id"] != "backlist-core-book" for a in digest["honor_alerts"])
    assert all(a["book_id"] != "backlist-core-book" for a in read("data/honor_alerts.json")["alerts"])
    assert "backlist-core-book" not in read("data/release_dates.json")["dates"]
    assert "Backlist Core Book" not in (repo / "releases.ics").read_text(encoding="utf-8")
    assert "Backlist Core Book" not in (repo / "feed.xml").read_text(encoding="utf-8")
    seen = (repo / "seen_books.md").read_text(encoding="utf-8")
    upcoming_table, rest = seen.split("## Backlist for Calibration")
    assert "Backlist Core Book" not in upcoming_table and "Backlist Core Book" in rest.split("## Weekly Run Log")[0]
    brief = read("api/scan-brief.json")
    assert brief["backlist"] == {"count": 1, "pending": 1}
    assert all(g["id"] != "backlist-core-book" for g in brief["data_gaps"]["books"])
    assert all(g["id"] != "backlist-core-book" for g in brief["stale"])
    assert "origin: \"backlist\"" in (repo / "data" / "scan-brief.md").read_text(encoding="utf-8")


def test_score_books_never_triggers_email_for_backlist():
    books = [{"id": "b", "author": "Ann Leckie", "author_id": "ann-leckie", "title": "B", "release_date": "2026-05-01",
              "origin": "backlist", "tags": ["space-opera"]}]
    out = F.score_books(books, AUTHORS, taste(), TODAY)
    assert out[0]["tier"] == "core" and out[0]["triggers_email"] is False
    out = F.score_books([{**books[0], "origin": None}], AUTHORS, taste(), TODAY)
    assert out[0]["triggers_email"] is True
