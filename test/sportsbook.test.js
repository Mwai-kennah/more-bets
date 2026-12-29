"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { createSportsbookEngine, gradeSelection, computeMultiBoost } = require("../src/sportsbook/engine");
const { americanToDecimal, fetchRealFixtures } = require("../src/sportsbook/liveFeed");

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
  db.prepare("INSERT INTO users(name, email, password_hash, role, credits) VALUES('Test Player', 'player@example.com', 'hash', 'user', 500)").run();
  return db;
}

function makeMockEspnEvent({ id, home, away, state = "pre", homeScore = "0", awayScore = "0", clock = "0'", shortDetail = "Scheduled", odds = null }) {
  return {
    id,
    name: `${away} at ${home}`,
    date: "2026-12-26T15:00Z",
    status: {
      displayClock: clock,
      period: state === "in" ? 2 : 0,
      type: { state, shortDetail }
    },
    competitions: [{
      date: "2026-12-26T15:00Z",
      status: { displayClock: clock, period: state === "in" ? 2 : 0, type: { state, shortDetail } },
      competitors: [
        { homeAway: "home", team: { displayName: home }, score: String(homeScore) },
        { homeAway: "away", team: { displayName: away }, score: String(awayScore) }
      ],
      odds: odds ? [odds] : []
    }]
  };
}

function createMockFetcher(eventsBySlug) {
  return async url => {
    const u = String(url);
    for (const [slug, payload] of Object.entries(eventsBySlug)) {
      if (u.includes(`/sports/${slug}/scoreboard`)) {
        return new Response(JSON.stringify(payload), { status: 200 });
      }
    }
    return new Response(JSON.stringify({ leagues: [{ name: "Other" }], events: [] }), { status: 200 });
  };
}

test("converts American moneyline odds to decimal odds", () => {
  assert.equal(americanToDecimal(250), 3.5);
  assert.equal(americanToDecimal(-200), 1.5);
  assert.equal(americanToDecimal(100), 2.0);
  assert.equal(americanToDecimal("EVEN"), 2.0);
  assert.equal(americanToDecimal(null), null);
});

test("grades football, basketball, rugby, and tennis markets accurately", () => {
  assert.equal(gradeSelection("1X2", "1", 2, 1), "won");
  assert.equal(gradeSelection("1X2", "X", 2, 1), "lost");
  assert.equal(gradeSelection("1X2", "X", 1, 1), "won");
  assert.equal(gradeSelection("DOUBLE_CHANCE", "1X", 1, 1), "won");
  assert.equal(gradeSelection("DOUBLE_CHANCE", "X2", 2, 0), "lost");
  assert.equal(gradeSelection("DNB", "1", 1, 1), "void");
  assert.equal(gradeSelection("DNB", "1", 2, 1), "won");
  assert.equal(gradeSelection("BTTS", "gg", 2, 1), "won");
  assert.equal(gradeSelection("BTTS", "ng", 2, 0), "won");
  assert.equal(gradeSelection("OU_15", "over_1.5", 2, 0), "won");
  assert.equal(gradeSelection("OU_25", "over_2.5", 2, 1), "won");
  assert.equal(gradeSelection("OU_25", "under_2.5", 1, 1), "won");
  assert.equal(gradeSelection("OU_35", "over_3.5", 3, 1), "won");
  assert.equal(gradeSelection("HOME_OU_15", "over_1.5", 2, 0), "won");
  assert.equal(gradeSelection("AWAY_OU_15", "under_1.5", 2, 1), "won");
  assert.equal(gradeSelection("COMBO_1X2_OU25", "1_over_2.5", 2, 1), "won");
  assert.equal(gradeSelection("COMBO_1X2_OU25", "1_under_2.5", 2, 1), "lost");
  assert.equal(gradeSelection("COMBO_1X2_BTTS", "1_gg", 2, 1), "won");
  assert.equal(gradeSelection("COMBO_1X2_BTTS", "2_ng", 0, 2), "won");
  assert.equal(gradeSelection("ODD_EVEN", "odd", 2, 1), "won");
  assert.equal(gradeSelection("ODD_EVEN", "even", 2, 0), "won");
  assert.equal(gradeSelection("TOTAL_PTS_218", "over_218.5", 112, 110), "won");
  assert.equal(gradeSelection("TOTAL_PTS_205", "over_205.5", 104, 102), "won");
  assert.equal(gradeSelection("HANDICAP_HOME_45", "home_-4.5", 110, 104), "won");
  assert.equal(gradeSelection("HANDICAP_HOME_65", "away_+6.5", 20, 15), "won");
  assert.equal(gradeSelection("STRAIGHT_SETS", "p1_2_0", 2, 0), "won");
  assert.equal(gradeSelection("STRAIGHT_SETS", "three_sets", 2, 1), "won");
  assert.equal(gradeSelection("WINNER", "2", 0, 2), "won");
});

