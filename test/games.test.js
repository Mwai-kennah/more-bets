"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const {
  createGamesEngine,
  computeMinesMultiplier,
  computeHiLoStepMultipliers
} = require("../src/games/engine");

function createTestDb() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      credits INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.prepare("INSERT INTO users(name, email, password_hash, role, credits) VALUES('Gamer', 'gamer@example.com', 'hash', 'user', 750)").run();
  return db;
}

test("computes accurate progressive Mines multipliers and Hi-Lo step odds", () => {
  assert.ok(computeMinesMultiplier(3, 1) > 1.05);
  assert.ok(computeMinesMultiplier(3, 5) > computeMinesMultiplier(3, 1));
  assert.ok(computeMinesMultiplier(10, 1) > computeMinesMultiplier(3, 1));

  const aceOdds = computeHiLoStepMultipliers(1);
  assert.ok(aceOdds.lower > aceOdds.higher);
  const kingOdds = computeHiLoStepMultipliers(13);
  assert.ok(kingOdds.higher > kingOdds.lower);
});

test("plays Mines session end-to-end (pick safe tiles or hit mine, cashout) without touching real credits", () => {
  const db = createTestDb();
  const engine = createGamesEngine(db);

  const started = engine.startMines(1, { stake: 100, mines: 1 });
  assert.equal(started.session.status, "active");
  assert.equal(started.session.mines, undefined); // mines must stay hidden while active

  // Inspect DB to safely pick 2 guaranteed safe tiles for deterministic test
  const raw = JSON.parse(db.prepare("SELECT state_json FROM casino_sessions WHERE id=?").get(started.session.id).state_json);
  const minePos = raw.minePositions[0];
  const safeTile1 = minePos === 0 ? 1 : 0;
  const safeTile2 = minePos === 2 ? 3 : 2;

  const p1 = engine.pickMinesTile(1, { tile: safeTile1 });
  assert.equal(p1.hitMine, false);
  assert.ok(p1.session.multiplier >= 1.01);

  const p2 = engine.pickMinesTile(1, { tile: safeTile2 });
  assert.equal(p2.hitMine, false);
  assert.ok(p2.session.multiplier > p1.session.multiplier);

  const co = engine.cashoutMines(1);
  assert.equal(co.session.status, "won");
  assert.deepEqual(co.session.mines, [minePos]);
  assert.ok(co.bet.payout > 100);

  // Real KSh credits must remain untouched
  assert.equal(db.prepare("SELECT credits FROM users WHERE id=1").get().credits, 750);
  db.close();
});

test("plays Dice, Plinko, Spin & Win Wheel, Limbo, Penalty Shootout, and Hi-Lo Cards", () => {
  const db = createTestDb();
  const engine = createGamesEngine(db);

  // Dice
  const dice = engine.playDice(1, { stake: 100, target: 50, direction: "over" });
  assert.ok(dice.roll >= 0 && dice.roll < 100);
  assert.equal(dice.won, dice.roll > 50);

  // Plinko
  const plinko = engine.playPlinko(1, { stake: 100, rows: 12, risk: "high" });
  assert.equal(plinko.path.length, 12);
  assert.equal(plinko.slot, plinko.path.reduce((a, b) => a + b, 0));
  assert.equal(plinko.payout, Math.round(100 * plinko.multiplier));

  // Spin & Win Wheel
  const wheel = engine.playWheel(1, { stake: 100, pick: "red" });
  assert.ok(wheel.segment.index >= 0 && wheel.segment.index < 18);
  assert.equal(wheel.won, wheel.segment.color === "red");

  // Limbo
  const limbo = engine.playLimbo(1, { stake: 100, targetMultiplier: 2.5 });
  assert.ok(limbo.outcome >= 1.0 && limbo.outcome <= 1000);
  assert.equal(limbo.won, limbo.outcome >= 2.5);

  // Penalty Shootout
  const penStart = engine.startPenalty(1, { stake: 100 });
  assert.equal(penStart.session.status, "active");
  const penKick = engine.shootPenalty(1, { zone: "top-left" });
  assert.ok(typeof penKick.scored === "boolean");
  if (penKick.scored && penKick.session.status === "active") {
    const penCo = engine.cashoutPenalty(1);
    assert.equal(penCo.session.status, "won");
    assert.equal(penCo.bet.payout, 160);
  }

  // Hi-Lo Cards
  const hlStart = engine.startHiLo(1, { stake: 100 });
  assert.equal(hlStart.session.status, "active");
  const hlGuess = engine.guessHiLo(1, { choice: "higher" });
  assert.ok(typeof hlGuess.won === "boolean");
  if (hlGuess.won) {
    const hlCo = engine.cashoutHiLo(1);
    assert.equal(hlCo.session.status, "won");
    assert.ok(hlCo.bet.payout > 100);
  }

  // History captures all completed rounds & leaves real KSh untouched
  const hist = engine.getUserStateAndHistory(1);
  assert.equal(hist.summary.total, 6);
  assert.equal(db.prepare("SELECT credits FROM users WHERE id=1").get().credits, 750);
  db.close();
});
