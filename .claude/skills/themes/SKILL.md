---
name: themes
description: Use when changing Perihelion's theme vocabulary (base subgenres and finer child themes), how new themes are proposed, accepted or merged, theme features in the model, or the theme distribution view.
---
# Themes (open, hierarchical vocabulary)

Status: designed, not yet built. The work items are **F1–F6 in `.claude/BACKEND_PLAN.md`**; read that section first, then `.claude/skills/perihelion-backend/SKILL.md`.

## Today
- The vocabulary is the 11 base subgenres (`web/lib/subgenres.ts`, `BASE_TAGS` in `web/lib/model/features.ts`/`model.py`) plus custom themes added in the app (`theme_add` → `taste.tag_weights`, slider 1.25).
- Each tag is one model feature `tag:<key>`; the prior is centred on the mean slider over `BASE_TAGS`, so a new custom tag doesn't move the others (A8b).
- The radar shows the first 8 `tag_weights` entries (`components/taste-radar.tsx`): fixed axes.

## Target design (F)
- Parents = base subgenres; children = finer themes with `parent`. A book with a child theme has both `tag:<parent>` and `theme:<child>` features; `theme:*` prior mean 0, sd 0.15. Adding a theme changes no prediction until evidence arrives (prior mean 0 on a new feature).
- Themes live in `data/themes.json` (status candidate | active | retired). Candidates come from enrichment: Claude free-text themes → embedding clusters with support ≥ 3, cohesion, and distinctness from existing centroids. David accepts/renames/merges/rejects them in the app or by email reply.
- Discovery favours themes and authors with little evidence through Thompson sampling and a frontier slot; explanations name parent → child.
- The distribution view shows parents with their strongest children by posterior mass × support, mean ± sd.

## Invariants (when built)
- Never auto-activate a theme; a candidate needs David's accept.
- Accepting, renaming or merging a theme must replay cleanly: merges map old keys to new in features and in the log.
- TS ⇄ Python parity for theme features (golden fixture).

## Pitfalls
- Don't give child themes their own copy of the parent's evidence (double counting): the child is a deviation from the parent, not a second tag.
- Don't put a theme's prior mean anywhere but 0 without a reason in a comment: that would change predictions on creation.
- Embedding centroids are tied to `data/embedding_basis.json` `id`; a refit invalidates them (re-embed the theme descriptions).