test("computes multi-bet boost tiers", () => {
  assert.equal(computeMultiBoost(1), 0);
  assert.equal(computeMultiBoost(2), 0);
  assert.equal(computeMultiBoost(3), 3);
  assert.equal(computeMultiBoost(4), 5);
  assert.equal(computeMultiBoost(5), 10);
  assert.equal(computeMultiBoost(10), 30);
});

test("never fabricates live matches when real feeds have only upcoming fixtures", async () => {
  const fetcher = createMockFetcher({
    "soccer/eng.1": {
      leagues: [{ name: "English Premier League" }],
      events: [
        makeMockEspnEvent({
          id: "9001",
          home: "Aston Villa",
          away: "Leeds United",
          state: "pre",
          odds: {
            provider: { displayName: "DraftKings" },
            homeTeamOdds: { moneyLine: -120 },
            drawOdds: { moneyLine: 250 },
            awayTeamOdds: { moneyLine: 310 },
            overUnder: 2.5,
            overOdds: -115,
            underOdds: -105
          }
        })
      ]
    }
  });

  const db = createTestDb();
  const engine = createSportsbookEngine(db, {
    fetcher,
    feeds: [{ sport: "football", slug: "soccer/eng.1", defaultLeague: "Premier League", country: "England" }]
  });

  // Before sync: 0 fixtures (no fake live games)
  assert.equal(engine.listFixtures({ status: "live" }).length, 0);

  const sync = await engine.syncFromLiveFeed();
  assert.equal(sync.ok, true);
  assert.equal(engine.getMeta().liveCount, 0);
  assert.equal(engine.getMeta().upcomingCount, 1);

  const fx = engine.listFixtures({ status: "upcoming" })[0];
  assert.equal(fx.homeTeam, "Aston Villa");
  assert.equal(fx.awayTeam, "Leeds United");
  assert.equal(fx.oddsSource, "DraftKings");
  const m1x2 = fx.markets.find(m => m.key === "1X2");
  assert.equal(m1x2.selections.find(s => s.key === "1").odds, 1.83);
  assert.equal(m1x2.selections.find(s => s.key === "X").odds, 3.5);
  assert.equal(m1x2.selections.find(s => s.key === "2").odds, 4.1);
  db.close();
});

