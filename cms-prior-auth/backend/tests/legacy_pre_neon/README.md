These tests were written against MongoDB seeding (direct `db[...]` access) and are NOT run (see `collect_ignore` in `tests/conftest.py`).
Many already failed before the Neon migration (missing seed datasets, no LLM key, removed mock providers).
Their intent should be ported to the Neon repositories / `neon` fixture, as `test_pg_repo.py`, `test_catalog.py` and `test_neon_pipeline.py` do.
