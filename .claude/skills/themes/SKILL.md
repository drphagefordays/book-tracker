---
name: themes
description: Use when changing Perihelion's theme vocabulary (base subgenres and finer child themes), how new themes are proposed, accepted or merged, theme features in the model, or the theme distribution view.
---
# Themes (open, hierarchical vocabulary)

Plan items F1–F6 in `.claude/BACKEND_PLAN.md` (F1–F6 built, pending merge; F6 UI = I10).
Read `.claude/skills/perihelion-backend/SKILL.md` first.

## Where
- `data/themes.json` (catalogue): `{schema_version: 2, updated_at, themes: [ThemeEntry]}`. Entry: `key` (stable slug), `label`,
  `parent` (a tag_weights key or null), `description?`, `aliases?`, `status: candidate|active|retired`, `added`, `support?`,
  `feature?: theme|tag`, `merged_into?`, `source?: enrichment|migration|app`, `cohesion?`, `nearest?`, `nearest_cos?`,
  `examples?` (book ids), `centroid?` + `centroid_basis_id?` (basis coordinates). Types in `web/lib/types.ts`
  (`ThemeEntry`, `ThemesData`, `ThemeDecisionRecord`, `BookRecord.theme_probs`, `LlmProfile.themes`).
  Validated by `schema.ts`/`schema.py` (kind `themes`, optional in `check_dir`); loaded by `lib/data.ts` → `RadarData.themesData`.
- `web/lib/model/themes.ts` (mirror: `scripts/perihelion/model.py` "themes.ts" section): `resolveThemes`, `themeDecisionEntry`,
  `findTheme`, `coOccurrenceParent`, `normLabel`, `themeKey`, `themeFeatureKeys`, `THEME_ACTIONS`.
- Model: `features.ts` (`theme:<key>` features, `themeValue`, `FeatureSpace.themes/themeSources`), `posterior.ts`
  (`PRIOR_SD.theme` 0.15, `ModelInputs.themes`, `Model.themes`, `themeView`).
- Decisions: `web/lib/signals.ts` `recordThemeDecision(state, args, today, themesData)`; email reply `theme …` in
  `scripts/perihelion/feeds.py` (`apply_feedback_command(..., themes_data)`), wired in `scripts/build_feeds.py`.
- Candidates: `scripts/perihelion/enrich/themes.py` (`collect_items`, `average_linkage`, `cohesion`, `propose`,
  `assign_theme_probs`), Claude's free-text themes in `enrich/claude.py` (`validate_themes`, PROMPT_VERSION `2026-12-12.2`),
  step 2b of `scripts/enrich.py`.
- Discovery (F5): `web/lib/discovery.ts` `frontierElements`, `frontierSlots`, `buildList` frontier slot, theme-aware `explain`;
  brief `frontier` + `theme_candidates` in `scripts/perihelion/scan_brief.py`.
- Distribution (F6 data): `web/lib/themes.ts` `themeDistribution(model, themes, n, {taste?, childrenPerParent?})` → `ThemeAxis[]`.
- App (I10): workspace `themeAxes = themeDistribution(model, model.themes ?? [], 8, {taste: tasteData})` → `TasteRadar axes`
  (Taste drawer and the live drift radar; `components/taste-radar.tsx`: ± 1 sd band as an even-odd ring, children drawn on the
  spoke and listed on hover/focus, frontier axes hollow with dashed spokes; without `axes` it falls back to 8 tag_weights).
  Drift replay keeps the axes and swaps in each frame's tag weight (sd 0). `components/theme-candidates.tsx` (`ThemeCandidates`,
  in the Taste drawer under the radar) lists `model.themes` with status candidate (label, parent, support, description) with
  Accept / Reject / Rename (inline input) / Merge (select of non-retired themes + subgenres); the workspace's
  `handleThemeDecision` calls `recordThemeDecision(signalState(), args, today, themesData)`, commits with `applySignal`,
  toasts the reason on a no-op and offers Undo (`restoreState(r.undo)`).

## How it works
- **Source of truth.** themes.json is the catalogue (what enrichment proposes; scripts write it). The reader's decisions
  are `theme-accept|reject|rename|merge` entries in `taste.feedback_history` with a `theme` record
  (`{decision, key, label?, into?, parent?}`). `resolveThemes(file, taste, books, authors)` = file entries + migrated custom
  tags, then decisions replayed oldest first (same day: lower log index = newer, applied last). It is a pure function, so a
  decision syncs and replays like any event; `buildModel` calls it (`inputs.themes`), Python `build_model(themes=)`.
- **Hierarchical features (F2).** An active theme with `feature: "theme"` is a feature `theme:<key>` (after the tags), value
  `max clamp01(theme_probs[k])` over the key and the keys merged into it. The book keeps its own `tag:<parent>` value. Prior
  mean 0, sd 0.15 (`PRIOR_SD.theme`, justified there: Gelman & Hill 2007 shrinkage, within-parent spread < between-subgenre
  0.25). So a child = parent + deviation δ learned only from books carrying it.
- **Migration (F1).** tag_weights keys outside `BASE_TAGS` (old `theme_add` themes) resolve to `feature: "tag"`, `status:
  active`, `source: migration`, parent = `coOccurrenceParent` (largest Σ x_child·x_base over hand tags; Heymann &
  Garcia-Molina 2006). They keep `tag:<key>` and the slider prior, so no prediction changes; the parent is grouping only.
  `enrich.py` writes them into themes.json; until then they are synthesised on the fly. A file entry whose key is a tag is
  tag-backed too; entries keyed by a base tag are dropped.
