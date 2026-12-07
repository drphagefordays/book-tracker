(() => {
  const LOCAL_STATE_KEY = "perihelion_local_state_v1";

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
    justBoostedId: null,
    cal: { mode: "triage", queue: [], index: 0, deltas: {}, decisions: [] }
  };

  function slugify(str) {
    return (str || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
  }

  function domainFromUrl(url) {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
  }

  function daysUntil(isoDate) {
    if (!isoDate || isoDate.length < 10) return null;
    const target = new Date(isoDate + "T00:00:00");
    if (Number.isNaN(target.getTime())) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((target - today) / 86400000);
  }

  function formatTCode(days, isoDate) {
    if (days === null) return isoDate ? `ETA ${isoDate}` : "ETA TBA";
    if (days < 0) return `OUT ${isoDate}`;
    if (days === 0) return "T-000D // TODAY";
    return `T-${String(days).padStart(3, "0")}D${days <= 7 ? " // LAUNCH" : ""}`;
  }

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
    const tw = taste.tag_weights || {};
    let tagPts = 0;
    const matchedTags = [];
    for (const t of [...tagSet].sort()) {
      if (tw[t]) {
        tagPts += Number(tw[t].weight || 1) * 5;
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
    document.getElementById("dirtySummary").textContent = (msg || "CALIBRATION STORED LOCALLY").toUpperCase();
    document.getElementById("dirtyBanner").classList.remove("hidden");
  }

  function showToast(msg, undoFn) {
    const el = document.getElementById("toast");
    el.innerHTML = `<span>${escapeHtml(msg)}</span>`;
    if (undoFn) {
      const btn = document.createElement("button");
      btn.className = "keycap keycap-orange keycap-xs";
      btn.textContent = "UNDO";
      btn.addEventListener("click", () => { undoFn(); el.classList.add("hidden"); });
      el.appendChild(btn);
    }
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), undoFn ? 5000 : 3000);
  }

  /* ==================== BAY 01: OLED ORBITAL RADAR ==================== */
  function renderRadarAndTelemetry() {
    const authors = state.authorsData.authors;
    const books = getActiveBooks();
    document.getElementById("kpiCore").textContent = authors.filter(a => a.tier === "core").length;
    document.getElementById("kpiWatchlist").textContent = authors.filter(a => a.tier === "watchlist").length;
    document.getElementById("kpiUpcoming").textContent = books.length;
    document.getElementById("kpiTriggers").textContent = books.filter(b => b.triggers_email).length;
    document.getElementById("navAuthorCount").textContent = authors.filter(a => a.tier !== "muted").length;
    document.getElementById("oledThresholdReadout").textContent = `EMAIL ≥ ${state.tasteData.email_threshold || 85}`;

    const latestRun = (state.runsData.runs || []).slice(-1)[0];
    document.getElementById("lastScanStamp").textContent = latestRun ? `SCAN ${latestRun.date}` : "STANDBY";

    const svg = document.getElementById("orbitalRadar");
    const lockLabel = document.getElementById("oledLockLabel");
    const cx = 56, cy = 99;
    const rings = [
      { r: 58, label: "30D" },
      { r: 138, label: "90D" },
      { r: 235, label: "180D" },
      { r: 355, label: "365D" }
    ];

    let html = `
      <line x1="${cx}" y1="12" x2="${cx}" y2="186" stroke="rgba(255,255,255,0.06)" />
      <line x1="16" y1="${cy}" x2="466" y2="${cy}" stroke="rgba(255,255,255,0.06)" />
      <circle cx="${cx}" cy="${cy}" r="18" fill="rgba(232,93,38,0.18)" />
      <circle cx="${cx}" cy="${cy}" r="6" fill="#e85d26" />
      <text x="${cx}" y="${cy + 26}" text-anchor="middle" fill="#e85d26" font-family="JetBrains Mono" font-size="8.5">NOW</text>
    `;

    for (const r of rings) {
      html += `<circle cx="${cx}" cy="${cy}" r="${r.r}" fill="none" stroke="rgba(255,255,255,0.11)" stroke-dasharray="2 5" />`;
      html += `<text x="${cx + r.r + 4}" y="${cy - 4}" fill="rgba(147,152,160,0.75)" font-family="JetBrains Mono" font-size="8.5">${r.label}</text>`;
    }

    books.forEach((b, idx) => {
      const d = b.days_until_release === null ? 260 : Math.max(0, Math.min(365, b.days_until_release));
      const dist = 36 + (Math.log1p(d) / Math.log1p(365)) * 345;
      const angle = (((idx * 137.5) % 66) - 33) * (Math.PI / 180);
      const x = cx + Math.cos(angle) * dist;
      const y = cy + Math.sin(angle) * dist;
      const color = b.tier === "core" ? "#e85d26" : "#38bdf8";
      const r = 4.5 + (b.match_score / 100) * 4.5;
      html += `
        <g class="radar-blip" data-id="${escapeAttr(b.id)}" data-idx="${idx}" style="cursor:pointer">
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r + 4).toFixed(1)}" fill="${color}" fill-opacity="0.18" />
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${color}" stroke="#111214" stroke-width="1.4" />
        </g>
      `;
    });

    svg.innerHTML = html;
    svg.querySelectorAll(".radar-blip").forEach(blip => {
      const b = books[Number(blip.dataset.idx)];
      blip.addEventListener("mouseenter", () => {
        lockLabel.textContent = `${b.title.toUpperCase()} · ${b.match_score}/100 · ${formatTCode(b.days_until_release, b.release_date)}`;
        lockLabel.style.color = "#f59e0b";
      });
      blip.addEventListener("mouseleave", () => {
        lockLabel.textContent = "HOVER OR CLICK SIGNAL";
        lockLabel.style.color = "";
      });
      blip.addEventListener("click", () => {
        const card = document.querySelector(`[data-card-id="${CSS.escape(b.id)}"]`);
        if (card) {
          card.scrollIntoView({ behavior: "smooth", block: "center" });
          card.classList.add("just-boosted");
          setTimeout(() => card.classList.remove("just-boosted"), 600);
        }
      });
    });
  }

  /* ==================== BAY 02: OLED CALIBRATION CONSOLE ==================== */
  function initCalibrationRound(preferredMode) {
    const unrated = getActiveBooks().filter(b => !b.user_signal);
    const mode = preferredMode || (unrated.length > 0 ? "triage" : "matchup");
    if (mode === "triage" && unrated.length > 0) {
      unrated.sort((a, b) => b.match_score - a.match_score);
      state.cal = { mode: "triage", queue: unrated.slice(0, 3), index: 0, deltas: {}, decisions: [] };
    } else {
      const shuffled = [...TASTE_MATCHUPS].sort(() => Math.random() - 0.5).slice(0, 3);
      state.cal = { mode: "matchup", queue: shuffled, index: 0, deltas: {}, decisions: [] };
    }
  }

  function renderCalibration() {
    const q = state.cal;
    const progressText = document.getElementById("calProgressText");
    const progressFill = document.getElementById("calProgressFill");
    const switchBtn = document.getElementById("calSwitchModeBtn");
    const screen = document.getElementById("calScreenBody");
    const keyRow = document.getElementById("calKeyRow");

    switchBtn.textContent = q.mode === "triage" ? "MODE: A/B" : "MODE: TRIAGE";

    if (q.index >= q.queue.length) {
      progressText.textContent = "COMPLETE";
      progressFill.style.width = "100%";
      const deltas = Object.entries(q.deltas).filter(([, v]) => Math.abs(v) > 0.001);
      const focus = (state.tasteData.discovery_focus || []).map(t => state.tasteData.tag_weights[t]?.label || t);
      screen.innerHTML = `
        <div>
          <div class="oled-author" style="color:#4ade80">● CALIBRATION LOCKED</div>
          <div class="oled-title">Taste Engine Updated</div>
          <p class="oled-blurb">Tuesday Antigravity Discovery Focus: <strong style="color:#fff">${escapeHtml(focus.join(" · "))}</strong></p>
        </div>
        <div class="oled-tags">
          ${deltas.map(([t, v]) => `<span class="oled-chip">${escapeHtml(state.tasteData.tag_weights[t]?.label || t)} ${v > 0 ? "+" : ""}${v.toFixed(2)}×</span>`).join("")}
        </div>
      `;
      keyRow.className = "cal-key-row two-keys";
      keyRow.innerHTML = `
        <button id="calNextBtn" class="keycap">NEXT 3 SIGNALS</button>
        <button id="calSyncBtn" class="keycap keycap-orange">COMMIT TO GITHUB</button>
      `;
      document.getElementById("calNextBtn").addEventListener("click", () => { initCalibrationRound(); renderCalibration(); });
      document.getElementById("calSyncBtn").addEventListener("click", commitAllToGithub);
      return;
    }

    progressText.textContent = `0${q.index + 1} / 0${q.queue.length}`;
    progressFill.style.width = `${Math.round(((q.index + 1) / q.queue.length) * 100)}%`;

    if (q.mode === "triage") {
      const b = q.queue[q.index];
      screen.innerHTML = `
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <span class="oled-author">${escapeHtml(b.author)}</span>
            <span class="oled-chip" style="color:#f59e0b">${b.match_score}/100 · ${escapeHtml(formatTCode(b.days_until_release, b.release_date))}</span>
          </div>
          <div class="oled-title">${escapeHtml(b.title)}</div>
          <p class="oled-blurb">${escapeHtml(b.synopsis || "")}</p>
        </div>
        <div class="oled-tags">
          ${(b.matched_tags || []).map(t => `<span class="oled-chip">${escapeHtml(t)}</span>`).join("")}
          <span class="oled-chip">${escapeHtml(b.imprint || b.source_name || "ANNOUNCED")}</span>
        </div>
      `;
      keyRow.className = "cal-key-row";
      keyRow.innerHTML = `
        <button class="keycap keycap-dark" data-triage="pass">[1] ✕ PASS</button>
        <button class="keycap" data-triage="radar">[2] ◎ RADAR</button>
        <button class="keycap keycap-orange" data-triage="must">[3] ★ MUST READ</button>
      `;
      keyRow.querySelectorAll("[data-triage]").forEach(btn => btn.addEventListener("click", () => applyTriage(btn.dataset.triage)));
    } else {
      const m = q.queue[q.index];
      screen.innerHTML = `
        <div class="oled-author">SELECT PREFERRED SIGNAL VECTOR</div>
        <div class="oled-vs-grid">
          <div class="oled-vs-panel">
            <span class="oled-chip" style="align-self:flex-start;color:#f59e0b">OPT A</span>
            <strong style="font-size:13.5px;color:#fff">${escapeHtml(m.a.title)}</strong>
            <span style="font-size:11.5px;color:#9ea4ad">${escapeHtml(m.a.sub)}</span>
          </div>
          <div class="oled-vs-panel">
            <span class="oled-chip" style="align-self:flex-start;color:#38bdf8">OPT B</span>
            <strong style="font-size:13.5px;color:#fff">${escapeHtml(m.b.title)}</strong>
            <span style="font-size:11.5px;color:#9ea4ad">${escapeHtml(m.b.sub)}</span>
          </div>
        </div>
      `;
      keyRow.className = "cal-key-row two-keys";
      keyRow.innerHTML = `
        <button class="keycap keycap-orange" data-vs="a">[1] SELECT A</button>
        <button class="keycap" data-vs="b">[2] SELECT B</button>
      `;
      keyRow.querySelectorAll("[data-vs]").forEach(btn => btn.addEventListener("click", () => applyMatchup(btn.dataset.vs)));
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
      logFeedback("pass", b.title, `Passed "${b.title}" (-0.04× tags)`);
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

  /* ==================== BAY 03: HARDWARE MODULE CARDS ==================== */
  function renderModules() {
    const grid = document.getElementById("releasesGrid");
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

    if (state.releaseSort === "score") books.sort((a, b) => b.match_score - a.match_score);
    else books.sort((a, b) => (a.release_date || "9999").localeCompare(b.release_date || "9999") || b.match_score - a.match_score);

    if (!books.length) {
      grid.innerHTML = `<p class="drawer-note">NO SIGNALS MATCH CURRENT FILTER.</p>`;
      return;
    }

    const threshold = Number(state.tasteData.email_threshold || 85);
    grid.innerHTML = books.map(b => {
      const isLiked = b.user_signal === "liked";
      const justBoosted = state.justBoostedId === b.id;
      const ledClass = isLiked ? "led-orange" : (b.tier === "core" ? "led-orange" : "led-cobalt");
      const sourceLabel = b.source_name || b.imprint || domainFromUrl(b.url) || "WEB CATALOG";
      const bd = b.breakdown || {};
      const bdText = `BASE ${bd.tierBase || 0} · AFF +${bd.affinityBonus || 0} · TAGS +${bd.tagScore || 0} · AWARDS +${bd.awardScore || 0} · IMP +${bd.imprintScore || 0}${bd.feedbackBonus ? ` · BOOST +${bd.feedbackBonus}` : ""}`;

      return `
        <article class="mod-card tier-${b.tier} ${isLiked ? "is-liked" : ""} ${justBoosted ? "just-boosted" : ""}" data-card-id="${escapeAttr(b.id)}">
          <div class="mod-top">
            <div class="mod-status">
              <span class="led ${ledClass}"></span>
              <span>${escapeHtml(formatTCode(b.days_until_release, b.release_date))}</span>
              ${b.triggers_email ? `<span class="txt-orange">· EMAIL</span>` : ""}
            </div>
            <div class="micro-oled ${b.match_score >= threshold ? "high" : ""}" title="Match Score">${b.match_score}</div>
          </div>

          <div>
            <div class="mod-author">${escapeHtml(b.author)}</div>
            <h3 class="mod-title">${escapeHtml(b.title)}</h3>
          </div>

          <p class="mod-synopsis">${escapeHtml(b.synopsis || "")}</p>

          <div class="mod-tags">
            ${(b.matched_tags || []).map(t => `<span class="mod-chip">${escapeHtml(t)}</span>`).join("")}
            ${(b.awards || []).map(a => `<span class="mod-chip">★ ${escapeHtml(a)}</span>`).join("")}
          </div>

          <div class="mod-source">
            <span>${escapeHtml((b.imprint ? `${b.imprint} · ` : "") + sourceLabel)}</span>
            ${b.url ? `<a href="${escapeAttr(b.url)}" target="_blank" rel="noopener">SOURCE ↗</a>` : ""}
          </div>

          <details class="mod-breakdown">
            <summary>▸ TELEMETRY BREAKDOWN</summary>
            <div class="mod-breakdown-body">${bdText}</div>
          </details>

          <div class="mod-keys">
            <button class="keycap keycap-sm keycap-boost ${isLiked ? "keycap-orange" : ""}" data-boost="${escapeAttr(b.id)}">
              <span class="led ${isLiked ? "led-mint" : "led-off"}"></span>
              ${isLiked ? "BOOSTED (+8)" : "▲ BOOST"}
            </button>
            <button class="keycap keycap-sm" data-dismiss="${escapeAttr(b.id)}">✕ PASS</button>
          </div>
        </article>
      `;
    }).join("");

    state.justBoostedId = null;
    grid.querySelectorAll("[data-boost]").forEach(btn => btn.addEventListener("click", () => handleBoostBook(btn.dataset.boost)));
    grid.querySelectorAll("[data-dismiss]").forEach(btn => btn.addEventListener("click", () => handleDismissBook(btn.dataset.dismiss)));
  }

  function handleBoostBook(bookId) {
    const raw = (state.booksData.books || []).find(x => x.id === bookId);
    if (!raw) return;
    const enriched = getActiveBooks(true).find(x => x.id === bookId) || raw;
    const on = raw.user_signal !== "liked";
    raw.user_signal = on ? "liked" : null;
    nudgeTags(enriched.matched_tags || enriched.tags, on ? 0.04 : -0.04);
    if (on) {
      state.justBoostedId = bookId;
      logFeedback("boost", raw.title, `Boosted "${raw.title}" (+8 match)`);
    }
    markDirty(`${on ? "Boosted" : "Unboosted"} "${raw.title}"`);
    renderAll();
    showToast(on ? `★ BOOSTED "${raw.title}" (+8 MATCH)` : `REMOVED BOOST ON "${raw.title}"`);
  }

  function handleDismissBook(bookId) {
    const raw = (state.booksData.books || []).find(x => x.id === bookId);
    if (!raw) return;
    const prev = raw.user_signal || null;
    const enriched = getActiveBooks(true).find(x => x.id === bookId) || raw;
    const card = document.querySelector(`[data-card-id="${CSS.escape(bookId)}"]`);
    if (card) card.classList.add("is-dismissing");
    setTimeout(() => {
      raw.user_signal = "dismissed";
      nudgeTags(enriched.matched_tags || enriched.tags, -0.03);
      logFeedback("dismiss", raw.title, `Dismissed "${raw.title}"`);
      markDirty(`Dismissed "${raw.title}"`);
      renderAll();
      showToast(`DISMISSED "${raw.title}"`, () => {
        raw.user_signal = prev;
        nudgeTags(enriched.matched_tags || enriched.tags, 0.03);
        persistLocal();
        renderAll();
      });
    }, 200);
  }

  /* ==================== DRAWERS ==================== */
  function openDrawer(id) {
    document.querySelectorAll(".drawer").forEach(d => d.classList.add("hidden"));
    document.getElementById("drawerBackdrop").classList.remove("hidden");
    document.getElementById(id).classList.remove("hidden");
  }
  function closeDrawers() {
    document.querySelectorAll(".drawer").forEach(d => d.classList.add("hidden"));
    document.getElementById("drawerBackdrop").classList.add("hidden");
  }

  function renderAuthorsDrawer() {
    let list = [...state.authorsData.authors];
    if (state.authorTierFilter !== "all") list = list.filter(a => a.tier === state.authorTierFilter);
    const order = { core: 0, watchlist: 1, muted: 2 };
    list.sort((a, b) => (order[a.tier] ?? 9) - (order[b.tier] ?? 9) || a.name.localeCompare(b.name));
    document.getElementById("authorsList").innerHTML = list.map(a => `
      <div class="author-row">
        <div class="author-row-top">
          <strong>${escapeHtml(a.name)}</strong>
          <span class="engraved-muted">${a.tier.toUpperCase()}</span>
        </div>
        <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
          ${a.tier !== "core" ? `<button class="keycap keycap-orange keycap-xs" data-move="core" data-aid="${escapeAttr(a.id)}">CORE</button>` : ""}
          ${a.tier !== "watchlist" ? `<button class="keycap keycap-xs" data-move="watchlist" data-aid="${escapeAttr(a.id)}">WATCH</button>` : ""}
          ${a.tier !== "muted" ? `<button class="keycap keycap-xs" data-move="muted" data-aid="${escapeAttr(a.id)}">MUTE</button>` : ""}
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
      <div class="fader-box">
        <div class="fader-meta">
          <span>${escapeHtml(v.label)}</span>
          <strong id="tval-${k}" class="txt-orange">${Number(v.weight).toFixed(2)}×</strong>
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
        renderRadarAndTelemetry();
        renderModules();
      });
    });
    document.getElementById("feedbackLog").innerHTML = (state.tasteData.feedback_history || []).slice(0, 10)
      .map(e => `<div class="log-entry" style="font-family:var(--mono);font-size:11px"><strong>${escapeHtml(e.date)}</strong> · ${escapeHtml(e.note || e.target)}</div>`)
      .join("");
  }

  function renderFeedsDrawer() {
    const base = window.location.origin === "null" ? "./" : new URL(".", window.location.href).href;
    const items = [
      { path: "api/upcoming.json", label: "UPCOMING JSON API" },
      { path: "api/authors.json", label: "AUTHORS JSON API" },
      { path: "api/taste.json", label: "TASTE PROFILE JSON" },
      { path: "releases.ics", label: "CALENDAR FEED (.ICS)" },
      { path: "feed.xml", label: "RSS FEED (.XML)" }
    ];
    document.getElementById("feedsList").innerHTML = items.map(it => `
      <div class="feed-item">
        <span style="font-family:var(--mono);font-size:11px">${it.label}</span>
        <div style="display:flex;gap:6px">
          <a class="keycap keycap-xs" href="${it.path}" target="_blank" style="text-decoration:none">OPEN</a>
          <button class="keycap keycap-xs" data-copy="${escapeAttr(base + it.path)}">COPY</button>
        </div>
      </div>
    `).join("");
    document.getElementById("feedsList").querySelectorAll("[data-copy]").forEach(b => {
      b.addEventListener("click", () => { navigator.clipboard?.writeText(b.dataset.copy); showToast("COPIED FEED URL"); });
    });
  }

  function renderAll() {
    renderRadarAndTelemetry();
    renderCalibration();
    renderModules();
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
      showToast("ADD GITHUB PAT IN SYNC & FEEDS FIRST");
      return;
    }
    const now = new Date().toISOString();
    state.authorsData.updated_at = now;
    state.tasteData.updated_at = now;
    state.booksData.updated_at = now;
    try {
      showToast("TRANSMITTING CALIBRATION TO GITHUB...");
      await commitFileToGithub(repo, branch, token, "data/authors.json", state.authorsData, "Perihelion: update authors");
      await commitFileToGithub(repo, branch, token, "data/taste.json", state.tasteData, "Perihelion: update taste & discovery focus");
      await commitFileToGithub(repo, branch, token, "data/books.json", state.booksData, "Perihelion: update book signals");
      localStorage.removeItem(LOCAL_STATE_KEY);
      state.dirty = false;
      document.getElementById("dirtyBanner").classList.add("hidden");
      showToast("SYNCED TO GITHUB FOR TUESDAY RUN");
    } catch (e) {
      showToast(`SYNC FAILED: ${e.message}`);
    }
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function escapeAttr(s) { return escapeHtml(s); }

  async function loadAll() {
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

  document.getElementById("calSwitchModeBtn").addEventListener("click", () => {
    initCalibrationRound(state.cal.mode === "triage" ? "matchup" : "triage");
    renderCalibration();
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") { closeDrawers(); return; }
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (state.cal.index >= state.cal.queue.length) return;
    if (state.cal.mode === "triage") {
      if (e.key === "1") applyTriage("pass");
      else if (e.key === "2") applyTriage("radar");
      else if (e.key === "3") applyTriage("must");
    } else {
      if (e.key === "1") applyMatchup("a");
      else if (e.key === "2") applyMatchup("b");
    }
  });

  document.querySelectorAll("#releaseTierFilters .switch-key").forEach(btn => {
    btn.addEventListener("click", () => {
      state.releaseFilter = btn.dataset.filter;
      document.querySelectorAll("#releaseTierFilters .switch-key").forEach(b => b.classList.toggle("active", b === btn));
      renderModules();
    });
  });

  document.getElementById("releaseSearch").addEventListener("input", e => {
    state.releaseSearch = e.target.value;
    renderModules();
  });

  document.getElementById("sortToggleBtn").addEventListener("click", e => {
    state.releaseSort = state.releaseSort === "date" ? "score" : "date";
    e.target.textContent = state.releaseSort === "date" ? "SORT: SOONEST" : "SORT: MATCH SCORE";
    renderModules();
  });

  document.querySelectorAll("#authorTierFilters .switch-key").forEach(btn => {
    btn.addEventListener("click", () => {
      state.authorTierFilter = btn.dataset.tier;
      document.querySelectorAll("#authorTierFilters .switch-key").forEach(b => b.classList.toggle("active", b === btn));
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
    renderRadarAndTelemetry();
    renderModules();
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
    showToast("RESET TO REPO SNAPSHOT");
  });

  document.getElementById("saveGhSettings").addEventListener("click", () => {
    localStorage.setItem("perihelion_gh_repo", document.getElementById("ghRepoInput").value.trim());
    localStorage.setItem("perihelion_gh_branch", document.getElementById("ghBranchInput").value.trim() || "main");
    localStorage.setItem("perihelion_gh_token", document.getElementById("ghTokenInput").value.trim());
    showToast("SAVED GITHUB TOKEN LOCALLY");
  });
  document.getElementById("clearGhSettings").addEventListener("click", () => {
    localStorage.removeItem("perihelion_gh_token");
    document.getElementById("ghTokenInput").value = "";
    showToast("CLEARED SAVED TOKEN");
  });

  loadAll().catch(() => showToast("SERVE OVER HTTP OR GITHUB PAGES TO LOAD DATA."));
})();
