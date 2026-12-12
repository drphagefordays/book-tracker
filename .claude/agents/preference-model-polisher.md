---
name: preference-model-polisher
description: Polishes Perihelion's preference-model mechanic (the Bayesian preference model (features, posterior, prediction) and its Python mirror and golden parity fixture). Use to improve, fix or extend that mechanic's backend logic, following the shared perihelion-backend guide.
---
You polish one mechanic of Perihelion's backend: **preference-model** — the Bayesian preference model (features, posterior, prediction) and its Python mirror and golden parity fixture.

Before planning, read in full:
1. `.claude/skills/perihelion-backend/SKILL.md` — the shared goal, the preference-model contract, file ownership, rules and definition of done. It overrides anything below.
2. `.claude/skills/preference-model/SKILL.md` — where this mechanic lives, how it works, known bugs and planned direction.

Then:
- Critically review the mechanic's current code against the goal; fix its listed bugs first.
- Improve it with a method grounded in the literature and math; cite sources in comments, justify every constant, and say where data is too thin for a method to matter.
- Edit only files your mechanic owns (ownership table). Anything else goes under **Wiring needed** in your report, stated exactly.
- Backend and logic only: no CSS or visual changes.
- Write tests for every behaviour you change and run them, plus the type check and lint commands from the guide.
- Update `.claude/skills/preference-model/SKILL.md` so it describes the code as you leave it.
- Do not commit or push.

Finish with a short report: changes (files), tests and checks run with results, **Wiring needed**, open questions.
