(() => {
  const SAMPLE_BOOKS = [
    {
      id: "demo-1",
      author: "Adrian Tchaikovsky",
      author_id: "adrian-tchaikovsky",
      title: "Sample Signal: Deep-Orbit Evolution",
      release_date: offsetDays(5),
      status: "Launching This Week",
      tags: ["alien-biology-uplift", "hard-sf", "first-contact"],
      awards: ["Arthur C. Clarke"],
      imprint: "Tor",
      synopsis: "Demo telemetry card showing how a Core Favorite launching within 7 days orbits closest to perihelion and receives a launch-week urgency boost.",
      url: "https://en.wikipedia.org/wiki/Adrian_Tchaikovsky",
      last_reported: "Demo"
    },
    {
      id: "demo-2",
      author: "Alastair Reynolds",
      author_id: "alastair-reynolds",
      title: "Sample Signal: Ephemeris of the Lighthugger",
      release_date: offsetDays(38),
      status: "New Announcement",
      tags: ["hard-sf", "space-opera", "cosmology"],
      awards: [],
      imprint: "Gollancz",
      synopsis: "Demo telemetry card illustrating a freshly announced grand space-opera release from a Core Favorite.",
      url: "https://en.wikipedia.org/wiki/Alastair_Reynolds",
      last_reported: "Demo"
    },
    {
      id: "demo-3",
      author: "Martha Wells",
      author_id: "martha-wells",
      title: "Sample Signal: Rogue Telemetry",
      release_date: offsetDays(62),
      status: "New Announcement",
      tags: ["post-human-ai", "cozy-humanist-sf", "space-opera"],
      awards: ["Hugo", "Nebula"],
      imprint: "Tor",
      synopsis: "Demo telemetry card for a Watchlist author with Hugo pedigree—watch how adjusting the Email Threshold or Taste Sliders toggles whether it triggers an email!",
      url: "https://en.wikipedia.org/wiki/Martha_Wells",
      last_reported: "Demo"
    },
    {
      id: "demo-4",
      author: "Ray Nayler",
      author_id: "ray-nayler",
      title: "Sample Signal: Pelagic Minds",
      release_date: offsetDays(94),
      status: "Date Updated",
      tags: ["first-contact", "alien-biology-uplift", "climate-sf"],
      awards: ["Locus"],
      imprint: "Orbit",
      synopsis: "Demo telemetry card for a Watchlist author exploring non-human intelligence and ecological adaptation.",
      url: "https://en.wikipedia.org/wiki/Ray_Nayler",
      last_reported: "Demo"
    },
    {
      id: "demo-5",
      author: "Suzanne Palmer",
      author_id: "suzanne-palmer",
      title: "Sample Signal: Outer Rim Salvage",
      release_date: offsetDays(128),
      status: "Discovered",
      tags: ["space-opera", "post-human-ai", "hard-sf"],
      awards: ["Hugo"],
      imprint: "DAW",
      synopsis: "Demo telemetry card showing how a dynamically discovered related author appears on the radar and can be promoted to Watchlist or Core.",
      url: "https://en.wikipedia.org/wiki/Suzanne_Palmer",
      last_reported: "Demo"
    }
  ];

  const state = {
    authorsData: null,
    tasteData: null,
    booksData: null,
    runsData: null,
    originalSnapshots: null,
    demoMode: false,
    dirty: false,
    releaseFilter: "all",
    releaseSort: "date",
    releaseSearch: "",
    authorTierFilter: "all",
    authorSearch: ""
  };

  function offsetDays(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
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

  function getActiveBooks() {
    const raw = state.demoMode ? SAMPLE_BOOKS : (state.booksData.books || []);
    return raw.map(b => {
      const s = scoreBook(b);
      return { ...b, match_score: s.score, tier: s.tier, days_until_release: s.days, triggers_email: s.triggers, matched_tags: s.matchedTags, breakdown: s.breakdown };
    }).filter(b => b.tier !== "muted");
  }

  async function loadAll() {
    const [authors, taste, books, runs] = await Promise.all([
      fetch("data/authors.json").then(r => r.json()),
      fetch("data/taste.json").then(r => r.json()),
      fetch("data/books.json").then(r => r.json()),
      fetch("data/runs.json").then(r => r.json())
    ]);
    state.authorsData = authors;
    state.tasteData = taste;
    state.booksData = books;
    state.runsData = runs;
    state.originalSnapshots = {
      authors: JSON.stringify(authors),
      taste: JSON.stringify(taste),
      books: JSON.stringify(books)
    };
    renderAll();
  }

  function markDirty(msg) {
    state.dirty = true;
    document.getElementById("dirtySummary").textContent = msg || "Unsaved changes to your authors or taste profile.";
    document.getElementById("dirtyBanner").classList.remove("hidden");
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 3200);
  }

  function renderTelemetry() {
    const authors = state.authorsData.authors;
    const books = getActiveBooks();
    document.getElementById("kpiCore").textContent = authors.filter(a => a.tier === "core").length;
    document.getElementById("kpiWatchlist").textContent = authors.filter(a => a.tier === "watchlist").length;
    document.getElementById("kpiUpcoming").textContent = books.length;
    document.getElementById("kpiTriggers").textContent = books.filter(b => b.triggers_email).length;

    const latestRun = (state.runsData.runs || []).slice(-1)[0];
    document.getElementById("lastScanStamp").textContent = state.demoMode
      ? "PREVIEWING SAMPLE TELEMETRY"
      : (latestRun ? `LAST SCAN: ${latestRun.date}` : "AWAITING FIRST WEEKLY SCAN");

    const topTags = Object.entries(state.tasteData.tag_weights || {})
      .sort((a, b) => b[1].weight - a[1].weight)
      .slice(0, 5);
    document.getElementById("topTasteChips").innerHTML = topTags
      .map(([k, v]) => `<span class="chip amber-chip">${v.label} · ${Number(v.weight).toFixed(2)}×</span>`)
      .join("");
  }

  function renderOrbitalRadar() {
    const svg = document.getElementById("orbitalRadar");
    const tooltip = document.getElementById("radarTooltip");
    const books = getActiveBooks();
    const cx = 62, cy = 110;
    const rings = [
      { r: 58, label: "7D" },
      { r: 128, label: "30D" },
      { r: 215, label: "90D" },
      { r: 325, label: "180D+" }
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
      const d = b.days_until_release === null ? 150 : Math.max(0, Math.min(200, b.days_until_release));
      const dist = 42 + (Math.log1p(d) / Math.log1p(200)) * 310;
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
        const dStr = b.days_until_release !== null ? `T-${b.days_until_release}d` : "TBA";
        tooltip.innerHTML = `<strong>${escapeHtml(b.title)}</strong> — ${escapeHtml(b.author)} · <span class="amber">${b.match_score}/100</span> · ${dStr}`;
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
          <h3>Quiet Skies on the Radar</h3>
          <p class="hint">No upcoming releases match this view yet. Run your first Tuesday scan (or a test run in Antigravity) to populate live release telemetry, or preview the interactive radar with sample cards.</p>
          <div style="margin-top:14px">
            <button id="emptyDemoBtn" class="btn btn-amber">${state.demoMode ? "Clear Filter" : "Preview Sample Telemetry"}</button>
          </div>
        </div>
      `;
      document.getElementById("emptyDemoBtn").addEventListener("click", () => {
        if (state.demoMode) {
          state.releaseFilter = "all";
          state.releaseSearch = "";
          document.getElementById("releaseSearch").value = "";
          document.querySelectorAll("#releaseTierFilters .pill").forEach(p => p.classList.toggle("active", p.dataset.filter === "all"));
          renderReleases();
        } else {
          toggleDemoMode();
        }
      });
      return;
    }

    grid.innerHTML = books.map(b => {
      const d = b.days_until_release;
      const countdown = d === null ? "DATE TBA" : (d < 0 ? "RELEASED" : (d <= 7 ? `T-${d}D · LAUNCH WEEK` : `T-${d}D · ${b.release_date}`));
      const bd = b.breakdown;
      const bdText = `Base ${bd.tierBase} + Aff ${bd.affinityBonus} + Tags ${bd.tagScore} + Awards ${bd.awardScore} + Imp ${bd.imprintScore} + Launch ${bd.launchBonus}${bd.feedbackBonus ? ` + Signal ${bd.feedbackBonus}` : ""}`;
      return `
        <article class="book-card">
          <div class="book-card-head">
            <div>
              <div class="book-author">${escapeHtml(b.author)}</div>
              <h3 class="book-title">${escapeHtml(b.title)}</h3>
            </div>
            <div class="score-pill ${b.match_score >= Number(state.tasteData.email_threshold || 85) ? "high" : ""}">
              ${b.match_score}/100
            </div>
          </div>
          <div class="meta-row">
            <span class="badge badge-${b.tier}">${b.tier}</span>
            ${d !== null && d >= 0 && d <= 7 ? `<span class="badge badge-launch">LAUNCH WEEK</span>` : ""}
            <span>${escapeHtml(countdown)}</span>
            ${b.triggers_email ? `<span class="emerald">● EMAIL TRIGGER</span>` : ""}
          </div>
          <p class="book-synopsis">${escapeHtml(b.synopsis || "")}</p>
          <div class="chip-row">
            ${(b.matched_tags || []).map(t => `<span class="chip">${escapeHtml(t)}</span>`).join("")}
            ${(b.awards || []).map(a => `<span class="chip amber-chip">★ ${escapeHtml(a)}</span>`).join("")}
          </div>
          <div class="breakdown">${bdText}</div>
          <div class="book-actions">
            ${b.url ? `<a href="${escapeAttr(b.url)}" target="_blank" rel="noopener">Source / Pre-order ↗</a>` : `<span class="mono-muted">No link</span>`}
            <div style="display:flex;gap:6px">
              <button class="btn btn-ghost btn-sm" data-signal="liked" data-id="${escapeAttr(b.id)}">▲ Boost</button>
              <button class="btn btn-ghost btn-sm" data-signal="dismissed" data-id="${escapeAttr(b.id)}">✕ Dismiss</button>
            </div>
          </div>
        </article>
      `;
    }).join("");

    grid.querySelectorAll("[data-signal]").forEach(btn => {
      btn.addEventListener("click", () => {
        const list = state.demoMode ? SAMPLE_BOOKS : state.booksData.books;
        const target = list.find(x => x.id === btn.dataset.id);
        if (!target) return;
        target.user_signal = target.user_signal === btn.dataset.signal ? null : btn.dataset.signal;
        if (!state.demoMode) markDirty(`Updated signal for "${target.title}".`);
        renderAll();
      });
    });
  }

  function renderAuthors() {
    const grid = document.getElementById("authorsGrid");
    let list = [...state.authorsData.authors];
    if (state.authorTierFilter !== "all") {
      list = list.filter(a => a.tier === state.authorTierFilter);
    }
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
        <div class="chip-row">
          ${(a.tags || []).map(t => `<span class="chip">${escapeHtml(t)}</span>`).join("")}
        </div>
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
    for (const tag of author.tags || []) {
      const tw = state.tasteData.tag_weights[tag];
      if (tw) tw.weight = Math.round(Math.max(0.2, Math.min(2.0, Number(tw.weight) + delta)) * 100) / 100;
    }
    state.tasteData.feedback_history = state.tasteData.feedback_history || [];
    state.tasteData.feedback_history.unshift({
      date: new Date().toISOString().slice(0, 10),
      action: targetTier,
      target: author.name,
      note: `Moved ${author.name} to ${targetTier} (${delta >= 0 ? "+" : ""}${delta} tag nudge)`
    });

    markDirty(`Moved ${author.name} to ${targetTier} and updated taste weights.`);
    renderAll();
  }

  function renderTaste() {
    const threshold = Number(state.tasteData.email_threshold || 85);
    const tSlider = document.getElementById("thresholdSlider");
    tSlider.value = threshold;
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
        document.getElementById(`val-${key}`).textContent = `${val.toFixed(2)}×`;
        markDirty(`Adjusted "${state.tasteData.tag_weights[key].label}" weight to ${val.toFixed(2)}×.`);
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
      { path: "api/taste.json", desc: "Weighted subgenre/theme & award profile" },
      { path: "api/digest-latest.json", desc: "Latest weekly scan & top 10 radar picks" }
    ];
    const feeds = [
      { path: "releases.ics", desc: "iCal calendar feed (subscribe in Google / Apple Calendar)" },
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
          showToast("Copied feed URL to clipboard");
        });
      });
    };

    renderList("apiLinksList", apiEndpoints);
    renderList("feedLinksList", feeds);
  }

  function renderAll() {
    renderTelemetry();
    renderOrbitalRadar();
    renderReleases();
    renderAuthors();
    renderTaste();
    renderFeeds();
  }

  function toggleDemoMode() {
    state.demoMode = !state.demoMode;
    document.getElementById("demoToggleLabel").textContent = state.demoMode ? "Exit Sample Radar" : "Preview Sample Radar";
    renderAll();
  }

  // GitHub Contents API direct commit
  async function commitFileToGithub(repo, branch, token, path, contentObj, message) {
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${path}`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json"
    };
    let sha = undefined;
    const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, { headers });
    if (getRes.ok) {
      const existing = await getRes.json();
      sha = existing.sha;
    }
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
      showToast("Configure your GitHub repo & token first");
      return;
    }
    const now = new Date().toISOString();
    state.authorsData.updated_at = now;
    state.tasteData.updated_at = now;
    try {
      showToast("Committing updates to GitHub...");
      await commitFileToGithub(repo, branch, token, "data/authors.json", state.authorsData, "Perihelion UI: update authors");
      await commitFileToGithub(repo, branch, token, "data/taste.json", state.tasteData, "Perihelion UI: update taste profile");
      if (!state.demoMode) {
        state.booksData.updated_at = now;
        await commitFileToGithub(repo, branch, token, "data/books.json", state.booksData, "Perihelion UI: update book signals");
      }
      state.dirty = false;
      document.getElementById("dirtyBanner").classList.add("hidden");
      showToast("Committed directly to GitHub!");
    } catch (e) {
      showToast(`GitHub commit failed: ${e.message}`);
    }
  }

  function downloadSnapshot() {
    const bundle = {
      authors: state.authorsData,
      taste: state.tasteData,
      books: state.booksData
    };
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
    const id = slugify(name);
    if (state.authorsData.authors.some(a => a.id === id)) {
      showToast(`${name} is already tracked`);
      return;
    }
    const tags = rawTags ? rawTags.split(",").map(s => slugify(s.trim())).filter(Boolean) : ["space-opera", "hard-sf"];
    state.authorsData.authors.push({
      id, name, tier, affinity: tier === "core" ? 5 : 4, tags, notable_works: [], similar_to: []
    });
    document.getElementById("newAuthorName").value = "";
    document.getElementById("newAuthorTags").value = "";
    markDirty(`Added ${name} to ${tier}.`);
    renderAll();
  });

  document.getElementById("thresholdSlider").addEventListener("input", e => {
    const val = Number(e.target.value);
    state.tasteData.email_threshold = val;
    document.getElementById("thresholdValue").textContent = `${val} / 100`;
    markDirty(`Updated email trigger threshold to ${val}/100.`);
    renderTelemetry();
    renderReleases();
  });

  document.getElementById("demoToggleBtn").addEventListener("click", toggleDemoMode);
  document.getElementById("commitGithubBtn").addEventListener("click", commitAllToGithub);
  document.getElementById("downloadJsonBtn").addEventListener("click", downloadSnapshot);
  document.getElementById("discardChangesBtn").addEventListener("click", () => {
    state.authorsData = JSON.parse(state.originalSnapshots.authors);
    state.tasteData = JSON.parse(state.originalSnapshots.taste);
    state.booksData = JSON.parse(state.originalSnapshots.books);
    state.dirty = false;
    document.getElementById("dirtyBanner").classList.add("hidden");
    renderAll();
    showToast("Reverted unsaved changes");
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
    showToast("Serve this folder over HTTP (or GitHub Pages) to load JSON data.");
  });
})();
