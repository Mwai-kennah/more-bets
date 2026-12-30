"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const MB = window.MoreBets;
  if (!MB) return;

  const state = {
    meta: null,
    fixtures: [],
    sport: "all",
    status: "all",
    day: "all",
    league: "",
    q: "",
    marketView: "1X2",
    expandedFixtures: new Set(),
    expandedCategory: new Map(),
    betType: "single",
    slipMode: "demo",
    stake: 100,
    selections: [],
    betFilter: "all",
    openModalFixtureId: null,
    eventSource: null
  };

  function computeMultiBoost(count) {
    if (count < 3) return 0;
    if (count === 3) return 3;
    if (count === 4) return 5;
    if (count === 5) return 10;
    if (count <= 7) return 15;
    if (count <= 9) return 20;
    return 30;
  }

  function formatKickoff(ts) {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (sameDay) return `Today · ${time}`;
    const day = d.toLocaleDateString([], { month: "short", day: "numeric" });
    return `${day} · ${time}`;
  }

  function formatSimpleKickoff(ts) {
    const d = new Date(ts);
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${dd}/${mm}, ${hh}:${min}`;
  }

  function pickMainMarket(fixture, view) {
    const byKey = new Map(fixture.markets.map(m => [m.key, m]));
    if (view === "OU_25") {
      return byKey.get("OU_25") || byKey.get("TOTAL_PTS_218") || byKey.get("TOTAL_SETS_25") || byKey.get("TOTAL_PTS_38") || fixture.markets[0];
    }
    if (view === "OU_15") {
      return byKey.get("OU_15") || byKey.get("TOTAL_PTS_205") || byKey.get("OU_25") || fixture.markets[0];
    }
    if (view === "BTTS") {
      return byKey.get("BTTS") || fixture.markets[0];
    }
    if (view === "DOUBLE_CHANCE") {
      return byKey.get("DOUBLE_CHANCE") || byKey.get("HANDICAP_HOME_45") || fixture.markets[0];
    }
    if (view === "DNB") {
      return byKey.get("DNB") || byKey.get("WINNER") || fixture.markets[0];
    }
    return byKey.get("1X2") || byKey.get("WINNER") || fixture.markets[0];
  }

  function updateColumnHeaders() {
    const box = $("sb-col-headers");
    if (!box) return;
    if (state.marketView === "OU_25") box.innerHTML = "<span>Over 2.5</span><span>Under 2.5</span>";
    else if (state.marketView === "OU_15") box.innerHTML = "<span>Over 1.5</span><span>Under 1.5</span>";
    else if (state.marketView === "BTTS") box.innerHTML = "<span>GG (Yes)</span><span>NG (No)</span>";
    else if (state.marketView === "DOUBLE_CHANCE") box.innerHTML = "<span>1X</span><span>12</span><span>X2</span>";
    else if (state.marketView === "DNB") box.innerHTML = "<span>Home</span><span>Away</span>";
    else box.innerHTML = "<span>1</span><span>X</span><span>2</span>";
  }

  function isSelected(fixtureId, marketKey, selectionKey) {
    return state.selections.some(
      s => s.fixtureId === fixtureId && s.marketKey === marketKey && s.selectionKey === selectionKey
    );
  }

  function syncSlipOddsFromFixtures() {
    const byId = new Map(state.fixtures.map(f => [f.id, f]));
    let changed = false;
    state.selections = state.selections.filter(item => {
      const fx = byId.get(item.fixtureId);
      if (!fx) return true;
      if (fx.status === "finished") {
        changed = true;
        return false;
      }
      const market = fx.markets.find(m => m.key === item.marketKey);
      const sel = market?.selections.find(s => s.key === item.selectionKey);
      if (sel && sel.odds !== item.odds) {
        item.odds = sel.odds;
        changed = true;
      }
      return true;
    });
    if (changed) renderBetslip();
  }

  function toggleSelection(fixture, market, selection) {
    const existingIdx = state.selections.findIndex(
      s => s.fixtureId === fixture.id && s.marketKey === market.key && s.selectionKey === selection.key
    );
    if (existingIdx >= 0) {
      state.selections.splice(existingIdx, 1);
    } else {
      // Replace another selection in the exact same fixture+market for cleaner UX
      const sameMarketIdx = state.selections.findIndex(
        s => s.fixtureId === fixture.id && s.marketKey === market.key
      );
      const entry = {
        fixtureId: fixture.id,
        matchLabel: `${fixture.homeTeam} vs ${fixture.awayTeam}`,
        league: fixture.league,
        marketKey: market.key,
        marketName: market.name,
        selectionKey: selection.key,
        selectionLabel: selection.label,
        odds: selection.odds
      };
      if (sameMarketIdx >= 0) state.selections[sameMarketIdx] = entry;
      else state.selections.push(entry);

      // Auto-switch to Multi when user adds a second match
      const uniqueFixtures = new Set(state.selections.map(s => s.fixtureId));
      if (uniqueFixtures.size >= 2 && state.betType === "single") {
        state.betType = "multi";
      }
    }
    if (state.selections.length <= 1 && state.betType === "multi") {
      state.betType = "single";
    }
    $("slip-notice").textContent = "";
    renderBetslip();
    renderFixtures();
    renderSpotlight();
    if (state.openModalFixtureId === fixture.id) renderMarketsModal(fixture);
  }

  function localDateKey(ts) {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function resolveStateDayDate() {
    if (state.day === "all") return null;
    if (state.day === "today") return localDateKey(Date.now());
    if (state.day === "tomorrow") return localDateKey(Date.now() + 86400000);
    if (/^\d{4}-\d{2}-\d{2}$/.test(state.day)) return state.day;
    return null;
  }

  function renderDaysBar() {
    const days = state.meta?.days || [];
    const picker = $("sb-date-picker");
    if (picker) {
      const todayKey = localDateKey(Date.now());
      const maxKey = localDateKey(Date.now() + 7 * 86400000);
      picker.min = todayKey;
      picker.max = maxKey;
      picker.value = /^\d{4}-\d{2}-\d{2}$/.test(state.day) ? state.day : "";
    }

    const daySel = $("sb-day-select");
    if (daySel) {
      const opts = [
        '<option value="all">All Days</option>',
        ...days.map(d => `<option value="${MB.escapeHtml(d.key)}">${MB.escapeHtml(d.label)}</option>`)
      ];
      daySel.innerHTML = opts.join("");
      daySel.value = ["all", "today", "tomorrow", ...days.map(d => d.key)].includes(state.day) ? state.day : "all";
    }
  }

  function renderNavCounts() {
    const live = state.meta ? state.meta.liveCount : 0;
    const navLive = $("nav-live-count");
    const mobLive = $("mobile-live-count");
    if (navLive) navLive.textContent = String(live);
    if (mobLive) mobLive.textContent = String(live);
    renderDaysBar();

    const feedStatusEl = $("sb-feed-status");
    const feedPill = $("sb-feed-pill");
    if (state.meta?.feed) {
      const f = state.meta.feed;
      if (f.error) {
        if (feedStatusEl) feedStatusEl.textContent = f.error;
        if (feedPill) feedPill.textContent = "RECONNECTING…";
      } else if (f.lastSyncedAt) {
        const synced = new Date(f.lastSyncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const quota = f.requestsRemaining !== null && f.requestsRemaining !== undefined ? ` · Quota left: ${f.requestsRemaining}` : "";
        if (feedStatusEl) feedStatusEl.textContent = `${f.source} · Synced ${synced}${quota}. Demo slips never touch your M-Pesa KSh wallet.`;
        if (feedPill) {
          feedPill.innerHTML = live > 0
            ? `<span class="pulse-dot"></span> ${live} LIVE · ONLINE`
            : `<span class="live-dot"></span> ONLINE · SYNCED ${MB.escapeHtml(synced)}`;
        }
      }
    }
  }

  const SPORT_ICONS = { all: "🏆", football: "⚽", basketball: "🏀", tennis: "🎾", rugby: "🏉" };

  function renderSidebar() {
    if (!state.meta) return;
    const sportsBox = $("sb-sports-list");
    sportsBox.replaceChildren();
    for (const sp of state.meta.sports) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `simple-side-btn${state.sport === sp.key ? " active" : ""}`;
      btn.dataset.sportFilter = sp.key;
      const icon = SPORT_ICONS[sp.key] || "⚽";
      const label = sp.key === "football" ? "Soccer" : sp.label;
      btn.innerHTML = `<span class="sp-left"><span>${icon}</span><span class="sp-name">${MB.escapeHtml(label)}</span></span>`;
      sportsBox.appendChild(btn);
    }

    const leaguesBox = $("sb-leagues-list");
    leaguesBox.replaceChildren();
    for (const lg of state.meta.leagues.slice(0, 14)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `simple-side-btn${state.league === lg.name ? " active" : ""}`;
      btn.dataset.leagueFilter = lg.name;
      btn.innerHTML = `<span class="sp-left"><span class="sp-name">${MB.escapeHtml(lg.name)}</span></span>`;
      leaguesBox.appendChild(btn);
    }
    $("sb-clear-league").classList.toggle("hidden", !state.league);
  }

  function createOddButton(fixture, market, selection, compact = true) {
    const btn = document.createElement("button");
    btn.type = "button";
    const selected = isSelected(fixture.id, market.key, selection.key);
    const trendClass = selection.trend === "up" ? " trend-up" : selection.trend === "down" ? " trend-down" : "";
    btn.className = `odd-btn${trendClass}${selected ? " selected" : ""}`;
    btn.dataset.fixtureId = fixture.id;
    btn.dataset.marketKey = market.key;
    btn.dataset.selectionKey = selection.key;

    const lbl = document.createElement("span");
    lbl.className = "odd-label";
    lbl.textContent = compact ? selection.shortLabel : selection.label;
    const val = document.createElement("span");
    val.className = "odd-val";
    val.textContent = selection.odds.toFixed(2);
    btn.append(lbl, val);
    return btn;
  }

  function renderSpotlight() {
    const body = $("spotlight-body");
    const eyebrow = $("spotlight-eyebrow");
    if (!body) return;
    const featured = state.fixtures.find(f => f.status === "live" && f.featured) ||
      state.fixtures.find(f => f.status === "live") ||
      state.fixtures.find(f => f.featured) ||
      state.fixtures[0];
    if (!featured) {
      if (eyebrow) eyebrow.textContent = "LIVE SPORTS FEED";
      body.innerHTML = state.meta?.feed?.syncing
        ? '<p class="fine-print">Syncing real live and upcoming matches…</p>'
        : `<p class="fine-print">${MB.escapeHtml(state.meta?.feed?.error || "No active fixtures available in this filter right now.")}</p>`;
      return;
    }
    if (eyebrow) eyebrow.textContent = featured.status === "live" ? "FEATURED LIVE MATCH" : "NEXT UPCOMING KICKOFF";
    const mainMarket = featured.markets[0];
    body.replaceChildren();

    const row = document.createElement("div");
    row.className = "spotlight-match";

    const teams = document.createElement("div");
    teams.className = "spotlight-teams";
    const lg = document.createElement("span");
    lg.className = "spotlight-league";
    lg.textContent = featured.status === "live"
      ? `${featured.league} · ${featured.clockDisplay || featured.period}`
      : `${featured.league} · ${formatKickoff(featured.startTime)}`;
    const title = document.createElement("h3");
    title.className = "spotlight-title";
    title.textContent = `${featured.homeTeam} vs ${featured.awayTeam}`;
    teams.append(lg, title);

    const score = document.createElement("div");
    score.className = "spotlight-score";
    score.textContent = featured.status === "live"
      ? `${featured.homeScore} — ${featured.awayScore}`
      : "PRE-MATCH";

    row.append(teams, score);
    body.appendChild(row);

    if (mainMarket) {
      const oddsWrap = document.createElement("div");
      oddsWrap.className = "spotlight-odds";
      for (const sel of mainMarket.selections) {
        oddsWrap.appendChild(createOddButton(featured, mainMarket, sel, false));
      }
      body.appendChild(oddsWrap);
    }
  }

  function renderActiveFilterPills() {
    const box = $("sb-active-filters");
    const parts = [];
    if (state.day !== "all") parts.push(`Day: ${state.day === "today" ? "Today" : state.day === "tomorrow" ? "Tomorrow" : state.day}`);
    if (state.sport !== "all") parts.push(`Sport: ${state.sport.toUpperCase()}`);
    if (state.league) parts.push(`League: ${state.league}`);
    if (state.q) parts.push(`Search: "${state.q}"`);
    if (!parts.length) {
      box.classList.add("hidden");
      box.replaceChildren();
      return;
    }
    box.classList.remove("hidden");
    box.innerHTML = `<span>Active filters: ${MB.escapeHtml(parts.join(" · "))}</span>`;
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "text-link";
    clear.textContent = "Clear all";
    clear.addEventListener("click", () => {
      state.day = "all";
      state.sport = "all";
      state.league = "";
      state.q = "";
      $("sb-search").value = "";
      fetchFixtures();
    });
    box.appendChild(clear);
  }

  function renderFixtures() {
    const container = $("sb-fixtures");
    if (!container) return;
    updateColumnHeaders();
    renderActiveFilterPills();

    if (!state.fixtures.length) {
      if (state.meta?.feed?.syncing) {
        container.innerHTML = '<div class="sb-empty">Loading matches…</div>';
        return;
      }
      if (state.meta?.feed?.error) {
        container.innerHTML = `<div class="sb-empty">${MB.escapeHtml(state.meta.feed.error)}</div>`;
        return;
      }
      if (state.status === "live") {
        container.innerHTML = `
          <div class="sb-empty">
            <p><strong>No live games right now.</strong></p>
            <button type="button" class="btn-lime" data-status="upcoming" style="margin-top:8px">See Upcoming Matches</button>
          </div>
        `;
        return;
      }
      container.innerHTML = '<div class="sb-empty">No matches found for this filter. Tap Clear all to see all games.</div>';
      return;
    }

    container.replaceChildren();
    for (const fx of state.fixtures) {
      const isExpanded = state.expandedFixtures.has(fx.id);
      const row = document.createElement("div");
      row.className = `simple-match${isExpanded ? " expanded" : ""}`;
      const sportIcon = SPORT_ICONS[fx.sport] || "⚽";

      // Top micro-line: Country • League | Date/Time or Live Clock
      const top = document.createElement("div");
      top.className = "sm-top";
      top.innerHTML = `
        <span class="sm-league">${sportIcon} ${MB.escapeHtml(fx.country)} • ${MB.escapeHtml(fx.league)}</span>
        <span class="sm-time${fx.status === "live" ? " live" : ""}">${fx.status === "live" ? `● LIVE ${MB.escapeHtml(fx.clockDisplay || fx.period)}` : MB.escapeHtml(formatSimpleKickoff(fx.startTime))}</span>
      `;
      row.appendChild(top);

      // Main line: Teams stacked cleanly | 1 - X - 2 big pill odds
      const main = document.createElement("div");
      main.className = "sm-main";

      const teams = document.createElement("div");
      teams.className = "sm-teams";
      teams.innerHTML = `
        <div class="sm-team"><span class="sm-team-txt">${MB.escapeHtml(fx.homeTeam)}</span>${fx.status === "live" ? `<span class="sm-score">${fx.homeScore}</span>` : ""}</div>
        <div class="sm-team"><span class="sm-team-txt">${MB.escapeHtml(fx.awayTeam)}</span>${fx.status === "live" ? `<span class="sm-score">${fx.awayScore}</span>` : ""}</div>
      `;

      const mainMkt = pickMainMarket(fx, state.marketView);
      const oddsWrap = document.createElement("div");
      oddsWrap.className = "sm-odds";
      if (mainMkt) {
        for (const sel of mainMkt.selections) {
          oddsWrap.appendChild(createOddButton(fx, mainMkt, sel, true));
        }
      }
      main.append(teams, oddsWrap);
      row.appendChild(main);

      // Clean bottom line: green +12 Markets link on the right (matching Betika screenshot)
      const foot = document.createElement("div");
      foot.className = "sm-foot sm-foot-right";

      const moreLink = document.createElement("button");
      moreLink.type = "button";
      moreLink.className = "sm-more-link";
      moreLink.dataset.toggleMarkets = fx.id;
      moreLink.textContent = isExpanded ? "Hide Markets ▴" : `+${fx.markets.length} Markets`;

      foot.appendChild(moreLink);
      row.appendChild(foot);

      // Inline expandable all-markets panel
      if (isExpanded) {
        const activeCat = state.expandedCategory.get(fx.id) || "all";
        const drawer = document.createElement("div");
        drawer.className = "match-markets-drawer";

        const catBar = document.createElement("div");
        catBar.className = "drawer-cat-bar";
        const cats = [
          { key: "all", label: `All (${fx.markets.length})` },
          { key: "main", label: "Main" },
          { key: "goals", label: "Goals / Totals" },
          { key: "combos", label: "Combos" }
        ];
        for (const c of cats) {
          if (c.key !== "all" && !fx.markets.some(m => (m.category || "main") === c.key)) continue;
          const cBtn = document.createElement("button");
          cBtn.type = "button";
          cBtn.className = `drawer-cat-btn${activeCat === c.key ? " active" : ""}`;
          cBtn.dataset.drawerFixture = fx.id;
          cBtn.dataset.drawerCat = c.key;
          cBtn.textContent = c.label;
          catBar.appendChild(cBtn);
        }
        drawer.appendChild(catBar);

        const mktGrid = document.createElement("div");
        mktGrid.className = "drawer-markets-grid";
        const visibleMarkets = activeCat === "all"
          ? fx.markets
          : fx.markets.filter(m => (m.category || "main") === activeCat);
        for (const market of visibleMarkets) {
          const mCard = document.createElement("div");
          mCard.className = "drawer-market-card";
          const mHead = document.createElement("div");
          mHead.className = "drawer-market-name";
          mHead.textContent = market.name;
          const selGrid = document.createElement("div");
          selGrid.className = "drawer-sel-grid";
          for (const sel of market.selections) {
            selGrid.appendChild(createOddButton(fx, market, sel, false));
          }
          mCard.append(mHead, selGrid);
          mktGrid.appendChild(mCard);
        }
        drawer.appendChild(mktGrid);
        row.appendChild(drawer);
      }

      container.appendChild(row);
    }
  }

  function renderMarketsModal(fixture) {
    $("markets-modal-league").textContent = `${fixture.sport.toUpperCase()} · ${fixture.league}`;
    $("markets-modal-title").textContent = `${fixture.homeTeam} vs ${fixture.awayTeam}`;
    $("markets-modal-meta").textContent = fixture.status === "live"
      ? `LIVE · ${fixture.clockDisplay || fixture.period} · Score ${fixture.homeScore} - ${fixture.awayScore} · Odds: ${fixture.oddsSource || "Market Feed"}`
      : `PRE-MATCH · ${formatKickoff(fixture.startTime)} · Odds: ${fixture.oddsSource || "Market Feed"}`;

    const body = $("markets-modal-body");
    body.replaceChildren();
    for (const market of fixture.markets) {
      const card = document.createElement("div");
      card.className = "market-card";
      const h4 = document.createElement("h4");
      h4.textContent = market.name;
      const grid = document.createElement("div");
      grid.className = "market-card-grid";
      for (const sel of market.selections) {
        grid.appendChild(createOddButton(fixture, market, sel, false));
      }
      card.append(h4, grid);
      body.appendChild(card);
    }
  }

  function openMarketsModal(fixtureId) {
    const fx = state.fixtures.find(f => f.id === fixtureId);
    if (!fx) return;
    state.openModalFixtureId = fx.id;
    renderMarketsModal(fx);
    $("markets-modal").classList.remove("hidden");
  }

  function closeMarketsModal() {
    state.openModalFixtureId = null;
    $("markets-modal").classList.add("hidden");
  }

  function getMultiConflictFixtures() {
    if (state.betType !== "multi") return new Set();
    const counts = new Map();
    for (const s of state.selections) {
      counts.set(s.fixtureId, (counts.get(s.fixtureId) || 0) + 1);
    }
    const conflicts = new Set();
    for (const [id, c] of counts.entries()) {
      if (c > 1) conflicts.add(id);
    }
    return conflicts;
  }

  function renderBetslip() {
    $("slip-count").textContent = String(state.selections.length);
    $("slip-type-single").classList.toggle("active", state.betType === "single");
    $("slip-type-multi").classList.toggle("active", state.betType === "multi");
    $("slip-mode-demo")?.classList.toggle("active", state.slipMode === "demo");
    $("slip-mode-real")?.classList.toggle("active", state.slipMode === "real");

    const hasSelections = state.selections.length > 0;
    $("slip-empty-box")?.classList.toggle("hidden", hasSelections);
    $("slip-filled-box")?.classList.toggle("hidden", !hasSelections);

    const cfg = MB.getPlatformConfig?.() || { realWageringEnabled: false, limits: { maxPayoutKes: 500000 }, taxes: { exciseDutyPercent: 12.5, withholdingTaxPercent: 20 } };
    const isReal = Boolean(cfg.realWageringEnabled);
    state.slipMode = isReal ? "real" : "demo";

    const pillEl = document.querySelector(".simple-demo-pill");
    if (pillEl) {
      pillEl.textContent = isReal ? `Real KSh · BCLB ${cfg.bclbLicenseNumber || ""}` : "Demo PTS · Real KSh 🔒";
    }
    $("slip-currency-label").textContent = isReal ? "KSh" : "PTS";
    $("slip-unit-badge").textContent = isReal ? "KSh" : "PTS";

    const conflicts = getMultiConflictFixtures();
    const itemsBox = $("slip-items");
    itemsBox.replaceChildren();

    if (!state.selections.length) {
      itemsBox.innerHTML = '<div class="slip-empty">Click any odd on a match to add it to your betslip.</div>';
    } else {
      for (let i = 0; i < state.selections.length; i += 1) {
        const s = state.selections[i];
        const card = document.createElement("div");
        card.className = `slip-item${conflicts.has(s.fixtureId) ? " conflict" : ""}`;
        card.innerHTML = `
          <div class="slip-item-top">
            <span class="slip-item-pick">${MB.escapeHtml(s.selectionLabel)}</span>
            <span class="slip-item-odds">${s.odds.toFixed(2)}</span>
          </div>
          <div class="slip-item-match">${MB.escapeHtml(s.matchLabel)}</div>
          <div class="slip-item-foot">
            <span>${MB.escapeHtml(s.marketName)}</span>
            <button type="button" class="slip-remove" data-remove-index="${i}">Remove</button>
          </div>
        `;
        itemsBox.appendChild(card);
      }
    }

    const stake = Math.max(10, Math.floor(Number(state.stake) || 0));
    let totalOdds = 1;
    let boost = 0;
    let potentialPayout = 0;
    let exciseKes = 0;
    let whtKes = 0;

    if (state.selections.length) {
      if (state.betType === "multi") {
        totalOdds = Math.round(state.selections.reduce((acc, s) => acc * s.odds, 1) * 100) / 100;
        boost = computeMultiBoost(state.selections.length);
      } else {
        totalOdds = state.selections[0].odds;
      }

      if (isReal) {
        const exciseRate = (cfg.taxes?.exciseDutyPercent || 0) / 100;
        const whtRate = (cfg.taxes?.withholdingTaxPercent || 0) / 100;
        const stakeAfterExcise = exciseRate > 0 ? stake / (1 + exciseRate) : stake;
        exciseKes = Math.round(stake - stakeAfterExcise);
        const gross = stakeAfterExcise * totalOdds * (1 + boost / 100);
        whtKes = Math.round(Math.max(0, gross - stakeAfterExcise) * whtRate);
        potentialPayout = Math.min(cfg.limits?.maxPayoutKes || 500000, Math.max(0, Math.round(gross - whtKes)));
      } else {
        potentialPayout = Math.round(stake * totalOdds * (1 + boost / 100));
      }
    }

    const unit = isReal ? "KSh" : "PTS";
    $("slip-summary-legs").textContent = String(state.selections.length);
    $("slip-summary-odds").textContent = state.selections.length ? `${totalOdds.toFixed(2)}×` : "1.00×";
    $("slip-boost-row").classList.toggle("hidden", boost <= 0);
    $("slip-summary-boost").textContent = `+${boost}%`;
    $("slip-excise-row")?.classList.toggle("hidden", !isReal || exciseKes <= 0);
    if ($("slip-summary-excise")) $("slip-summary-excise").textContent = `KSh ${exciseKes.toLocaleString("en-KE")}`;
    $("slip-wht-row")?.classList.toggle("hidden", !isReal || whtKes <= 0);
    if ($("slip-summary-wht")) $("slip-summary-wht").textContent = `KSh ${whtKes.toLocaleString("en-KE")}`;
    $("slip-summary-payout").textContent = isReal
      ? `KSh ${potentialPayout.toLocaleString("en-KE")}`
      : `${potentialPayout.toLocaleString("en-KE")} PTS`;

    const submit = $("slip-submit");
    if (!MB.getUser()) {
      submit.textContent = "Sign in to Place Bet";
      submit.disabled = false;
    } else if (!state.selections.length) {
      submit.textContent = "Select an Odd to Bet";
      submit.disabled = true;
    } else if (state.betType === "single" && state.selections.length > 1) {
      submit.textContent = "Switch to Multi (2+ picks)";
      submit.disabled = false;
    } else if (state.betType === "multi" && state.selections.length < 2) {
      submit.textContent = "Add 1 More Pick for Multi";
      submit.disabled = true;
    } else if (conflicts.size > 0) {
      submit.textContent = "Resolve Same-Match Conflict";
      submit.disabled = true;
    } else {
      submit.textContent = isReal
        ? `Place Bet · KSh ${stake.toLocaleString("en-KE")}`
        : `Place Bet · ${stake.toLocaleString("en-KE")} PTS`;
      submit.disabled = false;
    }

    const mobBar = $("mobile-slip-bar");
    if (mobBar) {
      mobBar.classList.toggle("hidden", state.selections.length === 0);
      $("mobile-slip-summary").textContent = `${state.selections.length} pick${state.selections.length === 1 ? "" : "s"} · ${totalOdds.toFixed(2)}×`;
      $("mobile-slip-payout").textContent = `Possible win ${isReal ? `KSh ${potentialPayout.toLocaleString("en-KE")}` : `${potentialPayout.toLocaleString("en-KE")} PTS`}`;
    }
  }

  async function placeBet() {
    $("slip-notice").textContent = "";
    const isReal = Boolean(MB.getPlatformConfig?.()?.realWageringEnabled);
    if (!MB.getUser()) {
      MB.openAuthModal("login");
      return;
    }

    if (state.betType === "single" && state.selections.length > 1) {
      state.betType = "multi";
      renderBetslip();
      return;
    }

    const submit = $("slip-submit");
    submit.disabled = true;
    try {
      const data = await MB.api("/api/sports/bets", {
        method: "POST",
        body: JSON.stringify({
          mode: isReal ? "real" : "demo",
          betType: state.betType,
          stake: Math.floor(Number(state.stake) || 0),
          selections: state.selections.map(s => ({
            fixtureId: s.fixtureId,
            marketKey: s.marketKey,
            selectionKey: s.selectionKey
          }))
        })
      });
      state.selections = [];
      state.betType = "single";
      if (data.demoPts !== undefined && data.demoPts !== null) MB.setDemoPts?.(data.demoPts);
      if (data.credits !== undefined && data.credits !== null) MB.setCredits?.(data.credits);
      $("slip-notice").textContent = `Ticket ${data.bet.id} placed! View it anytime in My Bets.`;
      renderBetslip();
      renderFixtures();
      renderSpotlight();
      await loadMyBets();
    } catch (err) {
      $("slip-notice").textContent = err.message;
      renderBetslip();
    }
  }

  async function fetchFixtures() {
    const params = new URLSearchParams();
    params.set("tzOffset", String(new Date().getTimezoneOffset()));
    if (state.day && state.day !== "all") params.set("day", state.day);
    if (state.sport && state.sport !== "all") params.set("sport", state.sport);
    if (state.status && state.status !== "all") params.set("status", state.status);
    if (state.league) params.set("league", state.league);
    if (state.q) params.set("q", state.q);
    try {
      const data = await MB.api(`/api/sports/fixtures?${params.toString()}`);
      state.fixtures = data.fixtures || [];
      state.meta = data.meta || state.meta;
      renderNavCounts();
      renderSidebar();
      renderSpotlight();
      renderFixtures();
      syncSlipOddsFromFixtures();
      if (state.openModalFixtureId) {
        const fx = state.fixtures.find(f => f.id === state.openModalFixtureId);
        if (fx) renderMarketsModal(fx);
      }
    } catch (err) {
      $("sb-fixtures").innerHTML = `<div class="sb-empty">${MB.escapeHtml(err.message)}</div>`;
    }
  }

  function filterFixturesLocally(allFixtures) {
    const q = state.q.toLowerCase();
    const lg = state.league.toLowerCase();
    const targetDate = resolveStateDayDate();
    return allFixtures.filter(fx => {
      if (state.sport !== "all" && fx.sport !== state.sport) return false;
      if (state.status !== "all" && fx.status !== state.status) return false;
      if (targetDate && localDateKey(fx.startTime) !== targetDate) return false;
      if (lg && fx.league.toLowerCase() !== lg) return false;
      if (q) {
        const hay = `${fx.homeTeam} ${fx.awayTeam} ${fx.league} ${fx.country} ${fx.sport}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function applyLiveSnapshot(payload) {
    if (payload.meta) {
      state.meta = payload.meta;
      renderNavCounts();
      renderSidebar();
    }
    if (!Array.isArray(payload.fixtures)) return;
    state.fixtures = filterFixturesLocally(payload.fixtures);

    renderSpotlight();
    renderFixtures();
    syncSlipOddsFromFixtures();
    if (state.openModalFixtureId) {
      const fx = state.fixtures.find(f => f.id === state.openModalFixtureId);
      if (fx) renderMarketsModal(fx);
    }
  }

  function connectLiveStream() {
    if (state.eventSource) return;
    if (typeof window.EventSource !== "function") return;
    const es = new EventSource("/api/sports/stream");
    es.onmessage = event => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "snapshot") applyLiveSnapshot(data);
      } catch {}
    };
    es.onerror = () => {
      // Browser EventSource retries automatically
    };
    state.eventSource = es;
  }

  async function loadMyBets() {
    const listBox = $("my-bets-list");
    const summaryBox = $("sb-bets-summary");
    const navBadge = $("nav-open-bets");
    if (!MB.getUser()) {
      summaryBox.classList.add("hidden");
      navBadge.classList.add("hidden");
      listBox.innerHTML = '<div class="sb-empty">Sign in to place demo slips and track your sportsbook tickets.</div>';
      return;
    }
    try {
      const data = await MB.api(`/api/sports/bets?status=${encodeURIComponent(state.betFilter)}`);
      const s = data.summary;
      summaryBox.classList.remove("hidden");
      $("sb-stat-total").textContent = String(s.total);
      $("sb-stat-open").textContent = String(s.open);
      $("sb-stat-wl").textContent = `${s.won} / ${s.lost}`;
      const netEl = $("sb-stat-net");
      netEl.textContent = `${s.netDemo >= 0 ? "+" : ""}${s.netDemo.toLocaleString("en-KE")}`;
      netEl.className = s.netDemo >= 0 ? "result-good" : "result-low";

      navBadge.textContent = String(s.open);
      navBadge.classList.toggle("hidden", s.open <= 0);

      if (!data.bets.length) {
        listBox.innerHTML = '<div class="sb-empty">No tickets in this view yet. Pick some odds in the Sportsbook to place a demo slip.</div>';
        return;
      }

      listBox.replaceChildren();
      for (const bet of data.bets) {
        const card = document.createElement("article");
        card.className = "ticket-card";

        const legsHtml = bet.legs.map(leg => `
          <div class="ticket-leg">
            <div class="ticket-leg-top">
              <span>${MB.escapeHtml(leg.selectionLabel)} · ${leg.odds.toFixed(2)}</span>
              <span class="status-pill status-${leg.status}">${MB.escapeHtml(leg.status)}</span>
            </div>
            <div class="ticket-leg-sub">
              <span>${MB.escapeHtml(leg.matchLabel)} (${MB.escapeHtml(leg.marketName)})</span>
              <span>${leg.resultScore ? MB.escapeHtml(leg.resultScore) : (leg.liveStatus === "live" ? MB.escapeHtml(leg.liveClock || leg.livePeriod) : "Upcoming")}</span>
            </div>
          </div>
        `).join("");

        const returnLabel = bet.status === "open" ? "POSSIBLE WIN" : "PAYOUT";
        const returnVal = bet.status === "open" ? bet.potentialPayout : bet.payout;
        const unitLabel = bet.mode === "real" ? "KSh" : "PTS";

        card.innerHTML = `
          <div class="ticket-head">
            <div>
              <span class="ticket-id">${MB.escapeHtml(bet.id)}</span>
              <span class="ticket-type">${bet.betType.toUpperCase()} · ${bet.mode === "real" ? "REAL KSh" : "DEMO"}</span>
            </div>
            <span class="status-pill status-${bet.status}">${MB.escapeHtml(bet.status.replace("_", " "))}</span>
          </div>
          <div class="ticket-legs">${legsHtml}</div>
          <div class="ticket-totals">
            <div><small>STAKE</small><b>${bet.stake.toLocaleString("en-KE")} ${unitLabel}</b></div>
            <div><small>ODDS${bet.boostPercent ? ` (+${bet.boostPercent}%)` : ""}</small><b>${bet.totalOdds.toFixed(2)}×</b></div>
            <div><small>${returnLabel}</small><b class="${bet.status === "won" || bet.status === "cashed_out" ? "result-good" : ""}">${returnVal.toLocaleString("en-KE")} ${unitLabel}</b></div>
          </div>
        `;

        if (bet.status === "open") {
          const actions = document.createElement("div");
          actions.className = "ticket-actions";

          if (bet.mode !== "real") {
            const simBtn = document.createElement("button");
            simBtn.type = "button";
            simBtn.className = "button button-dark";
            simBtn.textContent = "Simulate Result";
            simBtn.dataset.simulateBet = bet.id;
            actions.appendChild(simBtn);
          }

          if (bet.cashoutOffer && bet.cashoutOffer > 0) {
            const coBtn = document.createElement("button");
            coBtn.type = "button";
            coBtn.className = "button button-outline";
            coBtn.textContent = `Cash Out (${bet.cashoutOffer.toLocaleString("en-KE")} ${unitLabel})`;
            coBtn.dataset.cashoutBet = bet.id;
            actions.appendChild(coBtn);
          }
          if (actions.children.length) card.appendChild(actions);
        }

        listBox.appendChild(card);
      }
    } catch (err) {
      listBox.innerHTML = `<div class="sb-empty">${MB.escapeHtml(err.message)}</div>`;
    }
  }

  async function loadAdminSports() {
    const fxBox = $("admin-sports-fixtures");
    const tkBox = $("admin-sports-tickets");
    if (!fxBox || !tkBox) return;
    try {
      const data = await MB.api("/api/sports/admin/overview");
      fxBox.replaceChildren();
      for (const fx of data.activeFixtures) {
        const row = document.createElement("div");
        row.className = "admin-row";
        row.innerHTML = `
          <span><strong>${MB.escapeHtml(fx.homeTeam)} vs ${MB.escapeHtml(fx.awayTeam)}</strong> · ${MB.escapeHtml(fx.league)} · ${fx.status.toUpperCase()} (${fx.homeScore}-${fx.awayScore})</span>
          <div class="admin-settle-controls">
            <input type="number" min="0" max="250" value="${fx.homeScore}" class="admin-score-input" data-home-score="${MB.escapeHtml(fx.id)}" aria-label="Home final score">
            <span>-</span>
            <input type="number" min="0" max="250" value="${fx.awayScore}" class="admin-score-input" data-away-score="${MB.escapeHtml(fx.id)}" aria-label="Away final score">
            <button type="button" class="button button-outline" data-admin-settle="${MB.escapeHtml(fx.id)}">Settle FT</button>
          </div>
        `;
        fxBox.appendChild(row);
      }
      if (!data.activeFixtures.length) fxBox.textContent = "No active fixtures.";

      tkBox.replaceChildren();
      for (const tk of data.recent) {
        const row = document.createElement("div");
        row.className = "admin-row";
        const unit = tk.mode === "real" ? `KSh ${tk.stake}` : `${tk.stake} PTS`;
        row.innerHTML = `
          <span>${MB.escapeHtml(tk.id)} · ${MB.escapeHtml(tk.name)} (${MB.escapeHtml(tk.email)}) · ${tk.bet_type.toUpperCase()}</span>
          <span>${unit} @ ${Number(tk.total_odds).toFixed(2)}× · ${tk.status.toUpperCase()}</span>
        `;
        tkBox.appendChild(row);
      }
      if (!data.recent.length) tkBox.textContent = "No sportsbook tickets placed yet.";
    } catch (err) {
      fxBox.textContent = err.message;
    }
  }
  MB.loadAdminSports = loadAdminSports;

  // Delegated click handlers (strict CSP compliant, zero inline handlers)
  document.addEventListener("click", async e => {
    const oddBtn = e.target.closest(".odd-btn");
    if (oddBtn) {
      const fx = state.fixtures.find(f => f.id === oddBtn.dataset.fixtureId);
      if (!fx) return;
      const market = fx.markets.find(m => m.key === oddBtn.dataset.marketKey);
      const sel = market?.selections.find(s => s.key === oddBtn.dataset.selectionKey);
      if (market && sel) toggleSelection(fx, market, sel);
      return;
    }

    const toggleBtn = e.target.closest("[data-toggle-markets]");
    if (toggleBtn) {
      const fxId = toggleBtn.dataset.toggleMarkets;
      if (state.expandedFixtures.has(fxId)) state.expandedFixtures.delete(fxId);
      else state.expandedFixtures.add(fxId);
      renderFixtures();
      return;
    }

    const drawerCatBtn = e.target.closest("[data-drawer-cat]");
    if (drawerCatBtn) {
      state.expandedCategory.set(drawerCatBtn.dataset.drawerFixture, drawerCatBtn.dataset.drawerCat);
      renderFixtures();
      return;
    }

    const moreBtn = e.target.closest("[data-open-markets]");
    if (moreBtn) {
      openMarketsModal(moreBtn.dataset.openMarkets);
      return;
    }

    const sportBtn = e.target.closest("[data-sport-filter]");
    if (sportBtn) {
      state.sport = sportBtn.dataset.sportFilter;
      state.league = "";
      fetchFixtures();
      return;
    }

    const leagueBtn = e.target.closest("[data-league-filter]");
    if (leagueBtn) {
      const next = leagueBtn.dataset.leagueFilter;
      state.league = state.league === next ? "" : next;
      fetchFixtures();
      return;
    }

    const dayBtn = e.target.closest("[data-day-filter]");
    if (dayBtn) {
      state.day = dayBtn.dataset.dayFilter;
      // If picking a future day while on Live Now, switch to All Matches so that day's fixtures appear
      if (state.day !== "all" && state.day !== "today" && state.status === "live") {
        state.status = "all";
        document.querySelectorAll("[data-status]").forEach(b => b.classList.toggle("active", b.dataset.status === "all"));
      }
      renderDaysBar();
      $("sb-fixtures").innerHTML = '<div class="sb-empty">Loading matches for selected day…</div>';
      fetchFixtures();
      return;
    }

    const statusBtn = e.target.closest("[data-status]");
    if (statusBtn) {
      state.status = statusBtn.dataset.status;
      document.querySelectorAll("[data-status]").forEach(b => b.classList.toggle("active", b === statusBtn));
      fetchFixtures();
      return;
    }

    const mktBtn = e.target.closest("[data-market-view]");
    if (mktBtn) {
      state.marketView = mktBtn.dataset.marketView;
      document.querySelectorAll("[data-market-view]").forEach(b => b.classList.toggle("active", b === mktBtn));
      renderFixtures();
      return;
    }

    const betTypeBtn = e.target.closest("[data-bet-type]");
    if (betTypeBtn) {
      state.betType = betTypeBtn.dataset.betType;
      renderBetslip();
      return;
    }

    const slipModeBtn = e.target.closest("[data-slip-mode]");
    if (slipModeBtn) {
      state.slipMode = slipModeBtn.dataset.slipMode;
      $("slip-notice").textContent = "";
      renderBetslip();
      return;
    }

    const removeBtn = e.target.closest("[data-remove-index]");
    if (removeBtn) {
      const idx = Number(removeBtn.dataset.removeIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < state.selections.length) {
        state.selections.splice(idx, 1);
        if (state.selections.length <= 1 && state.betType === "multi") state.betType = "single";
        renderBetslip();
        renderFixtures();
        renderSpotlight();
      }
      return;
    }

    const quickStake = e.target.closest("[data-slip-stake]");
    if (quickStake) {
      state.stake = Number(quickStake.dataset.slipStake) || 100;
      $("slip-stake").value = String(state.stake);
      renderBetslip();
      return;
    }

    const betFilterBtn = e.target.closest("[data-bet-filter]");
    if (betFilterBtn) {
      state.betFilter = betFilterBtn.dataset.betFilter;
      document.querySelectorAll("[data-bet-filter]").forEach(b => b.classList.toggle("active", b === betFilterBtn));
      loadMyBets();
      return;
    }

    const simBetBtn = e.target.closest("[data-simulate-bet]");
    if (simBetBtn) {
      simBetBtn.disabled = true;
      try {
        const res = await MB.api(`/api/sports/bets/${encodeURIComponent(simBetBtn.dataset.simulateBet)}/simulate`, {
          method: "POST",
          body: JSON.stringify({})
        });
        if (res.demoPts !== undefined && res.demoPts !== null) MB.setDemoPts?.(res.demoPts);
        if (res.credits !== undefined && res.credits !== null) MB.setCredits?.(res.credits);
        await loadMyBets();
      } catch (err) {
        simBetBtn.disabled = false;
        window.alert(err.message);
      }
      return;
    }

    const coBetBtn = e.target.closest("[data-cashout-bet]");
    if (coBetBtn) {
      coBetBtn.disabled = true;
      try {
        const res = await MB.api(`/api/sports/bets/${encodeURIComponent(coBetBtn.dataset.cashoutBet)}/cashout`, {
          method: "POST",
          body: JSON.stringify({})
        });
        if (res.demoPts !== undefined && res.demoPts !== null) MB.setDemoPts?.(res.demoPts);
        if (res.credits !== undefined && res.credits !== null) MB.setCredits?.(res.credits);
        await loadMyBets();
      } catch (err) {
        coBetBtn.disabled = false;
        window.alert(err.message);
      }
      return;
    }

    const adminSettleBtn = e.target.closest("[data-admin-settle]");
    if (adminSettleBtn) {
      const fxId = adminSettleBtn.dataset.adminSettle;
      const hInput = document.querySelector(`[data-home-score="${CSS.escape(fxId)}"]`);
      const aInput = document.querySelector(`[data-away-score="${CSS.escape(fxId)}"]`);
      $("admin-sports-notice").textContent = "";
      try {
        const res = await MB.api(`/api/sports/admin/fixtures/${encodeURIComponent(fxId)}/settle`, {
          method: "POST",
          body: JSON.stringify({ homeScore: Number(hInput?.value || 0), awayScore: Number(aInput?.value || 0) })
        });
        $("admin-sports-notice").textContent = `Settled ${res.fixture.homeTeam} ${res.fixture.homeScore}-${res.fixture.awayScore} ${res.fixture.awayTeam} (${res.settledLegs} legs, ${res.affectedBets} tickets updated).`;
        await loadAdminSports();
        await fetchFixtures();
        await loadMyBets();
      } catch (err) {
        $("admin-sports-notice").textContent = err.message;
      }
    }
  });

  $("sb-clear-league").addEventListener("click", () => {
    state.league = "";
    fetchFixtures();
  });

  $("sb-day-select")?.addEventListener("change", e => {
    state.day = e.target.value || "all";
    if (state.day !== "all" && state.day !== "today" && state.status === "live") {
      state.status = "all";
      document.querySelectorAll("[data-status]").forEach(b => b.classList.toggle("active", b.dataset.status === "all"));
    }
    renderDaysBar();
    $("sb-fixtures").innerHTML = '<div class="sb-empty">Loading matches…</div>';
    fetchFixtures();
  });

  $("sb-market-select")?.addEventListener("change", e => {
    state.marketView = e.target.value || "1X2";
    renderFixtures();
  });

  $("sb-date-picker")?.addEventListener("change", e => {
    const picked = e.target.value;
    state.day = picked || "all";
    if (state.day !== "all" && state.day !== localDateKey(Date.now()) && state.status === "live") {
      state.status = "all";
      document.querySelectorAll("[data-status]").forEach(b => b.classList.toggle("active", b.dataset.status === "all"));
    }
    renderDaysBar();
    $("sb-fixtures").innerHTML = '<div class="sb-empty">Loading matches for selected day…</div>';
    fetchFixtures();
  });

  $("sb-refresh-feed")?.addEventListener("click", async () => {
    const btn = $("sb-refresh-feed");
    btn.disabled = true;
    btn.textContent = "Syncing…";
    try {
      const data = await MB.api("/api/sports/refresh", {
        method: "POST",
        body: JSON.stringify({ tzOffset: new Date().getTimezoneOffset() })
      });
      applyLiveSnapshot({ meta: data.meta, fixtures: data.fixtures });
    } catch (err) {
      if ($("sb-feed-status")) $("sb-feed-status").textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = "Refresh feed now";
    }
  });

  let searchDebounce = null;
  $("sb-search").addEventListener("input", e => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      state.q = e.target.value.trim();
      fetchFixtures();
    }, 180);
  });

  $("slip-clear").addEventListener("click", () => {
    state.selections = [];
    state.betType = "single";
    $("slip-notice").textContent = "";
    renderBetslip();
    renderFixtures();
    renderSpotlight();
  });

  $("slip-stake").addEventListener("input", e => {
    state.stake = Math.max(10, Math.floor(Number(e.target.value) || 0));
    renderBetslip();
  });

  $("slip-minus").addEventListener("click", () => {
    state.stake = Math.max(10, (Number($("slip-stake").value) || 100) - 50);
    $("slip-stake").value = String(state.stake);
    renderBetslip();
  });

  $("slip-plus").addEventListener("click", () => {
    state.stake = Math.min(100000, (Number($("slip-stake").value) || 100) + 50);
    $("slip-stake").value = String(state.stake);
    renderBetslip();
  });

  $("slip-submit").addEventListener("click", placeBet);
  $("close-markets-modal").addEventListener("click", closeMarketsModal);
  $("markets-modal").addEventListener("click", e => {
    if (e.target === $("markets-modal")) closeMarketsModal();
  });
  $("refresh-my-bets").addEventListener("click", loadMyBets);

  // Mobile betslip drawer controls
  $("mobile-slip-open").addEventListener("click", () => {
    $("betslip-panel").classList.add("mobile-open");
  });
  $("slip-close-mobile").addEventListener("click", () => {
    $("betslip-panel").classList.remove("mobile-open");
  });

  // ===== BOOKING / SHAREABLE BETSLIP CODES =====
  $("booking-create-btn")?.addEventListener("click", async () => {
    const out = $("booking-share-out");
    $("slip-notice").textContent = "";
    if (!state.selections.length) {
      $("slip-notice").textContent = "Add at least one pick before booking a slip code.";
      return;
    }
    try {
      const res = await MB.api("/api/sports/book", {
        method: "POST",
        body: JSON.stringify({
          selections: state.selections.map(s => ({
            fixtureId: s.fixtureId,
            marketKey: s.marketKey,
            selectionKey: s.selectionKey
          }))
        })
      });
      await navigator.clipboard?.writeText(res.code).catch(() => {});
      out.classList.remove("hidden");
      out.innerHTML = `Booking Code: <strong>${MB.escapeHtml(res.code)}</strong> (${res.count} picks · copied!)`;
    } catch (err) {
      $("slip-notice").textContent = err.message;
    }
  });

  $("booking-load-btn")?.addEventListener("click", async () => {
    const code = $("booking-code-input")?.value.trim();
    $("slip-notice").textContent = "";
    if (!code) return;
    try {
      const res = await MB.api(`/api/sports/book/${encodeURIComponent(code)}`);
      state.selections = res.selections;
      state.betType = res.selections.length >= 2 ? "multi" : "single";
      $("booking-code-input").value = "";
      $("slip-notice").textContent = `Loaded ${res.selections.length} pick(s) from ${res.code}!`;
      renderBetslip();
      renderFixtures();
      renderSpotlight();
    } catch (err) {
      $("slip-notice").textContent = err.message;
    }
  });

  // ===== WEEKLY PICK-13 JACKPOT =====
  let jackpotCard = null;
  const jackpotPicks = new Map();

  function renderJackpotCard() {
    const box = $("jp-matches-list");
    if (!box || !jackpotCard) return;
    const isReal = Boolean(MB.getPlatformConfig?.()?.realWageringEnabled);
    const fmtAmt = n => isReal ? `KSh ${Number(n).toLocaleString("en-KE")}` : `${Number(n).toLocaleString("en-KE")} PTS`;
    $("jp-title").textContent = jackpotCard.title;
    $("jp-grand-prize").textContent = fmtAmt(jackpotCard.grandPrizePts);
    if ($("jp-prize-eyebrow")) $("jp-prize-eyebrow").textContent = isReal ? "GRAND PRIZE (KSh)" : "GRAND PRIZE (DEMO)";
    if ($("jp-entry-note")) $("jp-entry-note").textContent = `Entry: ${fmtAmt(jackpotCard.stakePts)}`;
    if ($("jp-submit-btn")) $("jp-submit-btn").textContent = `Place Jackpot Bet (${fmtAmt(jackpotCard.stakePts)})`;
    if ($("jp-intro-text")) {
      $("jp-intro-text").innerHTML = `Pick <strong>1</strong> (Home), <strong>X</strong> (Draw), or <strong>2</strong> (Away) for each match — or tap <strong>Auto Pick</strong> to fill instantly! Entry: <strong>${fmtAmt(jackpotCard.stakePts)}</strong>.`;
    }

    const tiersBox = $("jp-tiers");
    if (tiersBox) {
      tiersBox.innerHTML = jackpotCard.tiers.map(t =>
        `<div class="jp-tier-chip"><small>${MB.escapeHtml(t.label)}</small><b>${fmtAmt(t.payoutPts)}</b></div>`
      ).join("");
    }

    if (!jackpotCard.matches.length) {
      box.innerHTML = '<div class="sb-empty">No upcoming fixtures available right now for the Jackpot. Refresh the live feed in Sports.</div>';
      $("jp-progress").textContent = "0 / 0 selected";
      return;
    }

    box.replaceChildren();
    for (const m of jackpotCard.matches) {
      const chosen = jackpotPicks.get(m.fixtureId);
      const row = document.createElement("div");
      row.className = "jp-match-row";
      row.innerHTML = `
        <div class="jp-match-num">#${m.index}</div>
        <div class="jp-match-info">
          <strong>${MB.escapeHtml(m.homeTeam)} vs ${MB.escapeHtml(m.awayTeam)}</strong>
          <small>${MB.escapeHtml(m.league)} · ${MB.escapeHtml(formatKickoff(m.startTime))}</small>
        </div>
        <div class="jp-pick-btns">
          ${m.options.map(o => `
            <button type="button" class="odd-btn${chosen === o.key ? " selected" : ""}" data-jp-fixture="${MB.escapeHtml(m.fixtureId)}" data-jp-pick="${MB.escapeHtml(o.key)}">
              <span class="odd-label">${MB.escapeHtml(o.shortLabel || o.label)}</span>
              <span class="odd-val">${Number(o.odds).toFixed(2)}</span>
            </button>
          `).join("")}
        </div>
      `;
      box.appendChild(row);
    }
    $("jp-progress").textContent = `${jackpotPicks.size} / ${jackpotCard.matches.length} selected`;
  }

  async function loadJackpot() {
    try {
      jackpotCard = await MB.api("/api/sports/jackpot");
      renderJackpotCard();
      await loadJackpotEntries();
    } catch (err) {
      if ($("jp-matches-list")) $("jp-matches-list").innerHTML = `<div class="sb-empty">${MB.escapeHtml(err.message)}</div>`;
    }
  }

  async function loadJackpotEntries() {
    const box = $("jp-entries-list");
    if (!box) return;
    if (!MB.getUser()) {
      box.innerHTML = '<div class="sb-empty">Sign in and submit a Pick-13 Jackpot entry to track it here.</div>';
      return;
    }
    try {
      const data = await MB.api("/api/sports/jackpot/entries");
      if (!data.entries.length) {
        box.innerHTML = '<div class="sb-empty">No Jackpot entries yet. Use Lucky Dip or pick each match above!</div>';
        return;
      }
      box.replaceChildren();
      for (const entry of data.entries) {
        const isRealEntry = entry.mode === "real";
        const fmtEntry = n => isRealEntry ? `KSh ${Number(n).toLocaleString("en-KE")}` : `${Number(n).toLocaleString("en-KE")} PTS`;
        const card = document.createElement("article");
        card.className = "ticket-card";
        card.innerHTML = `
          <div class="ticket-head">
            <div><span class="ticket-id">${MB.escapeHtml(entry.id)}</span><span class="ticket-type">${entry.totalMatches}-MATCH JACKPOT${isRealEntry ? " · KSh" : ""}</span></div>
            <span class="status-pill ${entry.status === "open" ? "status-open" : entry.payout > 0 ? "status-won" : "status-lost"}">${entry.status === "open" ? "OPEN" : `${entry.correctCount}/${entry.totalMatches} CORRECT`}</span>
          </div>
          <div class="jp-entry-picks">
            ${entry.picks.map(p => `<span class="jp-pick-chip ${p.outcome || ""}">${MB.escapeHtml(p.matchLabel.split(" vs ")[0].slice(0, 10))}: <b>${MB.escapeHtml(p.pickLabel)}</b></span>`).join("")}
          </div>
          <div class="ticket-totals">
            <div><small>STAKE</small><b>${fmtEntry(entry.stake)}</b></div>
            <div><small>SCORE</small><b>${entry.correctCount ?? "—"} / ${entry.totalMatches}</b></div>
            <div><small>PAYOUT</small><b class="${entry.payout > 0 ? "result-good" : ""}">${fmtEntry(entry.payout)}</b></div>
          </div>
          ${entry.status === "open" && !isRealEntry ? `<div class="ticket-actions"><button type="button" class="button button-dark" data-jp-simulate="${MB.escapeHtml(entry.id)}">Simulate Jackpot Results</button></div>` : ""}
        `;
        box.appendChild(card);
      }
    } catch {}
  }

  document.addEventListener("click", async e => {
    const jpPick = e.target.closest("[data-jp-fixture]");
    if (jpPick) {
      jackpotPicks.set(jpPick.dataset.jpFixture, jpPick.dataset.jpPick);
      renderJackpotCard();
      return;
    }
    const jpSim = e.target.closest("[data-jp-simulate]");
    if (jpSim) {
      jpSim.disabled = true;
      try {
        const res = await MB.api(`/api/sports/jackpot/entries/${encodeURIComponent(jpSim.dataset.jpSimulate)}/simulate`, {
          method: "POST",
          body: "{}"
        });
        if (res.demoPts !== undefined && res.demoPts !== null) MB.setDemoPts?.(res.demoPts);
        await loadJackpotEntries();
      } catch (err) {
        jpSim.disabled = false;
        window.alert(err.message);
      }
    }
  });

  $("jp-auto-pick")?.addEventListener("click", () => {
    if (!jackpotCard?.matches?.length) return;
    jackpotPicks.clear();
    for (const m of jackpotCard.matches) {
      if (m.options.length) {
        const pick = m.options[Math.floor(Math.random() * m.options.length)];
        jackpotPicks.set(m.fixtureId, pick.key);
      }
    }
    renderJackpotCard();
  });

  $("jp-clear")?.addEventListener("click", () => {
    jackpotPicks.clear();
    $("jp-notice").textContent = "";
    renderJackpotCard();
  });

  $("jp-submit-btn")?.addEventListener("click", async () => {
    $("jp-notice").textContent = "";
    if (!MB.getUser()) { MB.openAuthModal("login"); return; }
    if (!jackpotCard?.matches?.length) return;
    try {
      const isReal = Boolean(MB.getPlatformConfig?.()?.realWageringEnabled);
      const picks = Array.from(jackpotPicks.entries()).map(([fixtureId, pick]) => ({ fixtureId, pick }));
      const res = await MB.api("/api/sports/jackpot/entries", {
        method: "POST",
        body: JSON.stringify({ mode: isReal ? "real" : "demo", picks })
      });
      if (res.demoPts !== undefined && res.demoPts !== null) MB.setDemoPts?.(res.demoPts);
      if (res.credits !== undefined && res.credits !== null) MB.setCredits?.(res.credits);
      jackpotPicks.clear();
      renderJackpotCard();
      $("jp-notice").textContent = `Jackpot entry ${res.entry.id} submitted!`;
      await loadJackpotEntries();
    } catch (err) {
      $("jp-notice").textContent = err.message;
    }
  });

  MB.onConfigChange?.(() => {
    renderBetslip();
    if (jackpotCard) renderJackpotCard();
  });

  MB.onAuthChange(() => {
    renderBetslip();
    loadMyBets();
    loadJackpotEntries();
  });

  MB.onViewChange(view => {
    if (view === "live") {
      state.status = "live";
      document.querySelectorAll("[data-status]").forEach(b => b.classList.toggle("active", b.dataset.status === "live"));
      fetchFixtures();
    } else if (view === "sports") {
      state.status = "all";
      document.querySelectorAll("[data-status]").forEach(b => b.classList.toggle("active", b.dataset.status === "all"));
      fetchFixtures();
    } else if (view === "jackpot") {
      loadJackpot();
    } else if (view === "my-bets") {
      loadMyBets();
    }
  });

  // Initial load
  if (MB.getView() === "live") {
    state.status = "live";
    document.querySelectorAll("[data-status]").forEach(b => b.classList.toggle("active", b.dataset.status === "live"));
  }
  renderBetslip();
  fetchFixtures();
  connectLiveStream();
  loadMyBets();
})();
