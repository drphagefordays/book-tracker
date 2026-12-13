"""Award catalog: shared JSON, parity with web/lib/honors.test.ts, award season."""

import json
from pathlib import Path

import award_catalog as ac
import pytest

ROOT = Path(__file__).resolve().parents[2]

# Same map in web/lib/honors.test.ts (EXPECTED_BOOSTS).
EXPECTED_BOOSTS = {
    "hugo": "Hugo",
    "nebula": "Nebula",
    "clarke": "Arthur C. Clarke",
    "bsfa": "BSFA",
    "locus": "Locus",
    "pkd": "Philip K. Dick",
    "campbell": "Campbell Memorial",
    "world-fantasy": "World Fantasy",
    "british-fantasy": "British Fantasy",
    "kitschies": "Kitschies",
    "le-guin": "Le Guin",
    "otherwise": "Otherwise",
    "international-booker": "Booker",
    "booker": "Booker",
    "womens-prize": "Women's Prize",
    "national-book": "National Book Award",
    "pulitzer": "Pulitzer",
}

# Same expectations in web/lib/honors.test.ts (SEASON_GOLDEN).
SEASON_GOLDEN = [
    (
        "2026-12-12",
        8,
        [
            ["bsfa", [["longlist", "2027-01"]]],
            ["pkd", [["shortlist", "2027-01"]]],
            ["kitschies", [["shortlist", "2027-01"], ["winner", "2027-02"]]],
            ["international-booker", [["longlist", "2027-02"]]],
        ],
    ),
    (
        "2027-03-20",
        4,
        [
            ["nebula", [["shortlist", "2027-03"]]],
            ["bsfa", [["shortlist", "2027-03"], ["winner", "2027-04"]]],
            ["international-booker", [["longlist", "2027-03"], ["shortlist", "2027-04"]]],
            ["womens-prize", [["longlist", "2027-03"], ["shortlist", "2027-04"]]],
            ["hugo", [["shortlist", "2027-04"]]],
            ["locus", [["shortlist", "2027-04"]]],
            ["pkd", [["winner", "2027-04"]]],
        ],
    ),
]


def test_catalog_is_the_shared_json_with_expected_keys_and_boosts():
    raw = json.loads((ROOT / "data" / "award_catalog.json").read_text(encoding="utf-8"))["awards"]
    assert [a["key"] for a in ac.AWARDS] == [a["key"] for a in raw]
    assert {a["key"]: a["boost"] for a in ac.AWARDS} == EXPECTED_BOOSTS
    assert set(ac.BY_KEY) == set(EXPECTED_BOOSTS)


def test_every_boost_is_in_taste_award_boosts():
    taste = json.loads((ROOT / "data" / "fixtures" / "snapshot" / "taste.json").read_text(encoding="utf-8"))
    for a in ac.AWARDS:
        assert a["boost"] in taste["award_boosts"], a["key"]


def test_default_stage_comes_from_catalog():
    assert ac.DEFAULT_STAGE["hugo"] == "finalist"
    assert ac.DEFAULT_STAGE["booker"] == "shortlist"
    assert set(ac.DEFAULT_STAGE.values()) <= set(ac.STAGES)


@pytest.mark.parametrize(
    "label,expected",
    [
        ("Hugo Award for Best Novel", ("hugo", "Best Novel")),
        ("World Fantasy Award—Novel", ("world-fantasy", "Novel")),
        ("Arthur C. Clarke Award", ("clarke", None)),
        ("International Booker Prize", ("international-booker", None)),
        ("Booker Prize", ("booker", None)),
        ("Edgar Award for Best Novel", None),
    ],
)
def test_match_award(label, expected):
    assert ac.match_award(label) == expected


@pytest.mark.parametrize("today,weeks,expected", SEASON_GOLDEN)
def test_award_season_golden(today, weeks, expected):
    got = [[e["key"], [[v["kind"], v["month"]] for v in e["events"]]] for e in ac.award_season(today, weeks)]
    assert got == expected


def test_award_season_current_month_and_year_wrap():
    assert [e["key"] for e in ac.award_season("2027-11-30", 0)] == ["booker", "national-book"]
    wrap = ac.award_season("2027-12-31", 1)
    assert [e["key"] for e in wrap] == ["bsfa", "pkd", "kitschies"]
    assert wrap[0]["events"][0]["month"] == "2028-01"


def test_award_season_is_pure():
    assert ac.award_season("2026-12-12T23:59:00Z", 8) == ac.award_season("2026-12-12", 8)
    assert ac.award_season("2026-06-01", -3) == ac.award_season("2026-06-01", 0)
