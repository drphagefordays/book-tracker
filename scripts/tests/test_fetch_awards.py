"""fetch_awards.py in --fixture and --from-csv modes. No network."""

import json

import fetch_awards as fa
import pytest

TODAY = "2027-04-05"


def books_file(tmp_path, books):
    p = tmp_path / "books.json"
    p.write_text(json.dumps({"schema_version": 1, "books": books}), encoding="utf-8")
    return p


def load(p):
    return {b["id"]: b for b in json.loads(p.read_text(encoding="utf-8"))["books"]}


def binding(title, award_label, kind, date=None, ref=None):
    row = {"title": {"value": title}, "awardLabel": {"value": award_label}, "kind": {"value": kind}}
    if date:
        row["date"] = {"value": date}
    if ref:
        row["ref"] = {"value": ref}
    return row


BOOKS = [
    {"id": "b-ancillary", "author": "Ann Leckie", "title": "Ancillary Justice"},
    {"id": "b-cafe", "author": "Becky Chambers", "title": "The Café & the Stars: A Novel"},
    {"id": "b-muted", "author": "Nobody", "title": "Quiet Book", "tier": "muted"},
]


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def boom(*a, **k):
        raise AssertionError("network access in a test")

    monkeypatch.setattr(fa.urllib.request, "urlopen", boom)


def test_titles_match_uses_shared_normalisation():
    assert fa.titles_match("The Café & the Stars: A Novel", "Cafe and the Stars")
    assert fa.titles_match("Ancillary Justice", "ancillary justice")
    assert not fa.titles_match("Ancillary Justice", "Ancillary Sword")
    assert not fa.titles_match("Up: One", "Up: Two")  # main title too short to trust


def test_fixture_mode_merges_wins_and_nominations(tmp_path, capsys):
    books = books_file(tmp_path, BOOKS)
    fixture = tmp_path / "fixture.json"
    fixture.write_text(
        json.dumps(
            {
                "b-ancillary": [
                    binding("Ancillary Justice", "Hugo Award for Best Novel", "nominated", "2014-01-01T00:00:00Z"),
                    binding("Ancillary Justice", "Hugo Award for Best Novel", "won", "2014-01-01T00:00:00Z",
                            "https://www.thehugoawards.org/"),
                    binding("Ancillary Justice", "Arthur C. Clarke Award", "won", "2014-01-01T00:00:00Z"),
                    binding("Ancillary Justice", "Edgar Award", "won", "2014-01-01T00:00:00Z"),  # not tracked
                    binding("Ancillary Sword", "Nebula Award for Best Novel", "nominated", "2015-01-01"),  # other book
                ],
                "b-cafe": [binding("Cafe and the Stars", "Locus Award for Best Science Fiction Novel", "nominated")],
                "b-muted": [binding("Quiet Book", "Hugo Award for Best Novel", "won", "2020")],
            }
        ),
        encoding="utf-8",
    )
    assert fa.main(["--fixture", str(fixture), "--books", str(books), "--today", TODAY]) == 0
    got = load(books)
    anc = sorted(got["b-ancillary"]["honors"], key=lambda h: h["award"])
    assert anc == [
        {"award": "clarke", "year": 2014, "result": "won", "detected": TODAY},
        {"award": "hugo", "category": "Best Novel", "year": 2014, "result": "won",
         "source": "https://www.thehugoawards.org/", "detected": TODAY},
    ]
    assert got["b-cafe"]["honors"] == [
        {"award": "locus", "category": "Best Science Fiction Novel", "result": "nominated",
         "stage": "finalist", "detected": TODAY}
    ]
    assert "honors" not in got["b-muted"]

    # A second run with the same fixture changes nothing.
    before = books.read_text(encoding="utf-8")
    fa.main(["--fixture", str(fixture), "--books", str(books), "--today", "2027-05-01"])
    assert "0 honor change(s)." in capsys.readouterr().out
    assert books.read_text(encoding="utf-8") == before


def test_dry_run_writes_nothing(tmp_path):
    books = books_file(tmp_path, BOOKS)
    fixture = tmp_path / "f.json"
    fixture.write_text(json.dumps({"b-ancillary": [binding("Ancillary Justice", "Nebula Award for Best Novel", "won")]}))
    before = books.read_text(encoding="utf-8")
    fa.main(["--fixture", str(fixture), "--books", str(books), "--today", TODAY, "--dry-run"])
    assert books.read_text(encoding="utf-8") == before


CSV_HEADER = "book_id,award,result,stage,year,category,source,announced\n"


