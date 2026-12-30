"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { getPlatformConfig, calculateRealBetQuote, createRealWallet } = require("../src/wallet/realWallet");
const { createSportsbookEngine } = require("../src/sportsbook/engine");
const { createGamesEngine } = require("../src/games/engine");

function createTestDb(initialCredits = 1000) {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      credits INTEGER NOT NULL DEFAULT 0,
      demo_pts INTEGER NOT NULL DEFAULT 10000
    );
  `);
  db.prepare(
    "INSERT INTO users(name, email, password_hash, role, credits, demo_pts) VALUES('Real Player', 'real@example.com', 'hash', 'user', ?, 10000)"
  ).run(initialCredits);
  return db;
}

function makeMockEspnEvent({ id, home, away, state = "pre", homeScore = "0", awayScore = "0" }) {
  return {
    id,
    name: `${away} at ${home}`,
    date: "2026-12-26T15:00Z",
    status: {
      displayClock: state === "in" ? "35'" : "0'",
      period: state === "in" ? 1 : 0,
      type: { state, shortDetail: state === "in" ? "35'" : "Scheduled" }
    },
    competitions: [{
      date: "2026-12-26T15:00Z",
      status: { displayClock: state === "in" ? "35'" : "0'", period: state === "in" ? 1 : 0, type: { state, shortDetail: "Scheduled" } },
      competitors: [
        { homeAway: "home", team: { displayName: home }, score: String(homeScore) },
        { homeAway: "away", team: { displayName: away }, score: String(awayScore) }
      ],
      odds: [{
        provider: { displayName: "DraftKings" },
        homeTeamOdds: { moneyLine: 100 },
        awayTeamOdds: { moneyLine: 200 },
        drawOdds: { moneyLine: 220 }
      }]
    }]
  };
}

function createMockFetcher(events) {
  return async url => {
    if (String(url).includes("/sports/soccer/eng.1/scoreboard")) {
      return new Response(JSON.stringify({ leagues: [{ name: "English Premier League" }], events }), { status: 200 });
    }
    return new Response(JSON.stringify({ leagues: [{ name: "Other" }], events: [] }), { status: 200 });
  };
}

test("getPlatformConfig defaults to demo mode and requires BCLB license when real wagering is enabled", () => {
  const defCfg = getPlatformConfig({});
  assert.equal(defCfg.realWageringEnabled, false);
  assert.equal(defCfg.limits.minStakeKes, 10);
  assert.equal(defCfg.limits.maxPayoutKes, 500000);
  assert.equal(defCfg.taxes.exciseDutyPercent, 12.5);
  assert.equal(defCfg.taxes.withholdingTaxPercent, 20);

  assert.throws(
    () => getPlatformConfig({ REAL_WAGERING_ENABLED: "true", BCLB_LICENSE_NUMBER: "" }),
    /BCLB_LICENSE_NUMBER/
  );

  const liveCfg = getPlatformConfig({
    REAL_WAGERING_ENABLED: "true",
    BCLB_LICENSE_NUMBER: "BCLB-0009999",
    OPERATOR_LEGAL_NAME: "MORE BETS KENYA LTD",
    MIN_STAKE_KES: "10",
    MAX_STAKE_KES: "50000",
    MAX_PAYOUT_KES: "250000",
    EXCISE_DUTY_PERCENT: "12.5",
    WITHHOLDING_TAX_PERCENT: "20"
  });
  assert.equal(liveCfg.realWageringEnabled, true);
  assert.equal(liveCfg.bclbLicenseNumber, "BCLB-0009999");
  assert.equal(liveCfg.operatorName, "MORE BETS KENYA LTD");
  assert.equal(liveCfg.limits.maxPayoutKes, 250000);
});

test("calculateRealBetQuote computes Kenyan Excise Duty, Withholding Tax, and enforces MAX_PAYOUT_KES cap", () => {
  const config = getPlatformConfig({
    REAL_WAGERING_ENABLED: "true",
    BCLB_LICENSE_NUMBER: "BCLB-1234",
    EXCISE_DUTY_PERCENT: "12.5",
    WITHHOLDING_TAX_PERCENT: "20",
    MAX_STAKE_KES: "20000",
    MAX_PAYOUT_KES: "50000"
  });

  // Stake 1125 at 12.5% excise -> stakeAfterExcise = 1000, excise = 125
  // At 3.00 odds -> grossWin = 3000, netProfit = 2000, WHT (20%) = 400 -> netPayout = 2600
  const q1 = calculateRealBetQuote({ stake: 1125, totalOdds: 3.0, config });
  assert.equal(q1.exciseKes, 125);
  assert.equal(q1.stakeAfterExcise, 1000);
  assert.equal(q1.grossWinKes, 3000);
  assert.equal(q1.withholdingTaxKes, 400);
  assert.equal(q1.netPayoutKes, 2600);
  assert.equal(q1.cappedByMaxPayout, false);

  // Huge odds should cap at MAX_PAYOUT_KES (50000)
  const q2 = calculateRealBetQuote({ stake: 5000, totalOdds: 100.0, config });
  assert.equal(q2.netPayoutKes, 50000);
  assert.equal(q2.cappedByMaxPayout, true);
});

test("real_wallet_ledger prevents overdrafts and duplicate payout credits", () => {
  const db = createTestDb(500);
  const wallet = createRealWallet(db, {
    env: { REAL_WAGERING_ENABLED: "true", BCLB_LICENSE_NUMBER: "BCLB-001", MAX_PAYOUT_KES: "500000" }
  });

  const over = wallet.debitStake({ userId: 1, category: "sports_bet", sourceId: "SB-OVER", amountKes: 600 });
  assert.match(over.error, /Insufficient wallet balance/);
  assert.equal(wallet.getCredits(1), 500);

  const deb = wallet.debitStake({ userId: 1, category: "sports_bet", sourceId: "SB-1", amountKes: 200, exciseKes: 22 });
  assert.equal(deb.ok, true);
  assert.equal(deb.balanceAfter, 300);
  assert.equal(wallet.getCredits(1), 300);

  const cr1 = wallet.creditFunds({ userId: 1, category: "sports_bet", sourceId: "SB-1", amountKes: 450, withholdingTaxKes: 50 });
  assert.equal(cr1.ok, true);
  assert.equal(cr1.balanceAfter, 750);

  // Duplicate payout credit for the same sourceId + entryType must be ignored
  const cr2 = wallet.creditFunds({ userId: 1, category: "sports_bet", sourceId: "SB-1", amountKes: 450, withholdingTaxKes: 50 });
  assert.equal(cr2.duplicate, true);
  assert.equal(wallet.getCredits(1), 750);

  const entries = wallet.getRecentLedger(10);
  assert.equal(entries.length, 2);
});

test("Sportsbook real KSh wagering debits credits, blocks simulation, and settles strictly once via official result", async () => {
  const db = createTestDb(1000);
  const wallet = createRealWallet(db, {
    env: {
      REAL_WAGERING_ENABLED: "true",
      BCLB_LICENSE_NUMBER: "BCLB-999",
      EXCISE_DUTY_PERCENT: "12.5",
      WITHHOLDING_TAX_PERCENT: "20"
    }
  });
  const engine = createSportsbookEngine(db, {
    realWallet: wallet,
    fetcher: createMockFetcher([
      makeMockEspnEvent({ id: "7001", home: "Arsenal", away: "Chelsea", state: "pre" }),
      makeMockEspnEvent({ id: "7002", home: "Liverpool", away: "Everton", state: "pre" })
    ])
  });
  await engine.syncFromLiveFeed();

  const fixtures = engine.listFixtures({ status: "all" });
  const fx = fixtures.find(f => f.homeTeam === "Arsenal");
  assert.ok(fx);

  // Overdraft rejected
  const overdraft = engine.placeBet(1, {
    stake: 2000,
    selections: [{ fixtureId: fx.id, marketKey: "1X2", selectionKey: "1" }]
  }, { mode: "real" });
  assert.match(overdraft.error, /Insufficient wallet balance/);
  assert.equal(wallet.getCredits(1), 1000);

  // Place valid real KSh bet
  const placed = engine.placeBet(1, {
    stake: 400,
    selections: [{ fixtureId: fx.id, marketKey: "1X2", selectionKey: "1" }]
  }, { mode: "real" });
  assert.ok(!placed.error, placed.error);
  assert.equal(placed.bet.mode, "real");
  assert.equal(placed.credits, 600);
  assert.equal(wallet.getCredits(1), 600);
  assert.ok(placed.bet.exciseKes > 0);
  // Demo PTS untouched
  assert.equal(placed.demoPts, 10000);

  // Demo simulation MUST be blocked on real KSh tickets
  const simBlocked = engine.simulateBetOutcome(1, placed.bet.id);
  assert.match(simBlocked.error, /cannot be simulated/i);
  assert.equal(wallet.getCredits(1), 600);

  // Official settlement credits exact net payout strictly once
  const settled = engine.settleFixture(fx.id, 2, 0);
  assert.ok(!settled.error, settled.error);
  const betAfter = engine.getBetById(placed.bet.id);
  assert.equal(betAfter.status, "won");
  assert.equal(betAfter.payout, placed.bet.potentialPayout);
  assert.equal(wallet.getCredits(1), 600 + betAfter.payout);

  // Re-settling does not double-credit
  engine.settleFixture(fx.id, 2, 0);
  assert.equal(wallet.getCredits(1), 600 + betAfter.payout);

  // Real Jackpot entry debits credits and blocks simulation
  const jpCard = engine.getJackpotCard();
  const jpPicks = jpCard.matches.map(m => ({ fixtureId: m.fixtureId, pick: "1" }));
  const creditsBeforeJp = wallet.getCredits(1);
  const jpRes = engine.submitJackpotEntry(1, jpPicks, { mode: "real" });
  assert.ok(!jpRes.error, jpRes.error);
  assert.equal(jpRes.entry.mode, "real");
  assert.equal(wallet.getCredits(1), creditsBeforeJp - jpCard.stakePts);

  const jpSimBlocked = engine.simulateJackpotEntry(1, jpRes.entry.id);
  assert.match(jpSimBlocked.error, /cannot be simulated/i);
});

test("Instant Casino Games debit and credit real KSh wallet via real_wallet_ledger when enabled", () => {
  const db = createTestDb(1000);
  const wallet = createRealWallet(db, {
    env: {
      REAL_WAGERING_ENABLED: "true",
      BCLB_LICENSE_NUMBER: "BCLB-888",
      WITHHOLDING_TAX_PERCENT: "20"
    }
  });
  const games = createGamesEngine(db, { realWallet: wallet });

  // Dice overdraft blocked
  const badDice = games.playDice(1, { stake: 5000, target: 50, direction: "over", mode: "real" });
  assert.match(badDice.error, /Insufficient wallet balance/);
  assert.equal(wallet.getCredits(1), 1000);

  // Dice real stake updates users.credits and leaves demoPts untouched
  const dice = games.playDice(1, { stake: 100, target: 50, direction: "over", mode: "real" });
  assert.ok(!dice.error, dice.error);
  assert.equal(dice.demoPts, 10000);
  const expectedCreditsAfterDice = 1000 - 100 + dice.payout;
  assert.equal(dice.credits, expectedCreditsAfterDice);
  assert.equal(wallet.getCredits(1), expectedCreditsAfterDice);

  // Mines real mode: start, reveal a guaranteed safe tile (1 mine out of 25), and cash out
  const start = games.startMines(1, { stake: 200, mines: 1, mode: "real" });
  assert.ok(!start.error, start.error);
  assert.equal(wallet.getCredits(1), expectedCreditsAfterDice - 200);

  // Read internal mine position from DB to test safe pick + cashout deterministically
  const sessionRow = db.prepare("SELECT state_json FROM casino_sessions WHERE id=?").get(start.session.id);
  const minePos = JSON.parse(sessionRow.state_json).minePositions[0];
  const safeTile = minePos === 0 ? 1 : 0;

  const pick = games.pickMinesTile(1, { tile: safeTile });
  assert.equal(pick.hitMine, false);

  const cashout = games.cashoutMines(1);
  assert.ok(!cashout.error, cashout.error);
  assert.ok(cashout.bet.payout > 0);
  let bal = expectedCreditsAfterDice - 200 + cashout.bet.payout;
  assert.equal(wallet.getCredits(1), bal);

  // Plinko real mode
  const plinko = games.playPlinko(1, { stake: 50, rows: 12, risk: "medium", mode: "real" });
  assert.ok(!plinko.error, plinko.error);
  bal = bal - 50 + plinko.payout;
  assert.equal(plinko.credits, bal);

  // Spin & Win Wheel real mode
  const wheel = games.playWheel(1, { stake: 50, pick: "red", mode: "real" });
  assert.ok(!wheel.error, wheel.error);
  bal = bal - 50 + wheel.payout;
  assert.equal(wheel.credits, bal);

  // Limbo real mode
  const limbo = games.playLimbo(1, { stake: 50, targetMultiplier: 2.0, mode: "real" });
  assert.ok(!limbo.error, limbo.error);
  bal = bal - 50 + limbo.payout;
  assert.equal(limbo.credits, bal);

  // Penalty Shootout real mode (start + shoot)
  const penStart = games.startPenalty(1, { stake: 50, mode: "real" });
  assert.ok(!penStart.error, penStart.error);
  bal -= 50;
  assert.equal(wallet.getCredits(1), bal);
  const penKick = games.shootPenalty(1, { zone: "top-left" });
  assert.ok(!penKick.error, penKick.error);
  if (penKick.scored && !penKick.completed) {
    const penCo = games.cashoutPenalty(1);
    assert.ok(!penCo.error, penCo.error);
    bal += penCo.bet.payout;
  }
  assert.equal(wallet.getCredits(1), bal);

  // Hi-Lo Cards real mode (start + guess)
  const hlStart = games.startHiLo(1, { stake: 50, mode: "real" });
  assert.ok(!hlStart.error, hlStart.error);
  bal -= 50;
  assert.equal(wallet.getCredits(1), bal);
  const hlGuess = games.guessHiLo(1, { choice: hlStart.session.currentCard.rank <= 7 ? "higher" : "lower" });
  assert.ok(!hlGuess.error, hlGuess.error);
  if (hlGuess.won) {
    const hlCo = games.cashoutHiLo(1);
    assert.ok(!hlCo.error, hlCo.error);
    bal += hlCo.bet.payout;
  }
  assert.equal(wallet.getCredits(1), bal);

  // Verify ledger captured real casino entries and demoPts stayed untouched
  assert.equal(db.prepare("SELECT demo_pts FROM users WHERE id=1").get().demo_pts, 10000);
  const ledger = wallet.getRecentLedger(30);
  assert.ok(ledger.some(e => e.category === "casino_game" && e.entry_type === "stake_debit"));
  assert.ok(ledger.some(e => e.category === "casino_game" && e.entry_type === "payout_credit"));
});

test("legacy demo-only sports_bets migration preserves sports_bet_legs FK cleanly", async () => {
  const db = createTestDb(1000);
  // Simulate an old database created before real-money mode existed
  db.exec(`
    CREATE TABLE sports_bets (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      bet_type TEXT NOT NULL CHECK(bet_type IN ('single','multi')),
      mode TEXT NOT NULL DEFAULT 'demo' CHECK(mode IN ('demo')),
      stake INTEGER NOT NULL CHECK(stake > 0),
      total_odds REAL NOT NULL,
      boost_percent INTEGER NOT NULL DEFAULT 0,
      potential_payout INTEGER NOT NULL,
      payout INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','won','lost','void','cashed_out')),
      created_at INTEGER NOT NULL,
      settled_at INTEGER
    );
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
  `);

  const wallet = createRealWallet(db, {
    env: { REAL_WAGERING_ENABLED: "true", BCLB_LICENSE_NUMBER: "PG416104" }
  });
  const engine = createSportsbookEngine(db, {
    realWallet: wallet,
    fetcher: createMockFetcher([makeMockEspnEvent({ id: "8801", home: "Arsenal", away: "Chelsea", state: "pre" })])
  });
  await engine.syncFromLiveFeed();
  const fx = engine.listFixtures({ status: "all" })[0];
  const placed = engine.placeBet(1, {
    stake: 100,
    selections: [{ fixtureId: fx.id, marketKey: "1X2", selectionKey: "1" }]
  }, { mode: "real" });
  assert.ok(!placed.error, placed.error);
  assert.equal(placed.bet.legs.length, 1);
  assert.equal(wallet.getCredits(1), 900);
});
