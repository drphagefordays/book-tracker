"""Alert ledger: build_feeds.update_honor_alerts (owned by scanner-feeds; H9 made it stage-aware, tested here)."""

import copy
import datetime as dt

from award_catalog import merge_honor
from build_feeds import update_honor_alerts

D1 = dt.date(2027, 4, 5)
D2 = dt.date(2027, 4, 12)
D3 = dt.date(2027, 8, 23)


def book(honors, **extra):
    return {"id": "b1", "title": "Ancillary Justice", "author": "Ann Leckie", "honors": honors, **extra}


NOMINEE = {"award": "hugo", "category": "Best Novel", "year": 2027, "result": "nominated", "stage": "finalist",
           "detected": "2027-04-04"}


def test_ledger_is_idempotent_across_runs():
    books = [book([dict(NOMINEE)])]
    ledger: dict = {"schema_version": 1}
    first = update_honor_alerts(books, ledger, D1)
    assert [a["key"] for a in first] == ["b1|hugo|Best Novel|2027|nominated"]
    assert first[0]["alerted"] == "2027-04-05" and first[0]["detected"] == "2027-04-04"
    assert first[0]["headline"] == "Finalist: Ancillary Justice — Hugo Award · Best Novel · 2027"
    snapshot = copy.deepcopy(ledger)
    assert update_honor_alerts(books, ledger, D2) == []
    assert ledger == snapshot


def test_nominee_then_winner_alerts_again():
    honors = [dict(NOMINEE)]
    books = [book(honors)]
    ledger: dict = {}
    update_honor_alerts(books, ledger, D1)
    assert merge_honor(honors, {"award": "hugo", "category": "Best Novel", "year": 2027, "result": "won"},
                       D3.isoformat()) == "upgraded"
    added = update_honor_alerts(books, ledger, D3)
    assert [a["key"] for a in added] == ["b1|hugo|Best Novel|2027|won"]
    assert added[0]["headline"].startswith("Won: ")
    assert added[0]["stage"] is None
    # Newest alert first; the nominee alert is kept as history.
    assert [a["result"] for a in ledger["alerts"]] == ["won", "nominated"]
    assert update_honor_alerts(books, ledger, D3) == []


def test_muted_and_dismissed_books_never_alert():
    ledger: dict = {}
    assert update_honor_alerts([book([dict(NOMINEE)], tier="muted")], ledger, D1) == []
    assert update_honor_alerts([book([dict(NOMINEE)], user_signal="dismissed")], ledger, D1) == []
    assert ledger["alerts"] == []


# --- H9: stage upgrades, year-less duplicates, legacy ledgers -----------------

from award_catalog import honor_alert_aliases, honor_alert_key  # noqa: E402

# Same table as ALERT_KEY_GOLDEN in web/lib/honors.test.ts (TS/Python parity).
ALERT_KEY_GOLDEN = [
    ({"award": "hugo", "category": "Best Novel", "year": 2027, "result": "nominated", "stage": "finalist"},
     "b1|hugo|Best Novel|2027|nominated",
     ["b1|hugo|Best Novel|2027|nominated", "b1|hugo|Best Novel||nominated"]),
    ({"award": "booker", "year": 2027, "result": "nominated", "stage": "longlist"},
     "b1|booker||2027|nominated|longlist",
     ["b1|booker||2027|nominated|longlist", "b1|booker||2027|nominated",
      "b1|booker|||nominated|longlist", "b1|booker|||nominated"]),
    ({"award": "hugo", "result": "won"}, "b1|hugo|||won", ["b1|hugo|||won"]),
]


def test_alert_key_golden():
    for honor, key, aliases in ALERT_KEY_GOLDEN:
        assert honor_alert_key("b1", honor) == key
        assert honor_alert_aliases("b1", honor) == aliases


LONGLIST = {"award": "booker", "year": 2027, "result": "nominated", "stage": "longlist", "detected": "2027-07-30"}


def test_longlist_to_shortlist_alerts_again():
    honors = [dict(LONGLIST)]
    books = [book(honors)]
    ledger: dict = {}
    first = update_honor_alerts(books, ledger, D1)
    assert [a["key"] for a in first] == ["b1|booker||2027|nominated|longlist"]
    assert merge_honor(honors, {"award": "booker", "year": 2027, "result": "nominated", "stage": "shortlist"},
                       "2027-09-20") == "upgraded"
    added = update_honor_alerts(books, ledger, D3)
    assert [a["key"] for a in added] == ["b1|booker||2027|nominated"]
    assert added[0]["headline"].startswith("Shortlist: ")
    assert update_honor_alerts(books, ledger, D3) == []


def test_legacy_longlist_ledger_is_migrated_not_realerted():
    # Ledger written before honor_alert_key: the longlist alert sits under the stage-less key.
    ledger = {"alerts": [{"key": "b1|booker||2027|nominated", "result": "nominated", "stage": "longlist",
                          "alerted": "2027-07-30"}]}
    honors = [dict(LONGLIST)]
    assert update_honor_alerts([book(honors)], ledger, D1) == []
    assert ledger["alerts"][0]["key"] == "b1|booker||2027|nominated|longlist"
    merge_honor(honors, {"award": "booker", "year": 2027, "result": "nominated", "stage": "shortlist"}, "2027-09-20")
    assert [a["key"] for a in update_honor_alerts([book(honors)], ledger, D3)] == ["b1|booker||2027|nominated"]


def test_year_filled_later_does_not_realert():
    honors = [{"award": "locus", "category": "Best Science Fiction Novel", "result": "nominated", "stage": "finalist"}]
    ledger: dict = {}
    assert len(update_honor_alerts([book(honors)], ledger, D1)) == 1
    assert merge_honor(honors, {"award": "locus", "category": "Best Science Fiction Novel", "year": 2027,
                                "result": "nominated", "stage": "finalist"}, D2.isoformat()) == "updated"
    assert honors[0]["year"] == 2027 and len(honors) == 1
    assert update_honor_alerts([book(honors)], ledger, D2) == []


def test_merge_yearless_into_dated_record():
    honors = [{"award": "hugo", "category": "Best Novel", "year": 2027, "result": "nominated", "stage": "finalist",
               "detected": "2027-04-04"}]
    yearless = {"award": "hugo", "category": "best novel", "year": None, "result": "nominated", "stage": "finalist",
                "source": "https://www.wikidata.org/"}
    assert merge_honor(honors, dict(yearless), D2.isoformat()) == "updated"  # filled the source
    assert merge_honor(honors, dict(yearless), D2.isoformat()) == "same"
    assert len(honors) == 1 and honors[0]["year"] == 2027 and honors[0]["detected"] == "2027-04-04"
    # A year-less win upgrades the dated nomination and keeps its year.
    assert merge_honor(honors, {**yearless, "result": "won", "stage": None}, D3.isoformat()) == "upgraded"
    assert honors[0]["result"] == "won" and honors[0]["year"] == 2027 and "stage" not in honors[0]
    # Another year is another honor.
    assert merge_honor(honors, {"award": "hugo", "category": "Best Novel", "year": 2028, "result": "nominated"},
                       D3.isoformat()) == "added"
    assert len(honors) == 2
