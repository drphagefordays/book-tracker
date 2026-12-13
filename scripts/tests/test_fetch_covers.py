"""Tests for scripts/fetch_covers.py. The match table is shared with web/lib/covers.test.ts."""

from __future__ import annotations

import json
import struct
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


def test_book_isbns_reads_isbn13_then_isbn_and_dedupes():
    book = {"isbn13": "9781616964771", "isbn": "978-1-61696-477-1"}
    assert fc.book_isbns(book) == ["9781616964771"]
    # A malformed isbn13 falls through to a valid legacy ISBN-10 (TS bookIsbns agrees).
    assert fc.book_isbns({"isbn13": "9781616964772", "isbn": "0306406152"}) == ["9780306406157"]
    # There is no `isbns` field on BookRecord; it is not read.
    assert fc.book_isbns({"isbns": ["0306406152"]}) == []


@pytest.mark.parametrize("case", FIXTURE["normalize_cases"], ids=lambda c: c["want"])
def test_shared_normalize_cases(case):
    assert fc.normalize(case["input"]) == case["want"]


@pytest.mark.parametrize("case", FIXTURE["variant_cases"], ids=lambda c: c["title"])
def test_shared_variant_cases(case):
    assert fc.title_variants(case["title"]) == case["variants"]


@pytest.mark.parametrize("case", FIXTURE["year_cases"], ids=lambda c: repr(c["input"]))
def test_shared_year_cases(case):
    assert fc.parse_year(case["input"]) == case["year"]


# --- image validation: tiny hand-built headers --------------------------------

def png(w: int, h: int, pad: int = 0) -> bytes:
    return b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + struct.pack(">II", w, h) + b"\x00" * pad


def gif(w: int, h: int, pad: int = 0) -> bytes:
    return b"GIF89a" + struct.pack("<HH", w, h) + b"\x00" * pad


def jpeg(w: int, h: int, pad: int = 0) -> bytes:
    # SOI, an APP0 segment to skip, then SOF0 (precision, height, width).
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00" + b"\x00" * 9
    sof0 = b"\xff\xc0" + struct.pack(">HBHH", 17, 8, h, w) + b"\x03" + b"\x00" * 9
    return b"\xff\xd8" + app0 + sof0 + b"\x00" * pad


def test_image_size_reads_png_gif_jpeg_headers():
    assert fc.image_size(png(300, 450)) == (300, 450)
    assert fc.image_size(gif(1, 1)) == (1, 1)
    assert fc.image_size(jpeg(400, 600)) == (400, 600)
    # DHT (0xC4) is not a frame header and must be skipped, not read as a size.
    dht = b"\xff\xc4" + struct.pack(">H", 6) + b"\x00" * 4
    sof = b"\xff\xc2" + struct.pack(">HBHH", 17, 8, 500, 320) + b"\x00" * 10
    assert fc.image_size(b"\xff\xd8" + dht + sof) == (320, 500)
    assert fc.image_size(b"RIFF\x00\x00\x00\x00WEBPVP8 ") is None
    assert fc.image_size(b"not an image") is None


@pytest.mark.parametrize(
    "body,ctype,ok,why",
    [
        (png(300, 450, 4096), "image/png", True, "trade paperback 1.5"),
        (jpeg(400, 600, 4096), "image/jpeg", True, "jpeg portrait"),
        (gif(1, 1, 4096), "image/gif", False, "OL 1x1 no-cover pixel"),
        (png(300, 300, 4096), "image/png", False, "square placeholder art"),
        (png(300, 650, 4096), "image/png", False, "ratio 2.17 > 2.0 banner"),
        (png(39, 70, 4096), "image/png", False, "narrower than 40 px"),
        (png(300, 450, 100), "image/png", False, "under 2 KB"),
        (png(300, 450, 4096), "text/html", False, "not an image content type"),
        (b"RIFF\x00\x00\x00\x00WEBP" + b"\x00" * 4096, "image/webp", True, "webp passes on size alone"),
    ],
    ids=lambda v: v if isinstance(v, str) and not v.startswith("image/") and "/" not in v else None,
)
def test_valid_cover(monkeypatch, body, ctype, ok, why):
    monkeypatch.setattr(fc, "get", lambda url, timeout=12: (body, ctype))
    assert fc.valid_cover("https://example.test/c.jpg") is ok, why


def test_valid_cover_network_error_is_invalid(monkeypatch):
    def boom(url, timeout=12):
        raise OSError("404")

    monkeypatch.setattr(fc, "get", boom)
    assert fc.valid_cover("https://example.test/c.jpg") is False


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
