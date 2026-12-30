"use strict";

const crypto = require("crypto");
const { roundOdds } = require("./catalog");
const { createProviderManager } = require("./providers/providerManager");

const MAX_SELECTIONS = 15;
const MIN_DEMO_STAKE = 10;
const MAX_DEMO_STAKE = 100000;

function computeMultiBoost(legCount) {
  if (legCount < 3) return 0;
  if (legCount === 3) return 3;
  if (legCount === 4) return 5;
  if (legCount === 5) return 10;
  if (legCount <= 7) return 15;
  if (legCount <= 9) return 20;
  return 30;
}

function gradeSelection(marketKey, selectionKey, homeScore, awayScore) {
  const total = homeScore + awayScore;
  const bothScored = homeScore > 0 && awayScore > 0;
  const winnerCode = homeScore > awayScore ? "1" : homeScore < awayScore ? "2" : "X";

  if (marketKey === "1X2") {
    return selectionKey === winnerCode ? "won" : "lost";
  }
  if (marketKey === "WINNER" || marketKey === "DNB") {
    if (homeScore === awayScore) return "void";
    if (selectionKey === "1") return homeScore > awayScore ? "won" : "lost";
    if (selectionKey === "2") return awayScore > homeScore ? "won" : "lost";
  }
  if (marketKey === "DOUBLE_CHANCE") {
    if (selectionKey === "1X") return homeScore >= awayScore ? "won" : "lost";
    if (selectionKey === "12") return homeScore !== awayScore ? "won" : "lost";
    if (selectionKey === "X2") return awayScore >= homeScore ? "won" : "lost";
  }
  if (marketKey === "BTTS") {
    if (selectionKey === "gg") return bothScored ? "won" : "lost";
    if (selectionKey === "ng") return !bothScored ? "won" : "lost";
  }
  if (marketKey === "OU_15") {
    if (selectionKey === "over_1.5") return total > 1.5 ? "won" : "lost";
    if (selectionKey === "under_1.5") return total < 1.5 ? "won" : "lost";
  }
  if (marketKey === "OU_25" || marketKey === "TOTAL_SETS_25") {
    if (selectionKey === "over_2.5") return total > 2.5 ? "won" : "lost";
    if (selectionKey === "under_2.5") return total < 2.5 ? "won" : "lost";
  }
  if (marketKey === "OU_35") {
    if (selectionKey === "over_3.5") return total > 3.5 ? "won" : "lost";
    if (selectionKey === "under_3.5") return total < 3.5 ? "won" : "lost";
  }
  if (marketKey === "HOME_OU_15") {
    if (selectionKey === "over_1.5") return homeScore > 1.5 ? "won" : "lost";
    if (selectionKey === "under_1.5") return homeScore < 1.5 ? "won" : "lost";
  }
  if (marketKey === "AWAY_OU_15") {
    if (selectionKey === "over_1.5") return awayScore > 1.5 ? "won" : "lost";
    if (selectionKey === "under_1.5") return awayScore < 1.5 ? "won" : "lost";
  }
  if (marketKey === "COMBO_1X2_OU25") {
    const [resPart, ouPart] = String(selectionKey).split("_", 2);
    const overMatch = selectionKey.endsWith("over_2.5") ? total > 2.5 : total < 2.5;
    if (resPart && ouPart) return winnerCode === resPart && overMatch ? "won" : "lost";
  }
  if (marketKey === "COMBO_1X2_BTTS") {
    const [resPart, bttsPart] = String(selectionKey).split("_", 2);
    const bttsMatch = bttsPart === "gg" ? bothScored : !bothScored;
    if (resPart && bttsPart) return winnerCode === resPart && bttsMatch ? "won" : "lost";
  }
  if (marketKey === "ODD_EVEN") {
    if (selectionKey === "odd") return total % 2 === 1 ? "won" : "lost";
    if (selectionKey === "even") return total % 2 === 0 ? "won" : "lost";
  }
  if (marketKey === "TOTAL_PTS_218") {
    if (selectionKey === "over_218.5") return total > 218.5 ? "won" : "lost";
    if (selectionKey === "under_218.5") return total < 218.5 ? "won" : "lost";
  }
  if (marketKey === "TOTAL_PTS_205") {
    if (selectionKey === "over_205.5") return total > 205.5 ? "won" : "lost";
    if (selectionKey === "under_205.5") return total < 205.5 ? "won" : "lost";
  }
  if (marketKey === "TOTAL_PTS_38") {
    if (selectionKey === "over_38.5") return total > 38.5 ? "won" : "lost";
    if (selectionKey === "under_38.5") return total < 38.5 ? "won" : "lost";
  }
  if (marketKey === "HANDICAP_HOME_45") {
    if (selectionKey === "home_-4.5") return homeScore - 4.5 > awayScore ? "won" : "lost";
    if (selectionKey === "away_+4.5") return awayScore + 4.5 > homeScore ? "won" : "lost";
  }
  if (marketKey === "HANDICAP_HOME_65") {
    if (selectionKey === "home_-6.5") return homeScore - 6.5 > awayScore ? "won" : "lost";
    if (selectionKey === "away_+6.5") return awayScore + 6.5 > homeScore ? "won" : "lost";
  }
  if (marketKey === "STRAIGHT_SETS") {
    if (selectionKey === "p1_2_0") return homeScore === 2 && awayScore === 0 ? "won" : "lost";
    if (selectionKey === "p2_2_0") return awayScore === 2 && homeScore === 0 ? "won" : "lost";
    if (selectionKey === "three_sets") return total >= 3 ? "won" : "lost";
  }
  return "void";
}

function initSportsbookSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sports_bets (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      bet_type TEXT NOT NULL CHECK(bet_type IN ('single','multi')),
      mode TEXT NOT NULL DEFAULT 'demo' CHECK(mode IN ('demo','real')),
      stake INTEGER NOT NULL CHECK(stake > 0),
      excise_kes INTEGER NOT NULL DEFAULT 0,
      withholding_tax_kes INTEGER NOT NULL DEFAULT 0,
      total_odds REAL NOT NULL,
      boost_percent INTEGER NOT NULL DEFAULT 0,
      potential_payout INTEGER NOT NULL,
      payout INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','won','lost','void','cashed_out')),
      created_at INTEGER NOT NULL,
      settled_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS sports_bets_user_created ON sports_bets(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS sports_bet_legs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bet_id TEXT NOT NULL REFERENCES sports_bets(id) ON DELETE CASCADE,
      fixture_id TEXT NOT NULL,
      sport TEXT NOT NULL,
      league TEXT NOT NULL,
      match_label TEXT NOT NULL,
      market_key TEXT NOT NULL,
      market_name TEXT NOT NULL,
      selection_key TEXT NOT NULL,
      selection_label TEXT NOT NULL,
      odds REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','won','lost','void')),
      result_score TEXT
    );
    CREATE INDEX IF NOT EXISTS sports_bet_legs_bet ON sports_bet_legs(bet_id);
    CREATE INDEX IF NOT EXISTS sports_bet_legs_fixture ON sports_bet_legs(fixture_id, status);

    CREATE TABLE IF NOT EXISTS booked_slips (
      code TEXT PRIMARY KEY COLLATE NOCASE,
      selections_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jackpot_entries (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mode TEXT NOT NULL DEFAULT 'demo' CHECK(mode IN ('demo','real')),
      stake INTEGER NOT NULL DEFAULT 99,
      picks_json TEXT NOT NULL,
      correct_count INTEGER,
      total_matches INTEGER NOT NULL,
      payout INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','settled')),
      created_at INTEGER NOT NULL,
      settled_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS jp_user_created ON jackpot_entries(user_id, created_at DESC);
  `);

  // Safe migration for pre-existing databases that had CHECK(mode IN ('demo'))
  const betSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='sports_bets'").get()?.sql || "";
  if (betSql.includes("CHECK(mode IN ('demo'))")) {
    db.pragma("foreign_keys = OFF");
    db.pragma("legacy_alter_table = ON");
    db.transaction(() => {
      db.exec(`
        ALTER TABLE sports_bets RENAME TO sports_bets_old;
        CREATE TABLE sports_bets (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          bet_type TEXT NOT NULL CHECK(bet_type IN ('single','multi')),
          mode TEXT NOT NULL DEFAULT 'demo' CHECK(mode IN ('demo','real')),
          stake INTEGER NOT NULL CHECK(stake > 0),
          excise_kes INTEGER NOT NULL DEFAULT 0,
          withholding_tax_kes INTEGER NOT NULL DEFAULT 0,
          total_odds REAL NOT NULL,
          boost_percent INTEGER NOT NULL DEFAULT 0,
          potential_payout INTEGER NOT NULL,
          payout INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','won','lost','void','cashed_out')),
          created_at INTEGER NOT NULL,
          settled_at INTEGER
        );
        INSERT INTO sports_bets(id,user_id,bet_type,mode,stake,total_odds,boost_percent,potential_payout,payout,status,created_at,settled_at)
        SELECT id,user_id,bet_type,mode,stake,total_odds,boost_percent,potential_payout,payout,status,created_at,settled_at FROM sports_bets_old;
        DROP TABLE sports_bets_old;
        CREATE INDEX IF NOT EXISTS sports_bets_user_created ON sports_bets(user_id, created_at DESC);
      `);
    })();
    db.pragma("legacy_alter_table = OFF");
    db.pragma("foreign_keys = ON");
  }

  // Self-heal sports_bet_legs if an earlier SQLite RENAME rewrote its FK to sports_bets_old
  const legsSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='sports_bet_legs'").get()?.sql || "";
  if (legsSql.includes("sports_bets_old")) {
    db.pragma("foreign_keys = OFF");
    db.transaction(() => {
      db.exec(`
        ALTER TABLE sports_bet_legs RENAME TO sports_bet_legs_broken;
        CREATE TABLE sports_bet_legs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          bet_id TEXT NOT NULL REFERENCES sports_bets(id) ON DELETE CASCADE,
          fixture_id TEXT NOT NULL,
          sport TEXT NOT NULL,
          league TEXT NOT NULL,
          match_label TEXT NOT NULL,
          market_key TEXT NOT NULL,
          market_name TEXT NOT NULL,
          selection_key TEXT NOT NULL,
          selection_label TEXT NOT NULL,
          odds REAL NOT NULL,
          status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','won','lost','void')),
          result_score TEXT
        );
        INSERT INTO sports_bet_legs(id,bet_id,fixture_id,sport,league,match_label,market_key,market_name,selection_key,selection_label,odds,status,result_score)
        SELECT id,bet_id,fixture_id,sport,league,match_label,market_key,market_name,selection_key,selection_label,odds,status,result_score
        FROM sports_bet_legs_broken
        WHERE bet_id IN (SELECT id FROM sports_bets);
        DROP TABLE sports_bet_legs_broken;
        CREATE INDEX IF NOT EXISTS sports_bet_legs_bet ON sports_bet_legs(bet_id);
        CREATE INDEX IF NOT EXISTS sports_bet_legs_fixture ON sports_bet_legs(fixture_id, status);
      `);
    })();
    db.pragma("foreign_keys = ON");
  }
  const jpCols = new Set(db.prepare("PRAGMA table_info(jackpot_entries)").all().map(c => c.name));
  if (!jpCols.has("mode")) {
    db.exec("ALTER TABLE jackpot_entries ADD COLUMN mode TEXT NOT NULL DEFAULT 'demo'");
  }
}

function createSportsbookEngine(db, options = {}) {
  initSportsbookSchema(db);
  const realWallet = options.realWallet || null;
  const hasDemoPtsCol = db.prepare("PRAGMA table_info(users)").all().some(c => c.name === "demo_pts");

  function getDemoPts(userId) {
    if (!hasDemoPtsCol) return null;
    const row = db.prepare("SELECT demo_pts FROM users WHERE id=?").get(userId);
    return row ? row.demo_pts : null;
  }

  function debitDemoPts(userId, amount) {
    if (!hasDemoPtsCol) return { ok: true };
    const row = db.prepare("SELECT demo_pts FROM users WHERE id=?").get(userId);
    if (!row || row.demo_pts < amount) {
      return { error: `Insufficient Demo PTS (available: ${(row?.demo_pts || 0).toLocaleString()} PTS). Click Reset Demo PTS to top up for free.` };
    }
    db.prepare("UPDATE users SET demo_pts=demo_pts-? WHERE id=?").run(amount, userId);
    return { ok: true };
  }

  function creditDemoPts(userId, amount) {
    if (!hasDemoPtsCol || !amount || amount <= 0) return;
    db.prepare("UPDATE users SET demo_pts=demo_pts+? WHERE id=?").run(Math.round(amount), userId);
  }

  const fixtures = new Map();
  const subscribers = new Set();
  const fetcher = options.fetcher || global.fetch;
  const feeds = options.feeds;
  const providerManager = createProviderManager({ env: options.env, providerConfig: options.providerConfig });
  let syncTimer = null;
  let activeSyncPromise = null;

  const feedStatus = {
    provider: providerManager.config.active,
    configuredProviders: providerManager.config.configuredProviders,
    source: providerManager.config.active === "espn" ? "ESPN Live Scoreboard" : providerManager.config.active,
    lastSyncedAt: null,
    syncing: false,
    fallbackReason: null,
    error: null,
    succeededFeeds: 0,
    failedFeeds: 0,
    requestsRemaining: null
  };

  if (Array.isArray(options.initialFixtures)) {
    for (const fx of options.initialFixtures) {
      fixtures.set(fx.id, fx);
    }
  }

  function serializeFixture(fx) {
    return {
      id: fx.id,
      sport: fx.sport,
      league: fx.league,
      country: fx.country,
      homeTeam: fx.homeTeam,
      awayTeam: fx.awayTeam,
      status: fx.status,
      minute: fx.minute,
      clockDisplay: fx.clockDisplay || (fx.status === "live" ? `${fx.minute}'` : ""),
      period: fx.period,
      homeScore: fx.homeScore,
      awayScore: fx.awayScore,
      startTime: fx.startTime,
      featured: Boolean(fx.featured),
      oddsSource: fx.oddsSource || "Market Feed",
      isRealFeed: Boolean(fx.isRealFeed),
      markets: fx.markets.map(m => ({
        key: m.key,
        category: m.category || "main",
        name: m.name,
        selections: m.selections.map(s => ({
          ...s,
          trend: fx.trends?.[`${m.key}:${s.key}`] || "flat"
        }))
      }))
    };
  }

  function findSelection(fixture, marketKey, selectionKey) {
    const market = fixture.markets.find(m => m.key === marketKey);
    if (!market) return null;
    const selection = market.selections.find(s => s.key === selectionKey);
    if (!selection) return null;
    return { market, selection };
  }

  function toDateKey(ts, tzOffsetMin = 0) {
    // JS getTimezoneOffset() is minutes behind UTC (e.g. EAT UTC+3 => -180)
    const offset = Number.isFinite(Number(tzOffsetMin)) ? Math.max(-840, Math.min(840, Number(tzOffsetMin))) : 0;
    const shifted = new Date(ts - offset * 60000);
    return shifted.toISOString().slice(0, 10);
  }

  function resolveDayKey(dayParam, tzOffsetMin = 0, now = Date.now()) {
    const val = String(dayParam || "all").trim().toLowerCase();
    if (!val || val === "all") return null;
    if (val === "today") return toDateKey(now, tzOffsetMin);
    if (val === "tomorrow") return toDateKey(now + 86400000, tzOffsetMin);
    if (/^\d{4}-\d{2}-\d{2}$/.test(val)) return val;
    return null;
  }

  function getMeta({ tzOffset = 0, now = Date.now() } = {}) {
    const bySport = {};
    const leagueCounts = new Map();
    const dayCounts = new Map();
    let liveCount = 0;
    let upcomingCount = 0;

    for (const fx of fixtures.values()) {
      if (fx.status === "finished") continue;
      if (fx.status === "live") liveCount += 1;
      else upcomingCount += 1;
      bySport[fx.sport] = (bySport[fx.sport] || 0) + 1;
      leagueCounts.set(fx.league, (leagueCounts.get(fx.league) || 0) + 1);
      const dk = toDateKey(fx.startTime, tzOffset);
      dayCounts.set(dk, (dayCounts.get(dk) || 0) + 1);
    }

    const leaguePriority = name => {
      const n = String(name || "").toLowerCase();
      if (n.includes("premier league") && !n.includes("kenya") && !n.includes("fkf")) return 1;
      if (n.includes("la liga") || n.includes("laliga")) return 2;
      if (n.includes("bundesliga")) return 3;
      if (n.includes("serie a")) return 4;
      if (n.includes("ligue 1")) return 5;
      if (n.includes("champions league")) return 6;
      if (n.includes("europa league")) return 7;
      if (n.includes("fkf") || n.includes("kenya")) return 8;
      if (n === "nba") return 9;
      return 50;
    };

    const leagues = Array.from(leagueCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => leaguePriority(a.name) - leaguePriority(b.name) || b.count - a.count || a.name.localeCompare(b.name));

    const days = [];
    for (let i = 0; i < 6; i += 1) {
      const ts = now + i * 86400000;
      const dateKey = toDateKey(ts, tzOffset);
      const shifted = new Date(ts - (Number(tzOffset) || 0) * 60000);
      const weekday = shifted.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
      const shortDate = shifted.toLocaleDateString("en-US", { day: "numeric", month: "short", timeZone: "UTC" });
      const label = i === 0 ? "Today" : i === 1 ? "Tomorrow" : `${weekday}, ${shortDate}`;
      days.push({
        key: i === 0 ? "today" : i === 1 ? "tomorrow" : dateKey,
        date: dateKey,
        label,
        count: dayCounts.get(dateKey) || 0
      });
    }

    return {
      realWageringEnabled: Boolean(realWallet?.config?.realWageringEnabled),
      demoSlipsEnabled: true,
      liveCount,
      upcomingCount,
      totalActive: liveCount + upcomingCount,
      feed: { ...feedStatus },
      days,
      sports: [
        { key: "all", label: "All Sports", count: liveCount + upcomingCount },
        { key: "football", label: "Football", count: bySport.football || 0 },
        { key: "basketball", label: "Basketball", count: bySport.basketball || 0 },
        { key: "tennis", label: "Tennis", count: bySport.tennis || 0 },
        { key: "rugby", label: "Rugby", count: bySport.rugby || 0 }
      ],
      leagues,
      limits: {
        minDemoStake: MIN_DEMO_STAKE,
        maxDemoStake: MAX_DEMO_STAKE,
        maxSelections: MAX_SELECTIONS
      }
    };
  }

  function listFixtures({ sport = "all", status = "all", league = "", q = "", day = "all", tzOffset = 0, now = Date.now() } = {}) {
    const query = String(q || "").trim().toLowerCase();
    const leagueFilter = String(league || "").trim().toLowerCase();
    const targetDayKey = resolveDayKey(day, tzOffset, now);
    const list = [];

    for (const fx of fixtures.values()) {
      if (status !== "finished" && fx.status === "finished") continue;
      if (sport && sport !== "all" && fx.sport !== sport) continue;
      if (status && status !== "all" && fx.status !== status) continue;
      if (leagueFilter && fx.league.toLowerCase() !== leagueFilter) continue;
      if (targetDayKey && toDateKey(fx.startTime, tzOffset) !== targetDayKey) continue;
      if (query) {
        const hay = `${fx.homeTeam} ${fx.awayTeam} ${fx.league} ${fx.country} ${fx.sport}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      list.push(serializeFixture(fx));
    }

    list.sort((a, b) => {
      if (a.status === "live" && b.status !== "live") return -1;
      if (a.status !== "live" && b.status === "live") return 1;
      if (a.startTime !== b.startTime) return a.startTime - b.startTime;
      if (a.featured !== b.featured) return a.featured ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
    return list;
  }

  function getFixture(id) {
    const fx = fixtures.get(String(id || ""));
    return fx ? serializeFixture(fx) : null;
  }

  function evaluateBet(betId, now = Date.now()) {
    const bet = db.prepare("SELECT * FROM sports_bets WHERE id=?").get(betId);
    if (!bet || bet.status !== "open") return bet;
    const legs = db.prepare("SELECT * FROM sports_bet_legs WHERE bet_id=?").all(betId);
    if (!legs.length) return bet;

    if (legs.some(l => l.status === "lost")) {
      db.prepare("UPDATE sports_bets SET status='lost', payout=0, settled_at=? WHERE id=?").run(now, betId);
      return db.prepare("SELECT * FROM sports_bets WHERE id=?").get(betId);
    }
    if (legs.some(l => l.status === "open")) {
      return bet;
    }

    const activeWon = legs.filter(l => l.status === "won");
    if (!activeWon.length) {
      db.prepare("UPDATE sports_bets SET status='void', payout=?, settled_at=? WHERE id=?").run(bet.stake, now, betId);
      if (bet.mode === "real" && realWallet) {
        realWallet.creditFunds({ userId: bet.user_id, category: "sports_bet", sourceId: bet.id, entryType: "void_credit", amountKes: bet.stake, now });
      } else {
        creditDemoPts(bet.user_id, bet.stake);
      }
      return db.prepare("SELECT * FROM sports_bets WHERE id=?").get(betId);
    }

    const effectiveOdds = roundOdds(activeWon.reduce((acc, l) => acc * l.odds, 1));
    const boost = bet.bet_type === "multi" ? computeMultiBoost(activeWon.length) : 0;
    let payout = Math.round(bet.stake * effectiveOdds * (1 + boost / 100));
    let whtKes = 0;

    if (bet.mode === "real" && realWallet) {
      const quote = realWallet.calculateBetQuote({ stake: bet.stake, totalOdds: effectiveOdds, boostPercent: boost });
      payout = quote.netPayoutKes;
      whtKes = quote.withholdingTaxKes;
      db.prepare("UPDATE sports_bets SET status='won', payout=?, withholding_tax_kes=?, settled_at=? WHERE id=?")
        .run(payout, whtKes, now, betId);
      realWallet.creditFunds({
        userId: bet.user_id,
        category: "sports_bet",
        sourceId: bet.id,
        entryType: "payout_credit",
        amountKes: payout,
        withholdingTaxKes: whtKes,
        now
      });
    } else {
      db.prepare("UPDATE sports_bets SET status='won', payout=?, settled_at=? WHERE id=?").run(payout, now, betId);
      creditDemoPts(bet.user_id, payout);
    }
    return db.prepare("SELECT * FROM sports_bets WHERE id=?").get(betId);
  }

  function settleFixture(fixtureId, homeScore, awayScore, now = Date.now(), { broadcast = true } = {}) {
    const fx = fixtures.get(String(fixtureId || ""));
    if (!fx) return { error: "Fixture not found." };
    const h = Number(homeScore);
    const a = Number(awayScore);
    if (!Number.isInteger(h) || h < 0 || h > 250 || !Number.isInteger(a) || a < 0 || a > 250) {
      return { error: "Scores must be valid non-negative integers." };
    }

    fx.homeScore = h;
    fx.awayScore = a;
    fx.status = "finished";
    fx.period = "FT";
    fx.clockDisplay = "FT";
    const scoreText = `${h} - ${a}`;

    const openLegs = db.prepare("SELECT id, bet_id, market_key, selection_key FROM sports_bet_legs WHERE fixture_id=? AND status='open'").all(fx.id);
    const affectedBetIds = new Set();

    db.transaction(() => {
      for (const leg of openLegs) {
        const outcome = gradeSelection(leg.market_key, leg.selection_key, h, a);
        db.prepare("UPDATE sports_bet_legs SET status=?, result_score=? WHERE id=?").run(outcome, scoreText, leg.id);
        affectedBetIds.add(leg.bet_id);
      }
      for (const betId of affectedBetIds) {
        evaluateBet(betId, now);
      }
    })();

    if (broadcast) broadcastUpdate();
    return {
      fixture: serializeFixture(fx),
      settledLegs: openLegs.length,
      affectedBets: affectedBetIds.size
    };
  }

  const loadedDateStamps = new Map();

  async function syncFromLiveFeed({ targetDate = null, mergeOnly = false } = {}) {
    if (activeSyncPromise && !targetDate) return activeSyncPromise;
    if (targetDate) {
      const lastLoaded = loadedDateStamps.get(targetDate) || 0;
      if (Date.now() - lastLoaded < 15 * 60 * 1000) {
        return { ok: true, cached: true };
      }
    }
    feedStatus.syncing = true;

    const runPromise = (async () => {
      try {
        const result = await providerManager.sync({ fetcher, feeds, targetDate });
        feedStatus.provider = result.provider || feedStatus.provider;
        feedStatus.source = result.source || feedStatus.source;
        feedStatus.configuredProviders = result.configuredProviders || feedStatus.configuredProviders;
        feedStatus.succeededFeeds = result.succeededFeeds;
        feedStatus.failedFeeds = result.failedFeeds;
        feedStatus.fallbackReason = result.fallbackReason || null;
        feedStatus.requestsRemaining = result.requestsRemaining ?? feedStatus.requestsRemaining;

        if (result.succeededFeeds === 0) {
          feedStatus.error = fixtures.size > 0
            ? null
            : (result.error || "Reconnecting to live sports feeds…");
          // Fast retry in 15s when a sync fails
          if (syncTimer) {
            const retry = setTimeout(() => syncFromLiveFeed().catch(() => {}), 15000);
            if (typeof retry.unref === "function") retry.unref();
          }
          broadcastUpdate();
          return { ok: false, error: result.error || "Feed temporarily unreachable" };
        }

        const freshIds = new Set();
        const newlyFinished = [];

        for (const incoming of result.fixtures) {
          freshIds.add(incoming.id);
          const prev = fixtures.get(incoming.id);
          const trends = {};
          if (prev) {
            const prevMap = new Map();
            for (const m of prev.markets) {
              for (const s of m.selections) prevMap.set(`${m.key}:${s.key}`, s.odds);
            }
            for (const m of incoming.markets) {
              for (const s of m.selections) {
                const k = `${m.key}:${s.key}`;
                const oldVal = prevMap.get(k);
                if (oldVal !== undefined && Math.abs(s.odds - oldVal) >= 0.01) {
                  trends[k] = s.odds > oldVal ? "up" : "down";
                } else {
                  trends[k] = "flat";
                }
              }
            }
          }
          incoming.trends = trends;
          fixtures.set(incoming.id, incoming);

          if (incoming.status === "finished") {
            newlyFinished.push(incoming);
          }
        }

        if (!mergeOnly && !targetDate) {
          // Keep freshly fetched fixtures plus any future dates explicitly loaded on demand
          const minKeepTs = Date.now() - 24 * 60 * 60 * 1000;
          for (const [id, fx] of Array.from(fixtures.entries())) {
            if (!freshIds.has(id) && fx.startTime < minKeepTs) {
              fixtures.delete(id);
            }
          }
        }

        if (targetDate) {
          loadedDateStamps.set(targetDate, Date.now());
        }

        for (const fx of newlyFinished) {
          settleFixture(fx.id, fx.homeScore, fx.awayScore, result.syncedAt, { broadcast: false });
        }

        feedStatus.lastSyncedAt = result.syncedAt;
        feedStatus.error = null;
        broadcastUpdate();
        return { ok: true, count: result.fixtures.length, syncedAt: result.syncedAt };
      } catch (err) {
        feedStatus.error = fixtures.size > 0 ? null : `Reconnecting to live sports feeds (${err.message})`;
        if (syncTimer) {
          const retry = setTimeout(() => syncFromLiveFeed().catch(() => {}), 15000);
          if (typeof retry.unref === "function") retry.unref();
        }
        broadcastUpdate();
        return { ok: false, error: err.message };
      } finally {
        feedStatus.syncing = false;
        if (activeSyncPromise === runPromise) activeSyncPromise = null;
      }
    })();

    if (!targetDate) activeSyncPromise = runPromise;
    return runPromise;
  }

  function placeBet(userId, payload, { mode = "demo" } = {}) {
    const isReal = mode === "real";
    if (isReal && !realWallet?.config?.realWageringEnabled) {
      return { error: "Real-money sportsbook wagering is disabled in server configuration." };
    }

    const betType = payload.betType === "multi" ? "multi" : "single";
    const stake = Number(payload.stake);
    if (isReal) {
      const check = realWallet.validateStake(stake);
      if (check.error) return check;
    } else if (!Number.isInteger(stake) || stake < MIN_DEMO_STAKE || stake > MAX_DEMO_STAKE) {
      return { error: `Demo stake must be a whole number between ${MIN_DEMO_STAKE} and ${MAX_DEMO_STAKE.toLocaleString()} PTS.` };
    }

    const rawSelections = Array.isArray(payload.selections) ? payload.selections : [];
    if (!rawSelections.length) {
      return { error: "Add at least one selection to your betslip." };
    }
    if (rawSelections.length > MAX_SELECTIONS) {
      return { error: `A betslip can include at most ${MAX_SELECTIONS} selections.` };
    }
    if (betType === "single" && rawSelections.length > 1) {
      return { error: "Single bet mode accepts one selection per ticket. Switch to Multi for multiple picks." };
    }
    if (betType === "multi" && rawSelections.length < 2) {
      return { error: "Multi-bets require at least 2 selections from different matches." };
    }

    const seenFixtures = new Set();
    const resolvedLegs = [];
    for (const item of rawSelections) {
      const fx = fixtures.get(String(item.fixtureId || ""));
      if (!fx || fx.status === "finished") {
        return { error: "One or more selected matches are no longer open for betting." };
      }
      if (betType === "multi" && seenFixtures.has(fx.id)) {
        return { error: `Multi-bets cannot combine two selections from the same match (${fx.homeTeam} vs ${fx.awayTeam}).` };
      }
      seenFixtures.add(fx.id);

      const found = findSelection(fx, String(item.marketKey || ""), String(item.selectionKey || ""));
      if (!found) {
        return { error: `Selected market or option is unavailable for ${fx.homeTeam} vs ${fx.awayTeam}.` };
      }
      resolvedLegs.push({
        fixture: fx,
        market: found.market,
        selection: found.selection
      });
    }

    const totalOdds = roundOdds(resolvedLegs.reduce((acc, leg) => acc * leg.selection.odds, 1));
    const boostPercent = betType === "multi" ? computeMultiBoost(resolvedLegs.length) : 0;
    let exciseKes = 0;
    let withholdingTaxKes = 0;
    let potentialPayout = Math.round(stake * totalOdds * (1 + boostPercent / 100));

    if (isReal) {
      const quote = realWallet.calculateBetQuote({ stake, totalOdds, boostPercent });
      exciseKes = quote.exciseKes;
      withholdingTaxKes = quote.withholdingTaxKes;
      potentialPayout = quote.netPayoutKes;
    }

    const betId = `MB-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const now = Date.now();

    let debitErr = null;
    db.transaction(() => {
      const deb = isReal
        ? realWallet.debitStake({ userId, category: "sports_bet", sourceId: betId, amountKes: stake, exciseKes, now })
        : debitDemoPts(userId, stake);
      if (deb.error) {
        debitErr = deb.error;
        return;
      }
      db.prepare(`
        INSERT INTO sports_bets(id, user_id, bet_type, mode, stake, excise_kes, withholding_tax_kes, total_odds, boost_percent, potential_payout, payout, status, created_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?)
      `).run(betId, userId, betType, isReal ? "real" : "demo", stake, exciseKes, withholdingTaxKes, totalOdds, boostPercent, potentialPayout, now);

      const insertLeg = db.prepare(`
        INSERT INTO sports_bet_legs(bet_id, fixture_id, sport, league, match_label, market_key, market_name, selection_key, selection_label, odds, status)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')
      `);
      for (const leg of resolvedLegs) {
        insertLeg.run(
          betId,
          leg.fixture.id,
          leg.fixture.sport,
          leg.fixture.league,
          `${leg.fixture.homeTeam} vs ${leg.fixture.awayTeam}`,
          leg.market.key,
          leg.market.name,
          leg.selection.key,
          leg.selection.label,
          leg.selection.odds
        );
      }
    })();

    if (debitErr) return { error: debitErr };
    return {
      bet: getBetById(betId),
      demoPts: getDemoPts(userId),
      credits: realWallet ? realWallet.getCredits(userId) : null
    };
  }

  function placeDemoBet(userId, payload) {
    return placeBet(userId, payload, { mode: "demo" });
  }

  function computeCashoutOffer(bet, legs) {
    if (bet.status !== "open") return null;
    if (legs.some(l => l.status === "lost")) return 0;

    let impliedWinProb = 1;
    for (const leg of legs) {
      if (leg.status === "won" || leg.status === "void") continue;
      const fx = fixtures.get(leg.fixture_id);
      if (!fx) {
        impliedWinProb *= (1 / Math.max(1.05, leg.odds));
        continue;
      }
      const found = findSelection(fx, leg.market_key, leg.selection_key);
      const currentOdds = found ? found.selection.odds : leg.odds;
      impliedWinProb *= Math.min(0.95, 1 / Math.max(1.03, currentOdds));
    }
    const fairValue = bet.potential_payout * impliedWinProb * 0.92;
    return Math.max(1, Math.min(bet.potential_payout - 1, Math.round(fairValue)));
  }

  function hydrateBet(betRow) {
    const legs = db.prepare("SELECT * FROM sports_bet_legs WHERE bet_id=? ORDER BY id ASC").all(betRow.id);
    const enrichedLegs = legs.map(leg => {
      const fx = fixtures.get(leg.fixture_id);
      return {
        id: leg.id,
        fixtureId: leg.fixture_id,
        sport: leg.sport,
        league: leg.league,
        matchLabel: leg.match_label,
        marketKey: leg.market_key,
        marketName: leg.market_name,
        selectionKey: leg.selection_key,
        selectionLabel: leg.selection_label,
        odds: leg.odds,
        status: leg.status,
        resultScore: leg.result_score || (fx && fx.status !== "upcoming" ? `${fx.homeScore} - ${fx.awayScore}` : null),
        liveStatus: fx ? fx.status : "finished",
        liveClock: fx ? (fx.clockDisplay || fx.period) : "FT",
        livePeriod: fx ? fx.period : "FT"
      };
    });

    return {
      id: betRow.id,
      betType: betRow.bet_type,
      mode: betRow.mode,
      stake: betRow.stake,
      exciseKes: betRow.excise_kes || 0,
      withholdingTaxKes: betRow.withholding_tax_kes || 0,
      totalOdds: betRow.total_odds,
      boostPercent: betRow.boost_percent,
      potentialPayout: betRow.potential_payout,
      payout: betRow.payout,
      status: betRow.status,
      cashoutOffer: computeCashoutOffer(betRow, legs),
      createdAt: betRow.created_at,
      settledAt: betRow.settled_at,
      legs: enrichedLegs
    };
  }

  function getBetById(betId) {
    const row = db.prepare("SELECT * FROM sports_bets WHERE id=?").get(betId);
    return row ? hydrateBet(row) : null;
  }

  function getUserBets(userId, filter = "all") {
    let where = "WHERE user_id=?";
    if (filter === "open") where += " AND status='open'";
    else if (filter === "settled") where += " AND status<>'open'";

    const rows = db.prepare(`SELECT * FROM sports_bets ${where} ORDER BY created_at DESC LIMIT 40`).all(userId);
    const summary = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status='open' THEN 1 ELSE 0 END) AS openCount,
        SUM(CASE WHEN status='won' THEN 1 ELSE 0 END) AS wonCount,
        SUM(CASE WHEN status='lost' THEN 1 ELSE 0 END) AS lostCount,
        SUM(CASE WHEN status='cashed_out' THEN 1 ELSE 0 END) AS cashedOutCount,
        COALESCE(SUM(CASE WHEN status<>'open' THEN payout - stake ELSE 0 END), 0) AS netDemo
      FROM sports_bets
      WHERE user_id=?
    `).get(userId);

    return {
      bets: rows.map(hydrateBet),
      summary: {
        total: summary.total || 0,
        open: summary.openCount || 0,
        won: summary.wonCount || 0,
        lost: summary.lostCount || 0,
        cashedOut: summary.cashedOutCount || 0,
        netDemo: summary.netDemo || 0
      }
    };
  }

  function simulateFinalScoreForLeg(leg) {
    const fx = fixtures.get(leg.fixture_id);
    if (fx && fx.status === "finished") {
      return { home: fx.homeScore, away: fx.awayScore };
    }
    const baseH = fx ? fx.homeScore : 0;
    const baseA = fx ? fx.awayScore : 0;
    if (leg.sport === "basketball") {
      const addH = fx && fx.status === "live" ? crypto.randomInt(15, 42) : crypto.randomInt(94, 126);
      const addA = fx && fx.status === "live" ? crypto.randomInt(15, 42) : crypto.randomInt(92, 124);
      let h = baseH + addH;
      let a = baseA + addA;
      if (h === a) h += 2;
      return { home: h, away: a };
    }
    if (leg.sport === "tennis") {
      const winner = crypto.randomInt(0, 2);
      const threeSets = crypto.randomInt(0, 100) < 42;
      if (winner === 0) return { home: 2, away: threeSets ? 1 : 0 };
      return { home: threeSets ? 1 : 0, away: 2 };
    }
    if (leg.sport === "rugby") {
      const addH = fx && fx.status === "live" ? crypto.randomInt(0, 18) : crypto.randomInt(10, 34);
      const addA = fx && fx.status === "live" ? crypto.randomInt(0, 18) : crypto.randomInt(8, 32);
      return { home: baseH + addH, away: baseA + addA };
    }
    const addH = fx && fx.status === "live" ? crypto.randomInt(0, 3) : crypto.randomInt(0, 4);
    const addA = fx && fx.status === "live" ? crypto.randomInt(0, 3) : crypto.randomInt(0, 4);
    return { home: baseH + addH, away: baseA + addA };
  }

  function simulateBetOutcome(userId, betId) {
    const bet = db.prepare("SELECT * FROM sports_bets WHERE id=? AND user_id=?").get(betId, userId);
    if (!bet) return { error: "Bet ticket not found." };
    if (bet.mode === "real") return { error: "Real-money tickets cannot be simulated; they settle only from official match results." };
    if (bet.status !== "open") return { error: "This ticket has already been settled." };

    const legs = db.prepare("SELECT * FROM sports_bet_legs WHERE bet_id=?").all(betId);
    const now = Date.now();
    db.transaction(() => {
      for (const leg of legs) {
        if (leg.status !== "open") continue;
        const { home, away } = simulateFinalScoreForLeg(leg);
        const outcome = gradeSelection(leg.market_key, leg.selection_key, home, away);
        db.prepare("UPDATE sports_bet_legs SET status=?, result_score=? WHERE id=?")
          .run(outcome, `${home} - ${away} (Sim)`, leg.id);
      }
      evaluateBet(betId, now);
    })();

    return { bet: getBetById(betId), demoPts: getDemoPts(userId) };
  }

  function cashoutDemoBet(userId, betId) {
    const bet = db.prepare("SELECT * FROM sports_bets WHERE id=? AND user_id=?").get(betId, userId);
    if (!bet) return { error: "Bet ticket not found." };
    if (bet.status !== "open") return { error: "Only open tickets can be cashed out." };

    const legs = db.prepare("SELECT * FROM sports_bet_legs WHERE bet_id=?").all(betId);
    const offer = computeCashoutOffer(bet, legs);
    if (!offer || offer <= 0) return { error: "Cash out is currently unavailable for this ticket." };

    db.transaction(() => {
      const now = Date.now();
      const updated = db.prepare("UPDATE sports_bets SET status='cashed_out', payout=?, settled_at=? WHERE id=? AND status='open'")
        .run(offer, now, betId);
      if (updated.changes) {
        if (bet.mode === "real" && realWallet) {
          realWallet.creditFunds({ userId, category: "sports_bet", sourceId: bet.id, entryType: "cashout_credit", amountKes: offer, now });
        } else {
          creditDemoPts(userId, offer);
        }
      }
    })();
    return {
      bet: getBetById(betId),
      demoPts: getDemoPts(userId),
      credits: realWallet ? realWallet.getCredits(userId) : null
    };
  }

  // ===== BOOKING / SHAREABLE BETSLIP CODES =====
  function bookSlip(rawSelections) {
    const list = Array.isArray(rawSelections) ? rawSelections : [];
    if (!list.length) return { error: "Add at least one pick to generate a booking code." };
    if (list.length > MAX_SELECTIONS) return { error: `Booking slips support up to ${MAX_SELECTIONS} picks.` };

    const clean = [];
    for (const item of list) {
      const fx = fixtures.get(String(item.fixtureId || ""));
      if (!fx || fx.status === "finished") continue;
      const found = findSelection(fx, String(item.marketKey || ""), String(item.selectionKey || ""));
      if (!found) continue;
      clean.push({
        fixtureId: fx.id,
        marketKey: found.market.key,
        selectionKey: found.selection.key
      });
    }
    if (!clean.length) return { error: "Selected matches are no longer open for booking." };

    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "MB-";
    for (let i = 0; i < 4; i += 1) code += alphabet[crypto.randomInt(0, alphabet.length)];
    db.prepare("INSERT OR REPLACE INTO booked_slips(code, selections_json, created_at) VALUES(?, ?, ?)")
      .run(code, JSON.stringify(clean), Date.now());
    return { code, count: clean.length };
  }

  function loadBookedSlip(rawCode) {
    const code = String(rawCode || "").trim().toUpperCase();
    if (!/^MB-[A-Z0-9]{4}$/.test(code)) return { error: "Enter a valid booking code (e.g. MB-7K4X)." };
    const row = db.prepare("SELECT * FROM booked_slips WHERE code=?").get(code);
    if (!row) return { error: `Booking code ${code} was not found or has expired.` };

    const stored = JSON.parse(row.selections_json || "[]");
    const resolved = [];
    for (const item of stored) {
      const fx = fixtures.get(item.fixtureId);
      if (!fx || fx.status === "finished") continue;
      const found = findSelection(fx, item.marketKey, item.selectionKey);
      if (!found) continue;
      resolved.push({
        fixtureId: fx.id,
        matchLabel: `${fx.homeTeam} vs ${fx.awayTeam}`,
        league: fx.league,
        marketKey: found.market.key,
        marketName: found.market.name,
        selectionKey: found.selection.key,
        selectionLabel: found.selection.label,
        odds: found.selection.odds
      });
    }
    if (!resolved.length) return { error: `Matches in ${code} have already finished.` };
    return { code, selections: resolved };
  }

  // ===== WEEKLY PICK-13 JACKPOT =====
  const JACKPOT_STAKE = 99;
  function getJackpotCard() {
    const footballUpcoming = listFixtures({ sport: "football", status: "upcoming" });
    const allUpcoming = footballUpcoming.length >= 5 ? footballUpcoming : listFixtures({ status: "upcoming" });
    const picks = allUpcoming.slice(0, 13).map((fx, idx) => {
      const m1x2 = fx.markets.find(m => m.key === "1X2") || fx.markets[0];
      return {
        index: idx + 1,
        fixtureId: fx.id,
        league: fx.league,
        homeTeam: fx.homeTeam,
        awayTeam: fx.awayTeam,
        startTime: fx.startTime,
        marketKey: m1x2 ? m1x2.key : "1X2",
        options: m1x2 ? m1x2.selections : []
      };
    });
    return {
      title: "MORE BETS Midweek Pick-13 Jackpot",
      stakePts: JACKPOT_STAKE,
      grandPrizePts: 10000000,
      matchCount: picks.length,
      tiers: [
        { label: "All Correct (Grand Prize)", payoutPts: 10000000 },
        { label: "1 Missed (Bonus Tier 1)", payoutPts: 500000 },
        { label: "2 Missed (Bonus Tier 2)", payoutPts: 75000 },
        { label: "3 Missed (Bonus Tier 3)", payoutPts: 10000 }
      ],
      matches: picks
    };
  }

  function submitJackpotEntry(userId, rawPicks, { mode = "demo" } = {}) {
    const isReal = mode === "real";
    if (isReal && !realWallet?.config?.realWageringEnabled) {
      return { error: "Real-money Jackpot entries are disabled in server configuration." };
    }
    const card = getJackpotCard();
    if (!card.matches.length) return { error: "No upcoming fixtures are currently available for the Jackpot." };
    const picksMap = new Map((Array.isArray(rawPicks) ? rawPicks : []).map(p => [String(p.fixtureId), String(p.pick)]));
    const resolved = [];
    for (const m of card.matches) {
      const chosen = picksMap.get(m.fixtureId);
      const valid = m.options.find(o => o.key === chosen);
      if (!valid) return { error: `Select an outcome for Match #${m.index} (${m.homeTeam} vs ${m.awayTeam}).` };
      resolved.push({
        fixtureId: m.fixtureId,
        matchLabel: `${m.homeTeam} vs ${m.awayTeam}`,
        league: m.league,
        pick: valid.key,
        pickLabel: valid.shortLabel || valid.label,
        odds: valid.odds,
        outcome: null
      });
    }

    const id = `JP-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const now = Date.now();
    let debitErr = null;
    db.transaction(() => {
      const deb = isReal
        ? realWallet.debitStake({ userId, category: "jackpot", sourceId: id, amountKes: JACKPOT_STAKE, now })
        : debitDemoPts(userId, JACKPOT_STAKE);
      if (deb.error) {
        debitErr = deb.error;
        return;
      }
      db.prepare(`
        INSERT INTO jackpot_entries(id, user_id, mode, stake, picks_json, total_matches, status, created_at)
        VALUES(?, ?, ?, ?, ?, ?, 'open', ?)
      `).run(id, userId, isReal ? "real" : "demo", JACKPOT_STAKE, JSON.stringify(resolved), resolved.length, now);
    })();
    if (debitErr) return { error: debitErr };

    const row = db.prepare("SELECT * FROM jackpot_entries WHERE id=?").get(id);
    return {
      entry: serializeJackpotEntry(row),
      demoPts: getDemoPts(userId),
      credits: realWallet ? realWallet.getCredits(userId) : null
    };
  }

  function serializeJackpotEntry(row) {
    return {
      id: row.id,
      mode: row.mode || "demo",
      stake: row.stake,
      picks: JSON.parse(row.picks_json || "[]"),
      correctCount: row.correct_count,
      totalMatches: row.total_matches,
      payout: row.payout,
      status: row.status,
      createdAt: row.created_at,
      settledAt: row.settled_at
    };
  }

  function listJackpotEntries(userId) {
    const rows = db.prepare("SELECT * FROM jackpot_entries WHERE user_id=? ORDER BY created_at DESC LIMIT 20").all(userId);
    return rows.map(serializeJackpotEntry);
  }

  function simulateJackpotEntry(userId, entryId) {
    const row = db.prepare("SELECT * FROM jackpot_entries WHERE id=? AND user_id=?").get(entryId, userId);
    if (!row) return { error: "Jackpot entry not found." };
    if (row.mode === "real") return { error: "Real-money Jackpot entries cannot be simulated; they settle from official results." };
    if (row.status !== "open") return { error: "This Jackpot entry is already settled." };

    const picks = JSON.parse(row.picks_json || "[]");
    let correct = 0;
    const graded = picks.map(p => {
      const h = crypto.randomInt(0, 4);
      const a = crypto.randomInt(0, 4);
      const actual = h > a ? "1" : h < a ? "2" : "X";
      const won = p.pick === actual;
      if (won) correct += 1;
      return { ...p, resultScore: `${h} - ${a}`, actual, outcome: won ? "won" : "lost" };
    });

    const missed = graded.length - correct;
    let payout = 0;
    if (missed === 0) payout = 10000000;
    else if (missed === 1 && graded.length >= 4) payout = 500000;
    else if (missed === 2 && graded.length >= 5) payout = 75000;
    else if (missed === 3 && graded.length >= 6) payout = 10000;
    else if (correct >= Math.ceil(graded.length * 0.6)) payout = 250;

    const now = Date.now();
    db.transaction(() => {
      db.prepare("UPDATE jackpot_entries SET picks_json=?, correct_count=?, payout=?, status='settled', settled_at=? WHERE id=?")
        .run(JSON.stringify(graded), correct, payout, now, row.id);
      if (payout > 0) creditDemoPts(userId, payout);
    })();

    return {
      entry: serializeJackpotEntry(db.prepare("SELECT * FROM jackpot_entries WHERE id=?").get(row.id)),
      demoPts: getDemoPts(userId)
    };
  }

  function broadcastUpdate() {
    if (!subscribers.size) return;
    const payload = JSON.stringify({
      type: "snapshot",
      timestamp: Date.now(),
      meta: getMeta(),
      fixtures: listFixtures({ status: "all" })
    });
    for (const listener of subscribers) {
      try {
        listener(payload);
      } catch {
        subscribers.delete(listener);
      }
    }
  }

  function subscribe(listener) {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  function startLiveSync(intervalMs = providerManager.config.syncIntervalMs) {
    syncFromLiveFeed().catch(() => {});
    if (syncTimer) return;
    syncTimer = setInterval(() => {
      syncFromLiveFeed().catch(() => {});
    }, intervalMs);
    if (typeof syncTimer.unref === "function") syncTimer.unref();
  }

  function stopLiveSync() {
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
  }

  function getAdminOverview() {
    const stats = db.prepare(`
      SELECT
        COUNT(*) AS totalBets,
        SUM(CASE WHEN status='open' THEN 1 ELSE 0 END) AS openBets,
        SUM(CASE WHEN status='won' THEN 1 ELSE 0 END) AS wonBets,
        SUM(CASE WHEN status='lost' THEN 1 ELSE 0 END) AS lostBets,
        COALESCE(SUM(stake), 0) AS totalStaked,
        COALESCE(SUM(payout), 0) AS totalPaid
      FROM sports_bets
    `).get();
    const recent = db.prepare(`
      SELECT b.id, b.bet_type, b.mode, b.stake, b.total_odds, b.potential_payout, b.payout, b.status, b.created_at, u.name, u.email
      FROM sports_bets b
      JOIN users u ON u.id = b.user_id
      ORDER BY b.created_at DESC
      LIMIT 15
    `).all();
    return {
      stats: {
        totalBets: stats.totalBets || 0,
        openBets: stats.openBets || 0,
        wonBets: stats.wonBets || 0,
        lostBets: stats.lostBets || 0,
        totalStaked: stats.totalStaked || 0,
        totalPaid: stats.totalPaid || 0
      },
      recent,
      activeFixtures: listFixtures({ status: "all" }).slice(0, 12)
    };
  }

  return {
    getMeta,
    listFixtures,
    getFixture,
    placeBet,
    placeDemoBet,
    getUserBets,
    getBetById,
    settleFixture,
    simulateBetOutcome,
    cashoutDemoBet,
    syncFromLiveFeed,
    subscribe,
    startLiveSync,
    stopLiveSync,
    getAdminOverview,
    bookSlip,
    loadBookedSlip,
    getJackpotCard,
    submitJackpotEntry,
    listJackpotEntries,
    simulateJackpotEntry
  };
}

module.exports = {
  createSportsbookEngine,
  initSportsbookSchema,
  gradeSelection,
  computeMultiBoost
};
