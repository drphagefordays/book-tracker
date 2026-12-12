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
