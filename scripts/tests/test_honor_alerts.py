"""Alert ledger: build_feeds.update_honor_alerts (owned by scanner-feeds; tested here, not edited)."""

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
