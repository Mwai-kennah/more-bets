"use strict";

const crypto = require("crypto");

const MIN_DEMO_STAKE = 10;
const MAX_DEMO_STAKE = 100000;

const PLINKO_TABLES = {
  8: {
    low: [5.6, 2.1, 1.1, 1.0, 0.5, 1.0, 1.1, 2.1, 5.6],
    medium: [13, 3.0, 1.3, 0.7, 0.4, 0.7, 1.3, 3.0, 13],
    high: [29, 4.0, 1.5, 0.3, 0.2, 0.3, 1.5, 4.0, 29]
  },
  12: {
    low: [10, 3.0, 1.6, 1.4, 1.1, 1.0, 0.5, 1.0, 1.1, 1.4, 1.6, 3.0, 10],
    medium: [33, 11, 4.0, 2.0, 1.1, 0.6, 0.3, 0.6, 1.1, 2.0, 4.0, 11, 33],
    high: [110, 24, 8.1, 2.0, 0.7, 0.2, 0.2, 0.2, 0.7, 2.0, 8.1, 24, 110]
  },
  16: {
    low: [16, 9, 2, 1.4, 1.4, 1.2, 1.1, 1.0, 0.5, 1.0, 1.1, 1.2, 1.4, 1.4, 2, 9, 16],
    medium: [110, 41, 10, 5, 3, 1.5, 1, 0.5, 0.3, 0.5, 1, 1.5, 3, 5, 10, 41, 110],
    high: [420, 130, 26, 9, 4, 2, 0.2, 0.2, 0.2, 0.2, 0.2, 2, 4, 9, 26, 130, 420]
  }
};

const WHEEL_SEGMENTS = [
  { index: 0, label: "0", color: "green", number: 0 },
  { index: 1, label: "1", color: "red", number: 1 },
  { index: 2, label: "2", color: "black", number: 2 },
  { index: 3, label: "3", color: "red", number: 3 },
  { index: 4, label: "4", color: "black", number: 4 },
  { index: 5, label: "★", color: "gold", number: 5 },
  { index: 6, label: "6", color: "black", number: 6 },
  { index: 7, label: "7", color: "red", number: 7 },
  { index: 8, label: "8", color: "black", number: 8 },
  { index: 9, label: "9", color: "red", number: 9 },
  { index: 10, label: "10", color: "black", number: 10 },
  { index: 11, label: "★", color: "gold", number: 11 },
  { index: 12, label: "12", color: "black", number: 12 },
  { index: 13, label: "13", color: "red", number: 13 },
  { index: 14, label: "14", color: "black", number: 14 },
  { index: 15, label: "15", color: "red", number: 15 },
  { index: 16, label: "16", color: "black", number: 16 },
  { index: 17, label: "★", color: "gold", number: 17 }
];

const WHEEL_BETS = {
  red: { label: "Red", multiplier: 2.5 },
  black: { label: "Black", multiplier: 2.15 },
  gold: { label: "Gold ★", multiplier: 5.5 },
  green: { label: "Green 0", multiplier: 16.0 },
  odd: { label: "Odd (1–17)", multiplier: 1.95 },
  even: { label: "Even (2–16)", multiplier: 2.15 }
};

const PENALTY_ZONES = ["top-left", "top-right", "center", "bottom-left", "bottom-right"];
const PENALTY_LADDER = [1.60, 2.65, 4.40, 7.35, 12.25];

const CARD_SUITS = ["♠", "♥", "♦", "♣"];
const CARD_RANKS = [
  { rank: 1, label: "A" },
  { rank: 2, label: "2" },
  { rank: 3, label: "3" },
  { rank: 4, label: "4" },
  { rank: 5, label: "5" },
  { rank: 6, label: "6" },
  { rank: 7, label: "7" },
  { rank: 8, label: "8" },
  { rank: 9, label: "9" },
  { rank: 10, label: "10" },
  { rank: 11, label: "J" },
  { rank: 12, label: "Q" },
  { rank: 13, label: "K" }
];

function round2(n) {
  return Math.round(n * 100) / 100;
}

function makeSeedPair() {
  const seed = crypto.randomBytes(16).toString("hex");
  const hash = crypto.createHash("sha256").update(seed).digest("hex");
  return { seed, hash };
}

function validateStake(stake) {
  const n = Number(stake);
  if (!Number.isInteger(n) || n < MIN_DEMO_STAKE || n > MAX_DEMO_STAKE) {
    return { error: `Demo stake must be a whole number between ${MIN_DEMO_STAKE} and ${MAX_DEMO_STAKE.toLocaleString()} PTS.` };
  }
  return { value: n };
}

