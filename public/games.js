"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const MB = window.MoreBets;
  if (!MB) return;

  const state = {
    catalog: null,
    activeGame: "mines",
    minesSession: null,
    penaltySession: null,
    hiloSession: null,
    diceDir: "over",
    plinkoRisk: "medium",
    plinkoRows: 12,
    wheelPick: "red",
    wheelAngle: 0,
    spinning: false,
    dropping: false,
    sfxEnabled: false
  };

  let sfxCtx = null;
  function playTone(freq, duration = 0.09, type = "sine", vol = 0.06, delay = 0) {
    if (!state.sfxEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      sfxCtx ||= new Ctx();
      if (sfxCtx.state === "suspended") sfxCtx.resume();
      const t = sfxCtx.currentTime + delay;
      const osc = sfxCtx.createOscillator();
      const gain = sfxCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(vol, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
      osc.connect(gain);
      gain.connect(sfxCtx.destination);
      osc.start(t);
      osc.stop(t + duration);
    } catch {}
  }
  const sfx = {
    click: () => playTone(520, 0.04, "triangle", 0.04),
    gem: () => { playTone(660, 0.08, "sine", 0.06, 0); playTone(880, 0.11, "sine", 0.06, 0.07); },
    win: () => { playTone(523, 0.09, "triangle", 0.06, 0); playTone(659, 0.09, "triangle", 0.06, 0.08); playTone(784, 0.16, "triangle", 0.07, 0.16); },
    loss: () => { playTone(210, 0.14, "sawtooth", 0.05, 0); playTone(150, 0.2, "sawtooth", 0.05, 0.12); },
    peg: () => playTone(740 + Math.random() * 140, 0.03, "sine", 0.025)
  };
  function currentPlayMode() {
    return MB.getPlatformConfig?.()?.realWageringEnabled ? "real" : "demo";
  }
  function unitLabel() {
    return currentPlayMode() === "real" ? "KSh" : "PTS";
  }
  function syncPts(res) {
    if (res && res.demoPts !== undefined && res.demoPts !== null) MB.setDemoPts?.(res.demoPts);
    if (res && res.credits !== undefined && res.credits !== null) MB.setCredits?.(res.credits);
  }
  MB.onConfigChange?.(cfg => {
    const badge = document.querySelector(".gm-demo-badge");
    if (badge) badge.textContent = cfg.realWageringEnabled ? "REAL KSh" : "DEMO PTS";
    updateLimboPreview();
    renderMines();
    renderPenalty();
    renderHiLo();
    loadGamesHistory();
  });
  $("gm-sfx-toggle")?.addEventListener("click", () => {
    state.sfxEnabled = !state.sfxEnabled;
    const btn = $("gm-sfx-toggle");
    btn.textContent = state.sfxEnabled ? "SFX ON" : "SFX OFF";
    btn.setAttribute("aria-pressed", String(state.sfxEnabled));
    if (state.sfxEnabled) sfx.gem();
  });

  function getStake() {
    return Math.max(10, Math.min(100000, Math.floor(Number($("gm-stake").value) || 100)));
  }

  function setNotice(msg, isErr = false) {
    const el = $("gm-notice");
    el.textContent = msg || "";
    el.style.color = isErr ? "#ff7b93" : "var(--gold)";
  }

  function requireSignedIn() {
    if (!MB.getUser()) {
      MB.openAuthModal("login");
      return false;
    }
    return true;
  }

  function selectGame(gameKey) {
    state.activeGame = gameKey;
    const info = state.catalog?.games.find(g => g.key === gameKey);
    $("gm-active-eyebrow").textContent = (info?.name || gameKey).toUpperCase();
    $("gm-stage-title").textContent = `${(info?.name || gameKey).toUpperCase()} · ${info?.tagline || ""}`.toUpperCase();
    setNotice("");

    document.querySelectorAll(".game-lobby-card").forEach(c => {
      c.classList.toggle("active", c.dataset.gameKey === gameKey);
    });
    ["mines", "dice", "plinko", "wheel", "penalty", "limbo", "hilo"].forEach(k => {
      $(`ctrl-${k}`)?.classList.toggle("hidden", k !== gameKey);
      $(`stage-${k}`)?.classList.toggle("hidden", k !== gameKey);
    });

    if (gameKey === "plinko") renderPlinkoBoard();
    if (gameKey === "wheel") drawWheel(state.wheelAngle);
    if (gameKey === "dice") updateDicePreview();
    if (gameKey === "limbo") updateLimboPreview();
  }

  const GAME_META = {
    mines: { icon: "💎", accent: "#10e58a" },
    dice: { icon: "🎲", accent: "#38bdf8" },
    plinko: { icon: "🟡", accent: "#f7b923" },
    wheel: { icon: "🎡", accent: "#f43f5e" },
    penalty: { icon: "⚽", accent: "#22c55e" },
    limbo: { icon: "🚀", accent: "#a855f7" },
    hilo: { icon: "🃏", accent: "#fb923c" }
  };

  function renderLobby() {
    const strip = $("games-lobby-strip");
    if (!strip || !state.catalog) return;
    strip.replaceChildren();
    for (const g of state.catalog.games) {
      const gm = GAME_META[g.key] || { icon: "🎮", accent: "#f7b923" };
      const card = document.createElement("button");
      card.type = "button";
      card.className = `game-lobby-card${state.activeGame === g.key ? " active" : ""}`;
      card.dataset.gameKey = g.key;
      card.style.setProperty("--game-accent", gm.accent);
      card.innerHTML = `
        <div class="game-lobby-top">
          <span class="game-icon-chip" aria-hidden="true">${gm.icon}</span>
          <span class="game-badge">${MB.escapeHtml(g.badge)}</span>
        </div>
        <strong class="game-title-clear">${MB.escapeHtml(g.name)}</strong>
        <small>${MB.escapeHtml(g.tagline)}</small>
      `;
      strip.appendChild(card);
    }
    const aviatorCard = document.createElement("button");
    aviatorCard.type = "button";
    aviatorCard.className = "game-lobby-card";
    aviatorCard.dataset.view = "aviator";
    aviatorCard.style.setProperty("--game-accent", "#f01945");
    aviatorCard.innerHTML = `
      <div class="game-lobby-top">
        <span class="game-icon-chip" aria-hidden="true">✈</span>
        <span class="game-badge">CRASH</span>
      </div>
      <strong class="game-title-clear">Aviator</strong>
      <small>Flight deck multiplier up to 70×</small>
    `;
    strip.appendChild(aviatorCard);
  }

  // ===== 1. MINES =====
  function renderMines() {
    const s = state.minesSession;
    const grid = $("mines-grid");
    grid.replaceChildren();
    const active = s && s.status === "active";
    const revealed = new Set(s?.revealed || []);
    const mines = new Set(s?.mines || []);

    $("mines-curr-mult").textContent = `${Number(s?.multiplier || 1).toFixed(2)}×`;
    $("mines-next-mult").textContent = `${Number(s?.nextMultiplier || 1.1).toFixed(2)}×`;
    $("mines-curr-payout").textContent = `${Number(s?.currentPayout || 0).toLocaleString("en-KE")} ${unitLabel()}`;

    $("mines-start-btn").classList.toggle("hidden", active);
    const coBtn = $("mines-cashout-btn");
    coBtn.classList.toggle("hidden", !active);
    coBtn.disabled = !active || revealed.size < 1;
    coBtn.textContent = revealed.size > 0
      ? `Cash Out · ${Number(s.currentPayout).toLocaleString("en-KE")} ${unitLabel()} (${s.multiplier.toFixed(2)}×)`
      : "Pick at least 1 tile to Cash Out";

    for (let i = 0; i < 25; i += 1) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mine-tile";
      btn.dataset.mineTile = String(i);
      if (revealed.has(i)) {
        btn.classList.add("gem");
        btn.textContent = "💎";
        btn.disabled = true;
      } else if (s && s.hitTile === i) {
        btn.classList.add("bomb");
        btn.textContent = "💣";
        btn.disabled = true;
      } else if (mines.has(i)) {
        btn.classList.add("bomb-reveal");
        btn.textContent = "💣";
        btn.disabled = true;
      } else {
        btn.disabled = !active;
      }
      grid.appendChild(btn);
    }
    if (s?.serverSeedHash) $("gm-seed-preview").textContent = `HASH ${s.serverSeedHash.slice(0, 10)}`;
  }

  // ===== 2. DICE =====
  function updateDicePreview() {
    const t = Number($("dice-target").value) || 50;
    const isOver = state.diceDir === "over";
    const chance = isOver ? (100 - t) : t;
    const mult = Math.max(1.01, Math.floor((98 / chance) * 100) / 100);
    $("dice-target-label").textContent = String(t);
    $("dice-win-chance").textContent = `${chance}%`;
    $("dice-mult-preview").textContent = `${mult.toFixed(2)}×`;
    const zone = $("dice-win-zone");
    if (isOver) {
      zone.style.left = `${t}%`;
      zone.style.width = `${100 - t}%`;
    } else {
      zone.style.left = "0%";
      zone.style.width = `${t}%`;
    }
  }

  // ===== 3. PLINKO =====
  function bucketColor(mult) {
    if (mult >= 10) return "#f01945";
    if (mult >= 2) return "#f7b923";
    if (mult >= 1) return "#31d18a";
    return "#64748b";
  }

  function renderPlinkoBoard(ballPos = null, hitSlot = null) {
    const canvas = $("plinko-canvas");
    if (!canvas || !state.catalog) return;
    const ctx = canvas.getContext("2d");
    const rows = state.plinkoRows;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const padTop = 34;
    const padBottom = 26;
    const rowGap = (h - padTop - padBottom) / rows;
    const pegSpacing = Math.min(34, (w - 60) / (rows + 2));

    for (let r = 0; r < rows; r += 1) {
      const count = r + 3;
      const startX = w / 2 - ((count - 1) * pegSpacing) / 2;
      const y = padTop + r * rowGap;
      for (let c = 0; c < count; c += 1) {
        ctx.beginPath();
        ctx.arc(startX + c * pegSpacing, y, rows === 16 ? 3 : 4, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,255,255,0.65)";
        ctx.fill();
      }
    }

    if (ballPos) {
      ctx.beginPath();
      ctx.arc(ballPos.x, ballPos.y, rows === 16 ? 5.5 : 7, 0, Math.PI * 2);
      ctx.fillStyle = "#f7b923";
      ctx.shadowColor = "rgba(247,185,35,0.9)";
      ctx.shadowBlur = 12;
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    const buckets = state.catalog.plinkoTables[rows]?.[state.plinkoRisk] || [];
    const bBox = $("plinko-buckets");
    bBox.style.gridTemplateColumns = `repeat(${buckets.length}, 1fr)`;
    bBox.replaceChildren();
    buckets.forEach((mult, idx) => {
      const el = document.createElement("div");
      el.className = `plinko-bucket${hitSlot === idx ? " hit" : ""}`;
      el.style.background = bucketColor(mult);
      el.textContent = `${mult}×`;
      bBox.appendChild(el);
    });
  }

  function animatePlinkoDrop(path, slot, onDone) {
    const canvas = $("plinko-canvas");
    const rows = path.length;
    const w = canvas.width;
    const h = canvas.height;
    const padTop = 34;
    const padBottom = 26;
    const rowGap = (h - padTop - padBottom) / rows;
    const pegSpacing = Math.min(34, (w - 60) / (rows + 2));

    let step = 0;
    let rightCount = 0;
    function tick() {
      if (step > rows) {
        renderPlinkoBoard(null, slot);
        onDone();
        return;
      }
      const x = w / 2 + (rightCount - step / 2) * pegSpacing;
      const y = padTop + step * rowGap - 8;
      renderPlinkoBoard({ x, y }, null);
      if (step < rows) { rightCount += path[step]; sfx.peg(); }
      step += 1;
      setTimeout(tick, rows === 16 ? 55 : 75);
    }
    tick();
  }

  // ===== 4. SPIN & WIN WHEEL =====
  function drawWheel(rotationRad = 0) {
    const canvas = $("wheel-canvas");
    if (!canvas || !state.catalog) return;
    const ctx = canvas.getContext("2d");
    const segs = state.catalog.wheelSegments;
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const radius = cx - 10;
    const slice = (Math.PI * 2) / segs.length;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotationRad);

    const colors = { red: "#d9163b", black: "#16243d", gold: "#f7b923", green: "#18b976" };
    segs.forEach((seg, i) => {
      const a0 = i * slice - Math.PI / 2 - slice / 2;
      const a1 = a0 + slice;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, radius, a0, a1);
      ctx.closePath();
      ctx.fillStyle = colors[seg.color] || "#16243d";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.save();
      ctx.rotate(i * slice - Math.PI / 2);
      ctx.fillStyle = seg.color === "gold" ? "#141e15" : "#fff";
      ctx.font = "800 14px 'DM Mono', monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(seg.label, radius - 14, 0);
      ctx.restore();
    });

    ctx.beginPath();
    ctx.arc(0, 0, 34, 0, Math.PI * 2);
    ctx.fillStyle = "#0b1427";
    ctx.fill();
    ctx.strokeStyle = "#f7b923";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = "#f7b923";
    ctx.font = "900 13px 'Barlow Condensed', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("MB", 0, 0);
    ctx.restore();
  }

  function animateWheelToSegment(segIndex, onDone) {
    const segs = state.catalog.wheelSegments.length;
    const slice = (Math.PI * 2) / segs;
    const targetMod = (-segIndex * slice) % (Math.PI * 2);
    const start = state.wheelAngle;
    const spins = Math.PI * 2 * 5;
    let delta = (targetMod - (start % (Math.PI * 2)) + Math.PI * 4) % (Math.PI * 2);
    const end = start + spins + delta;
    const startTime = performance.now();
    const duration = 2600;

    function frame(now) {
      const t = Math.min(1, (now - startTime) / duration);
      const ease = 1 - Math.pow(1 - t, 3);
      state.wheelAngle = start + (end - start) * ease;
      drawWheel(state.wheelAngle);
      if (t < 1) requestAnimationFrame(frame);
      else onDone();
    }
    requestAnimationFrame(frame);
  }

  // ===== 5. PENALTY SHOOTOUT =====
  function renderPenalty(lastKick = null) {
    const s = state.penaltySession;
    const ladder = state.catalog?.penaltyLadder || [1.6, 2.65, 4.4, 7.35, 12.25];
    const ladBox = $("penalty-ladder");
    ladBox.replaceChildren();
    ladder.forEach((m, idx) => {
      const el = document.createElement("div");
      const done = s && idx < s.goals;
      const next = s && s.status === "active" && idx === s.goals;
      el.className = `penalty-step${done ? " done" : next ? " next" : ""}`;
      el.textContent = `${m.toFixed(2)}×`;
      ladBox.appendChild(el);
    });

    const active = s && s.status === "active";
    $("penalty-start-btn").classList.toggle("hidden", active);
    const coBtn = $("penalty-cashout-btn");
    coBtn.classList.toggle("hidden", !active);
    coBtn.disabled = !active || (s?.goals || 0) < 1;
    coBtn.textContent = (s?.goals || 0) > 0
      ? `Cash Out · ${Number(s.currentPayout).toLocaleString("en-KE")} ${unitLabel()} (${s.multiplier.toFixed(2)}×)`
      : "Score at least 1 goal to Cash Out";

    document.querySelectorAll("[data-penalty-zone]").forEach(btn => {
      btn.disabled = !active;
    });

    const keeper = $("penalty-keeper");
    const posMap = {
      "top-left": { left: "22%", top: "24%" },
      "top-right": { left: "78%", top: "24%" },
      center: { left: "50%", top: "52%" },
      "bottom-left": { left: "22%", top: "76%" },
      "bottom-right": { left: "78%", top: "76%" }
    };
    const kPos = lastKick?.keeperZone ? posMap[lastKick.keeperZone] : posMap.center;
    keeper.style.left = kPos.left;
    keeper.style.top = kPos.top;
  }

  // ===== 6. LIMBO =====
  function updateLimboPreview() {
    const target = Math.max(1.05, Math.min(1000, Number($("limbo-target").value) || 2));
    const chance = Math.min(96, (98 / target));
    $("limbo-chance").textContent = `${chance.toFixed(2)}%`;
    $("limbo-payout").textContent = `${Math.round(getStake() * target).toLocaleString("en-KE")} ${unitLabel()}`;
  }

  // ===== 7. HI-LO CARDS =====
  function renderHiLo() {
    const s = state.hiloSession;
    const active = s && s.status === "active";
    $("hilo-streak").textContent = String(s?.streak || 0);
    $("hilo-mult").textContent = `${Number(s?.multiplier || 1).toFixed(2)}×`;
    $("hilo-payout").textContent = `${Number(s?.currentPayout || 0).toLocaleString("en-KE")} ${unitLabel()}`;

    $("hilo-start-btn").classList.toggle("hidden", active);
    const coBtn = $("hilo-cashout-btn");
    coBtn.classList.toggle("hidden", !active);
    coBtn.disabled = !active || (s?.streak || 0) < 1;
    coBtn.textContent = (s?.streak || 0) > 0
      ? `Cash Out · ${Number(s.currentPayout).toLocaleString("en-KE")} ${unitLabel()} (${s.multiplier.toFixed(2)}×)`
      : "Guess 1 card to Cash Out";

    const cardEl = $("hilo-card");
    if (s?.currentCard) {
      cardEl.classList.toggle("red", Boolean(s.currentCard.red));
      cardEl.innerHTML = `
        <span class="card-corner top">${MB.escapeHtml(s.currentCard.label)}</span>
        <span class="card-suit">${MB.escapeHtml(s.currentCard.suit)}</span>
        <span class="card-corner bottom">${MB.escapeHtml(s.currentCard.label)}</span>
      `;
    } else {
      cardEl.classList.remove("red");
      cardEl.innerHTML = '<span class="card-corner top">?</span><span class="card-suit">♠</span><span class="card-corner bottom">?</span>';
    }

    $("hilo-btn-higher").disabled = !active;
    $("hilo-btn-lower").disabled = !active;
    $("hilo-higher-odds").textContent = active ? `${s.stepOdds.higher.toFixed(2)}×` : "—";
    $("hilo-lower-odds").textContent = active ? `${s.stepOdds.lower.toFixed(2)}×` : "—";

    const rib = $("hilo-history-ribbon");
    rib.replaceChildren();
    for (const c of (s?.cards || [])) {
      const chip = document.createElement("span");
      chip.className = `mini-card${c.red ? " red" : ""}`;
      chip.textContent = `${c.label}${c.suit}`;
      rib.appendChild(chip);
    }
  }

  // ===== HISTORY & BOOT =====
  async function loadGamesHistory() {
    const tbody = $("gm-history-body");
    const pills = $("gm-summary-pills");
    if (!MB.getUser()) {
      pills.replaceChildren();
      tbody.innerHTML = '<tr><td colspan="6" class="empty">Sign in and play any instant game to record rounds here.</td></tr>';
      return;
    }
    try {
      const data = await MB.api("/api/games/history");
      if (data.activeSessions?.mines) state.minesSession = data.activeSessions.mines;
      if (data.activeSessions?.penalty) state.penaltySession = data.activeSessions.penalty;
      if (data.activeSessions?.hilo) state.hiloSession = data.activeSessions.hilo;
      renderMines();
      renderPenalty();
      renderHiLo();

      const sm = data.summary;
      const u = unitLabel();
      pills.innerHTML = `
        <span>PLAYS: ${sm.total}</span>
        <span>WINS: ${sm.wins}</span>
        <span>NET (${u}): ${sm.netDemo >= 0 ? "+" : ""}${sm.netDemo.toLocaleString("en-KE")} ${u}</span>
      `;
      if (!data.history.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty">No instant game rounds played yet. Pick any game above!</td></tr>';
        return;
      }
      tbody.innerHTML = data.history.map(h => {
        const won = h.result === "win";
        return `
          <tr>
            <td>${MB.escapeHtml(h.id)}</td>
            <td>${MB.escapeHtml(h.game.toUpperCase())}</td>
            <td>${h.stake.toLocaleString("en-KE")} ${u}</td>
            <td class="${won ? "result-good" : "result-low"}">${h.multiplier.toFixed(2)}×</td>
            <td class="${won ? "result-good" : "result-low"}">${h.payout.toLocaleString("en-KE")} ${u}</td>
            <td>${MB.escapeHtml(h.serverSeedHash.slice(0, 12))}…</td>
          </tr>
        `;
      }).join("");
    } catch {}
  }

  // Delegated clicks
  document.addEventListener("click", async e => {
    const card = e.target.closest(".game-lobby-card[data-game-key]");
    if (card) { selectGame(card.dataset.gameKey); return; }

    const stBtn = e.target.closest("[data-gm-stake]");
    if (stBtn) { $("gm-stake").value = stBtn.dataset.gmStake; updateLimboPreview(); return; }

    const mp = e.target.closest("[data-mines-preset]");
    if (mp) {
      $("mines-count").value = mp.dataset.minesPreset;
      document.querySelectorAll("[data-mines-preset]").forEach(b => b.classList.toggle("active", b === mp));
      return;
    }

    const mineTile = e.target.closest("[data-mine-tile]");
    if (mineTile && state.minesSession?.status === "active") {
      try {
        const res = await MB.api("/api/games/mines/pick", {
          method: "POST",
          body: JSON.stringify({ tile: Number(mineTile.dataset.mineTile) })
        });
        state.minesSession = res.session;
        syncPts(res);
        renderMines();
        if (res.hitMine) {
          sfx.loss();
          setNotice("BOOM! You hit a mine. Start a new round.", true);
          await loadGamesHistory();
        } else if (res.cleared) {
          sfx.win();
          setNotice(`BOARD CLEARED! Won ${res.bet.payout.toLocaleString("en-KE")} ${unitLabel()}!`);
          await loadGamesHistory();
        } else {
          sfx.gem();
          setNotice(`Safe gem! Current multiplier ${res.session.multiplier.toFixed(2)}×`);
        }
      } catch (err) { setNotice(err.message, true); }
      return;
    }

    const dDir = e.target.closest("[data-dice-dir]");
    if (dDir) {
      state.diceDir = dDir.dataset.diceDir;
      $("dice-dir-over").classList.toggle("active", state.diceDir === "over");
      $("dice-dir-under").classList.toggle("active", state.diceDir === "under");
      updateDicePreview();
      return;
    }

    const pRisk = e.target.closest("[data-plinko-risk]");
    if (pRisk) {
      state.plinkoRisk = pRisk.dataset.plinkoRisk;
      document.querySelectorAll("[data-plinko-risk]").forEach(b => b.classList.toggle("active", b === pRisk));
      renderPlinkoBoard();
      return;
    }

    const pRows = e.target.closest("[data-plinko-rows]");
    if (pRows) {
      state.plinkoRows = Number(pRows.dataset.plinkoRows);
      document.querySelectorAll("[data-plinko-rows]").forEach(b => b.classList.toggle("active", b === pRows));
      renderPlinkoBoard();
      return;
    }

    const wPick = e.target.closest("[data-wheel-pick]");
    if (wPick) {
      state.wheelPick = wPick.dataset.wheelPick;
      document.querySelectorAll("[data-wheel-pick]").forEach(b => b.classList.toggle("active", b === wPick));
      return;
    }

    const penZone = e.target.closest("[data-penalty-zone]");
    if (penZone && state.penaltySession?.status === "active") {
      try {
        const res = await MB.api("/api/games/penalty/shoot", {
          method: "POST",
          body: JSON.stringify({ zone: penZone.dataset.penaltyZone })
        });
        state.penaltySession = res.session;
        syncPts(res);
        renderPenalty(res);
        const tag = $("penalty-status");
        if (res.scored) {
          sfx.win();
          tag.className = "gm-result-tag win";
          tag.textContent = res.completed
            ? `PERFECT 5/5! Won ${res.bet.payout.toLocaleString("en-KE")} ${unitLabel()}!`
            : `GOAL! ${res.session.goals}/5 · Current ${res.session.multiplier.toFixed(2)}× — Shoot again or Cash Out!`;
          setNotice(tag.textContent);
          if (res.completed) await loadGamesHistory();
        } else {
          sfx.loss();
          tag.className = "gm-result-tag loss";
          tag.textContent = `SAVED! Keeper dove ${res.keeperZone.replace("-", " ").toUpperCase()}.`;
          setNotice(tag.textContent, true);
          await loadGamesHistory();
        }
      } catch (err) { setNotice(err.message, true); }
      return;
    }

    const limboPre = e.target.closest("[data-limbo-preset]");
    if (limboPre) {
      $("limbo-target").value = Number(limboPre.dataset.limboPreset).toFixed(2);
      updateLimboPreview();
    }
  });

  // Stake +/-
  $("gm-stake-minus").addEventListener("click", () => {
    $("gm-stake").value = String(Math.max(10, getStake() - 50));
    updateLimboPreview();
  });
  $("gm-stake-plus").addEventListener("click", () => {
    $("gm-stake").value = String(Math.min(100000, getStake() + 50));
    updateLimboPreview();
  });
  $("gm-stake").addEventListener("input", updateLimboPreview);

  // Mines buttons
  $("mines-start-btn").addEventListener("click", async () => {
    if (!requireSignedIn()) return;
    setNotice("");
    try {
      const res = await MB.api("/api/games/mines/start", {
        method: "POST",
        body: JSON.stringify({ mode: currentPlayMode(), stake: getStake(), mines: Number($("mines-count").value) })
      });
      state.minesSession = res.session;
      syncPts(res);
      sfx.click();
      renderMines();
      setNotice("Round live — tap tiles to uncover gems!");
    } catch (err) { setNotice(err.message, true); }
  });
  $("mines-cashout-btn").addEventListener("click", async () => {
    try {
      const res = await MB.api("/api/games/mines/cashout", { method: "POST", body: "{}" });
      state.minesSession = res.session;
      syncPts(res);
      sfx.win();
      renderMines();
      setNotice(`Cashed out ${res.bet.payout.toLocaleString("en-KE")} ${unitLabel()} (${res.bet.multiplier.toFixed(2)}×)!`);
      await loadGamesHistory();
    } catch (err) { setNotice(err.message, true); }
  });

  // Dice
  $("dice-target").addEventListener("input", updateDicePreview);
  $("dice-roll-btn").addEventListener("click", async () => {
    if (!requireSignedIn()) return;
    setNotice("");
    try {
      const res = await MB.api("/api/games/dice/roll", {
        method: "POST",
        body: JSON.stringify({ mode: currentPlayMode(), stake: getStake(), target: Number($("dice-target").value), direction: state.diceDir })
      });
      syncPts(res);
      if (res.won) sfx.win(); else sfx.loss();
      $("dice-result-num").textContent = res.roll.toFixed(2);
      const marker = $("dice-marker");
      marker.classList.remove("hidden");
      marker.style.left = `${res.roll}%`;
      marker.textContent = res.roll.toFixed(2);
      const tag = $("dice-result-tag");
      tag.className = `gm-result-tag ${res.won ? "win" : "loss"}`;
      tag.textContent = res.won
        ? `WIN! Rolled ${res.roll.toFixed(2)} · Won ${res.payout.toLocaleString("en-KE")} ${unitLabel()} (${res.multiplier.toFixed(2)}×)`
        : `MISSED! Rolled ${res.roll.toFixed(2)} (Needed ${res.direction} ${res.target})`;
      $("gm-seed-preview").textContent = `HASH ${res.bet.serverSeedHash.slice(0, 10)}`;
      await loadGamesHistory();
    } catch (err) { setNotice(err.message, true); }
  });

  // Plinko
  $("plinko-drop-btn").addEventListener("click", async () => {
    if (!requireSignedIn() || state.dropping) return;
    state.dropping = true;
    $("plinko-drop-btn").disabled = true;
    setNotice("");
    try {
      const res = await MB.api("/api/games/plinko/drop", {
        method: "POST",
        body: JSON.stringify({ mode: currentPlayMode(), stake: getStake(), rows: state.plinkoRows, risk: state.plinkoRisk })
      });
      $("gm-seed-preview").textContent = `HASH ${res.bet.serverSeedHash.slice(0, 10)}`;
      animatePlinkoDrop(res.path, res.slot, async () => {
        state.dropping = false;
        $("plinko-drop-btn").disabled = false;
        syncPts(res);
        if (res.multiplier >= 1) sfx.win(); else sfx.loss();
        setNotice(`Landed in ${res.multiplier}× bucket · Return ${res.payout.toLocaleString("en-KE")} ${unitLabel()}`, res.multiplier < 1);
        await loadGamesHistory();
      });
    } catch (err) {
      state.dropping = false;
      $("plinko-drop-btn").disabled = false;
      setNotice(err.message, true);
    }
  });

  // Spin & Win Wheel
  $("wheel-spin-btn").addEventListener("click", async () => {
    if (!requireSignedIn() || state.spinning) return;
    state.spinning = true;
    $("wheel-spin-btn").disabled = true;
    setNotice("");
    const banner = $("wheel-result-banner");
    banner.className = "gm-result-tag";
    banner.textContent = "Spinning…";
    try {
      const res = await MB.api("/api/games/wheel/spin", {
        method: "POST",
        body: JSON.stringify({ mode: currentPlayMode(), stake: getStake(), pick: state.wheelPick })
      });
      $("gm-seed-preview").textContent = `HASH ${res.bet.serverSeedHash.slice(0, 10)}`;
      animateWheelToSegment(res.segment.index, async () => {
        state.spinning = false;
        $("wheel-spin-btn").disabled = false;
        syncPts(res);
        if (res.won) sfx.win(); else sfx.loss();
        banner.className = `gm-result-tag ${res.won ? "win" : "loss"}`;
        banner.textContent = res.won
          ? `LANDED ${res.segment.color.toUpperCase()} ${res.segment.label} · WON ${res.payout.toLocaleString("en-KE")} ${unitLabel()} (${res.multiplier}×)!`
          : `Landed ${res.segment.color.toUpperCase()} ${res.segment.label} — Try again!`;
        await loadGamesHistory();
      });
    } catch (err) {
      state.spinning = false;
      $("wheel-spin-btn").disabled = false;
      setNotice(err.message, true);
    }
  });

  // Penalty Shootout
  $("penalty-start-btn").addEventListener("click", async () => {
    if (!requireSignedIn()) return;
    setNotice("");
    try {
      const res = await MB.api("/api/games/penalty/start", {
        method: "POST",
        body: JSON.stringify({ mode: currentPlayMode(), stake: getStake() })
      });
      state.penaltySession = res.session;
      syncPts(res);
      sfx.click();
      renderPenalty();
      $("penalty-status").className = "gm-result-tag";
      $("penalty-status").textContent = "Pick any corner of the goal to take your kick!";
    } catch (err) { setNotice(err.message, true); }
  });
  $("penalty-cashout-btn").addEventListener("click", async () => {
    try {
      const res = await MB.api("/api/games/penalty/cashout", { method: "POST", body: "{}" });
      state.penaltySession = res.session;
      syncPts(res);
      sfx.win();
      renderPenalty();
      $("penalty-status").className = "gm-result-tag win";
      $("penalty-status").textContent = `Cashed out ${res.bet.payout.toLocaleString("en-KE")} ${unitLabel()} (${res.bet.multiplier.toFixed(2)}×)!`;
      await loadGamesHistory();
    } catch (err) { setNotice(err.message, true); }
  });

  // Limbo
  $("limbo-target").addEventListener("input", updateLimboPreview);
  $("limbo-play-btn").addEventListener("click", async () => {
    if (!requireSignedIn()) return;
    setNotice("");
    try {
      const res = await MB.api("/api/games/limbo/play", {
        method: "POST",
        body: JSON.stringify({ mode: currentPlayMode(), stake: getStake(), targetMultiplier: Number($("limbo-target").value) })
      });
      syncPts(res);
      if (res.won) sfx.win(); else sfx.loss();
      const numEl = $("limbo-result-num");
      numEl.textContent = `${res.outcome.toFixed(2)}×`;
      numEl.className = res.won ? "win" : "loss";
      const tag = $("limbo-result-tag");
      tag.className = `gm-result-tag ${res.won ? "win" : "loss"}`;
      tag.textContent = res.won
        ? `HIT ${res.targetMultiplier.toFixed(2)}×! Won ${res.payout.toLocaleString("en-KE")} ${unitLabel()}`
        : `Rolled ${res.outcome.toFixed(2)}× (Target was ${res.targetMultiplier.toFixed(2)}×)`;
      $("gm-seed-preview").textContent = `HASH ${res.bet.serverSeedHash.slice(0, 10)}`;
      await loadGamesHistory();
    } catch (err) { setNotice(err.message, true); }
  });

  // Hi-Lo Cards
  $("hilo-start-btn").addEventListener("click", async () => {
    if (!requireSignedIn()) return;
    setNotice("");
    try {
      const res = await MB.api("/api/games/hilo/start", {
        method: "POST",
        body: JSON.stringify({ mode: currentPlayMode(), stake: getStake() })
      });
      state.hiloSession = res.session;
      syncPts(res);
      sfx.click();
      renderHiLo();
      setNotice("Card dealt — choose Higher or Lower!");
    } catch (err) { setNotice(err.message, true); }
  });
  async function sendHiLoGuess(choice) {
    try {
      const res = await MB.api("/api/games/hilo/guess", { method: "POST", body: JSON.stringify({ choice }) });
      state.hiloSession = res.session;
      syncPts(res);
      renderHiLo();
      if (res.won) {
        sfx.gem();
        setNotice(`Correct! ${res.nextCard.label}${res.nextCard.suit} · Streak ${res.session.streak} (${res.session.multiplier.toFixed(2)}×)`);
      } else {
        sfx.loss();
        setNotice(`Wrong! Next card was ${res.nextCard.label}${res.nextCard.suit}. Deal again!`, true);
        await loadGamesHistory();
      }
    } catch (err) { setNotice(err.message, true); }
  }
  $("hilo-btn-higher").addEventListener("click", () => sendHiLoGuess("higher"));
  $("hilo-btn-lower").addEventListener("click", () => sendHiLoGuess("lower"));
  $("hilo-cashout-btn").addEventListener("click", async () => {
    try {
      const res = await MB.api("/api/games/hilo/cashout", { method: "POST", body: "{}" });
      state.hiloSession = res.session;
      syncPts(res);
      sfx.win();
      renderHiLo();
      setNotice(`Cashed out ${res.bet.payout.toLocaleString("en-KE")} ${unitLabel()} (${res.bet.multiplier.toFixed(2)}×)!`);
      await loadGamesHistory();
    } catch (err) { setNotice(err.message, true); }
  });

  MB.onAuthChange(() => loadGamesHistory());
  MB.onViewChange(view => {
    if (view === "games") {
      loadGamesHistory();
      if (state.activeGame === "plinko") renderPlinkoBoard();
      if (state.activeGame === "wheel") drawWheel(state.wheelAngle);
    }
  });

  // Boot
  (async () => {
    try {
      state.catalog = await MB.api("/api/games/catalog");
      renderLobby();
      renderMines();
      renderPenalty();
      renderHiLo();
      updateDicePreview();
      updateLimboPreview();
      selectGame("mines");
      await loadGamesHistory();
    } catch {}
  })();
})();
