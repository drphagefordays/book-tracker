"""Tests for scripts/fetch_covers.py. The match table is shared with web/lib/covers.test.ts."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import fetch_covers as fc  # noqa: E402

FIXTURE = json.loads((ROOT / "data" / "fixtures" / "cover_cases.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", FIXTURE["match_cases"], ids=lambda c: c["why"])
def test_shared_match_cases(case):
    hit = case["hit"]
    got = "accept" if fc.accept(case["book"], hit["title"], hit["authors"], hit["year"]) else "reject"
    assert got == case["expect"]


@pytest.mark.parametrize("case", FIXTURE["isbn_cases"], ids=lambda c: c["input"] or "empty")
def test_shared_isbn_cases(case):
    assert fc.to_isbn13(case["input"]) == case["isbn13"]


def test_name_helpers():
    assert fc.split_author_name("Ursula K. Le Guin") == (["ursula", "k"], ["le", "guin"])
    assert fc.split_author_name("Van Vogt, A. E.") == (["a", "e"], ["van", "vogt"])
    assert fc.split_author_name("Moebius") == ([], ["moebius"])
    assert fc.surname_of("Silvia Moreno-Garcia") == "moreno garcia"
    assert fc.title_variants("D: Heavy Water (Bomb Light #1)") == ["D: Heavy Water", "Heavy Water"]


def test_book_isbns_reads_all_fields_and_dedupes():
    book = {"isbn13": "9781616964771", "isbn": "978-1-61696-477-1", "isbns": ["0306406152", "bad"]}
    assert fc.book_isbns(book) == ["9781616964771", "9780306406157"]


def test_open_library_isbn_first_then_search(monkeypatch):
    calls: list[str] = []

    def fake_get_json(url: str) -> dict:
        calls.append(url)
        return {"docs": [
            {"title": "Gremlin", "author_name": ["Peter Watts"], "cover_i": 42, "first_publish_year": 2027},
            {"title": "Gremlin", "author_name": ["Someone Else"], "cover_i": 9, "first_publish_year": 2027},
        ]}

    monkeypatch.setattr(fc, "get_json", fake_get_json)
    book = {"title": "Gremlin", "author": "Peter Watts", "release_date": "2027-06-15", "isbn": "9781616964771"}
    assert fc.from_open_library(book) == [
        "https://covers.openlibrary.org/b/isbn/9781616964771-L.jpg?default=false",
        "https://covers.openlibrary.org/b/id/42-L.jpg?default=false",
    ]
    assert len(calls) == 1  # search still runs; first variant had a verified hit


def test_open_library_search_continues_when_only_isbn(monkeypatch):
    calls: list[str] = []
    monkeypatch.setattr(fc, "get_json", lambda url: calls.append(url) or {"docs": []})
    book = {"title": "D: Heavy Water", "author": "Neal Stephenson", "isbn13": "9781616964771"}
    assert fc.from_open_library(book) == ["https://covers.openlibrary.org/b/isbn/9781616964771-L.jpg?default=false"]
    assert len(calls) == 2  # both title variants tried despite the ISBN candidate