def test_csv_import_adds_and_upgrades(tmp_path):
    books = books_file(tmp_path, BOOKS)
    first = tmp_path / "shortlist.csv"
    first.write_text(
        CSV_HEADER
        + "b-ancillary,hugo,nominated,finalist,2027,Best Novel,https://www.thehugoawards.org/,2027-04-01\n"
        + "b-cafe,Arthur C. Clarke Award,nominated,,2027,,,\n"  # label accepted, stage defaulted
        + ",,,,,,,\n",  # blank row ignored
        encoding="utf-8",
    )
    assert fa.main(["--from-csv", str(first), "--books", str(books), "--today", TODAY]) == 0
    got = load(books)
    assert got["b-ancillary"]["honors"] == [
        {"award": "hugo", "category": "Best Novel", "year": 2027, "result": "nominated", "stage": "finalist",
         "announced": "2027-04-01", "source": "https://www.thehugoawards.org/", "detected": TODAY}
    ]
    assert got["b-cafe"]["honors"][0]["award"] == "clarke"
    assert got["b-cafe"]["honors"][0]["stage"] == "shortlist"

    winners = tmp_path / "winners.csv"
    winners.write_text(CSV_HEADER + "b-ancillary,hugo,won,,2027,best novel,,2027-08-20\n", encoding="utf-8")
    assert fa.main(["--from-csv", str(winners), "--books", str(books), "--today", "2027-08-21"]) == 0
    h = load(books)["b-ancillary"]["honors"]
    assert len(h) == 1
    assert h[0]["result"] == "won" and "stage" not in h[0]
    assert h[0]["detected"] == "2027-08-21" and h[0]["announced"] == "2027-08-20"


def test_csv_import_is_all_or_nothing(tmp_path, capsys):
    books = books_file(tmp_path, BOOKS)
    bad = tmp_path / "bad.csv"
    bad.write_text(
        CSV_HEADER
        + "b-ancillary,hugo,nominated,finalist,2027,Best Novel,,\n"  # valid
        + "nope,hugo,won,,2027,,,\n"
        + "b-cafe,edgar,won,,2027,,,\n"
        + "b-cafe,hugo,maybe,,27,,ftp://x,04/01/2027\n"
        + "b-cafe,hugo,won,finalist,2027,,,\n",
        encoding="utf-8",
    )
    before = books.read_text(encoding="utf-8")
    assert fa.main(["--from-csv", str(bad), "--books", str(books), "--today", TODAY]) == 2
    assert books.read_text(encoding="utf-8") == before
    err = capsys.readouterr().err
    assert "line 3: unknown book_id 'nope'" in err
    assert "line 4: award 'edgar' is not in data/award_catalog.json" in err
    assert "line 5: result must be one of" in err
    assert "line 5: year must be a 4-digit year" in err
    assert "line 5: source must be an http(s) URL" in err
    assert "line 5: announced must be YYYY-MM-DD" in err
    assert "line 6: a win has no stage" in err


def test_csv_header_must_have_required_columns():
    rows, errors = fa.parse_honor_csv("book,award\nx,hugo\n", {"x"})
    assert rows == [] and errors == ["header: missing column(s) book_id, result"]


# --- H9 ------------------------------------------------------------------------


def test_yearless_wikidata_nomination_does_not_duplicate(tmp_path):
    books = books_file(tmp_path, [{**BOOKS[0], "honors": [
        {"award": "hugo", "category": "Best Novel", "year": 2014, "result": "won", "detected": "2014-08-20"}]}])
    fixture = tmp_path / "f.json"
    fixture.write_text(json.dumps({"b-ancillary": [
        binding("Ancillary Justice", "Hugo Award for Best Novel", "nominated"),  # no P585
        binding("Ancillary Justice", "Nebula Award for Best Novel", "nominated"),
        binding("Ancillary Justice", "Nebula Award for Best Novel", "nominated", "2014-05-17T00:00:00Z"),
    ]}))
    assert fa.main(["--fixture", str(fixture), "--books", str(books), "--today", TODAY]) == 0
    honors = load(books)["b-ancillary"]["honors"]
    assert [(h["award"], h.get("year"), h["result"]) for h in honors] == [
        ("hugo", 2014, "won"), ("nebula", 2014, "nominated")]


def test_honors_from_bindings_drops_yearless_nomination_of_a_win():
    got = fa.honors_from_bindings(BOOKS[0], [
        binding("Ancillary Justice", "Hugo Award for Best Novel", "nominated"),
        binding("Ancillary Justice", "Hugo Award for Best Novel", "won", "2014-08-17"),
    ])
    assert [(h["result"], h["year"]) for h in got] == [("won", 2014)]


