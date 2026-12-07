(() => {
  const LOCAL_STATE_KEY = "perihelion_local_state_v1";

  const TASTE_MATCHUPS = [
    {
      id: "vs-1",
      prompt: "Which reading orbit pulls you harder right now?",
      a: {
        title: "Deep-Time Megastructure & Hard Physics",
        subtitle: "Alastair Reynolds · Stephen Baxter · Greg Egan",
        desc: "Relativistic travel, cosmic timescales, rigorous orbital mechanics, and vast alien artifacts.",
        tags: ["hard-sf", "cosmology", "space-opera"]
      },
      b: {
        title: "Imperial Diplomacy & Linguistic Intrigue",
        subtitle: "Arkady Martine · Ann Leckie · Malka Older",
        desc: "Cultural collision, political maneuvering, memory implants, and sharp institutional worldbuilding.",
        tags: ["political-imperial-sf", "space-opera"]
      }
    },
    {
      id: "vs-2",
      prompt: "Pick your preferred first-contact vibe:",
      a: {
        title: "Radical Alien Cognition & Uplift",
        subtitle: "Adrian Tchaikovsky · Peter Watts · Ray Nayler",
        desc: "Truly non-human minds, evolutionary puzzles, octopus/spider intelligences, and eerie biology.",
        tags: ["alien-biology-uplift", "first-contact", "hard-sf"]
      },
      b: {
        title: "Humanist & Found-Family Exploration",
        subtitle: "Becky Chambers · Martha Wells · John Scalzi",
        desc: "Warm character chemistry, wry humor, hopeful futures, and thoughtful everyday life in space.",
        tags: ["cozy-humanist-sf", "first-contact"]
      }
    },
    {
      id: "vs-3",
      prompt: "Near-future horizon — which tension grabs you more?",
      a: {
        title: "Climate, Terraforming & Planetary Systems",
        subtitle: "Kim Stanley Robinson · Paolo Bacigalupi · Ian McDonald",
        desc: "Ecological resilience, lunar/Martian politics, economics, and long-arc civilization building.",
        tags: ["climate-sf", "near-future-tech"]
      },
      b: {
        title: "Post-Human AI & Infosec Thrillers",
        subtitle: "Neal Stephenson · Cory Doctorow · Peter F. Hamilton",
        desc: "Autonomous ship minds, digital rights, high-stakes tech espionage, and synthetic personhood.",
        tags: ["post-human-ai", "near-future-tech"]
      }
    },
    {
      id: "vs-4",
      prompt: "Grand scale vs. tight-focus survival:",
      a: {
        title: "Widescreen Interstellar Space Opera",
        subtitle: "Peter F. Hamilton · James S. A. Corey · Christopher Ruocchio",
        desc: "Multi-POV star empires, ancient alien gates, high-stakes fleet tactics, and sweeping arcs.",
        tags: ["space-opera", "cosmology"]
      },
      b: {
        title: "Problem-Solving Survival & Speculative Ideas",
        subtitle: "Andy Weir · Ted Chiang · Neal Stephenson",
        desc: "Ingenious engineering puzzles, sharp philosophical premises, and crisp scientific rigor.",
        tags: ["hard-sf", "speculative-history"]
      }
    }
  ];

  const state = {
    authorsData: null,
    tasteData: null,
    booksData: null,
    runsData: null,
    originalSnapshots: null,
    dirty: false,
    releaseFilter: "all",
    releaseSort: "date",
    releaseSearch: "",
    authorTierFilter: "all",
    authorSearch: "",
    justBoostedId: null,
    cal: {
      collapsed: false,
      mode: "triage", // "triage" | "matchup"
      queue: [],
      index: 0,
      deltas: {},
      decisions: [],
      promoteOffer: null
    },
    geminiLoading: false,
    geminiResults: null
  };

  function slugify(str) {
    return (str || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
  }

  function domainFromUrl(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  }

  function daysUntil(isoDate) {
    if (!isoDate || isoDate.length < 10) return null;
    const target = new Date(isoDate + "T00:00:00");
    if (Number.isNaN(target.getTime())) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((target - today) / 86400000);
  }

  function formatCountdown(days, isoDate) {
    if (days === null) return isoDate ? `Expected ${isoDate}` : "Date TBA";
    if (days < 0) return `Released ${isoDate}`;
    if (days === 0) return "Out Today";
    if (days === 1) return "Tomorrow";
    if (days <= 7) return `In ${days} days · Launch Week`;
    return `In ${days} days · ${isoDate}`;
  }

  function scoreBook(book) {
    const authors = state.authorsData.authors;
    const taste = state.tasteData;
    const aid = book.author_id || slugify(book.author);
    const author = authors.find(a => a.id === aid || a.name.toLowerCase() === (book.author || "").toLowerCase());
    const tier = author ? author.tier : (book.tier || "discovered");

    if (tier === "muted") {
      return { score: 0, tier: "muted", days: daysUntil(book.release_date), triggers: false, matchedTags: [], breakdown: { muted: 0 } };
    }

    const tierBase = Number((taste.tier_base_scores || {})[tier] ?? 34);
    const affinity = author ? Number(author.affinity || 3) : 3;
    const affinityBonus = Math.max(0, affinity - 3) * 3;

    const tagSet = new Set([...(book.tags || []), ...(author ? author.tags || [] : [])]);
    const tagWeights = taste.tag_weights || {};
    let tagPts = 0;
    const matchedTags = [];
    for (const t of [...tagSet].sort()) {
      if (tagWeights[t]) {
        tagPts += Number(tagWeights[t].weight || 1) * 5;
        matchedTags.push(t);
      }
    }
    const tagScore = Math.min(24, Math.round(tagPts * 10) / 10);

    let awardScore = 0;
    for (const aw of book.awards || []) {
      for (const [k, v] of Object.entries(taste.award_boosts || {})) {
        if (aw.toLowerCase().includes(k.toLowerCase())) awardScore = Math.max(awardScore, Number(v));
      }
    }

    let imprintScore = 0;
    const imp = (book.imprint || "").toLowerCase();
    for (const [k, v] of Object.entries(taste.imprint_boosts || {})) {
      if (imp.includes(k.toLowerCase())) imprintScore = Math.max(imprintScore, Number(v));
    }

    const d = daysUntil(book.release_date);
    const launchBonus = d !== null && d >= 0 && d <= 7 ? Number(taste.launch_week_boost || 6) : 0;
    const feedbackBonus = book.user_signal === "liked" ? 8 : (book.user_signal === "dismissed" ? -30 : 0);

    const score = Math.max(0, Math.min(100, Math.round(
      tierBase + affinityBonus + tagScore + awardScore + imprintScore + launchBonus + feedbackBonus
    )));
    const threshold = Number(taste.email_threshold || 85);
    return {
      score,
      tier,
      days: d,
      triggers: tier === "core" || score >= threshold,
      matchedTags,
      breakdown: { tierBase, affinityBonus, tagScore, awardScore, imprintScore, launchBonus, feedbackBonus }
    };
  }

  function getActiveBooks(includeDismissed = false) {
    if (!state.booksData) return [];
    return (state.booksData.books || []).map(b => {
      const s = scoreBook(b);
      return { ...b, match_score: s.score, tier: s.tier, days_until_release: s.days, triggers_email: s.triggers, matched_tags: s.matchedTags, breakdown: s.breakdown };
    }).filter(b => b.tier !== "muted" && (includeDismissed || b.user_signal !== "dismissed"));
  }

  function persistLocalOverlay() {
    try {
      localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify({
        saved_at: new Date().toISOString(),
        authorsData: state.authorsData,
        tasteData: state.tasteData,
        booksData: state.booksData
      }));
    } catch {
      // Ignore storage quota errors
    }
  }

  function updateDiscoveryFocus() {
    const top3 = Object.entries(state.tasteData.tag_weights || {})
      .sort((a, b) => b[1].weight - a[1].weight)
      .slice(0, 3)
      .map(([k]) => k);
    state.tasteData.discovery_focus = top3;
  }

  function nudgeTags(tags, delta) {
    const applied = [];
    const tagWeights = state.tasteData.tag_weights || {};
    for (const tag of (tags || []).slice(0, 3)) {
      if (tagWeights[tag]) {
        const prev = Number(tagWeights[tag].weight);
        const next = Math.round(Math.max(0.2, Math.min(2.0, prev + delta)) * 100) / 100;
        if (next !== prev) {
          tagWeights[tag].weight = next;
          applied.push({ tag, label: tagWeights[tag].label, delta: Math.round((next - prev) * 100) / 100 });
        }
      }
    }
    updateDiscoveryFocus();
    return applied;
  }

  function logFeedback(action, target, note) {
    state.tasteData.feedback_history = state.tasteData.feedback_history || [];
    state.tasteData.feedback_history.unshift({
      date: new Date().toISOString().slice(0, 10),
      action,
      target,
      note
    });
  }

  function markDirty(msg) {
    state.dirty = true;
    persistLocalOverlay();
    document.getElementById("dirtySummary").textContent = (msg || "Saved locally.") + " Commit to GitHub to sync with Tuesday's scan.";
    document.getElementById("dirtyBanner").classList.remove("hidden");
  }

  function showToast(msg, undoFn) {
    const el = document.getElementById("toast");
    el.innerHTML = `<span>${escapeHtml(msg)}</span>`;
    if (undoFn) {
      const btn = document.createElement("button");
      btn.className = "btn btn-amber btn-sm";
      btn.textContent = "Undo";
      btn.addEventListener("click", () => {
        undoFn();
        el.classList.add("hidden");
      });
      el.appendChild(btn);
    }
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), undoFn ? 5200 : 3400);
  }

  async function loadAll() {
    const [authors, taste, books, runs] = await Promise.all([
      fetch("data/authors.json").then(r => r.json()),
      fetch("data/taste.json").then(r => r.json()),
      fetch("data/books.json").then(r => r.json()),
      fetch("data/runs.json").then(r => r.json())
    ]);
    state.originalSnapshots = {
      authors: JSON.stringify(authors),
      taste: JSON.stringify(taste),
      books: JSON.stringify(books)
    };
    state.runsData = runs;

    // Restore local calibration overlay if newer than repo data
    let restored = false;
    try {
      const saved = JSON.parse(localStorage.getItem(LOCAL_STATE_KEY) || "null");
      if (saved && saved.authorsData && saved.tasteData && saved.booksData) {
        state.authorsData = saved.authorsData;
        state.tasteData = saved.tasteData;
        // Merge any brand-new repo books into saved books
        const savedIds = new Set((saved.booksData.books || []).map(b => b.id));
        const mergedBooks = [...(saved.booksData.books || [])];
        for (const rb of books.books || []) {
          if (!savedIds.has(rb.id)) mergedBooks.push(rb);
        }
        state.booksData = { ...saved.booksData, books: mergedBooks };
        restored = true;
      }
    } catch {
      restored = false;
    }

    if (!restored) {
      state.authorsData = authors;
      state.tasteData = taste;
      state.booksData = books;
    } else {
      state.dirty = true;
      document.getElementById("dirtySummary").textContent = "Local calibration restored from this browser. Commit to GitHub anytime to sync.";
      document.getElementById("dirtyBanner").classList.remove("hidden");
    }

    initCalibrationRound();
    renderAll();
  }

  /* ==================== INLINE HYBRID CALIBRATION DECK ==================== */
  function initCalibrationRound(preferredMode) {
    const unrated = getActiveBooks().filter(b => !b.user_signal);
    const mode = preferredMode || (unrated.length > 0 ? "triage" : "matchup");

    if (mode === "triage" && unrated.length > 0) {
      unrated.sort((a, b) => {
        const prio = { watchlist: 0, discovered: 1, core: 2 };
        return (prio[a.tier] ?? 3) - (prio[b.tier] ?? 3) || b.match_score - a.match_score;
      });
      state.cal = {
        ...state.cal,
        mode: "triage",
        queue: unrated.slice(0, 3),
        index: 0,
        deltas: {},
        decisions: [],
        promoteOffer: null
      };
    } else {
      // Shuffle matchups for variety
      const shuffled = [...TASTE_MATCHUPS].sort(() => Math.random() - 0.5).slice(0, 3);
      state.cal = {
        ...state.cal,
        mode: "matchup",
        queue: shuffled,
        index: 0,
        deltas: {},
        decisions: [],
        promoteOffer: null
      };
    }
  }

  function renderCalibrationDeck() {
    const deck = document.getElementById("calibrationDeck");
    if (state.cal.collapsed) {
      deck.classList.add("hidden");
      return;
    }
    deck.classList.remove("hidden");

    const q = state.cal;
    const badge = document.getElementById("calModeBadge");
    const switchBtn = document.getElementById("calSwitchModeBtn");
    const progressText = document.getElementById("calProgressText");
    const progressFill = document.getElementById("calProgressFill");
    const body = document.getElementById("calBody");

    badge.textContent = q.mode === "triage" ? "UPCOMING TRIAGE" : "A VS. B MATCHUPS";
    badge.className = `badge ${q.mode === "triage" ? "badge-watchlist" : "badge-discovered"}`;
    switchBtn.textContent = q.mode === "triage" ? "Switch to A vs. B" : "Switch to Book Triage";

    // Round complete summary
    if (q.index >= q.queue.length) {
      progressText.textContent = "ROUND COMPLETE";
      progressFill.style.width = "100%";
      const deltaEntries = Object.entries(q.deltas).filter(([, v]) => Math.abs(v) > 0.001);
      const focusLabels = (state.tasteData.discovery_focus || []).map(t => state.tasteData.tag_weights[t]?.label || t);
      body.innerHTML = `
        <div class="quiz-book-box" style="margin:0">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
            <div>
              <div class="mono-label emerald">CALIBRATION APPLIED LIVE</div>
              <div style="font-size:15px;font-weight:600;margin-top:2px">Your Taste Engine, Orbital Radar &amp; Tuesday Discovery Focus are updated.</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button id="calNextRoundBtn" class="btn btn-ghost btn-sm">Next 3 Cards</button>
              <button id="calSyncNowBtn" class="btn btn-amber btn-sm">Commit Calibration for Tuesday's Scan</button>
            </div>
          </div>
          ${deltaEntries.length ? `
            <div class="quiz-summary-deltas">
              ${deltaEntries.map(([tag, val]) => {
                const label = state.tasteData.tag_weights[tag]?.label || tag;
                return `<span class="chip ${val > 0 ? "amber-chip" : ""}">${escapeHtml(label)} ${val > 0 ? "+" : ""}${val.toFixed(2)}×</span>`;
              }).join("")}
            </div>
          ` : ""}
          <div class="hint">Tuesday's Antigravity Discovery Focus: <strong>${escapeHtml(focusLabels.join(" · "))}</strong></div>
        </div>
      `;
      document.getElementById("calNextRoundBtn").addEventListener("click", () => {
        initCalibrationRound();
        renderCalibrationDeck();
      });
      document.getElementById("calSyncNowBtn").addEventListener("click", commitAllToGithub);
      return;
    }

    const pct = Math.round(((q.index + 1) / q.queue.length) * 100);
    progressFill.style.width = `${pct}%`;
    progressText.textContent = `CARD ${q.index + 1} OF ${q.queue.length}`;

    if (q.mode === "triage") {
      const b = q.queue[q.index];
      const sourceLabel = b.source_name || b.imprint || domainFromUrl(b.url) || "Announcement";
      body.innerHTML = `
        <div class="cal-triage-row">
          <div class="quiz-book-box" style="margin:0">
            <div class="book-eyebrow">
              <div class="book-eyebrow-left">
                <span class="badge badge-${b.tier}">${b.tier}</span>
                <span class="countdown-tag">${escapeHtml(formatCountdown(b.days_until_release, b.release_date))}</span>
              </div>
              <span class="mono-label amber">${b.match_score}/100 MATCH</span>
            </div>
            <div>
              <div class="book-author">${escapeHtml(b.author)}</div>
              <h3 class="book-title" style="font-size:23px">${escapeHtml(b.title)}</h3>
            </div>
            <p class="book-synopsis">${escapeHtml(b.synopsis || "")}</p>
            <div class="chip-row" style="margin-top:0">
              ${(b.matched_tags || []).map(t => `<span class="chip">${escapeHtml(t)}</span>`).join("")}
              <span class="chip">${escapeHtml(sourceLabel)}</span>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;justify-content:space-between;gap:8px">
            <button class="quiz-choice must" data-triage="must">
              <span class="quiz-choice-title">★ Must Read (Key 3)</span>
              <span class="quiz-choice-sub">+8 Match · +0.06× subgenre boost</span>
            </button>
            <button class="quiz-choice radar" data-triage="radar">
              <span class="quiz-choice-title">◎ Keep on Radar (Key 2)</span>
              <span class="quiz-choice-sub">Keep neutral &amp; tracked</span>
            </button>
            <button class="quiz-choice pass" data-triage="pass">
              <span class="quiz-choice-title">✕ Pass (Key 1)</span>
              <span class="quiz-choice-sub">Dismiss · -0.04× narrow tags</span>
            </button>
          </div>
        </div>
        ${q.promoteOffer ? `
          <div class="source-strip" style="border-color:rgba(245,185,66,0.45)">
            <span>You flagged <strong>${escapeHtml(q.promoteOffer.author)}</strong> as Must Read — promote them to Core Favorites?</span>
            <button id="calPromoteBtn" class="btn btn-amber btn-sm">Promote ${escapeHtml(q.promoteOffer.author)}</button>
          </div>
        ` : ""}
      `;
      body.querySelectorAll("[data-triage]").forEach(btn => {
        btn.addEventListener("click", () => applyTriageChoice(btn.dataset.triage));
      });
      document.getElementById("calPromoteBtn")?.addEventListener("click", () => {
        promoteOrAddAuthor(q.promoteOffer.author, "core", q.promoteOffer.tags);
        q.promoteOffer = null;
        renderAll();
      });
    } else {
      const m = q.queue[q.index];
      body.innerHTML = `
        <div class="mono-muted">${escapeHtml(m.prompt)} (Keys 1 / 2)</div>
        <div class="cal-vs-grid">
          <button class="vs-card" data-vs="a">
            <span class="mono-label amber">OPTION A</span>
            <strong style="font-size:16px">${escapeHtml(m.a.title)}</strong>
            <div class="author-works">${escapeHtml(m.a.subtitle)}</div>
            <p class="book-synopsis">${escapeHtml(m.a.desc)}</p>
            <div class="chip-row" style="margin-top:auto">${m.a.tags.map(t => `<span class="chip">${t}</span>`).join("")}</div>
          </button>
          <div class="vs-divider">VS</div>
          <button class="vs-card" data-vs="b">
            <span class="mono-label cyan">OPTION B</span>
            <strong style="font-size:16px">${escapeHtml(m.b.title)}</strong>
            <div class="author-works">${escapeHtml(m.b.subtitle)}</div>
            <p class="book-synopsis">${escapeHtml(m.b.desc)}</p>
            <div class="chip-row" style="margin-top:auto">${m.b.tags.map(t => `<span class="chip">${t}</span>`).join("")}</div>
          </button>
        </div>
      `;
      body.querySelectorAll("[data-vs]").forEach(btn => {
        btn.addEventListener("click", () => applyMatchupChoice(btn.dataset.vs));
      });
    }
  }

  function applyTriageChoice(choice) {
    const q = state.cal;
    const b = q.queue[q.index];
    if (!b) return;
    const raw = (state.booksData.books || []).find(x => x.id === b.id);
    let applied = [];
    q.promoteOffer = null;

    if (choice === "must") {
      if (raw) raw.user_signal = "liked";
      applied = nudgeTags(b.matched_tags || b.tags, 0.06);
      logFeedback("calibrate-must", b.title, `Must Read "${b.title}" (+0.06× tags)`);
      if (b.tier !== "core") {
        q.promoteOffer = { author: b.author, tags: b.matched_tags || b.tags };
      }
    } else if (choice === "pass") {
      if (raw) raw.user_signal = "dismissed";
      applied = nudgeTags(b.matched_tags || b.tags, -0.04);
      logFeedback("calibrate-pass", b.title, `Passed on "${b.title}" (-0.04× tags)`);
    } else {
      if (raw) raw.user_signal = "seen";
    }

    for (const item of applied) {
      q.deltas[item.tag] = Math.round(((q.deltas[item.tag] || 0) + item.delta) * 100) / 100;
    }
    q.decisions.push({ title: b.title, choice });
    q.index += 1;
    markDirty(`Calibrated "${b.title}".`);
    renderAll();
  }

  function applyMatchupChoice(side) {
    const q = state.cal;
    const m = q.queue[q.index];
    if (!m) return;
    const winner = side === "a" ? m.a : m.b;
    const loser = side === "a" ? m.b : m.a;
    const boosted = nudgeTags(winner.tags, 0.07);
    const softened = nudgeTags(loser.tags.filter(t => !winner.tags.includes(t)), -0.03);
    for (const item of [...boosted, ...softened]) {
      q.deltas[item.tag] = Math.round(((q.deltas[item.tag] || 0) + item.delta) * 100) / 100;
    }
    logFeedback("matchup", winner.title, `Preferred "${winner.title}" over "${loser.title}"`);
    q.decisions.push({ title: winner.title, choice: side });
    q.index += 1;
    markDirty(`Calibrated taste matchup: ${winner.title}.`);
    renderAll();
  }

  /* ==================== GEMINI API ENHANCED DISCOVERY ==================== */
  async function runGeminiDiscovery() {
    const apiKey = localStorage.getItem("perihelion_gemini_key");
    if (!apiKey) {
      document.getElementById("syncModal").classList.remove("hidden");
      showToast("Paste your Gemini API key in Settings to unlock AI Discovery");
      return;
    }

    const box = document.getElementById("geminiResultsBox");
    box.classList.remove("hidden");
    box.innerHTML = `<div class="mono-label amber">✦ CONTACTING GEMINI 2.5 FLASH FOR PERSONALIZED SCI-FI DISCOVERIES...</div>`;

    const core = state.authorsData.authors.filter(a => a.tier === "core").map(a => a.name);
    const watch = state.authorsData.authors.filter(a => a.tier === "watchlist").map(a => a.name);
    const muted = state.authorsData.authors.filter(a => a.tier === "muted").map(a => a.name);
    const topWeights = Object.entries(state.tasteData.tag_weights || {})
      .sort((a, b) => b[1].weight - a[1].weight)
      .map(([k, v]) => `${k}: ${v.weight}x`);
    const likedBooks = (state.booksData.books || []).filter(b => b.user_signal === "liked").map(b => `${b.title} by ${b.author}`);
    const passedBooks = (state.booksData.books || []).filter(b => b.user_signal === "dismissed").map(b => `${b.title} by ${b.author}`);

    const prompt = `You are a speculative fiction acquisitions editor advising a discerning sci-fi reader.
Core Favorite Authors: ${core.join(", ")}
Watchlist Authors: ${watch.join(", ")}
Muted Authors (DO NOT recommend): ${muted.join(", ") || "None"}
Taste Engine Weights (highest first): ${topWeights.join(", ")}
Recent Must-Read Boosts: ${likedBooks.join("; ") || "None yet"}
Recent Passes: ${passedBooks.join("; ") || "None yet"}

Recommend 3 distinct, real sci-fi authors NOT already in the Core, Watchlist, or Muted lists who closely match this exact taste vector, paired with a standout recent or upcoming English-language novel by each.
Return STRICT JSON matching this schema:
{
  "discovery_focus_summary": "One crisp sentence describing the reader's current sci-fi trajectory",
  "recommendations": [
    {
      "author": "Author Full Name",
      "title": "Real Book Title",
      "release_date": "YYYY or YYYY-MM-DD",
      "tags": ["hard-sf", "space-opera"],
      "synopsis": "1-2 sentence hook about the book",
      "why_it_fits": "1 crisp sentence linking to their taste weights or favorite authors"
    }
  ]
}
Use only tags from: ${Object.keys(state.tasteData.tag_weights || {}).join(", ")}.`;

    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.7 }
          })
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error?.message || `HTTP ${res.status}`);
      }
      const data = await res.json();
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
      const parsed = JSON.parse(rawText);
      state.geminiResults = parsed;
      if (parsed.discovery_focus_summary) {
        state.tasteData.discovery_focus_summary = parsed.discovery_focus_summary;
        logFeedback("gemini-discovery", "Gemini 2.5 Flash", parsed.discovery_focus_summary);
        markDirty("Updated Discovery Focus from Gemini AI.");
      }
      renderGeminiResults();
    } catch (e) {
      box.innerHTML = `<div class="hint rose">Gemini Discovery failed: ${escapeHtml(e.message)}</div>`;
    }
  }

  function renderGeminiResults() {
    const box = document.getElementById("geminiResultsBox");
    if (!state.geminiResults) return;
    box.classList.remove("hidden");
    const recs = state.geminiResults.recommendations || [];
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <div>
          <span class="mono-label violet">✦ GEMINI 2.5 FLASH DISCOVERY PICKS</span>
          <div class="hint" style="margin-top:2px">${escapeHtml(state.geminiResults.discovery_focus_summary || "")}</div>
        </div>
        <button id="closeGeminiBox" class="btn btn-ghost btn-sm">Hide</button>
      </div>
      <div class="gemini-cards">
        ${recs.map((r, i) => `
          <div class="gemini-card">
            <div class="book-author">${escapeHtml(r.author)}</div>
            <div style="font-family:var(--font-serif);font-size:21px;line-height:1.15;color:#fff">${escapeHtml(r.title)}</div>
            <div class="mono-muted">${escapeHtml(r.release_date || "TBA")}</div>
            <p class="book-synopsis" style="font-size:12.5px">${escapeHtml(r.synopsis || "")}</p>
            <div class="hint" style="color:#c4b5fd">✦ ${escapeHtml(r.why_it_fits || "")}</div>
            <div class="chip-row" style="margin-top:0">${(r.tags || []).map(t => `<span class="chip">${escapeHtml(t)}</span>`).join("")}</div>
            <div style="display:flex;gap:6px;margin-top:auto;padding-top:6px">
              <button class="btn btn-amber btn-sm" data-gem-watch="${i}">+ Watchlist</button>
              <button class="btn btn-ghost btn-sm" data-gem-track="${i}">+ Track Book</button>
            </div>
          </div>
        `).join("")}
      </div>
    `;
    document.getElementById("closeGeminiBox").addEventListener("click", () => box.classList.add("hidden"));
    box.querySelectorAll("[data-gem-watch]").forEach(btn => {
      btn.addEventListener("click", () => {
        const r = recs[Number(btn.dataset.gemWatch)];
        promoteOrAddAuthor(r.author, "watchlist", r.tags);
        btn.textContent = "✓ On Watchlist";
        btn.disabled = true;
      });
    });
    box.querySelectorAll("[data-gem-track]").forEach(btn => {
      btn.addEventListener("click", () => {
        const r = recs[Number(btn.dataset.gemTrack)];
        const bid = `${slugify(r.author)}-${slugify(r.title)}`;
        if (!(state.booksData.books || []).some(x => x.id === bid)) {
          state.booksData.books.push({
            id: bid,
            author: r.author,
            author_id: slugify(r.author),
            title: r.title,
            release_date: r.release_date || "TBA",
            status: "Gemini Discovery",
            tags: r.tags || [],
            awards: [],
            imprint: "",
            source_name: "Gemini Discovery",
            synopsis: r.synopsis || "",
            url: `https://www.goodreads.com/search?q=${encodeURIComponent(r.title + " " + r.author)}`,
            last_reported: "—"
          });
          markDirty(`Added "${r.title}" to your radar.`);
          renderAll();
        }
        btn.textContent = "✓ Tracked";
        btn.disabled = true;
      });
    });
  }

  function promoteOrAddAuthor(name, tier, tags) {
    const id = slugify(name);
    const existing = state.authorsData.authors.find(a => a.id === id || a.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      existing.tier = tier;
      existing.affinity = tier === "core" ? 5 : 4;
    } else {
      state.authorsData.authors.push({
        id, name, tier, affinity: tier === "core" ? 5 : 4, tags: tags && tags.length ? tags : ["space-opera"], notable_works: [], similar_to: []
      });
    }
    logFeedback(tier, name, `Added/moved ${name} to ${tier}`);
    markDirty(`${name} is now in ${tier}.`);
    renderAll();
    showToast(`${name} added to ${tier}`);
  }

  /* ==================== TELEMETRY, RADAR & RELEASES ==================== */
  function renderTelemetry() {
    const authors = state.authorsData.authors;
    const books = getActiveBooks();
    document.getElementById("kpiCore").textContent = authors.filter(a => a.tier === "core").length;
    document.getElementById("kpiWatchlist").textContent = authors.filter(a => a.tier === "watchlist").length;
    document.getElementById("kpiUpcoming").textContent = books.length;
    document.getElementById("kpiTriggers").textContent = books.filter(b => b.triggers_email).length;

    const latestRun = (state.runsData.runs || []).slice(-1)[0];
    document.getElementById("lastScanStamp").textContent = latestRun
      ? `LAST SCAN: ${latestRun.date}`
      : "AWAITING FIRST WEEKLY SCAN";

    const topTags = Object.entries(state.tasteData.tag_weights || {})
      .sort((a, b) => b[1].weight - a[1].weight)
      .slice(0, 5);
    document.getElementById("topTasteChips").innerHTML = topTags
      .map(([, v]) => `<span class="chip amber-chip">${v.label} · ${Number(v.weight).toFixed(2)}×</span>`)
      .join("");
  }

  function renderOrbitalRadar() {
    const svg = document.getElementById("orbitalRadar");
    const tooltip = document.getElementById("radarTooltip");
    const books = getActiveBooks();
    const cx = 62, cy = 110;
    const rings = [
      { r: 58, label: "30D" },
      { r: 128, label: "90D" },
      { r: 215, label: "180D" },
      { r: 325, label: "365D+" }
    ];

    let html = `
      <defs>
        <radialGradient id="sunGlow">
          <stop offset="0%" stop-color="#f5b942" stop-opacity="0.95"/>
          <stop offset="55%" stop-color="#f5b942" stop-opacity="0.25"/>
          <stop offset="100%" stop-color="#f5b942" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <circle cx="${cx}" cy="${cy}" r="30" fill="url(#sunGlow)" />
      <circle cx="${cx}" cy="${cy}" r="8" fill="#f5b942" />
      <text x="${cx}" y="${cy + 24}" text-anchor="middle" fill="#f5b942" font-family="JetBrains Mono" font-size="9">NOW</text>
    `;

    for (const ring of rings) {
      html += `<circle cx="${cx}" cy="${cy}" r="${ring.r}" fill="none" stroke="rgba(148,163,184,0.16)" stroke-dasharray="3 5" />`;
      html += `<text x="${cx + ring.r + 4}" y="${cy + 4}" fill="rgba(139,155,180,0.65)" font-family="JetBrains Mono" font-size="9">${ring.label}</text>`;
    }

    const tierColor = { core: "#f5b942", watchlist: "#38bdf8", discovered: "#a78bfa" };
    books.forEach((b, idx) => {
      const d = b.days_until_release === null ? 240 : Math.max(0, Math.min(365, b.days_until_release));
      const dist = 42 + (Math.log1p(d) / Math.log1p(365)) * 310;
      const angle = ((idx * 137.5 % 76) - 38) * (Math.PI / 180);
      const x = cx + Math.cos(angle) * dist;
      const y = cy + Math.sin(angle) * dist;
      const radius = 5 + (b.match_score / 100) * 6;
      const color = tierColor[b.tier] || "#a78bfa";
      html += `
        <g class="radar-node" data-idx="${idx}" style="cursor:pointer">
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(radius + 4).toFixed(1)}" fill="${color}" fill-opacity="0.16" />
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${radius.toFixed(1)}" fill="${color}" stroke="#070a12" stroke-width="1.5" />
        </g>
      `;
    });

    svg.innerHTML = html;
    svg.querySelectorAll(".radar-node").forEach(node => {
      const b = books[Number(node.dataset.idx)];
      node.addEventListener("mouseenter", () => {
        const dStr = b.days_until_release !== null ? `T-${b.days_until_release}d` : b.release_date || "TBA";
        tooltip.innerHTML = `<strong>${escapeHtml(b.title)}</strong> — ${escapeHtml(b.author)} · <span class="amber">${b.match_score}/100</span> · ${escapeHtml(dStr)}`;
        tooltip.classList.remove("hidden");
      });
      node.addEventListener("mouseleave", () => tooltip.classList.add("hidden"));
    });
  }

  function renderReleases() {
    const grid = document.getElementById("releasesGrid");
    let books = getActiveBooks();

    if (state.releaseFilter === "triggers") {
      books = books.filter(b => b.triggers_email);
    } else if (state.releaseFilter !== "all") {
      books = books.filter(b => b.tier === state.releaseFilter);
    }

    if (state.releaseSearch.trim()) {
      const q = state.releaseSearch.toLowerCase();
      books = books.filter(b =>
        (b.title || "").toLowerCase().includes(q) ||
        (b.author || "").toLowerCase().includes(q) ||
        (b.synopsis || "").toLowerCase().includes(q) ||
        (b.matched_tags || []).some(t => t.includes(q))
      );
    }

    if (state.releaseSort === "score") {
      books.sort((a, b) => b.match_score - a.match_score);
    } else {
      books.sort((a, b) => (a.release_date || "9999").localeCompare(b.release_date || "9999") || b.match_score - a.match_score);
    }

    if (!books.length) {
      grid.innerHTML = `
        <div class="empty-state">
          <h3>No Releases Match This Filter</h3>
          <p class="hint">Try clearing your search or switching back to All.</p>
        </div>
      `;
      return;
    }

    const threshold = Number(state.tasteData.email_threshold || 85);
    grid.innerHTML = books.map((b, idx) => {
      const d = b.days_until_release;
      const countdown = formatCountdown(d, b.release_date);
      const isLiked = b.user_signal === "liked";
      const justBoosted = state.justBoostedId === b.id;
      const sourceLabel = b.source_name || b.imprint || domainFromUrl(b.url) || "Web Announcement";
      const bd = b.breakdown;
      const bdText = `Base ${bd.tierBase} + Aff ${bd.affinityBonus} + Tags ${bd.tagScore} + Awards ${bd.awardScore} + Imprint ${bd.imprintScore} + Launch ${bd.launchBonus}${bd.feedbackBonus ? ` + Boost ${bd.feedbackBonus}` : ""}`;
      return `
        <article class="book-card ${isLiked ? "is-liked" : ""} ${justBoosted ? "just-boosted" : ""}" data-card-id="${escapeAttr(b.id)}" style="animation-delay:${Math.min(idx * 40, 240)}ms">
          ${justBoosted ? `<div class="delta-pop">+8 MATCH · TASTE BOOSTED</div>` : ""}
          <div class="book-eyebrow">
            <div class="book-eyebrow-left">
              <span class="badge badge-${b.tier}">${b.tier}</span>
              ${d !== null && d >= 0 && d <= 7 ? `<span class="badge badge-launch">LAUNCH WEEK</span>` : ""}
              ${b.triggers_email ? `<span class="countdown-tag emerald">● EMAIL</span>` : ""}
            </div>
            <span class="countdown-tag">${escapeHtml(countdown)}</span>
          </div>

          <div class="book-card-head">
            <div>
              <div class="book-author">${escapeHtml(b.author)}</div>
              <h3 class="book-title">${escapeHtml(b.title)}</h3>
            </div>
            <div class="score-ring ${b.match_score >= threshold ? "high" : ""}" title="Match Score out of 100">
              <div class="score-ring-num">${b.match_score}</div>
              <div class="score-ring-sub">MATCH</div>
            </div>
          </div>

          <p class="book-synopsis">${escapeHtml(b.synopsis || "Upcoming English-language release tracked by Perihelion.")}</p>

          <div class="chip-row" style="margin-top:0">
            ${(b.matched_tags || []).map(t => `<span class="chip">${escapeHtml(t)}</span>`).join("")}
            ${(b.awards || []).map(a => `<span class="chip amber-chip">★ ${escapeHtml(a)}</span>`).join("")}
          </div>

          <div class="source-strip">
            <div class="source-meta">
              <span>${escapeHtml(b.status || "Announced")}</span>
              <span>·</span>
              <span>${escapeHtml(sourceLabel)}</span>
            </div>
            ${b.url ? `<a class="source-link" href="${escapeAttr(b.url)}" target="_blank" rel="noopener">View Source ↗</a>` : `<span class="mono-muted">No link</span>`}
          </div>

          <details class="breakdown-toggle">
            <summary>▸ Score telemetry breakdown</summary>
            <div class="breakdown">${bdText}</div>
          </details>

          <div class="book-actions">
            <button class="btn btn-boost btn-sm ${isLiked ? "active" : ""}" data-boost="${escapeAttr(b.id)}">
              ${isLiked ? "★ Boosted (+8)" : "▲ Boost Signal"}
            </button>
            <button class="btn btn-dismiss btn-sm" data-dismiss="${escapeAttr(b.id)}">
              ✕ Dismiss
            </button>
          </div>
        </article>
      `;
    }).join("");

    state.justBoostedId = null;

    grid.querySelectorAll("[data-boost]").forEach(btn => {
      btn.addEventListener("click", () => handleBoostBook(btn.dataset.boost));
    });

    grid.querySelectorAll("[data-dismiss]").forEach(btn => {
      btn.addEventListener("click", () => handleDismissBook(btn.dataset.dismiss));
    });
  }

  function handleBoostBook(bookId) {
    const raw = (state.booksData.books || []).find(x => x.id === bookId);
    if (!raw) return;
    const enriched = getActiveBooks(true).find(x => x.id === bookId) || raw;
    const turningOn = raw.user_signal !== "liked";
    raw.user_signal = turningOn ? "liked" : null;

    const nudged = nudgeTags(enriched.matched_tags || enriched.tags, turningOn ? 0.04 : -0.04);
    if (turningOn) {
      state.justBoostedId = bookId;
      logFeedback("boost", raw.title, `Boosted "${raw.title}" (+8 match)`);
    }
    markDirty(`${turningOn ? "Boosted" : "Unboosted"} "${raw.title}".`);
    renderAll();
    if (turningOn) {
      const tagsNote = nudged.length ? ` · ${nudged.map(n => `${n.label} +${n.delta}×`).join(", ")}` : "";
      showToast(`Boosted "${raw.title}" (+8 match${tagsNote})`);
    }
  }

  function handleDismissBook(bookId) {
    const raw = (state.booksData.books || []).find(x => x.id === bookId);
    if (!raw) return;
    const prevSignal = raw.user_signal || null;
    const enriched = getActiveBooks(true).find(x => x.id === bookId) || raw;
    const card = document.querySelector(`[data-card-id="${CSS.escape(bookId)}"]`);
    if (card) card.classList.add("is-dismissing");

    setTimeout(() => {
      raw.user_signal = "dismissed";
      nudgeTags(enriched.matched_tags || enriched.tags, -0.03);
      logFeedback("dismiss", raw.title, `Dismissed "${raw.title}" (-0.03 tag nudge)`);
      markDirty(`Dismissed "${raw.title}".`);
      renderAll();
      showToast(`Dismissed "${raw.title}"`, () => {
        raw.user_signal = prevSignal;
        nudgeTags(enriched.matched_tags || enriched.tags, 0.03);
        persistLocalOverlay();
        renderAll();
      });
    }, 240);
  }

  /* ==================== AUTHORS / TASTE / FEEDS ==================== */
  function renderAuthors() {
    const grid = document.getElementById("authorsGrid");
    let list = [...state.authorsData.authors];
    if (state.authorTierFilter !== "all") list = list.filter(a => a.tier === state.authorTierFilter);
    if (state.authorSearch.trim()) {
      const q = state.authorSearch.toLowerCase();
      list = list.filter(a =>
        a.name.toLowerCase().includes(q) ||
        (a.tags || []).some(t => t.includes(q)) ||
        (a.notable_works || []).some(w => w.toLowerCase().includes(q))
      );
    }
    const order = { core: 0, watchlist: 1, muted: 2 };
    list.sort((a, b) => (order[a.tier] ?? 9) - (order[b.tier] ?? 9) || a.name.localeCompare(b.name));

    grid.innerHTML = list.map(a => `
      <div class="author-card">
        <div class="author-card-head">
          <span class="author-name">${escapeHtml(a.name)}</span>
          <span class="badge badge-${a.tier === "muted" ? "discovered" : a.tier}">${a.tier}</span>
        </div>
        ${(a.notable_works && a.notable_works.length) ? `<div class="author-works">${escapeHtml(a.notable_works.join(" · "))}</div>` : ""}
        <div class="chip-row">${(a.tags || []).map(t => `<span class="chip">${escapeHtml(t)}</span>`).join("")}</div>
        <div class="author-actions">
          ${a.tier !== "core" ? `<button class="btn btn-amber btn-sm" data-move="core" data-aid="${escapeAttr(a.id)}">Promote to Core</button>` : ""}
          ${a.tier !== "watchlist" ? `<button class="btn btn-ghost btn-sm" data-move="watchlist" data-aid="${escapeAttr(a.id)}">Watchlist</button>` : ""}
          ${a.tier !== "muted" ? `<button class="btn btn-ghost btn-sm" data-move="muted" data-aid="${escapeAttr(a.id)}">Mute</button>` : ""}
        </div>
      </div>
    `).join("");

    grid.querySelectorAll("[data-move]").forEach(btn => {
      btn.addEventListener("click", () => moveAuthorTier(btn.dataset.aid, btn.dataset.move));
    });
  }

  function moveAuthorTier(authorId, targetTier) {
    const author = state.authorsData.authors.find(a => a.id === authorId);
    if (!author) return;
    author.tier = targetTier;
    author.affinity = targetTier === "core" ? 5 : (targetTier === "watchlist" ? 4 : 1);
    const delta = targetTier === "core" ? 0.08 : (targetTier === "muted" ? -0.08 : 0.02);
    nudgeTags(author.tags, delta);
    logFeedback(targetTier, author.name, `Moved ${author.name} to ${targetTier} (${delta >= 0 ? "+" : ""}${delta} tag nudge)`);
    markDirty(`Moved ${author.name} to ${targetTier}.`);
    renderAll();
  }

  function renderTaste() {
    const threshold = Number(state.tasteData.email_threshold || 85);
    document.getElementById("thresholdSlider").value = threshold;
    document.getElementById("thresholdValue").textContent = `${threshold} / 100`;

    const container = document.getElementById("tasteSliders");
    container.innerHTML = Object.entries(state.tasteData.tag_weights || {}).map(([key, item]) => `
      <div class="slider-item">
        <div class="slider-row-head">
          <span><strong>${escapeHtml(item.label)}</strong> <span class="mono-muted">(${key})</span></span>
          <span class="mono-label amber" id="val-${key}">${Number(item.weight).toFixed(2)}×</span>
        </div>
        <input type="range" min="0.2" max="2.0" step="0.05" value="${item.weight}" data-tag="${key}" />
        <div class="slider-desc">${escapeHtml(item.description || "")}</div>
      </div>
    `).join("");

    container.querySelectorAll("input[data-tag]").forEach(input => {
      input.addEventListener("input", () => {
        const key = input.dataset.tag;
        const val = Number(input.value);
        state.tasteData.tag_weights[key].weight = val;
        updateDiscoveryFocus();
        document.getElementById(`val-${key}`).textContent = `${val.toFixed(2)}×`;
        markDirty(`Adjusted "${state.tasteData.tag_weights[key].label}" to ${val.toFixed(2)}×.`);
        renderTelemetry();
        renderOrbitalRadar();
        renderReleases();
      });
    });

    document.getElementById("awardBoostsList").innerHTML = Object.entries(state.tasteData.award_boosts || {})
      .map(([k, v]) => `<div class="award-pill"><span>${escapeHtml(k)}</span><strong class="amber">+${v}</strong></div>`)
      .join("");

    document.getElementById("feedbackLog").innerHTML = (state.tasteData.feedback_history || []).slice(0, 12)
      .map(entry => `<div class="log-item"><span class="mono-muted">${escapeHtml(entry.date)}</span> · <strong>${escapeHtml(entry.action)}</strong> — ${escapeHtml(entry.note || entry.target)}</div>`)
      .join("");
  }

  function renderFeeds() {
    const base = window.location.origin === "null" ? "./" : new URL(".", window.location.href).href;
    const apiEndpoints = [
      { path: "api/upcoming.json", desc: "All scored upcoming releases & breakdowns" },
      { path: "api/authors.json", desc: "Core, Watchlist, and Muted author graph" },
      { path: "api/taste.json", desc: "Weighted subgenre/theme & discovery focus" },
      { path: "api/digest-latest.json", desc: "Latest weekly scan & top 10 radar picks" }
    ];
    const feeds = [
      { path: "releases.ics", desc: "iCal calendar feed (Google / Apple Calendar)" },
      { path: "feed.xml", desc: "RSS 2.0 feed of tracked upcoming sci-fi releases" }
    ];

    const renderList = (elId, items) => {
      document.getElementById(elId).innerHTML = items.map(it => `
        <div class="endpoint-row">
          <div>
            <div class="endpoint-path">${it.path}</div>
            <div class="hint">${it.desc}</div>
          </div>
          <div style="display:flex;gap:6px">
            <a class="btn btn-ghost btn-sm" href="${it.path}" target="_blank">Open</a>
            <button class="btn btn-outline btn-sm" data-copy="${escapeAttr(base + it.path)}">Copy URL</button>
          </div>
        </div>
      `).join("");
      document.getElementById(elId).querySelectorAll("[data-copy]").forEach(btn => {
        btn.addEventListener("click", () => {
          navigator.clipboard?.writeText(btn.dataset.copy);
          showToast("Copied URL to clipboard");
        });
      });
    };

    renderList("apiLinksList", apiEndpoints);
    renderList("feedLinksList", feeds);
  }

  function renderAll() {
    renderCalibrationDeck();
    renderTelemetry();
    renderOrbitalRadar();
    renderReleases();
    renderAuthors();
    renderTaste();
    renderFeeds();
  }

  async function commitFileToGithub(repo, branch, token, path, contentObj, message) {
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${path}`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json"
    };
    let sha = undefined;
    const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, { headers });
    if (getRes.ok) sha = (await getRes.json()).sha;
    const text = JSON.stringify(contentObj, null, 2) + "\n";
    const encoded = btoa(unescape(encodeURIComponent(text)));
    const putRes = await fetch(apiUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify({ message, content: encoded, branch, sha })
    });
    if (!putRes.ok) {
      const err = await putRes.json().catch(() => ({}));
      throw new Error(err.message || `HTTP ${putRes.status}`);
    }
  }

  async function commitAllToGithub() {
    const repo = localStorage.getItem("perihelion_gh_repo") || "drphagefordays/book-tracker";
    const branch = localStorage.getItem("perihelion_gh_branch") || "main";
    const token = localStorage.getItem("perihelion_gh_token");
    if (!repo || !token) {
      document.getElementById("syncModal").classList.remove("hidden");
      showToast("Configure your GitHub PAT in Settings first");
      return;
    }
    const now = new Date().toISOString();
    state.authorsData.updated_at = now;
    state.tasteData.updated_at = now;
    state.booksData.updated_at = now;
    try {
      showToast("Committing updates to GitHub...");
      await commitFileToGithub(repo, branch, token, "data/authors.json", state.authorsData, "Perihelion UI: update authors");
      await commitFileToGithub(repo, branch, token, "data/taste.json", state.tasteData, "Perihelion UI: update taste & discovery focus");
      await commitFileToGithub(repo, branch, token, "data/books.json", state.booksData, "Perihelion UI: update book calibration signals");
      localStorage.removeItem(LOCAL_STATE_KEY);
      state.dirty = false;
      document.getElementById("dirtyBanner").classList.add("hidden");
      showToast("Committed directly to GitHub!");
    } catch (e) {
      showToast(`GitHub commit failed: ${e.message}`);
    }
  }

  function downloadSnapshot() {
    const bundle = { authors: state.authorsData, taste: state.tasteData, books: state.booksData };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "perihelion-config-export.json";
    a.click();
    showToast("Downloaded perihelion-config-export.json");
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function escapeAttr(s) {
    return escapeHtml(s);
  }

  // Wire events
  document.querySelectorAll(".tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t === tab));
      document.querySelectorAll(".tab-panel").forEach(p => p.classList.toggle("active", p.id === `tab-${tab.dataset.tab}`));
    });
  });

  document.querySelectorAll("#releaseTierFilters .pill").forEach(pill => {
    pill.addEventListener("click", () => {
      state.releaseFilter = pill.dataset.filter;
      document.querySelectorAll("#releaseTierFilters .pill").forEach(p => p.classList.toggle("active", p === pill));
      renderReleases();
    });
  });

  document.getElementById("releaseSearch").addEventListener("input", e => {
    state.releaseSearch = e.target.value;
    renderReleases();
  });

  document.getElementById("releaseSort").addEventListener("change", e => {
    state.releaseSort = e.target.value;
    renderReleases();
  });

  document.querySelectorAll("#authorTierFilters .pill").forEach(pill => {
    pill.addEventListener("click", () => {
      state.authorTierFilter = pill.dataset.tier;
      document.querySelectorAll("#authorTierFilters .pill").forEach(p => p.classList.toggle("active", p === pill));
      renderAuthors();
    });
  });

  document.getElementById("authorSearch").addEventListener("input", e => {
    state.authorSearch = e.target.value;
    renderAuthors();
  });

  document.getElementById("addAuthorForm").addEventListener("submit", e => {
    e.preventDefault();
    const name = document.getElementById("newAuthorName").value.trim();
    const tier = document.getElementById("newAuthorTier").value;
    const rawTags = document.getElementById("newAuthorTags").value.trim();
    if (!name) return;
    const tags = rawTags ? rawTags.split(",").map(s => slugify(s.trim())).filter(Boolean) : ["space-opera", "hard-sf"];
    promoteOrAddAuthor(name, tier, tags);
    document.getElementById("newAuthorName").value = "";
    document.getElementById("newAuthorTags").value = "";
  });

  document.getElementById("thresholdSlider").addEventListener("input", e => {
    const val = Number(e.target.value);
    state.tasteData.email_threshold = val;
    document.getElementById("thresholdValue").textContent = `${val} / 100`;
    markDirty(`Updated email trigger threshold to ${val}/100.`);
    renderTelemetry();
    renderReleases();
  });

  document.getElementById("openQuizBtn").addEventListener("click", () => {
    state.cal.collapsed = !state.cal.collapsed;
    if (!state.cal.collapsed && state.cal.index >= state.cal.queue.length) {
      initCalibrationRound();
    }
    renderCalibrationDeck();
  });
  document.getElementById("calCollapseBtn").addEventListener("click", () => {
    state.cal.collapsed = true;
    renderCalibrationDeck();
  });
  document.getElementById("calSwitchModeBtn").addEventListener("click", () => {
    const next = state.cal.mode === "triage" ? "matchup" : "triage";
    initCalibrationRound(next);
    renderCalibrationDeck();
  });

  document.addEventListener("keydown", e => {
    if (state.cal.collapsed || state.cal.index >= state.cal.queue.length) return;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (state.cal.mode === "triage") {
      if (e.key === "1") applyTriageChoice("pass");
      else if (e.key === "2") applyTriageChoice("radar");
      else if (e.key === "3") applyTriageChoice("must");
    } else {
      if (e.key === "1") applyMatchupChoice("a");
      else if (e.key === "2") applyMatchupChoice("b");
    }
  });

  document.getElementById("commitGithubBtn").addEventListener("click", commitAllToGithub);
  document.getElementById("downloadJsonBtn").addEventListener("click", downloadSnapshot);
  document.getElementById("discardChangesBtn").addEventListener("click", () => {
    localStorage.removeItem(LOCAL_STATE_KEY);
    state.authorsData = JSON.parse(state.originalSnapshots.authors);
    state.tasteData = JSON.parse(state.originalSnapshots.taste);
    state.booksData = JSON.parse(state.originalSnapshots.books);
    state.dirty = false;
    document.getElementById("dirtyBanner").classList.add("hidden");
    initCalibrationRound();
    renderAll();
    showToast("Reset to repo snapshot");
  });

  document.getElementById("syncSettingsBtn").addEventListener("click", () => {
    document.getElementById("ghRepoInput").value = localStorage.getItem("perihelion_gh_repo") || "drphagefordays/book-tracker";
    document.getElementById("ghBranchInput").value = localStorage.getItem("perihelion_gh_branch") || "main";
    document.getElementById("ghTokenInput").value = localStorage.getItem("perihelion_gh_token") || "";
    document.getElementById("syncModal").classList.remove("hidden");
  });
  document.getElementById("closeSyncModal").addEventListener("click", () => {
    document.getElementById("syncModal").classList.add("hidden");
  });
  document.getElementById("saveGhSettings").addEventListener("click", () => {
    localStorage.setItem("perihelion_gh_repo", document.getElementById("ghRepoInput").value.trim());
    localStorage.setItem("perihelion_gh_branch", document.getElementById("ghBranchInput").value.trim() || "main");
    localStorage.setItem("perihelion_gh_token", document.getElementById("ghTokenInput").value.trim());
    document.getElementById("syncModal").classList.add("hidden");
    showToast("Saved GitHub Sync settings to this browser");
  });
  document.getElementById("clearGhSettings").addEventListener("click", () => {
    localStorage.removeItem("perihelion_gh_token");
    document.getElementById("ghTokenInput").value = "";
    showToast("Cleared saved GitHub token");
  });

  loadAll().catch(err => {
    console.error(err);
    showToast("Serve this folder over HTTP or GitHub Pages to load JSON data.");
  });
})();
