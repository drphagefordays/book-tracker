"""scripts/perihelion/schema.py must match web/lib/schema.ts + merge.ts on data/fixtures/schema_cases.json."""

from __future__ import annotations

import copy
import json
import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from perihelion import schema as S  # noqa: E402

CASES = json.loads((ROOT / "data" / "fixtures" / "schema_cases.json").read_text(encoding="utf-8"))


def test_version_matches_ts():
    assert S.CURRENT_SCHEMA_VERSION == CASES["current_schema_version"]


@pytest.mark.parametrize("case", CASES["validate"], ids=lambda c: c["name"])
def test_validate_parity(case):
    assert S.validate(case["kind"], case["data"]) == case["problems"]


@pytest.mark.parametrize("case", CASES["migrate"], ids=lambda c: c["name"])
def test_migrate_parity(case):
    before = copy.deepcopy(case["input"])
    if "error" in case:
        with pytest.raises(S.SchemaError) as err:
            S.migrate(case["kind"], case["input"])
        assert err.value.problems == case["error"]
    else:
        assert S.migrate(case["kind"], case["input"]) == case["output"]
    assert case["input"] == before, "migrate must not mutate its input"


def test_migration_is_idempotent_and_valid():
    for case in CASES["migrate"]:
        if "error" in case or not isinstance(case["input"].get("schema_version", 1), int):
            continue
        once = S.migrate(case["kind"], case["input"])
        assert S.migrate(case["kind"], once) == once


@pytest.mark.parametrize("case", CASES["normalize_isbn"], ids=lambda c: repr(c["input"]))
def test_normalize_isbn_parity(case):
    assert S.normalize_isbn13(case["input"]) == case["output"]


@pytest.mark.parametrize("case", CASES["match_keys"], ids=lambda c: c["book"]["id"])
def test_match_keys_parity(case):
    assert S.book_match_keys(case["book"]) == case["keys"]


def test_dedupe_parity():
    assert S.dedupe_books(copy.deepcopy(CASES["dedupe"]["input"])) == CASES["dedupe"]["output"]


def test_duplicate_problems_follow_dedupe():
    problems = S.duplicate_problems(CASES["dedupe"]["input"])
    # b→a (isbn), d→c (ol), e→a (slug), i→h (isbn), j→h (ol learned from i); g "f" twice is an id clash,
    # which validate() reports as a duplicate id instead.
    assert [p.split(":")[0] for p in problems] == [
        "books.books[1]", "books.books[3]", "books.books[4]", "books.books[8]", "books.books[9]"
    ]
    assert "by isbn:9780441013593" in problems[0]
    assert "by ol:OL9W" in problems[4]


def _data_dir(tmp_path: Path) -> Path:
    d = tmp_path / "data"
    d.mkdir()
    for k in S.KINDS:
        shutil.copy(ROOT / "data" / "fixtures" / "snapshot" / f"{k}.json", d / f"{k}.json")
    return d


def test_repo_data_is_clean():
    data, problems = S.check_dir(ROOT / "data")
    assert problems == []
    assert all(data[k]["schema_version"] == S.CURRENT_SCHEMA_VERSION for k in S.KINDS)


def test_cli_check_lists_problems_and_exits_1(tmp_path, capsys):
    d = _data_dir(tmp_path)
    books = json.loads((d / "books.json").read_text(encoding="utf-8"))
    books["books"][0]["rating"] = 9
    dup = dict(books["books"][1], id="scanner-copy", cover_url="https://example.invalid/c.jpg")
    books["books"].append(dup)
    (d / "books.json").write_text(json.dumps(books), encoding="utf-8")
    (d / "runs.json").unlink()

    assert S.main(["--check", str(d)]) == 1
    err = capsys.readouterr().err
    assert "books.json: books.books[0].rating: expected number 0–5" in err
    assert f"books.json: books.books[{len(books['books']) - 1}]: same book as [1] by" in err
    assert "runs.json: missing" in err


def test_cli_fix_dupes_rewrites_books(tmp_path, capsys):
    d = _data_dir(tmp_path)
    books = json.loads((d / "books.json").read_text(encoding="utf-8"))
    n = len(books["books"])
    first = books["books"][0]
    books["books"].append({"id": "scanner-copy", "author": first["author"], "title": first["title"],
                           "release_date": first["release_date"], "user_note": None, "new_field": 1})
    (d / "books.json").write_text(json.dumps(books), encoding="utf-8")

    assert S.main(["--check", str(d), "--fix-dupes"]) == 0
    fixed = json.loads((d / "books.json").read_text(encoding="utf-8"))
    assert len(fixed["books"]) == n
    assert fixed["books"][0]["id"] == first["id"]  # first wins
    assert fixed["books"][0]["new_field"] == 1  # gaps filled
    assert fixed["books"][0]["user_note"] is None  # a null is a value
    assert fixed["schema_version"] == books["schema_version"]  # only the list changes
    assert (d / "books.json").read_text(encoding="utf-8").endswith("}\n")


def test_load_data_dir_raises_with_every_problem(tmp_path):
    d = _data_dir(tmp_path)
    (d / "taste.json").write_text("{", encoding="utf-8")
    with pytest.raises(S.SchemaError) as err:
        S.load_data_dir(d)
    assert any(p.startswith("taste.json: invalid JSON") for p in err.value.problems)


def test_load_data_dir_migrates_taste(tmp_path):
    d = _data_dir(tmp_path)
    taste = json.loads((d / "taste.json").read_text(encoding="utf-8"))
    taste["schema_version"] = 1
    taste["email_threshold"] = 85
    (d / "taste.json").write_text(json.dumps(taste), encoding="utf-8")
    data = S.load_data_dir(d)
    assert data["taste"]["email_threshold"] == 73
    assert [f["action"] for f in data["taste"]["feedback_history"]].count("threshold-migrated") == 1
    assert data["taste"]["schema_version"] == 2


def test_null_user_fields_survive_validation():
    for field in S.NULLABLE_USER_BOOK_FIELDS:
        data = {"schema_version": 2, "updated_at": "", "books": [
            {"id": "x", "author": "A", "title": "T", "release_date": "2027", field: None}]}
        assert S.validate("books", data) == [], field
