(() => {
  const LOCAL_STATE_KEY = "perihelion_local_state_v1";
  const THEME_KEY = "perihelion_theme_v1";

  const COVER_PALETTES = [
    { bg: "#1c2331", fg: "#f4efe4", accent: "#d9481f", sub: "#8fa3bf" }, // Deep slate + vermilion
    { bg: "#e8dfd0", fg: "#161513", accent: "#c84b24", sub: "#6b6559" }, // Penguin bone + rust
    { bg: "#162624", fg: "#efe9dc", accent: "#e09f3e", sub: "#7da39b" }, // Observatory pine + ochre
    { bg: "#211d29", fg: "#f3eee6", accent: "#e06d53", sub: "#a396b5" }, // Dusk violet + coral
    { bg: "#1c2a3a", fg: "#f2ede2", accent: "#4ea8de", sub: "#8ea8c3" }, // Cobalt night + sky
    { bg: "#2b211b", fg: "#f5efe6", accent: "#d4a373", sub: "#a68a74" }  // Terracotta umber + sand
  ];

  const TASTE_MATCHUPS = [
    {
      id: "vs-1",
      a: { title: "Deep-Time Megastructures", sub: "Reynolds · Baxter · Egan", tags: ["hard-sf", "cosmology", "space-opera"] },
      b: { title: "Imperial Diplomatic Intrigue", sub: "Martine · Leckie · Older", tags: ["political-imperial-sf", "space-opera"] }
    },
    {
      id: "vs-2",
      a: { title: "Radical Alien Cognition", sub: "Tchaikovsky · Watts · Nayler", tags: ["alien-biology-uplift", "first-contact", "hard-sf"] },
      b: { title: "Humanist Found-Family SF", sub: "Chambers · Wells · Scalzi", tags: ["cozy-humanist-sf", "first-contact"] }
    },
    {
      id: "vs-3",
      a: { title: "Climate & Planetary Systems", sub: "Robinson · Bacigalupi · McDonald", tags: ["climate-sf", "near-future-tech"] },
      b: { title: "Post-Human AI & Infosec", sub: "Stephenson · Doctorow · Hamilton", tags: ["post-human-ai", "near-future-tech"] }
    },
    {
      id: "vs-4",
      a: { title: "Widescreen Space Opera", sub: "Hamilton · Corey · Ruocchio", tags: ["space-opera", "cosmology"] },
      b: { title: "Hard Engineering & Ideas", sub: "Weir · Chiang · Stephenson", tags: ["hard-sf", "speculative-history"] }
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
    activeBookId: null,
    cal: { mode: "triage", queue: [], index: 0, deltas: {}, decisions: [], promoteOffer: null }
  };

  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
  }

  function slugify(str) {
    return (str || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
  }

  function daysUntil(isoDate) {
    if (!isoDate || isoDate.length < 10) return null;
    const target = new Date(isoDate + "T00:00:00");
    if (Number.isNaN(target.getTime())) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((target - today) / 86400000);
  }

  function formatMonthGroup(isoDate) {
    if (!isoDate) return { key: "9999", label: "Forthcoming", sub: "Date TBA" };
    if (isoDate.length === 4) return { key: `${isoDate}-99`, label: `${isoDate} Slate`, sub: "Exact month TBA" };
    const d = new Date((isoDate.length === 7 ? `${isoDate}-01` : isoDate) + "T00:00:00");
    if (Number.isNaN(d.getTime())) return { key: "9999", label: isoDate, sub: "Forthcoming" };
    const month = d.toLocaleString("en-US", { month: "short" });
    const year = d.getFullYear();
    return { key: `${year}-${String(d.getMonth() + 1).padStart(2, "0")}`, label: `${month} ${year}`, sub: `${d.toLocaleString("en-US", { month: "long" })}` };
  }

  function formatCountdown(days, isoDate) {
    if (days === null) return isoDate || "TBA";
    if (days < 0) return `Out ${isoDate}`;
    if (days === 0) return "Out Today";
    if (days <= 7) return `In ${days}d · Launch Week`;
    return `In ${days}d · ${isoDate}`;
  }

  /* ==================== GENERATIVE VINTAGE SF BOOK COVER ==================== */
  function renderCoverSvg(book) {
    const seed = hashStr(`${book.id || book.title}-${book.author}`);
    const pal = COVER_PALETTES[seed % COVER_PALETTES.length];
    const motif = seed % 5;
    const shortTitle = (book.title || "Untitled").length > 34 ? book.title.slice(0, 32) + "…" : book.title;
    const words = shortTitle.split(" ");
    const lines = [];
    let cur = "";
    for (const w of words) {
      if ((cur + " " + w).trim().length > 15 && cur) {
        lines.push(cur);
        cur = w;
      } else {
        cur = (cur + " " + w).trim();
      }
    }
    if (cur) lines.push(cur);

    let art = "";
    if (motif === 0) {
      // Eclipse & orbital arc
      art = `
        <circle cx="135" cy="188" r="64" fill="${pal.accent}" />
        <circle cx="152" cy="176" r="56" fill="${pal.bg}" />
        <ellipse cx="100" cy="195" rx="92" ry="26" fill="none" stroke="${pal.fg}" stroke-opacity="0.45" stroke-width="1.2" transform="rotate(-18 100 195)" />
        <circle cx="48" cy="164" r="4" fill="${pal.fg}" />
      `;
    } else if (motif === 1) {
      // Concentric planetary horizon
      art = `
        <circle cx="100" cy="245" r="98" fill="${pal.accent}" fill-opacity="0.92" />
        <circle cx="100" cy="245" r="70" fill="none" stroke="${pal.bg}" stroke-width="1.5" stroke-opacity="0.6" />
        <circle cx="100" cy="245" r="42" fill="${pal.bg}" fill-opacity="0.88" />
        <line x1="18" y1="158" x2="182" y2="158" stroke="${pal.fg}" stroke-opacity="0.3" stroke-width="1" />
      `;
    } else if (motif === 2) {
      // Bauhaus monolith bars + star
      art = `
        <rect x="26" y="148" width="22" height="120" fill="${pal.accent}" />
        <rect x="56" y="168" width="22" height="100" fill="${pal.fg}" fill-opacity="0.22" />
        <rect x="86" y="190" width="22" height="78" fill="${pal.fg}" fill-opacity="0.12" />
        <circle cx="148" cy="172" r="24" fill="none" stroke="${pal.fg}" stroke-width="1.4" />
        <circle cx="148" cy="172" r="7" fill="${pal.accent}" />
      `;
    } else if (motif === 3) {
      // Binary star transit
      art = `
        <line x1="20" y1="204" x2="180" y2="204" stroke="${pal.fg}" stroke-opacity="0.28" stroke-dasharray="3 4" />
        <circle cx="72" cy="204" r="34" fill="${pal.accent}" />
        <circle cx="136" cy="186" r="18" fill="${pal.fg}" fill-opacity="0.88" />
        <circle cx="136" cy="186" r="30" fill="none" stroke="${pal.fg}" stroke-opacity="0.3" />
      `;
    } else {
      // Star-chart meridian grid
      art = `
        <circle cx="100" cy="196" r="64" fill="none" stroke="${pal.fg}" stroke-opacity="0.32" stroke-width="1.2" />
        <ellipse cx="100" cy="196" rx="28" ry="64" fill="none" stroke="${pal.fg}" stroke-opacity="0.28" stroke-width="1" />
        <line x1="36" y1="196" x2="164" y2="196" stroke="${pal.accent}" stroke-width="1.6" />
        <circle cx="100" cy="196" r="16" fill="${pal.accent}" />
      `;
    }

    const titleSvg = lines.slice(0, 3).map((ln, i) =>
      `<text x="18" y="${62 + i * 24}" fill="${pal.fg}" font-family="Instrument Serif, Georgia, serif" font-size="24">${escapeHtml(ln)}</text>`
    ).join("");

    return `
      <svg viewBox="0 0 200 300" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect width="200" height="300" fill="${pal.bg}" />
        <rect x="10" y="10" width="180" height="280" fill="none" stroke="${pal.fg}" stroke-opacity="0.14" />
        <text x="18" y="30" fill="${pal.sub}" font-family="JetBrains Mono, monospace" font-size="8.5" letter-spacing="1.4">${escapeHtml((book.author || "").toUpperCase().slice(0, 22))}</text>
        ${titleSvg}
        ${art}
        <text x="18" y="280" fill="${pal.sub}" font-family="JetBrains Mono, monospace" font-size="8" letter-spacing="1">${escapeHtml((book.imprint || book.tier || "SF").toUpperCase().slice(0, 18))}</text>
        <text x="182" y="280" text-anchor="end" fill="${pal.sub}" font-family="JetBrains Mono, monospace" font-size="8">${escapeHtml((book.release_date || "TBA").slice(0, 7))}</text>
      </svg>
    `;
  }

  /* ==================== SCORING & PERSISTENCE ==================== */
  function scoreBook(book) {
    const authors = state.authorsData.authors;
    const taste = state.tasteData;
    const aid = book.author_id || slugify(book.author);
    const author = authors.find(a => a.id === aid || a.name.toLowerCase() === (book.author || "").toLowerCase());
    const tier = author ? author.tier : (book.tier || "discovered");
    if (tier === "muted") return { score: 0, tier: "muted", days: daysUntil(book.release_date), triggers: false, matchedTags: [], breakdown: {} };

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

    const score = Math.max(0, Math.min(100, Math.round(tierBase + affinityBonus + tagScore + awardScore + imprintScore + launchBonus + feedbackBonus)));
    const threshold = Number(taste.email_threshold || 85);
    return {
      score, tier, days: d,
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

  function persistLocal() {
    try {
      localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify({
        saved_at: new Date().toISOString(),
        authorsData: state.authorsData,
        tasteData: state.tasteData,
        booksData: state.booksData
      }));
    } catch {}
  }

  function updateDiscoveryFocus() {
    state.tasteData.discovery_focus = Object.entries(state.tasteData.tag_weights || {})
      .sort((a, b) => b[1].weight - a[1].weight)
      .slice(0, 3)
      .map(([k]) => k);
  }

  function nudgeTags(tags, delta) {
    const applied = [];
    const tw = state.tasteData.tag_weights || {};
    for (const tag of (tags || []).slice(0, 3)) {
      if (tw[tag]) {
        const prev = Number(tw[tag].weight);
        const next = Math.round(Math.max(0.2, Math.min(2.0, prev + delta)) * 100) / 100;
        if (next !== prev) {
          tw[tag].weight = next;
          applied.push({ tag, label: tw[tag].label, delta: Math.round((next - prev) * 100) / 100 });
        }
      }
    }
    updateDiscoveryFocus();
    return applied;
  }

  function logFeedback(action, target, note) {
    state.tasteData.feedback_history = state.tasteData.feedback_history || [];
    state.tasteData.feedback_history.unshift({ date: new Date().toISOString().slice(0, 10), action, target, note });
  }

  function markDirty(msg) {
    state.dirty = true;
    persistLocal();
    document.getElementById("dirtySummary").textContent = msg || "Saved locally";
    document.getElementById("dirtyBanner").classList.remove("hidden");
  }

  function showToast(msg, undoFn) {
    const el = document.getElementById("toast");
    el.innerHTML = `<span>${escapeHtml(msg)}</span>`;
    if (undoFn) {
      const btn = document.createElement("button");
      btn.className = "pill-action";
      btn.textContent = "Undo";
      btn.addEventListener("click", () => { undoFn(); el.classList.add("hidden"); });
      el.appendChild(btn);
    }
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), undoFn ? 5000 : 3000);
  }

  /* ==================== RENDER HERO SPOTLIGHT ==================== */
  function renderSpotlight() {
    const el = document.getElementById("heroSpotlight");
    const books = getActiveBooks();
    if (!books.length) {
      el.innerHTML = `<div class="spotlight-meta"><div class="eyebrow">NEXT ON THE HORIZON</div><h2 class="spotlight-title">All caught up</h2><p class="spotlight-blurb">Tuesday's Antigravity scan will populate new releases.</p></div>`;
      return;
    }
    // Pick soonest upcoming book (days >= 0) or highest scored
    const upcoming = books.filter(b => b.days_until_release === null || b.days_until_release >= 0);
    const featured = (upcoming.length ? upcoming : books).sort((a, b) =>
      (a.release_date || "9999").localeCompare(b.release_date || "9999") || b.match_score - a.match_score
    )[0];

    const isLiked = featured.user_signal === "liked";
    el.innerHTML = `
      <div class="spotlight-cover" data-open-book="${escapeAttr(featured.id)}">
        ${renderCoverSvg(featured)}
      </div>
      <div class="spotlight-meta">
        <div class="eyebrow">NEXT ON THE HORIZON · ${escapeHtml(formatCountdown(featured.days_until_release, featured.release_date))}</div>
        <h2 class="spotlight-title" data-open-book="${escapeAttr(featured.id)}">${escapeHtml(featured.title)}</h2>
        <div class="spotlight-author">${escapeHtml(featured.author)} · ${featured.match_score}/100 Match</div>
        <p class="spotlight-blurb">${escapeHtml(featured.synopsis || "")}</p>
        <div class="spotlight-foot">
          <button class="${isLiked ? "btn-accent" : "btn-solid"}" data-boost="${escapeAttr(featured.id)}">${isLiked ? "★ Boosted" : "▲ Boost"}</button>
          <button class="btn-outline" data-open-book="${escapeAttr(featured.id)}">Read Dossier</button>
          ${featured.url ? `<a class="text-btn" href="${escapeAttr(featured.url)}" target="_blank" rel="noopener">Source ↗</a>` : ""}
        </div>
      </div>
    `;
    el.querySelectorAll("[data-open-book]").forEach(n => n.addEventListener("click", () => openBookDrawer(n.dataset.openBook)));
    el.querySelectorAll("[data-boost]").forEach(n => n.addEventListener("click", () => handleBoostBook(n.dataset.boost)));
  }

  /* ==================== RENDER COMPACT CALIBRATION WIDGET ==================== */
  function initCalibrationRound(preferredMode) {
    const unrated = getActiveBooks().filter(b => !b.user_signal);
    const mode = preferredMode || (unrated.length > 0 ? "triage" : "matchup");
    if (mode === "triage" && unrated.length > 0) {
      unrated.sort((a, b) => b.match_score - a.match_score);
      state.cal = { mode: "triage", queue: unrated.slice(0, 3), index: 0, deltas: {}, decisions: [], promoteOffer: null };
    } else {
      const shuffled = [...TASTE_MATCHUPS].sort(() => Math.random() - 0.5).slice(0, 3);
      state.cal = { mode: "matchup", queue: shuffled, index: 0, deltas: {}, decisions: [], promoteOffer: null };
    }
  }

  function renderCalibration() {
    const q = state.cal;
    const progressText = document.getElementById("calProgressText");
    const progressFill = document.getElementById("calProgressFill");
    const switchBtn = document.getElementById("calSwitchModeBtn");
    const body = document.getElementById("calBody");

    switchBtn.textContent = q.mode === "triage" ? "Switch to A vs. B" : "Switch to Book Triage";

    if (q.index >= q.queue.length) {
      progressText.textContent = "Calibration complete";
      progressFill.style.width = "100%";
      const deltas = Object.entries(q.deltas).filter(([, v]) => Math.abs(v) > 0.001);
      const focus = (state.tasteData.discovery_focus || []).map(t => state.tasteData.tag_weights[t]?.label || t);
      body.innerHTML = `
        <div>
          <p class="drawer-note" style="margin-bottom:10px">Updated live. Tuesday's Antigravity scan will steer toward <strong>${escapeHtml(focus.join(", "))}</strong>.</p>
          ${deltas.length ? `<div class="tag-row">${deltas.map(([t, v]) => `<span class="tag">${escapeHtml(state.tasteData.tag_weights[t]?.label || t)} ${v > 0 ? "+" : ""}${v.toFixed(2)}×</span>`).join("")}</div>` : ""}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button id="calMoreBtn" class="btn-outline">Another 3</button>
          <button id="calSyncBtn" class="btn-accent" style="flex:1">Sync to GitHub</button>
        </div>
      `;
      document.getElementById("calMoreBtn").addEventListener("click", () => { initCalibrationRound(); renderCalibration(); });
      document.getElementById("calSyncBtn").addEventListener("click", commitAllToGithub);
      return;
    }

    progressText.textContent = `${q.mode === "triage" ? "Release" : "Matchup"} ${q.index + 1} of ${q.queue.length}`;
    progressFill.style.width = `${Math.round(((q.index + 1) / q.queue.length) * 100)}%`;

    if (q.mode === "triage") {
      const b = q.queue[q.index];
      body.innerHTML = `
        <div class="cal-mini-book">
          <div class="cal-mini-cover">${renderCoverSvg(b)}</div>
          <div>
            <div class="eyebrow">${escapeHtml(b.author)} · ${b.match_score}/100</div>
            <div class="cal-mini-title">${escapeHtml(b.title)}</div>
            <p class="cal-mini-blurb">${escapeHtml(b.synopsis || "")}</p>
          </div>
        </div>
        <div class="cal-btn-row">
          <button class="cal-btn pass" data-triage="pass">Pass</button>
          <button class="cal-btn keep" data-triage="radar">Keep</button>
          <button class="cal-btn must" data-triage="must">★ Must Read</button>
        </div>
      `;
      body.querySelectorAll("[data-triage]").forEach(btn => btn.addEventListener("click", () => applyTriage(btn.dataset.triage)));
    } else {
      const m = q.queue[q.index];
      body.innerHTML = `
        <div class="vs-stack">
          <button class="vs-option" data-vs="a">
            <strong>${escapeHtml(m.a.title)}</strong>
            <span>${escapeHtml(m.a.sub)}</span>
          </button>
          <button class="vs-option" data-vs="b">
            <strong>${escapeHtml(m.b.title)}</strong>
            <span>${escapeHtml(m.b.sub)}</span>
          </button>
        </div>
      `;
      body.querySelectorAll("[data-vs]").forEach(btn => btn.addEventListener("click", () => applyMatchup(btn.dataset.vs)));
    }
  }

  function applyTriage(choice) {
    const q = state.cal;
    const b = q.queue[q.index];
    if (!b) return;
    const raw = (state.booksData.books || []).find(x => x.id === b.id);
    let applied = [];
    if (choice === "must") {
      if (raw) raw.user_signal = "liked";
      applied = nudgeTags(b.matched_tags || b.tags, 0.06);
      logFeedback("must-read", b.title, `Must Read "${b.title}" (+0.06× tags)`);
    } else if (choice === "pass") {
      if (raw) raw.user_signal = "dismissed";
      applied = nudgeTags(b.matched_tags || b.tags, -0.04);
      logFeedback("pass", b.title, `Passed on "${b.title}" (-0.04× tags)`);
    } else if (raw) {
      raw.user_signal = "seen";
    }
    for (const item of applied) q.deltas[item.tag] = Math.round(((q.deltas[item.tag] || 0) + item.delta) * 100) / 100;
    q.index += 1;
    markDirty(`Calibrated "${b.title}"`);
    renderAll();
  }

  function applyMatchup(side) {
    const q = state.cal;
    const m = q.queue[q.index];
    if (!m) return;
    const win = side === "a" ? m.a : m.b;
    const lose = side === "a" ? m.b : m.a;
    const applied = [...nudgeTags(win.tags, 0.07), ...nudgeTags(lose.tags.filter(t => !win.tags.includes(t)), -0.03)];
    for (const item of applied) q.deltas[item.tag] = Math.round(((q.deltas[item.tag] || 0) + item.delta) * 100) / 100;
    logFeedback("matchup", win.title, `Preferred ${win.title} over ${lose.title}`);
    q.index += 1;
    markDirty(`Shifted taste toward ${win.title}`);
    renderAll();
  }

  /* ==================== CHRONOLOGICAL SHELF ==================== */
  function renderShelf() {
    const shelf = document.getElementById("timelineShelf");
    let books = getActiveBooks();
    if (state.releaseFilter === "triggers") books = books.filter(b => b.triggers_email);
    else if (state.releaseFilter !== "all") books = books.filter(b => b.tier === state.releaseFilter);

    if (state.releaseSearch.trim()) {
      const q = state.releaseSearch.toLowerCase();
      books = books.filter(b =>
        (b.title || "").toLowerCase().includes(q) ||
        (b.author || "").toLowerCase().includes(q) ||
        (b.synopsis || "").toLowerCase().includes(q) ||
        (b.matched_tags || []).some(t => t.includes(q))
      );
    }

    if (!books.length) {
      shelf.innerHTML = `<p class="drawer-note">No releases match this filter.</p>`;
      return;
    }

    if (state.releaseSort === "score") {
      books.sort((a, b) => b.match_score - a.match_score);
      shelf.innerHTML = `
        <div class="month-group">
          <div class="month-rail">
            <div class="month-label">Top Signal</div>
            <div class="month-sub">${books.length} titles by Match Score</div>
          </div>
          <div class="shelf-books">${books.map(renderBookTile).join("")}</div>
        </div>
      `;
    } else {
      books.sort((a, b) => (a.release_date || "9999").localeCompare(b.release_date || "9999") || b.match_score - a.match_score);
      const groups = new Map();
      for (const b of books) {
        const g = formatMonthGroup(b.release_date);
        if (!groups.has(g.key)) groups.set(g.key, { ...g, items: [] });
        groups.get(g.key).items.push(b);
      }
      shelf.innerHTML = [...groups.values()].map(g => `
        <div class="month-group">
          <div class="month-rail">
            <div class="month-label">${escapeHtml(g.label)}</div>
            <div class="month-sub">${g.items.length} ${g.items.length === 1 ? "release" : "releases"}</div>
          </div>
          <div class="shelf-books">${g.items.map(renderBookTile).join("")}</div>
        </div>
      `).join("");
    }

    shelf.querySelectorAll("[data-open-book]").forEach(el => {
      el.addEventListener("click", () => openBookDrawer(el.dataset.openBook));
    });
    shelf.querySelectorAll("[data-boost]").forEach(btn => {
      btn.addEventListener("click", e => { e.stopPropagation(); handleBoostBook(btn.dataset.boost); });
    });
    shelf.querySelectorAll("[data-dismiss]").forEach(btn => {
      btn.addEventListener("click", e => { e.stopPropagation(); handleDismissBook(btn.dataset.dismiss); });
    });
  }

  function renderBookTile(b) {
    const isLiked = b.user_signal === "liked";
    return `
      <article class="book-tile" data-tile-id="${escapeAttr(b.id)}" data-open-book="${escapeAttr(b.id)}">
        <div class="book-cover-wrap">
          ${renderCoverSvg(b)}
          <span class="cover-badge-score">${b.match_score}</span>
          ${isLiked ? `<span class="cover-boost-mark">★ BOOSTED</span>` : ""}
        </div>
        <div class="tile-meta">
          <div class="tile-date">${escapeHtml(formatCountdown(b.days_until_release, b.release_date))}</div>
          <div class="tile-title">${escapeHtml(b.title)}</div>
          <div class="tile-author">${escapeHtml(b.author)}</div>
          <p class="tile-blurb">${escapeHtml(b.synopsis || "")}</p>
          <div class="tile-quick-actions">
            <button class="micro-btn ${isLiked ? "liked" : ""}" data-boost="${escapeAttr(b.id)}">${isLiked ? "★ Boosted" : "▲ Boost"}</button>
            <button class="micro-btn" data-dismiss="${escapeAttr(b.id)}">Dismiss</button>
          </div>
        </div>
      </article>
    `;
  }

  /* ==================== BOOK DOSSIER & UTILITY DRAWERS ==================== */
  function openDrawer(drawerId) {
    document.querySelectorAll(".drawer").forEach(d => d.classList.add("hidden"));
    document.getElementById("drawerBackdrop").classList.remove("hidden");
    document.getElementById(drawerId).classList.remove("hidden");
  }

  function closeDrawers() {
    document.querySelectorAll(".drawer").forEach(d => d.classList.add("hidden"));
    document.getElementById("drawerBackdrop").classList.add("hidden");
    state.activeBookId = null;
  }

  function openBookDrawer(bookId) {
    const b = getActiveBooks(true).find(x => x.id === bookId);
    if (!b) return;
    state.activeBookId = bookId;
    const isLiked = b.user_signal === "liked";
    const bd = b.breakdown || {};
    document.getElementById("bookDrawerBody").innerHTML = `
      <div class="dossier-hero">
        <div class="dossier-cover">${renderCoverSvg(b)}</div>
        <div>
          <div class="eyebrow">${escapeHtml(b.tier)} · ${b.match_score}/100 MATCH</div>
          <h2 class="dossier-title">${escapeHtml(b.title)}</h2>
          <div class="spotlight-author">${escapeHtml(b.author)}</div>
        </div>
      </div>
      <p class="spotlight-blurb">${escapeHtml(b.synopsis || "")}</p>
      <div class="tag-row">
        ${(b.matched_tags || []).map(t => `<span class="tag">${escapeHtml(t)}</span>`).join("")}
        ${(b.awards || []).map(a => `<span class="tag">★ ${escapeHtml(a)}</span>`).join("")}
      </div>
      <div class="dossier-kv">
        <div><span>RELEASE</span>${escapeHtml(b.release_date || "TBA")}</div>
        <div><span>STATUS</span>${escapeHtml(b.status || "Announced")}</div>
        <div><span>IMPRINT</span>${escapeHtml(b.imprint || "—")}</div>
        <div><span>SOURCE</span>${escapeHtml(b.source_name || "Web Catalog")}</div>
      </div>
      <p class="drawer-note" style="font-family:var(--mono);font-size:11px">
        Score breakdown: Base ${bd.tierBase || 0} + Affinity ${bd.affinityBonus || 0} + Tags ${bd.tagScore || 0} + Awards ${bd.awardScore || 0} + Imprint ${bd.imprintScore || 0}${bd.feedbackBonus ? ` + Boost ${bd.feedbackBonus}` : ""}
      </p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px">
        <button id="dossierBoostBtn" class="${isLiked ? "btn-accent" : "btn-solid"}">${isLiked ? "★ Boosted (+8)" : "▲ Boost Signal"}</button>
        <button id="dossierDismissBtn" class="btn-outline">Dismiss</button>
        ${b.url ? `<a class="btn-outline" href="${escapeAttr(b.url)}" target="_blank" rel="noopener">Open Source ↗</a>` : ""}
      </div>
    `;
    document.getElementById("dossierBoostBtn").addEventListener("click", () => { handleBoostBook(bookId); openBookDrawer(bookId); });
    document.getElementById("dossierDismissBtn").addEventListener("click", () => { closeDrawers(); handleDismissBook(bookId); });
    openDrawer("bookDrawer");
  }

  function handleBoostBook(bookId) {
    const raw = (state.booksData.books || []).find(x => x.id === bookId);
    if (!raw) return;
    const enriched = getActiveBooks(true).find(x => x.id === bookId) || raw;
    const turningOn = raw.user_signal !== "liked";
    raw.user_signal = turningOn ? "liked" : null;
    nudgeTags(enriched.matched_tags || enriched.tags, turningOn ? 0.04 : -0.04);
    if (turningOn) logFeedback("boost", raw.title, `Boosted "${raw.title}" (+8 match)`);
    markDirty(`${turningOn ? "Boosted" : "Unboosted"} "${raw.title}"`);
    renderAll();
    showToast(turningOn ? `★ Boosted "${raw.title}" (+8 match)` : `Removed boost on "${raw.title}"`);
  }

  function handleDismissBook(bookId) {
    const raw = (state.booksData.books || []).find(x => x.id === bookId);
    if (!raw) return;
    const prev = raw.user_signal || null;
    const enriched = getActiveBooks(true).find(x => x.id === bookId) || raw;
    const tile = document.querySelector(`[data-tile-id="${CSS.escape(bookId)}"]`);
    if (tile) tile.classList.add("is-dismissing");
    setTimeout(() => {
      raw.user_signal = "dismissed";
      nudgeTags(enriched.matched_tags || enriched.tags, -0.03);
      logFeedback("dismiss", raw.title, `Dismissed "${raw.title}"`);
      markDirty(`Dismissed "${raw.title}"`);
      renderAll();
      showToast(`Dismissed "${raw.title}"`, () => {
        raw.user_signal = prev;
        nudgeTags(enriched.matched_tags || enriched.tags, 0.03);
        persistLocal();
        renderAll();
      });
    }, 220);
  }

  function renderAuthorsDrawer() {
    document.getElementById("navAuthorCount").textContent = state.authorsData.authors.filter(a => a.tier !== "muted").length;
    let list = [...state.authorsData.authors];
    if (state.authorTierFilter !== "all") list = list.filter(a => a.tier === state.authorTierFilter);
    const order = { core: 0, watchlist: 1, muted: 2 };
    list.sort((a, b) => (order[a.tier] ?? 9) - (order[b.tier] ?? 9) || a.name.localeCompare(b.name));
    document.getElementById("authorsList").innerHTML = list.map(a => `
      <div class="author-row">
        <div class="author-row-top">
          <strong>${escapeHtml(a.name)}</strong>
          <span class="eyebrow">${a.tier}</span>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${a.tier !== "core" ? `<button class="micro-btn" data-move="core" data-aid="${escapeAttr(a.id)}">Promote to Core</button>` : ""}
          ${a.tier !== "watchlist" ? `<button class="micro-btn" data-move="watchlist" data-aid="${escapeAttr(a.id)}">Watchlist</button>` : ""}
          ${a.tier !== "muted" ? `<button class="micro-btn" data-move="muted" data-aid="${escapeAttr(a.id)}">Mute</button>` : ""}
        </div>
      </div>
    `).join("");
    document.getElementById("authorsList").querySelectorAll("[data-move]").forEach(btn => {
      btn.addEventListener("click", () => {
        const a = state.authorsData.authors.find(x => x.id === btn.dataset.aid);
        if (!a) return;
        a.tier = btn.dataset.move;
        a.affinity = a.tier === "core" ? 5 : (a.tier === "watchlist" ? 4 : 1);
        nudgeTags(a.tags, a.tier === "core" ? 0.08 : (a.tier === "muted" ? -0.08 : 0.02));
        logFeedback(a.tier, a.name, `Moved ${a.name} to ${a.tier}`);
        markDirty(`Moved ${a.name} to ${a.tier}`);
        renderAll();
      });
    });
  }

  function renderTasteDrawer() {
    const threshold = Number(state.tasteData.email_threshold || 85);
    document.getElementById("thresholdSlider").value = threshold;
    document.getElementById("thresholdValue").textContent = `${threshold} / 100`;
    const container = document.getElementById("tasteSliders");
    container.innerHTML = Object.entries(state.tasteData.tag_weights || {}).map(([k, v]) => `
      <div>
        <div class="slider-meta">
          <span>${escapeHtml(v.label)}</span>
          <strong id="tval-${k}">${Number(v.weight).toFixed(2)}×</strong>
        </div>
        <input type="range" min="0.2" max="2.0" step="0.05" value="${v.weight}" data-tag="${k}" />
      </div>
    `).join("");
    container.querySelectorAll("input[data-tag]").forEach(inp => {
      inp.addEventListener("input", () => {
        const k = inp.dataset.tag;
        const val = Number(inp.value);
        state.tasteData.tag_weights[k].weight = val;
        updateDiscoveryFocus();
        document.getElementById(`tval-${k}`).textContent = `${val.toFixed(2)}×`;
        markDirty(`Adjusted ${state.tasteData.tag_weights[k].label}`);
        renderSpotlight();
        renderShelf();
      });
    });
    document.getElementById("feedbackLog").innerHTML = (state.tasteData.feedback_history || []).slice(0, 10)
      .map(e => `<div class="log-entry"><strong>${escapeHtml(e.date)}</strong> · ${escapeHtml(e.note || e.target)}</div>`)
      .join("");
  }

  function renderFeedsDrawer() {
    const base = window.location.origin === "null" ? "./" : new URL(".", window.location.href).href;
    const items = [
      { path: "api/upcoming.json", label: "Upcoming JSON API" },
      { path: "api/authors.json", label: "Authors JSON API" },
      { path: "api/taste.json", label: "Taste Profile JSON" },
      { path: "releases.ics", label: "Calendar Feed (.ics)" },
      { path: "feed.xml", label: "RSS Feed (.xml)" }
    ];
    document.getElementById("feedsList").innerHTML = items.map(it => `
      <div class="feed-item">
        <span>${it.label}</span>
        <div style="display:flex;gap:6px">
          <a class="micro-btn" href="${it.path}" target="_blank" style="text-decoration:none">Open</a>
          <button class="micro-btn" data-copy="${escapeAttr(base + it.path)}">Copy</button>
        </div>
      </div>
    `).join("");
    document.getElementById("feedsList").querySelectorAll("[data-copy]").forEach(b => {
      b.addEventListener("click", () => { navigator.clipboard?.writeText(b.dataset.copy); showToast("Copied URL"); });
    });
  }

  function renderAll() {
    renderSpotlight();
    renderCalibration();
    renderShelf();
    renderAuthorsDrawer();
    renderTasteDrawer();
    renderFeedsDrawer();
  }

  async function commitFileToGithub(repo, branch, token, path, obj, message) {
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${path}`;
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" };
    let sha;
    const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, { headers });
    if (getRes.ok) sha = (await getRes.json()).sha;
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(obj, null, 2) + "\n")));
    const putRes = await fetch(apiUrl, { method: "PUT", headers, body: JSON.stringify({ message, content: encoded, branch, sha }) });
    if (!putRes.ok) throw new Error((await putRes.json().catch(() => ({}))).message || `HTTP ${putRes.status}`);
  }

  async function commitAllToGithub() {
    const repo = localStorage.getItem("perihelion_gh_repo") || "drphagefordays/book-tracker";
    const branch = localStorage.getItem("perihelion_gh_branch") || "main";
    const token = localStorage.getItem("perihelion_gh_token");
    if (!token) {
      openDrawer("feedsDrawer");
      showToast("Add your GitHub PAT in Feeds & Sync first");
      return;
    }
    const now = new Date().toISOString();
    state.authorsData.updated_at = now;
    state.tasteData.updated_at = now;
    state.booksData.updated_at = now;
    try {
      showToast("Syncing calibration to GitHub…");
      await commitFileToGithub(repo, branch, token, "data/authors.json", state.authorsData, "Perihelion: update authors");
      await commitFileToGithub(repo, branch, token, "data/taste.json", state.tasteData, "Perihelion: update taste & discovery focus");
      await commitFileToGithub(repo, branch, token, "data/books.json", state.booksData, "Perihelion: update book signals");
      localStorage.removeItem(LOCAL_STATE_KEY);
      state.dirty = false;
      document.getElementById("dirtyBanner").classList.add("hidden");
      showToast("Synced to GitHub for Tuesday's scan!");
    } catch (e) {
      showToast(`Sync failed: ${e.message}`);
    }
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function escapeAttr(s) { return escapeHtml(s); }

  async function loadAll() {
    const savedTheme = localStorage.getItem(THEME_KEY) || "paper";
    document.documentElement.setAttribute("data-theme", savedTheme);

    const [authors, taste, books, runs] = await Promise.all([
      fetch("data/authors.json").then(r => r.json()),
      fetch("data/taste.json").then(r => r.json()),
      fetch("data/books.json").then(r => r.json()),
      fetch("data/runs.json").then(r => r.json())
    ]);
    state.originalSnapshots = { authors: JSON.stringify(authors), taste: JSON.stringify(taste), books: JSON.stringify(books) };
    state.runsData = runs;

    let restored = false;
    try {
      const saved = JSON.parse(localStorage.getItem(LOCAL_STATE_KEY) || "null");
      if (saved && saved.authorsData && saved.tasteData && saved.booksData) {
        state.authorsData = saved.authorsData;
        state.tasteData = saved.tasteData;
        const ids = new Set((saved.booksData.books || []).map(b => b.id));
        const merged = [...(saved.booksData.books || [])];
        for (const rb of books.books || []) if (!ids.has(rb.id)) merged.push(rb);
        state.booksData = { ...saved.booksData, books: merged };
        restored = true;
      }
    } catch {}

    if (!restored) {
      state.authorsData = authors;
      state.tasteData = taste;
      state.booksData = books;
    } else {
      state.dirty = true;
      document.getElementById("dirtyBanner").classList.remove("hidden");
    }

    initCalibrationRound();
    renderAll();
  }

  // Wire controls
  document.querySelectorAll("[data-drawer]").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.dataset.drawer === "feeds") {
        document.getElementById("ghRepoInput").value = localStorage.getItem("perihelion_gh_repo") || "drphagefordays/book-tracker";
        document.getElementById("ghBranchInput").value = localStorage.getItem("perihelion_gh_branch") || "main";
        document.getElementById("ghTokenInput").value = localStorage.getItem("perihelion_gh_token") || "";
      }
      openDrawer(`${btn.dataset.drawer}Drawer`);
    });
  });
  document.getElementById("drawerBackdrop").addEventListener("click", closeDrawers);
  document.querySelectorAll("[data-close-drawer]").forEach(b => b.addEventListener("click", closeDrawers));

  document.getElementById("themeToggleBtn").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "night" ? "paper" : "night";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem(THEME_KEY, next);
  });

  document.getElementById("calSwitchModeBtn").addEventListener("click", () => {
    initCalibrationRound(state.cal.mode === "triage" ? "matchup" : "triage");
    renderCalibration();
  });

  document.querySelectorAll("#releaseTierFilters .filter-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      state.releaseFilter = chip.dataset.filter;
      document.querySelectorAll("#releaseTierFilters .filter-chip").forEach(c => c.classList.toggle("active", c === chip));
      renderShelf();
    });
  });

  document.getElementById("releaseSearch").addEventListener("input", e => {
    state.releaseSearch = e.target.value;
    renderShelf();
  });

  document.getElementById("sortToggleBtn").addEventListener("click", e => {
    state.releaseSort = state.releaseSort === "date" ? "score" : "date";
    e.target.textContent = state.releaseSort === "date" ? "Sort: Chronological ↕" : "Sort: Match Score ↕";
    renderShelf();
  });

  document.querySelectorAll("#authorTierFilters .filter-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      state.authorTierFilter = chip.dataset.tier;
      document.querySelectorAll("#authorTierFilters .filter-chip").forEach(c => c.classList.toggle("active", c === chip));
      renderAuthorsDrawer();
    });
  });

  document.getElementById("addAuthorForm").addEventListener("submit", e => {
    e.preventDefault();
    const name = document.getElementById("newAuthorName").value.trim();
    const tier = document.getElementById("newAuthorTier").value;
    if (!name) return;
    const id = slugify(name);
    if (!state.authorsData.authors.some(a => a.id === id)) {
      state.authorsData.authors.push({ id, name, tier, affinity: tier === "core" ? 5 : 4, tags: ["space-opera", "hard-sf"], notable_works: [], similar_to: [] });
      markDirty(`Added ${name}`);
      renderAll();
    }
    document.getElementById("newAuthorName").value = "";
  });

  document.getElementById("thresholdSlider").addEventListener("input", e => {
    state.tasteData.email_threshold = Number(e.target.value);
    document.getElementById("thresholdValue").textContent = `${e.target.value} / 100`;
    markDirty("Updated email threshold");
    renderSpotlight();
    renderShelf();
  });

  document.getElementById("commitGithubBtn").addEventListener("click", commitAllToGithub);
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

  document.getElementById("saveGhSettings").addEventListener("click", () => {
    localStorage.setItem("perihelion_gh_repo", document.getElementById("ghRepoInput").value.trim());
    localStorage.setItem("perihelion_gh_branch", document.getElementById("ghBranchInput").value.trim() || "main");
    localStorage.setItem("perihelion_gh_token", document.getElementById("ghTokenInput").value.trim());
    showToast("Saved GitHub token to this browser");
  });
  document.getElementById("clearGhSettings").addEventListener("click", () => {
    localStorage.removeItem("perihelion_gh_token");
    document.getElementById("ghTokenInput").value = "";
    showToast("Cleared saved token");
  });

  loadAll().catch(() => showToast("Serve over HTTP or GitHub Pages to load data."));
})();