- **Decisions (F4).** accept (optional parent override), reject, rename (label only; old label becomes an alias), merge
  (from → retired + `merged_into`; target gains aliases and `merged_from`; merging an active theme into a candidate activates
  it; `into` may be a base subgenre). Tag-backed themes ignore reject/merge (remove the slider instead). `themeDecisionEntry`
  returns `{entry | null, reason}`; app and email give identical entries (golden `themed.decisions`). Email:
  `theme accept <t> [under <subgenre>]`, `theme reject <t>`, `theme rename <t> to <label>`, `theme merge <t> into <t|subgenre>`
  (theme by key, label or alias; subgenre by key or label).
- **Candidates (F3).** Claude returns `themes: [{label, description, confidence}]` per book (3–8, lenient validation:
  bad items dropped, missing = []). `propose`: labels with confidence ≥ 0.5 → items → embedded ("label. description") with the
  basis' encoder in its full space → average-linkage (NN-chain, exact UPGMA, deterministic) cut at `LINK_COS` (st 0.60 /
  hashed 0.35) → candidate if ≥ 3 distinct books, cohesion ≥ `COHESION_MIN`, and centroid cosine to every known theme (any
  status) and base subgenre < `DISTINCT_MAX` (st 0.75 / hashed 0.50), with an exact normalised-name match counting as 1.0.
  A match with an existing candidate refreshes its support/examples/aliases; a match with an active/retired theme or a
  subgenre drops the cluster. Parent = base tag with the largest Σ tag_values over its books. `assign_theme_probs` writes
  `theme_probs` for every non-retired child theme (label/alias match or cosine ≥ `ASSIGN_COS`), so an accept works at once.
- **Frontier (F5).** `frontierElements`: active child themes on a book (value ≥ 0.5) with < 3 rated books carrying them, then its
  author if < 3 of their books are rated. `frontierSlots`: batch Thompson over candidates with an element, seed
  `frontier:<week>`. `buildList` closes with `FRONTIER_SLOTS = 1` slot (last free position; explore stays at
  `explorePositions`). Text: "new theme for you: X, because you like P" only when μ_P > 0, else "(a kind of P)";
  ranked explanations rewrite a positive parent reason as "<child>, because you like <parent>". Brief `frontier`: themes
  (probe bias + parent + theme) and tracked authors with < 3 rated, ranked by the brief's weekly draw; `theme_candidates`
  lists candidates with support, cohesion, nearest and examples, plus the reply syntax.
- **Distribution (F6 data).** Parents (tags that are not active children, plus parentless child-feature themes) with up to
  3 active children. Slider scale: parent w̄ + μ/0.5; child w̄ + (μ_p + μ_c)/0.5, sd √(Σpp+Σcc+2Σpc)/0.5; clamped 0.2–2.
  `support` = catalogue books with value ≥ 0.5, `rated` = rated ones, `score` = weight × support (sort desc, then weight,
  then key), `frontier` = rated < 3.

## Invariants
- Never auto-activate: enrichment writes `candidate` only; status changes come from the log (or a hand edit).
- Adding an active theme changes no posterior mean (so no predicted rating) until a book carrying it is observed; books
  without it keep sd and pLike exactly; books with it get a wider sd (tested TS + Python).
- Migrating custom themes changes no feature and no prediction (tested).
- Merges map keys: theme_probs of merged keys count for the target in features, the saved-posterior path included
  (`feeds._saved_space` takes `theme_sources` from the replay).
- TS ⇄ Python parity: `data/fixtures/model_golden.json` `themed` (resolution, features, posterior, theme_view, fingerprint,
  decision entries); `score_books_ts.json` case `golden_themed`.
- Deterministic: clustering and every sort are tie-broken by index/key; Thompson draws seeded per ISO week.

## Tests
- `cd web && npx vitest run lib/model/themes.test.ts lib/themes.test.ts lib/model/golden.test.ts lib/discovery.test.ts lib/signals.test.ts lib/merge.test.ts`
- `python3 -m pytest scripts/tests/test_themes.py scripts/tests/test_model_parity.py scripts/tests/test_feeds_scoring.py -q`
- Regenerate after model changes: `cd web && UPDATE_GOLDEN=1 npx vitest run lib/model/golden.test.ts && npx vite-node ../scripts/tests/fixtures/gen_score_books_ts.ts`;
  schema cases: `npx vite-node ../scripts/tests/fixtures/gen_schema_cases.ts`.

## Pitfalls
- Don't give child themes a copy of the parent's evidence (double counting) and don't lift the parent's feature value from
  theme_probs: that would re-score books the moment a theme is accepted.
- Don't put a theme's prior mean anywhere but 0; don't change `PRIOR_SD.theme` without the thin-data note (one rating moves δ
  by ~3% of its residual).
- Keep keys stable: renames change `label` only. Never reuse a retired key for a new theme (`propose` suffixes `-2`).
- Theme centroids are re-embedded each run from label/description/aliases; stored `centroid` is basis-bound
  (`centroid_basis_id`) and informational only.
- `feedbackKey` (merge.ts) includes the theme record so two same-day renames are two events.
- Hashed TF-IDF fallback is lexical: plurals and synonyms do not cluster. Use sentence-transformers for real runs.

## Open items
- F6 UI built (I10, pending merge). Accept uses the candidate's own parent (no parent override in the UI yet).
- Wiring: workspace passes `themes: themesData` into `modelInputs` (done); `themes: model.themes` into discovery calls once C11 shows them.
- Thresholds (LINK/COHESION/DISTINCT/ASSIGN) are judgement calls; tune from David's first accept/reject decisions.
- Causal evaluation (`asof.ts`) uses today's vocabulary and theme_probs (no history of either).
- The app's `theme_add` still creates tag-backed custom themes; an "add child theme" action (feature theme, with parent)
  could replace it.
