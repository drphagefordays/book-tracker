# Frozen data snapshot for tests

A copy of `data/*.json` as of commit 29bfb45 (2026-12-13, before that day's
weekly radar update). Tests that need a realistic catalogue read these files
instead of the live `data/` folder, so the weekly scan can add books, refit
embeddings or change scores without breaking test expectations.

Live `data/` is still checked by the schema tests (`check_dir(data)` in
`scripts/tests/test_schema.py`). To refresh the snapshot, copy the live files
here and update any test expectations that move, in the same commit.