test("places single and multi demo bets without mutating real credits and auto-settles when real match ends", async () => {
  let match1State = "in";
  let match1Home = "2";
  let match1Away = "1";

  const fetcher = async () => new Response(JSON.stringify({
    leagues: [{ name: "English Premier League" }],
    events: [
      makeMockEspnEvent({ id: "101", home: "Arsenal", away: "Chelsea", state: match1State, homeScore: match1Home, awayScore: match1Away, clock: "68'", shortDetail: "68'" }),
      makeMockEspnEvent({ id: "102", home: "Liverpool", away: "Everton", state: "pre" }),
      makeMockEspnEvent({ id: "103", home: "Tottenham", away: "Brighton", state: "pre" })
    ]
  }), { status: 200 });

  const db = createTestDb();
  const engine = createSportsbookEngine(db, {
    fetcher,
    feeds: [{ sport: "football", slug: "soccer/eng.1", defaultLeague: "Premier League", country: "England" }]
  });
  await engine.syncFromLiveFeed();

  const fixtures = engine.listFixtures({ sport: "football" });
  assert.equal(fixtures.length, 3);
  assert.equal(engine.getMeta().liveCount, 1);

  // Single bet on live match
  const single = engine.placeDemoBet(1, {
    betType: "single",
    stake: 100,
    selections: [{ fixtureId: fixtures[0].id, marketKey: "1X2", selectionKey: "1" }]
  });
  assert.ok(single.bet);
  assert.equal(single.bet.status, "open");

  // Reject same-match multi conflict
  const conflict = engine.placeDemoBet(1, {
    betType: "multi",
    stake: 100,
    selections: [
      { fixtureId: fixtures[0].id, marketKey: "1X2", selectionKey: "1" },
      { fixtureId: fixtures[0].id, marketKey: "BTTS", selectionKey: "gg" }
    ]
  });
  assert.match(conflict.error, /same match/i);

  // Valid 3-leg multi with +3% boost
  const multi = engine.placeDemoBet(1, {
    betType: "multi",
    stake: 200,
    selections: [
      { fixtureId: fixtures[0].id, marketKey: "1X2", selectionKey: "1" },
      { fixtureId: fixtures[1].id, marketKey: "OU_25", selectionKey: "over_2.5" },
      { fixtureId: fixtures[2].id, marketKey: "BTTS", selectionKey: "gg" }
    ]
  });
  assert.ok(multi.bet);
  assert.equal(multi.bet.boostPercent, 3);

  // Demo cash-out on multi
  const co = engine.cashoutDemoBet(1, multi.bet.id);
  assert.equal(co.bet.status, "cashed_out");

  // Real match finishes in the next feed sync -> single bet settles automatically!
  match1State = "post";
  match1Home = "3";
  match1Away = "1";
  await engine.syncFromLiveFeed();

  const settled = engine.getBetById(single.bet.id);
  assert.equal(settled.status, "won");
  assert.equal(settled.payout, single.bet.potentialPayout);

  // Real KSh credits column must remain untouched
  const user = db.prepare("SELECT credits FROM users WHERE id=1").get();
  assert.equal(user.credits, 500);
  db.close();
});

test("deduplicates matches across soccer/all and league-specific feeds", async () => {
  const ev = makeMockEspnEvent({ id: "555", home: "Gor Mahia", away: "Tusker", state: "pre" });
  const res = await fetchRealFixtures({
    fetcher: createMockFetcher({
      "soccer/all": { leagues: [{ name: "World Football" }], events: [ev] },
      "soccer/ken.1": { leagues: [{ name: "Kenyan Premier League" }], events: [ev] }
    }),
    feeds: [
      { sport: "football", slug: "soccer/all", defaultLeague: "World Football", country: "International" },
      { sport: "football", slug: "soccer/ken.1", defaultLeague: "FKF Premier League", country: "Kenya" }
    ]
  });
  assert.equal(res.fixtures.length, 1);
  assert.equal(res.fixtures[0].league, "Kenyan Premier League");
});