function computeMinesMultiplier(mineCount, safePicks) {
  if (safePicks <= 0) return 1.0;
  let prob = 1;
  for (let i = 0; i < safePicks; i += 1) {
    prob *= (25 - mineCount - i) / (25 - i);
  }
  if (prob <= 0) return 1.0;
  return Math.max(1.01, Math.floor((0.97 / prob) * 100) / 100);
}

function drawCard() {
  const rankObj = CARD_RANKS[crypto.randomInt(0, CARD_RANKS.length)];
  const suit = CARD_SUITS[crypto.randomInt(0, CARD_SUITS.length)];
  return { rank: rankObj.rank, label: rankObj.label, suit, red: suit === "♥" || suit === "♦" };
}

function computeHiLoStepMultipliers(currentRank) {
  // Higher or equal: ranks >= currentRank (14 - currentRank out of 13)
  // Lower or equal: ranks <= currentRank (currentRank out of 13)
  // If rank is Ace (1), Higher is strictly > 1 (12/13), Lower is Same Ace (1/13)
  // If rank is King (13), Lower is strictly < 13 (12/13), Higher is Same King (1/13)
  const hiCount = currentRank === 1 ? 12 : currentRank === 13 ? 1 : (14 - currentRank);
  const loCount = currentRank === 13 ? 12 : currentRank === 1 ? 1 : currentRank;
  return {
    higher: Math.max(1.04, Math.floor((0.97 * 13 / hiCount) * 100) / 100),
    lower: Math.max(1.04, Math.floor((0.97 * 13 / loCount) * 100) / 100),
    higherLabel: currentRank === 1 ? "Higher (2–K)" : currentRank === 13 ? "Same (K)" : "Higher or Same",
    lowerLabel: currentRank === 13 ? "Lower (A–Q)" : currentRank === 1 ? "Same (A)" : "Lower or Same"
  };
}

function initGamesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS casino_sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      game TEXT NOT NULL CHECK(game IN ('mines','penalty','hilo')),
      mode TEXT NOT NULL DEFAULT 'demo' CHECK(mode IN ('demo','real')),
      stake INTEGER NOT NULL CHECK(stake > 0),
      state_json TEXT NOT NULL,
      server_seed TEXT NOT NULL,
      server_seed_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','won','lost')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS casino_sessions_user_game ON casino_sessions(user_id, game, status);

    CREATE TABLE IF NOT EXISTS casino_bets (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      game TEXT NOT NULL CHECK(game IN ('mines','dice','plinko','wheel','penalty','limbo','hilo')),
      mode TEXT NOT NULL DEFAULT 'demo' CHECK(mode IN ('demo','real')),
      stake INTEGER NOT NULL CHECK(stake > 0),
      multiplier REAL NOT NULL,
      payout INTEGER NOT NULL DEFAULT 0,
      result TEXT NOT NULL CHECK(result IN ('win','loss')),
      details_json TEXT NOT NULL,
      server_seed_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS casino_bets_user_created ON casino_bets(user_id, created_at DESC);
  `);

  const sessCols = new Set(db.prepare("PRAGMA table_info(casino_sessions)").all().map(c => c.name));
  if (!sessCols.has("mode")) db.exec("ALTER TABLE casino_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'demo'");
  const betCols = new Set(db.prepare("PRAGMA table_info(casino_bets)").all().map(c => c.name));
  if (!betCols.has("mode")) db.exec("ALTER TABLE casino_bets ADD COLUMN mode TEXT NOT NULL DEFAULT 'demo'");
}

function createGamesEngine(db, options = {}) {
  initGamesSchema(db);
  const realWallet = options.realWallet || null;
  const hasDemoPtsCol = db.prepare("PRAGMA table_info(users)").all().some(c => c.name === "demo_pts");

  function getDemoPts(userId) {
    if (!hasDemoPtsCol) return null;
    const row = db.prepare("SELECT demo_pts FROM users WHERE id=?").get(userId);
    return row ? row.demo_pts : null;
  }

  function getCredits(userId) {
    return realWallet ? realWallet.getCredits(userId) : null;
  }

  function resolveMode(rawMode) {
    return String(rawMode || "demo").toLowerCase() === "real" ? "real" : "demo";
  }

  function debitFunds(userId, mode, amount, sourceId) {
    if (mode === "real") {
      if (!realWallet?.config?.realWageringEnabled) return { error: "Real-money casino wagering is disabled." };
      const v = realWallet.validateStake(amount);
      if (v.error) return v;
      return realWallet.debitStake({ userId, category: "casino_game", sourceId, amountKes: v.value });
    }
    const st = validateStake(amount);
    if (st.error) return st;
    if (!hasDemoPtsCol) return { ok: true };
    const row = db.prepare("SELECT demo_pts FROM users WHERE id=?").get(userId);
    if (!row || row.demo_pts < st.value) {
      return { error: `Insufficient Demo PTS (available: ${(row?.demo_pts || 0).toLocaleString()} PTS). Click Reset Demo PTS to top up for free.` };
    }
    db.prepare("UPDATE users SET demo_pts=demo_pts-? WHERE id=?").run(st.value, userId);
    return { ok: true };
  }

  function creditFunds(userId, mode, amount, sourceId, stake = 0) {
    const raw = Math.round(Number(amount || 0));
    if (raw <= 0) return 0;
    if (mode === "real" && realWallet) {
      const whtRate = (realWallet.config.taxes.withholdingTaxPercent || 0) / 100;
      const netProfit = Math.max(0, raw - stake);
      const wht = Math.round(netProfit * whtRate);
      const netPay = Math.min(realWallet.config.limits.maxPayoutKes, Math.max(0, raw - wht));
      realWallet.creditFunds({ userId, category: "casino_game", sourceId, entryType: "payout_credit", amountKes: netPay, withholdingTaxKes: wht });
      return netPay;
    }
    if (hasDemoPtsCol) {
      db.prepare("UPDATE users SET demo_pts=demo_pts+? WHERE id=?").run(raw, userId);
    }
    return raw;
  }

  function recordBet({ userId, game, mode = "demo", stake, multiplier, payout, details, seedHash }) {
    const id = `GM-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const result = payout > 0 ? "win" : "loss";
    const now = Date.now();
    db.prepare(`
      INSERT INTO casino_bets(id, user_id, game, mode, stake, multiplier, payout, result, details_json, server_seed_hash, created_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, game, mode, stake, round2(multiplier), Math.round(payout), result, JSON.stringify(details), seedHash, now);
    return {
      id, game, mode, stake, multiplier: round2(multiplier), payout: Math.round(payout),
      result, details, serverSeedHash: seedHash, createdAt: now
    };
  }

  function getActiveSession(userId, game) {
    const row = db.prepare("SELECT * FROM casino_sessions WHERE user_id=? AND game=? AND status='active' ORDER BY created_at DESC LIMIT 1")
      .get(userId, game);
    if (!row) return null;
    return { ...row, state: JSON.parse(row.state_json) };
  }

  // ===== 1. MINES =====
  function startMines(userId, { stake, mines = 3, mode = "demo" }) {
    const m = resolveMode(mode);
    const mineCount = Number(mines);
    if (!Number.isInteger(mineCount) || mineCount < 1 || mineCount > 20) {
      return { error: "Mine count must be between 1 and 20." };
    }
    const existing = getActiveSession(userId, "mines");
    if (existing) return { error: "Finish or cash out your active Mines round first." };
    const id = `MS-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const deb = debitFunds(userId, m, stake, id);
    if (deb.error) return deb;
    const cleanStake = Math.round(Number(stake));

    const pool = Array.from({ length: 25 }, (_, i) => i);
    const minePositions = [];
    for (let i = 0; i < mineCount; i += 1) {
      const idx = crypto.randomInt(0, pool.length);
      minePositions.push(pool.splice(idx, 1)[0]);
    }
    minePositions.sort((a, b) => a - b);

    const { seed, hash } = makeSeedPair();
    const state = { mineCount, minePositions, revealed: [], multiplier: 1.0 };
    const now = Date.now();
    db.prepare(`
      INSERT INTO casino_sessions(id, user_id, game, mode, stake, state_json, server_seed, server_seed_hash, status, created_at, updated_at)
      VALUES(?, ?, 'mines', ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(id, userId, m, cleanStake, JSON.stringify(state), seed, hash, now, now);

    return {
      session: serializeMinesSession({ id, mode: m, stake: cleanStake, state, status: "active", server_seed_hash: hash }),
      demoPts: getDemoPts(userId),
      credits: getCredits(userId)
    };
  }

  function serializeMinesSession(row, revealMines = false) {
    const s = row.state;
    const nextMultiplier = s.revealed.length + s.mineCount < 25
      ? computeMinesMultiplier(s.mineCount, s.revealed.length + 1)
      : s.multiplier;
    return {
      id: row.id,
      status: row.status,
      stake: row.stake,
      mineCount: s.mineCount,
      revealed: s.revealed,
      mines: revealMines ? s.minePositions : undefined,
      hitTile: s.hitTile ?? null,
      multiplier: s.multiplier,
      nextMultiplier,
      currentPayout: s.revealed.length > 0 && row.status !== "lost" ? Math.round(row.stake * s.multiplier) : 0,
      serverSeedHash: row.server_seed_hash
    };
  }

  function pickMinesTile(userId, { tile }) {
    const t = Number(tile);
    if (!Number.isInteger(t) || t < 0 || t > 24) return { error: "Choose a valid tile (0–24)." };
    const session = getActiveSession(userId, "mines");
    if (!session) return { error: "No active Mines round. Start a round first." };
    const s = session.state;
    if (s.revealed.includes(t)) return { error: "That tile is already revealed." };

    const hitMine = s.minePositions.includes(t);
    const now = Date.now();

    if (hitMine) {
      s.hitTile = t;
      s.multiplier = 0;
      db.prepare("UPDATE casino_sessions SET state_json=?, status='lost', updated_at=? WHERE id=?")
        .run(JSON.stringify(s), now, session.id);
      const bet = recordBet({
        userId, game: "mines", mode: session.mode || "demo", stake: session.stake, multiplier: 0, payout: 0,
        details: { mineCount: s.mineCount, safePicks: s.revealed.length, hitTile: t },
        seedHash: session.server_seed_hash
      });
      return {
        hitMine: true,
        session: serializeMinesSession({ ...session, state: s, status: "lost" }, true),
        bet,
        demoPts: getDemoPts(userId),
        credits: getCredits(userId)
      };
    }

    s.revealed.push(t);
    s.multiplier = computeMinesMultiplier(s.mineCount, s.revealed.length);

    // Auto-win if all safe tiles revealed
    if (s.revealed.length >= 25 - s.mineCount) {
      const grossPayout = Math.round(session.stake * s.multiplier);
      db.prepare("UPDATE casino_sessions SET state_json=?, status='won', updated_at=? WHERE id=?")
        .run(JSON.stringify(s), now, session.id);
      const payout = creditFunds(userId, session.mode || "demo", grossPayout, session.id, session.stake);
      const bet = recordBet({
        userId, game: "mines", mode: session.mode || "demo", stake: session.stake, multiplier: s.multiplier, payout,
        details: { mineCount: s.mineCount, safePicks: s.revealed.length, cleared: true },
        seedHash: session.server_seed_hash
      });
      return {
        hitMine: false,
        cleared: true,
        session: serializeMinesSession({ ...session, state: s, status: "won" }, true),
        bet,
        demoPts: getDemoPts(userId),
        credits: getCredits(userId)
      };
    }

    db.prepare("UPDATE casino_sessions SET state_json=?, updated_at=? WHERE id=?")
      .run(JSON.stringify(s), now, session.id);
    return {
      hitMine: false,
      session: serializeMinesSession({ ...session, state: s, status: "active" }, false)
    };
  }

  function cashoutMines(userId) {
    const session = getActiveSession(userId, "mines");
    if (!session) return { error: "No active Mines round to cash out." };
    const s = session.state;
    if (s.revealed.length < 1) return { error: "Reveal at least 1 gem before cashing out." };
    const grossPayout = Math.round(session.stake * s.multiplier);
    db.prepare("UPDATE casino_sessions SET status='won', updated_at=? WHERE id=?").run(Date.now(), session.id);
    const payout = creditFunds(userId, session.mode || "demo", grossPayout, session.id, session.stake);
    const bet = recordBet({
      userId, game: "mines", mode: session.mode || "demo", stake: session.stake, multiplier: s.multiplier, payout,
      details: { mineCount: s.mineCount, safePicks: s.revealed.length },
      seedHash: session.server_seed_hash
    });
    return {
      session: serializeMinesSession({ ...session, status: "won" }, true),
      bet,
      demoPts: getDemoPts(userId),
      credits: getCredits(userId)
    };
  }

  // ===== 2. DICE =====
  function playDice(userId, { stake, target = 50, direction = "over", mode = "demo" }) {
    const m = resolveMode(mode);
    const t = Number(target);
    if (!Number.isInteger(t) || t < 2 || t > 98) return { error: "Target must be an integer between 2 and 98." };
    const srcId = `DC-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const deb = debitFunds(userId, m, stake, srcId);
    if (deb.error) return deb;
    const cleanStake = Math.round(Number(stake));
    const dir = direction === "under" ? "under" : "over";
    const winChance = dir === "over" ? (100 - t) : t;
    const multiplier = Math.max(1.01, Math.floor((98 / winChance) * 100) / 100);
    const roll = crypto.randomInt(0, 10000) / 100;
    const won = dir === "over" ? roll > t : roll < t;
    const grossPayout = won ? Math.round(cleanStake * multiplier) : 0;
    const payout = grossPayout > 0 ? creditFunds(userId, m, grossPayout, srcId, cleanStake) : 0;
    const { hash } = makeSeedPair();

    const bet = recordBet({
      userId, game: "dice", mode: m, stake: cleanStake, multiplier: won ? multiplier : 0, payout,
      details: { roll, target: t, direction: dir, winChance, targetMultiplier: multiplier },
      seedHash: hash
    });
    return { roll, target: t, direction: dir, winChance, multiplier, won, payout, bet, demoPts: getDemoPts(userId), credits: getCredits(userId) };
  }

  // ===== 3. PLINKO =====
  function playPlinko(userId, { stake, rows = 12, risk = "medium", mode = "demo" }) {
    const m = resolveMode(mode);
    const r = Number(rows);
    if (![8, 12, 16].includes(r)) return { error: "Plinko rows must be 8, 12, or 16." };
    const srcId = `PL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const deb = debitFunds(userId, m, stake, srcId);
    if (deb.error) return deb;
    const cleanStake = Math.round(Number(stake));
    const rk = ["low", "medium", "high"].includes(risk) ? risk : "medium";
    const buckets = PLINKO_TABLES[r][rk];

    const path = [];
    let slot = 0;
    for (let i = 0; i < r; i += 1) {
      const step = crypto.randomInt(0, 2);
      path.push(step);
      slot += step;
    }
    const multiplier = buckets[slot];
    const grossPayout = Math.round(cleanStake * multiplier);
    const payout = grossPayout > 0 ? creditFunds(userId, m, grossPayout, srcId, cleanStake) : 0;
    const { hash } = makeSeedPair();

    const bet = recordBet({
      userId, game: "plinko", mode: m, stake: cleanStake, multiplier, payout,
      details: { rows: r, risk: rk, slot, path, multiplier },
      seedHash: hash
    });
    return { rows: r, risk: rk, path, slot, multiplier, payout, buckets, bet, demoPts: getDemoPts(userId), credits: getCredits(userId) };
  }

  // ===== 4. SPIN & WIN WHEEL / ROULETTE =====
  function playWheel(userId, { stake, pick = "red", mode = "demo" }) {
    const m = resolveMode(mode);
    const betType = WHEEL_BETS[pick];
    if (!betType) return { error: "Select a valid wheel bet (red, black, gold, green, odd, or even)." };
    const srcId = `WH-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const deb = debitFunds(userId, m, stake, srcId);
    if (deb.error) return deb;
    const cleanStake = Math.round(Number(stake));

    const winning = WHEEL_SEGMENTS[crypto.randomInt(0, WHEEL_SEGMENTS.length)];
    let won = false;
    if (pick === "red" || pick === "black" || pick === "gold" || pick === "green") {
      won = winning.color === pick;
    } else if (pick === "odd") {
      won = winning.number > 0 && winning.number % 2 === 1;
    } else if (pick === "even") {
      won = winning.number > 0 && winning.number % 2 === 0;
    }

    const multiplier = won ? betType.multiplier : 0;
    const grossPayout = won ? Math.round(cleanStake * betType.multiplier) : 0;
    const payout = grossPayout > 0 ? creditFunds(userId, m, grossPayout, srcId, cleanStake) : 0;
    const { hash } = makeSeedPair();

    const bet = recordBet({
      userId, game: "wheel", mode: m, stake: cleanStake, multiplier, payout,
      details: { pick, pickLabel: betType.label, segment: winning },
      seedHash: hash
    });
    return { segment: winning, pick, multiplier: betType.multiplier, won, payout, bet, demoPts: getDemoPts(userId), credits: getCredits(userId) };
  }

  // ===== 5. PENALTY SHOOTOUT =====
  function startPenalty(userId, { stake, mode = "demo" }) {
    const m = resolveMode(mode);
    const existing = getActiveSession(userId, "penalty");
    if (existing) return { error: "Finish or cash out your active Penalty Shootout first." };
    const id = `PN-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const deb = debitFunds(userId, m, stake, id);
    if (deb.error) return deb;
    const cleanStake = Math.round(Number(stake));

    const { seed, hash } = makeSeedPair();
    const state = { goals: 0, kicks: [], multiplier: 1.0 };
    const now = Date.now();
    db.prepare(`
      INSERT INTO casino_sessions(id, user_id, game, mode, stake, state_json, server_seed, server_seed_hash, status, created_at, updated_at)
      VALUES(?, ?, 'penalty', ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(id, userId, m, cleanStake, JSON.stringify(state), seed, hash, now, now);

    return {
      session: serializePenaltySession({ id, mode: m, stake: cleanStake, state, status: "active", server_seed_hash: hash }),
      demoPts: getDemoPts(userId),
      credits: getCredits(userId)
    };
  }

  function serializePenaltySession(row) {
    const s = row.state;
    const nextMultiplier = s.goals < PENALTY_LADDER.length ? PENALTY_LADDER[s.goals] : s.multiplier;
    return {
      id: row.id,
      status: row.status,
      stake: row.stake,
      goals: s.goals,
      maxGoals: PENALTY_LADDER.length,
      kicks: s.kicks,
      ladder: PENALTY_LADDER,
      multiplier: s.multiplier,
      nextMultiplier,
      currentPayout: s.goals > 0 && row.status !== "lost" ? Math.round(row.stake * s.multiplier) : 0,
      serverSeedHash: row.server_seed_hash
    };
  }

  function shootPenalty(userId, { zone }) {
    if (!PENALTY_ZONES.includes(zone)) return { error: "Pick one of the 5 goal zones." };
    const session = getActiveSession(userId, "penalty");
    if (!session) return { error: "Start a Penalty Shootout round first." };
    const s = session.state;

    // Keeper covers 2 distinct zones (40% save, 60% goal)
    const pool = [...PENALTY_ZONES];
    const divePrimary = pool.splice(crypto.randomInt(0, pool.length), 1)[0];
    const diveSecondary = pool.splice(crypto.randomInt(0, pool.length), 1)[0];
    const saved = zone === divePrimary || zone === diveSecondary;
    const keeperZone = saved ? zone : divePrimary;
    const now = Date.now();

    s.kicks.push({ zone, keeperZone, scored: !saved });

    if (saved) {
      s.multiplier = 0;
      db.prepare("UPDATE casino_sessions SET state_json=?, status='lost', updated_at=? WHERE id=?")
        .run(JSON.stringify(s), now, session.id);
      const bet = recordBet({
        userId, game: "penalty", stake: session.stake, multiplier: 0, payout: 0,
        details: { goals: s.goals, lastKick: zone, keeperZone },
        seedHash: session.server_seed_hash
      });
      return {
        scored: false, keeperZone, zone,
        session: serializePenaltySession({ ...session, state: s, status: "lost" }),
        bet
      };
    }

    s.goals += 1;
    s.multiplier = PENALTY_LADDER[s.goals - 1];

    if (s.goals >= PENALTY_LADDER.length) {
      const grossPayout = Math.round(session.stake * s.multiplier);
      db.prepare("UPDATE casino_sessions SET state_json=?, status='won', updated_at=? WHERE id=?")
        .run(JSON.stringify(s), now, session.id);
      const payout = creditFunds(userId, session.mode || "demo", grossPayout, session.id, session.stake);
      const bet = recordBet({
        userId, game: "penalty", mode: session.mode || "demo", stake: session.stake, multiplier: s.multiplier, payout,
        details: { goals: s.goals, perfect: true },
        seedHash: session.server_seed_hash
      });
      return {
        scored: true, keeperZone, zone, completed: true,
        session: serializePenaltySession({ ...session, state: s, status: "won" }),
        bet,
        demoPts: getDemoPts(userId),
        credits: getCredits(userId)
      };
    }

    db.prepare("UPDATE casino_sessions SET state_json=?, updated_at=? WHERE id=?")
      .run(JSON.stringify(s), now, session.id);
    return {
      scored: true, keeperZone, zone,
      session: serializePenaltySession({ ...session, state: s, status: "active" })
    };
  }

  function cashoutPenalty(userId) {
    const session = getActiveSession(userId, "penalty");
    if (!session) return { error: "No active Penalty Shootout to cash out." };
    const s = session.state;
    if (s.goals < 1) return { error: "Score at least 1 goal before cashing out." };
    const grossPayout = Math.round(session.stake * s.multiplier);
    db.prepare("UPDATE casino_sessions SET status='won', updated_at=? WHERE id=?").run(Date.now(), session.id);
    const payout = creditFunds(userId, session.mode || "demo", grossPayout, session.id, session.stake);
    const bet = recordBet({
      userId, game: "penalty", mode: session.mode || "demo", stake: session.stake, multiplier: s.multiplier, payout,
      details: { goals: s.goals },
      seedHash: session.server_seed_hash
    });
    return { session: serializePenaltySession({ ...session, status: "won" }), bet, demoPts: getDemoPts(userId), credits: getCredits(userId) };
  }

  // ===== 6. LIMBO =====
  function playLimbo(userId, { stake, targetMultiplier = 2.0, mode = "demo" }) {
    const m = resolveMode(mode);
    const target = round2(Number(targetMultiplier));
    if (!Number.isFinite(target) || target < 1.05 || target > 1000) {
      return { error: "Target multiplier must be between 1.05× and 1000×." };
    }
    const srcId = `LM-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const deb = debitFunds(userId, m, stake, srcId);
    if (deb.error) return deb;
    const cleanStake = Math.round(Number(stake));
    const r = crypto.randomInt(0, 999999) / 1000000;
    const outcome = Math.min(1000, Math.max(1.0, Math.floor((0.98 / (1 - r)) * 100) / 100));
    const won = outcome >= target;
    const grossPayout = won ? Math.round(cleanStake * target) : 0;
    const payout = grossPayout > 0 ? creditFunds(userId, m, grossPayout, srcId, cleanStake) : 0;
    const { hash } = makeSeedPair();

    const bet = recordBet({
      userId, game: "limbo", mode: m, stake: cleanStake, multiplier: won ? target : 0, payout,
      details: { outcome, targetMultiplier: target },
      seedHash: hash
    });
    return { outcome, targetMultiplier: target, won, payout, bet, demoPts: getDemoPts(userId), credits: getCredits(userId) };
  }

  // ===== 7. HI-LO CARDS =====
  function startHiLo(userId, { stake, mode = "demo" }) {
    const m = resolveMode(mode);
    const existing = getActiveSession(userId, "hilo");
    if (existing) return { error: "Finish or cash out your active Hi-Lo round first." };
    const id = `HL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const deb = debitFunds(userId, m, stake, id);
    if (deb.error) return deb;
    const cleanStake = Math.round(Number(stake));

    const firstCard = drawCard();
    const { seed, hash } = makeSeedPair();
    const state = { cards: [firstCard], streak: 0, multiplier: 1.0 };
    const now = Date.now();
    db.prepare(`
      INSERT INTO casino_sessions(id, user_id, game, mode, stake, state_json, server_seed, server_seed_hash, status, created_at, updated_at)
      VALUES(?, ?, 'hilo', ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(id, userId, m, cleanStake, JSON.stringify(state), seed, hash, now, now);

    return {
      session: serializeHiLoSession({ id, mode: m, stake: cleanStake, state, status: "active", server_seed_hash: hash }),
      demoPts: getDemoPts(userId),
      credits: getCredits(userId)
    };
  }

  function serializeHiLoSession(row) {
    const s = row.state;
    const currentCard = s.cards[s.cards.length - 1];
    const stepOdds = computeHiLoStepMultipliers(currentCard.rank);
    return {
      id: row.id,
      status: row.status,
      stake: row.stake,
      currentCard,
      cards: s.cards,
      streak: s.streak,
      multiplier: s.multiplier,
      stepOdds,
      currentPayout: s.streak > 0 && row.status !== "lost" ? Math.round(row.stake * s.multiplier) : 0,
      serverSeedHash: row.server_seed_hash
    };
  }

  function guessHiLo(userId, { choice }) {
    if (!["higher", "lower"].includes(choice)) return { error: "Choose higher or lower." };
    const session = getActiveSession(userId, "hilo");
    if (!session) return { error: "Start a Hi-Lo round first." };
    const s = session.state;
    const prev = s.cards[s.cards.length - 1];
    const stepOdds = computeHiLoStepMultipliers(prev.rank);
    const nextCard = drawCard();

    let won;
    if (choice === "higher") {
      won = prev.rank === 1 ? nextCard.rank > 1 : prev.rank === 13 ? nextCard.rank === 13 : nextCard.rank >= prev.rank;
    } else {
      won = prev.rank === 13 ? nextCard.rank < 13 : prev.rank === 1 ? nextCard.rank === 1 : nextCard.rank <= prev.rank;
    }

    s.cards.push(nextCard);
    const now = Date.now();

    if (!won) {
      s.multiplier = 0;
      db.prepare("UPDATE casino_sessions SET state_json=?, status='lost', updated_at=? WHERE id=?")
        .run(JSON.stringify(s), now, session.id);
      const bet = recordBet({
        userId, game: "hilo", stake: session.stake, multiplier: 0, payout: 0,
        details: { streak: s.streak, prevCard: `${prev.label}${prev.suit}`, nextCard: `${nextCard.label}${nextCard.suit}`, choice },
        seedHash: session.server_seed_hash
      });
      return {
        won: false, nextCard,
        session: serializeHiLoSession({ ...session, state: s, status: "lost" }),
        bet
      };
    }

    const stepMult = choice === "higher" ? stepOdds.higher : stepOdds.lower;
    s.streak += 1;
    s.multiplier = round2(Math.min(500, s.multiplier * stepMult));
    db.prepare("UPDATE casino_sessions SET state_json=?, updated_at=? WHERE id=?")
      .run(JSON.stringify(s), now, session.id);

    return {
      won: true, nextCard, stepMult,
      session: serializeHiLoSession({ ...session, state: s, status: "active" })
    };
  }

  function cashoutHiLo(userId) {
    const session = getActiveSession(userId, "hilo");
    if (!session) return { error: "No active Hi-Lo round to cash out." };
    const s = session.state;
    if (s.streak < 1) return { error: "Make at least 1 correct guess before cashing out." };
    const grossPayout = Math.round(session.stake * s.multiplier);
    db.prepare("UPDATE casino_sessions SET status='won', updated_at=? WHERE id=?").run(Date.now(), session.id);
    const payout = creditFunds(userId, session.mode || "demo", grossPayout, session.id, session.stake);
    const bet = recordBet({
      userId, game: "hilo", mode: session.mode || "demo", stake: session.stake, multiplier: s.multiplier, payout,
      details: { streak: s.streak, cardsCount: s.cards.length },
      seedHash: session.server_seed_hash
    });
    return { session: serializeHiLoSession({ ...session, status: "won" }), bet, demoPts: getDemoPts(userId), credits: getCredits(userId) };
  }

  function getCatalog() {
    return {
      realWageringEnabled: Boolean(realWallet?.config?.realWageringEnabled),
      demoModeEnabled: true,
      limits: { minDemoStake: MIN_DEMO_STAKE, maxDemoStake: MAX_DEMO_STAKE },
      plinkoTables: PLINKO_TABLES,
      wheelSegments: WHEEL_SEGMENTS,
      wheelBets: WHEEL_BETS,
      penaltyLadder: PENALTY_LADDER,
      games: [
        { key: "mines", name: "Mines", tagline: "5×5 gem grid · Cash out anytime", badge: "HOT" },
        { key: "dice", name: "Dice", tagline: "Over / Under slider · Up to 49×", badge: "FAST" },
        { key: "plinko", name: "Plinko", tagline: "Peg pyramid · Up to 420×", badge: "POPULAR" },
        { key: "wheel", name: "Spin & Win", tagline: "Color & sector wheel · Up to 16×", badge: "LIVE" },
        { key: "penalty", name: "Penalty Shootout", tagline: "Beat the keeper · 5-kick ladder", badge: "KENYA FAV" },
        { key: "limbo", name: "Limbo", tagline: "Target multiplier · Up to 1,000×", badge: "HIGH" },
        { key: "hilo", name: "Hi-Lo Cards", tagline: "Streak card predictor · Cash out", badge: "CLASSIC" }
      ]
    };
  }

  function getUserStateAndHistory(userId) {
    const mines = getActiveSession(userId, "mines");
    const penalty = getActiveSession(userId, "penalty");
    const hilo = getActiveSession(userId, "hilo");
    const rows = db.prepare("SELECT * FROM casino_bets WHERE user_id=? ORDER BY created_at DESC LIMIT 25").all(userId);
    const stats = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN result='win' THEN 1 ELSE 0 END) AS wins,
        COALESCE(SUM(payout - stake), 0) AS netDemo
      FROM casino_bets WHERE user_id=?
    `).get(userId);

    return {
      activeSessions: {
        mines: mines ? serializeMinesSession(mines, false) : null,
        penalty: penalty ? serializePenaltySession(penalty) : null,
        hilo: hilo ? serializeHiLoSession(hilo) : null
      },
      history: rows.map(r => ({
        id: r.id,
        game: r.game,
        stake: r.stake,
        multiplier: r.multiplier,
        payout: r.payout,
        result: r.result,
        details: JSON.parse(r.details_json || "{}"),
        serverSeedHash: r.server_seed_hash,
        createdAt: r.created_at
      })),
      summary: {
        total: stats.total || 0,
        wins: stats.wins || 0,
        netDemo: stats.netDemo || 0
      }
    };
  }

  return {
    getCatalog,
    getUserStateAndHistory,
    startMines,
    pickMinesTile,
    cashoutMines,
    playDice,
    playPlinko,
    playWheel,
    startPenalty,
    shootPenalty,
    cashoutPenalty,
    playLimbo,
    startHiLo,
    guessHiLo,
    cashoutHiLo
  };
}

module.exports = {
  PLINKO_TABLES,
  WHEEL_SEGMENTS,
  WHEEL_BETS,
  PENALTY_ZONES,
  PENALTY_LADDER,
  computeMinesMultiplier,
  computeHiLoStepMultipliers,
  createGamesEngine
};