def test_add_defaults_stage_and_validates(tmp_path, capsys):
    books = books_file(tmp_path, BOOKS)
    base = ["--books", str(books), "--today", TODAY, "--add", "b-ancillary"]
    assert fa.main(base + ["--award", "Arthur C. Clarke Award", "--result", "nominated", "--year", "2027"]) == 0
    assert load(books)["b-ancillary"]["honors"] == [
        {"award": "clarke", "year": 2027, "result": "nominated", "stage": "shortlist", "detected": TODAY}]

    before = books.read_text(encoding="utf-8")
    assert fa.main(base + ["--award", "clarke", "--result", "nominated", "--year", "2027"]) == 0
    out = capsys.readouterr().out
    assert "already recorded" in out and "0 honor change(s)." in out
    assert books.read_text(encoding="utf-8") == before  # "same" is not a change

    assert fa.main(base + ["--award", "edgar", "--result", "won", "--stage", "finalist", "--year", "27",
                           "--announced", "04/01/2027", "--source", "ftp://x"]) == 2
    err = capsys.readouterr().err
    for msg in ("award 'edgar' is not in", "a win has no stage", "year must be a 4-digit year",
                "announced must be YYYY-MM-DD", "source must be an http(s) URL"):
        assert msg in err
    assert books.read_text(encoding="utf-8") == before


class _Headers(dict):
    def get(self, k, default=None):
        return super().get(k, default)


def _http_429(retry_after=None):
    return fa.urllib.error.HTTPError(fa.SPARQL_URL, 429, "Too Many Requests",
                                     _Headers({"Retry-After": retry_after} if retry_after else {}), None)


def test_retry_delay_is_bounded():
    assert [fa.retry_delay(i, None) for i in range(4)] == [15.0, 30.0, 60.0, 120.0]
    assert fa.retry_delay(9, None) == fa.RETRY_AFTER_CAP_S
    assert fa.retry_delay(0, "7") == 7.0
    assert fa.retry_delay(0, "3600") == fa.RETRY_AFTER_CAP_S
    assert fa.retry_delay(1, "Wed, 21 Oct 2027 07:28:00 GMT") == 30.0  # HTTP-date: fall back


def test_429_backs_off_and_continues_with_other_books(tmp_path, monkeypatch, capsys):
    books = books_file(tmp_path, [
        {"id": "b1", "author": "Ann Leckie", "title": "Ancillary Justice"},
        {"id": "b2", "author": "Becky Chambers", "title": "A Closed and Common Orbit"},
        {"id": "b3", "author": "Martha Wells", "title": "All Systems Red"},
    ])
    calls: list[str] = []
    sleeps: list[float] = []
    rows = {
        "Becky Chambers": [binding("A Closed and Common Orbit", "Hugo Award for Best Novel", "nominated", "2017")],
        "Martha Wells": [binding("All Systems Red", "Nebula Award for Best Novella", "won", "2018")],
    }

    def fake_query(author):
        calls.append(author)
        if author == "Ann Leckie":
            raise _http_429()  # always rate-limited
        if author == "Becky Chambers" and calls.count(author) == 1:
            raise _http_429("2")  # once, then fine
        return rows[author]

    monkeypatch.setattr(fa, "run_query", fake_query)
    monkeypatch.setattr(fa.time, "sleep", sleeps.append)
    assert fa.main(["--books", str(books), "--today", TODAY]) == 0
    got = load(books)
    assert "honors" not in got["b1"]
    assert got["b2"]["honors"][0]["award"] == "hugo"
    assert got["b3"]["honors"][0]["result"] == "won"
    assert calls.count("Ann Leckie") == fa.RATE_LIMIT_RETRIES + 1
    backoffs = [s for s in sleeps if s != 1.0]
    assert backoffs == [15.0, 30.0, 60.0, 2.0]
    assert "Not looked up (rate-limited): Ann Leckie" in capsys.readouterr().err


def test_429_circuit_breaker_stops_after_consecutive_failures(tmp_path, monkeypatch, capsys):
    books = books_file(tmp_path, [{"id": f"b{i}", "author": f"A{i}", "title": f"T{i}"} for i in range(6)])
    calls: list[str] = []

    def always_429(author):
        calls.append(author)
        raise _http_429("1")

    monkeypatch.setattr(fa, "run_query", always_429)
    monkeypatch.setattr(fa.time, "sleep", lambda s: None)
    assert fa.main(["--books", str(books), "--today", TODAY]) == 0
    assert sorted(set(calls)) == ["A0", "A1", "A2"]  # BREAKER_AUTHORS = 3, the rest skipped
    assert "A5" in capsys.readouterr().err