test("API-Football provider loads real global live matches, parses bookmaker odds, and auto-settles at FT", async () => {
  let statusShort = "2H";
  let homeGoals = 2;
  let awayGoals = 1;

  const fetcher = async (url, opts) => {
    assert.equal(opts.headers["x-apisports-key"], "test-apifb-key");
    const u = String(url);
    if (u.includes("/fixtures?live=all") || u.includes("/fixtures?date=")) {
      return new Response(JSON.stringify({
        response: [
          {
            fixture: { id: 77701, date: "2026-12-23T12:00:00Z", status: { short: statusShort, elapsed: 74 } },
            league: { name: "FKF Premier League", country: "Kenya" },
            teams: { home: { name: "Gor Mahia" }, away: { name: "Tusker" } },
            goals: { home: homeGoals, away: awayGoals }
          },
          {
            fixture: { id: 77702, date: "2026-12-23T16:00:00Z", status: { short: "PST", elapsed: null } },
            league: { name: "FKF Premier League", country: "Kenya" },
            teams: { home: { name: "Bandari" }, away: { name: "KCB" } },
            goals: { home: null, away: null }
          }
        ]
      }), { status: 200, headers: { "x-ratelimit-requests-remaining": "94" } });
    }
    if (u.includes("/odds/live")) {
      return new Response(JSON.stringify({
        response: [{
          fixture: { id: 77701 },
          odds: [
            { id: 59, name: "Fulltime Result", values: [{ value: "Home", odd: "1.42" }, { value: "Draw", odd: "4.20" }, { value: "Away", odd: "7.50" }] },
            { id: 36, name: "Over/Under Line", values: [{ value: "Over", handicap: "2.5", odd: "1.30" }, { value: "Under", handicap: "2.5", odd: "3.30" }] },
            { id: 69, name: "Both Teams Score", values: [{ value: "Yes", odd: "1.12" }, { value: "No", odd: "5.80" }] }
          ]
        }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ response: [] }), { status: 200 });
  };

  const db = createTestDb();
  const engine = createSportsbookEngine(db, {
    fetcher,
    env: { SPORTS_PROVIDER: "auto", API_FOOTBALL_KEY: "test-apifb-key" }
  });
  const sync1 = await engine.syncFromLiveFeed();
  assert.equal(sync1.ok, true);
  assert.equal(engine.getMeta().feed.provider, "api-football");
  assert.equal(engine.getMeta().feed.requestsRemaining, 94);
  // Postponed match (PST) must be skipped
  assert.equal(engine.listFixtures({ status: "all" }).length, 1);

  const fx = engine.listFixtures({ status: "live" })[0];
  assert.equal(fx.homeTeam, "Gor Mahia");
  assert.equal(fx.clockDisplay, "74'");
  assert.equal(fx.markets.find(m => m.key === "1X2").selections.find(s => s.key === "1").odds, 1.42);
  assert.equal(fx.markets.find(m => m.key === "OU_25").selections.find(s => s.key === "over_2.5").odds, 1.3);

  const bet = engine.placeDemoBet(1, {
    betType: "single",
    stake: 100,
    selections: [{ fixtureId: fx.id, marketKey: "1X2", selectionKey: "1" }]
  }).bet;

  // Match finishes FT -> bet settles automatically
  statusShort = "FT";
  homeGoals = 2;
  awayGoals = 1;
  await engine.syncFromLiveFeed();
  assert.equal(engine.getBetById(bet.id).status, "won");
  db.close();
});

test("The Odds API provider maps decimal odds, tracks quota, and parses multi-sport fixtures", async () => {
  const futureIso = new Date(Date.now() + 3600000).toISOString();
  const fetcher = async url => {
    const u = String(url);
    assert.ok(u.includes("apiKey=test-odds-key"));
    if (u.includes("/odds?")) {
      return new Response(JSON.stringify([
        {
          id: "oa-1",
          sport_key: "soccer_epl",
          sport_title: "EPL",
          commence_time: futureIso,
          home_team: "Aston Villa",
          away_team: "Leeds United",
          bookmakers: [{
            key: "bet365",
            title: "Bet365",
            markets: [
              { key: "h2h", outcomes: [{ name: "Aston Villa", price: 1.85 }, { name: "Draw", price: 3.60 }, { name: "Leeds United", price: 4.20 }] },
              { key: "totals", outcomes: [{ name: "Over", point: 2.5, price: 1.82 }, { name: "Under", point: 2.5, price: 2.02 }] }
            ]
          }]
        },
        {
          id: "oa-2",
          sport_key: "basketball_nba",
          sport_title: "NBA",
          commence_time: futureIso,
          home_team: "LA Lakers",
          away_team: "Boston Celtics",
          bookmakers: [{
            key: "pinnacle",
            title: "Pinnacle",
            markets: [{ key: "h2h", outcomes: [{ name: "LA Lakers", price: 2.15 }, { name: "Boston Celtics", price: 1.74 }] }]
          }]
        }
      ]), { status: 200, headers: { "x-requests-remaining": "487" } });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const db = createTestDb();
  const engine = createSportsbookEngine(db, {
    fetcher,
    env: { SPORTS_PROVIDER: "auto", ODDS_API_KEY: "test-odds-key" }
  });
  await engine.syncFromLiveFeed();
  assert.equal(engine.getMeta().feed.provider, "the-odds-api");
  assert.equal(engine.getMeta().feed.requestsRemaining, 487);

  const football = engine.listFixtures({ sport: "football" })[0];
  assert.equal(football.oddsSource, "Bet365 (The Odds API)");
  assert.equal(football.markets.find(m => m.key === "1X2").selections.find(s => s.key === "1").odds, 1.85);
  assert.equal(football.markets.find(m => m.key === "OU_25").selections.find(s => s.key === "over_2.5").odds, 1.82);

  const nba = engine.listFixtures({ sport: "basketball" })[0];
  assert.equal(nba.markets.find(m => m.key === "WINNER").selections.find(s => s.key === "2").odds, 1.74);
  db.close();
});

test("filters fixtures by today, tomorrow, and specific YYYY-MM-DD dates with timezone awareness", async () => {
  const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
  const todayStr = isoDay(Date.now());
  const now = Date.parse(`${todayStr}T12:00:00Z`);
  const tomorrowStr = isoDay(now + 86400000);
  const futureStr = isoDay(now + 3 * 86400000);

  const fetcher = async url => {
    const u = String(url);
    if (u.includes(`/fixtures?date=${todayStr}`)) {
      return new Response(JSON.stringify({
        response: [{
          fixture: { id: 8101, date: `${todayStr}T18:00:00Z`, status: { short: "NS", elapsed: null } },
          league: { name: "Premier League", country: "England" },
          teams: { home: { name: "Team Today A" }, away: { name: "Team Today B" } },
          goals: { home: null, away: null }
        }]
      }), { status: 200 });
    }
    if (u.includes(`/fixtures?date=${tomorrowStr}`)) {
      return new Response(JSON.stringify({
        response: [{
          fixture: { id: 8102, date: `${tomorrowStr}T15:00:00Z`, status: { short: "NS", elapsed: null } },
          league: { name: "Premier League", country: "England" },
          teams: { home: { name: "Team Tomorrow A" }, away: { name: "Team Tomorrow B" } },
          goals: { home: null, away: null }
        }]
      }), { status: 200 });
    }
    if (u.includes(`/fixtures?date=${futureStr}`)) {
      return new Response(JSON.stringify({
        response: [{
          fixture: { id: 8103, date: `${futureStr}T12:30:00Z`, status: { short: "NS", elapsed: null } },
          league: { name: "Premier League", country: "England" },
          teams: { home: { name: "Aston Villa" }, away: { name: "Leeds United" } },
          goals: { home: null, away: null }
        }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ response: [] }), { status: 200 });
  };

  const db = createTestDb();
  const engine = createSportsbookEngine(db, {
    fetcher,
    env: { SPORTS_PROVIDER: "api-football", API_FOOTBALL_KEY: "test-key" }
  });
  await engine.syncFromLiveFeed();
  await engine.syncFromLiveFeed({ targetDate: futureStr, mergeOnly: true });

  const todayList = engine.listFixtures({ day: "today", tzOffset: -180, now });
  assert.equal(todayList.length, 1);
  assert.equal(todayList[0].homeTeam, "Team Today A");

  const tomorrowList = engine.listFixtures({ day: "tomorrow", tzOffset: -180, now });
  assert.equal(tomorrowList.length, 1);
  assert.equal(tomorrowList[0].homeTeam, "Team Tomorrow A");

  const futureList = engine.listFixtures({ day: futureStr, tzOffset: -180, now });
  assert.equal(futureList.length, 1);
  assert.equal(futureList[0].homeTeam, "Aston Villa");

  const meta = engine.getMeta({ tzOffset: -180, now });
  assert.equal(meta.days.length, 6);
  assert.equal(meta.days[0].label, "Today");
  assert.equal(meta.days[1].label, "Tomorrow");
  assert.equal(meta.days[0].count, 1);
  assert.equal(meta.days[1].count, 1);
  db.close();
});

test("automatically fails over to ESPN when API-Football returns a quota or plan error so feed stays online", async () => {
  const fetcher = async url => {
    const u = String(url);
    if (u.includes("api-sports.io")) {
      return new Response(JSON.stringify({
        errors: { plan: "Free plans do not have access to this date." }
      }), { status: 200 });
    }
    if (u.includes("site.api.espn.com") && u.includes("soccer/eng.1")) {
      return new Response(JSON.stringify({
        leagues: [{ name: "English Premier League" }],
        events: [makeMockEspnEvent({ id: "fb-1", home: "Aston Villa", away: "Leeds United", state: "pre" })]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ events: [] }), { status: 200 });
  };

  const db = createTestDb();
  const engine = createSportsbookEngine(db, {
    fetcher,
    feeds: [{ sport: "football", slug: "soccer/eng.1", defaultLeague: "Premier League", country: "England" }],
    env: { SPORTS_PROVIDER: "auto", API_FOOTBALL_KEY: "test-key" }
  });

  const sync = await engine.syncFromLiveFeed();
  assert.equal(sync.ok, true);
  assert.equal(engine.getMeta().feed.error, null);
  assert.equal(engine.getMeta().feed.provider, "espn");
  assert.match(engine.getMeta().feed.fallbackReason, /Free plans/i);
  assert.equal(engine.listFixtures({ status: "all" }).length, 1);
  db.close();
});

test("supports shareable booking codes, Pick-13 Jackpot entries, and Demo PTS balance isolation", async () => {
  const fetcher = async () => new Response(JSON.stringify({
    leagues: [{ name: "English Premier League" }],
    events: [
      makeMockEspnEvent({ id: "jp1", home: "Team A", away: "Team B", state: "pre" }),
      makeMockEspnEvent({ id: "jp2", home: "Team C", away: "Team D", state: "pre" }),
      makeMockEspnEvent({ id: "jp3", home: "Team E", away: "Team F", state: "pre" })
    ]
  }), { status: 200 });

  const db = createTestDb();
  db.exec("ALTER TABLE users ADD COLUMN demo_pts INTEGER NOT NULL DEFAULT 10000");
  const engine = createSportsbookEngine(db, {
    fetcher,
    feeds: [{ sport: "football", slug: "soccer/eng.1", defaultLeague: "Premier League", country: "England" }]
  });
  await engine.syncFromLiveFeed();
  const list = engine.listFixtures({ status: "upcoming" });

  // Booking code create & load
  const booked = engine.bookSlip([
    { fixtureId: list[0].id, marketKey: "1X2", selectionKey: "1" },
    { fixtureId: list[1].id, marketKey: "OU_25", selectionKey: "over_2.5" }
  ]);
  assert.match(booked.code, /^MB-[A-Z0-9]{4}$/);
  assert.equal(booked.count, 2);

  const loaded = engine.loadBookedSlip(booked.code);
  assert.equal(loaded.selections.length, 2);

  // Jackpot card + entry debits 99 Demo PTS without touching real credits (500)
  const jpCard = engine.getJackpotCard();
  assert.equal(jpCard.matches.length, 3);

  const jpSub = engine.submitJackpotEntry(1, jpCard.matches.map(m => ({ fixtureId: m.fixtureId, pick: "1" })));
  assert.ok(jpSub.entry);
  assert.equal(jpSub.demoPts, 10000 - 99);
  assert.equal(db.prepare("SELECT credits FROM users WHERE id=1").get().credits, 500);

  const jpSim = engine.simulateJackpotEntry(1, jpSub.entry.id);
  assert.equal(jpSim.entry.status, "settled");
  assert.ok(jpSim.entry.correctCount >= 0 && jpSim.entry.correctCount <= 3);
  db.close();
});

test("queries upcoming multi-week schedule window for La Liga and Bundesliga and prioritizes top leagues", async () => {
  const seenUrls = [];
  const fetcher = async url => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes("soccer/esp.1")) {
      return new Response(JSON.stringify({
        leagues: [{ name: "Spanish LALIGA" }],
        events: [makeMockEspnEvent({ id: "ll1", home: "Real Madrid", away: "Sevilla", state: "pre" })]
      }), { status: 200 });
    }
    if (u.includes("soccer/ger.1")) {
      return new Response(JSON.stringify({
        leagues: [{ name: "German Bundesliga" }],
        events: [makeMockEspnEvent({ id: "bl1", home: "Bayern Munich", away: "Borussia Dortmund", state: "pre" })]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ leagues: [{ name: "Minor Cup" }], events: [makeMockEspnEvent({ id: "m1", home: "Club X", away: "Club Y", state: "pre" })] }), { status: 200 });
  };

  const db = createTestDb();
  const engine = createSportsbookEngine(db, {
    fetcher,
    feeds: [
      { sport: "football", slug: "soccer/all", defaultLeague: "World Football", country: "International", windowDays: 0 },
      { sport: "football", slug: "soccer/esp.1", defaultLeague: "La Liga", country: "Spain", windowDays: 25 },
      { sport: "football", slug: "soccer/ger.1", defaultLeague: "Bundesliga", country: "Germany", windowDays: 28 }
    ],
    env: { SPORTS_PROVIDER: "espn" }
  });

  await engine.syncFromLiveFeed();
  assert.ok(seenUrls.some(u => u.includes("soccer/esp.1/scoreboard?dates=")));
  assert.ok(seenUrls.some(u => u.includes("soccer/ger.1/scoreboard?dates=")));
  const leagueNames = engine.getMeta().leagues.map(l => l.name);
  assert.equal(leagueNames[0], "Spanish LALIGA");
  assert.equal(leagueNames[1], "German Bundesliga");
  db.close();
});
