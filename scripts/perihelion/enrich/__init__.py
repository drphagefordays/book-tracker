"""Weekly enrichment: embeddings, Claude enrichment and candidate generation.

Orchestrated by scripts/enrich.py. Every module here is importable with the
standard library alone; `anthropic`, `sentence-transformers` and `numpy` are
optional and imported lazily, with a fallback when missing.
"""
