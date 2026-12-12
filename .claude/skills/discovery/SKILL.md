---
name: discovery
description: Use when changing how Perihelion finds or ranks books the reader doesn't track yet (similarity, Constellation, discovered authors, candidate generation, list ranking, exploration, diversity).
---
# Discovery

## Where
- `web/lib/similarity.ts` — `bookVector` (own tags decayed 0.8^i, author tags +0.35), `cosine`, `nearestNeighbours` (k=7, min 0.15), `tasteVector` (weights centred on their mean), `tasteAlignment`.
- `web/components/book-constellation.tsx` — draws neighbours.
- Visible list sort (workspace `visibleBooks`): rating·20 + match_score, or release date.
- New books come only from the weekly LLM scanner ("Antigravity") writing `data/books.json` with tier `discovered`.

## Limits
- 11 hand tags; 7/28 shipped books share an exact tag set with another → many ties.
- No candidate generation inside the repo; no exploration policy; no diversity control.
- Single user → collaborative filtering impossible on own data (content-based by necessity; Lops et al. 2011).

## Planned direction (Phase 4)
Stage 1 candidates (Python, scanner):
- Award-ballot graph (book–author–ballot from Wikidata + catalogue); personalised PageRank seeded by liked/high-rated books (Haveliwala 2002; Pixie, Eksombatchai et al. 2018). Each candidate carries a reason path.
- Author expansion via `similar_to` and Wikidata P737.
- Forthcoming sweep: publisher catalogues + Open Library, 0–18 months out.
- Dedupe by ISBN / OL work id.
Stage 2 features:
- Synopsis embedding (Sentence-BERT all-MiniLM-L6-v2, 384-d) computed offline on David's machine (Hugging Face is blocked in the cloud sandbox), PCA→16-d stored in the catalogue. Tag repair by embedding similarity to subgenre descriptions.
Stage 3 ranking:
- Relevance = posterior expected rating (preference-model).
- Explore slots by Thompson sampling, seeded per ISO week (Chapelle & Li 2011; Agrawal & Goyal 2013).
- List built with MMR (Carbonell & Goldstein 1998) or calibrated recs (Steck 2018).
- Explanations = top μᵢxᵢ contributions + candidate reason path.
Optional later: item-item similarity from UCSD Goodreads (Wan & McAuley 2018) joined by ISBN.

## Test
Offline prequential replay: nDCG@10, coverage, with bootstrap CIs.
