"use strict";

const { buildMarketsForFixture, roundOdds } = require("../catalog");

function mapOddsApiSport(sportKey) {
  const key = String(sportKey || "").toLowerCase();
  if (key.startsWith("soccer_")) return "football";
  if (key.startsWith("basketball_")) return "basketball";
  if (key.startsWith("tennis_")) return "tennis";
  if (key.startsWith("rugbyleague_") || key.startsWith("rugbyunion_")) return "rugby";
  return null;
}

function extractBookmakerOdds(event) {
  const bookmakers = Array.isArray(event?.bookmakers) ? event.bookmakers : [];
  if (!bookmakers.length) return null;
  const preferred = bookmakers.find(b => /bet365|pinnacle|unibet|williamhill|betway|draftkings|fanduel/i.test(b.key || b.title || "")) || bookmakers[0];
  const parsed = { bookmaker: preferred.title || preferred.key || "Bookmaker" };

  for (const m of (preferred.markets || [])) {
    if (m.key === "h2h") {
      for (const o of (m.outcomes || [])) {
        const price = Number(o.price);
        if (!Number.isFinite(price) || price < 1.01) continue;
        if (o.name === event.home_team) parsed.home = roundOdds(price);
        else if (o.name === event.away_team) parsed.away = roundOdds(price);
        else if (String(o.name).toLowerCase() === "draw") parsed.draw = roundOdds(price);
      }
    } else if (m.key === "totals") {
      for (const o of (m.outcomes || [])) {
        const price = Number(o.price);
        const pt = Number(o.point);
        if (!Number.isFinite(price) || price < 1.01) continue;
        if (o.name === "Over" && pt === 2.5) parsed.over25 = roundOdds(price);
        else if (o.name === "Under" && pt === 2.5) parsed.under25 = roundOdds(price);
        else if (o.name === "Over" && pt === 1.5) parsed.over15 = roundOdds(price);
        else if (o.name === "Under" && pt === 1.5) parsed.under15 = roundOdds(price);
        else if (o.name === "Over" && pt === 3.5) parsed.over35 = roundOdds(price);
        else if (o.name === "Under" && pt === 3.5) parsed.under35 = roundOdds(price);
      }
    }
  }
  return (parsed.home && parsed.away) ? parsed : null;
}

function applyOddsApiMarkets(markets, sport, odds) {
  if (!odds) return markets;
  return markets.map(market => {
    if (market.key === "1X2" && odds.home && odds.away) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "1" ? { ...s, odds: odds.home }
            : s.key === "X" && odds.draw ? { ...s, odds: odds.draw }
              : s.key === "2" ? { ...s, odds: odds.away }
                : s
        )
      };
    }
    if (market.key === "WINNER" && odds.home && odds.away) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "1" ? { ...s, odds: odds.home } : { ...s, odds: odds.away }
        )
      };
    }
    if (sport === "football" && market.key === "OU_25" && odds.over25 && odds.under25) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "over_2.5" ? { ...s, odds: odds.over25 } : { ...s, odds: odds.under25 }
        )
      };
    }
    return market;
  });
}

function createTheOddsApiProvider(config) {
  const baseUrl = (config.baseUrl || "https://api.the-odds-api.com/v4").replace(/\/+$/, "");
  const regions = config.regions || "eu,uk";

  async function fetchFixtures({ fetcher = global.fetch, timeoutMs = 12000, now = Date.now(), sportsFilter = null } = {}) {
    const oddsUrl = `${baseUrl}/sports/upcoming/odds?apiKey=${encodeURIComponent(config.apiKey)}&regions=${encodeURIComponent(regions)}&markets=h2h,totals&oddsFormat=decimal`;
    const scoresUrl = `${baseUrl}/sports/upcoming/scores?apiKey=${encodeURIComponent(config.apiKey)}&daysFrom=1`;

    const [oddsRes, scoresRes] = await Promise.all([
      fetcher(oddsUrl, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) }),
      fetcher(scoresUrl, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) }).catch(() => null)
    ]);

    if (!oddsRes.ok) {
      const text = await oddsRes.text().catch(() => "");
      throw new Error(`The Odds API HTTP ${oddsRes.status}${text ? `: ${text.slice(0, 120)}` : ""}`);
    }

    const remainingHeader = oddsRes.headers?.get?.("x-requests-remaining");
    const requestsRemaining = remainingHeader !== null && remainingHeader !== undefined ? Number(remainingHeader) : null;
    const oddsEvents = await oddsRes.json();

    const scoresById = new Map();
    if (scoresRes && scoresRes.ok) {
      const scoreEvents = await scoresRes.json().catch(() => []);
      for (const s of (Array.isArray(scoreEvents) ? scoreEvents : [])) {
        if (s?.id) scoresById.set(String(s.id), s);
      }
    }

    const mergedEvents = new Map();
    for (const ev of (Array.isArray(oddsEvents) ? oddsEvents : [])) {
      if (ev?.id) mergedEvents.set(String(ev.id), ev);
    }
    for (const [id, scoreEv] of scoresById.entries()) {
      if (!mergedEvents.has(id)) mergedEvents.set(id, scoreEv);
    }

    const fixtures = [];
    for (const ev of mergedEvents.values()) {
      const sport = mapOddsApiSport(ev.sport_key);
      if (!sport) continue;
      if (Array.isArray(sportsFilter) && !sportsFilter.includes(sport)) continue;

      const homeTeam = ev.home_team || "";
      const awayTeam = ev.away_team || "";
      if (!homeTeam || !awayTeam) continue;

      const startTime = Date.parse(ev.commence_time || "") || now;
      const scoreInfo = scoresById.get(String(ev.id)) || ev;
      const completed = Boolean(scoreInfo.completed);
      const hasScores = Array.isArray(scoreInfo.scores) && scoreInfo.scores.length >= 2;

      let homeScore = 0;
      let awayScore = 0;
      if (hasScores) {
        const hEntry = scoreInfo.scores.find(s => s.name === homeTeam);
        const aEntry = scoreInfo.scores.find(s => s.name === awayTeam);
        homeScore = Math.max(0, parseInt(hEntry?.score, 10) || 0);
        awayScore = Math.max(0, parseInt(aEntry?.score, 10) || 0);
      }

      let status = "upcoming";
      let clockDisplay = "";
      let period = "Pre-match";
      if (completed) {
        status = "finished";
        clockDisplay = "FT";
        period = "FT";
      } else if (startTime <= now) {
        status = "live";
        const mins = Math.max(1, Math.min(90, Math.floor((now - startTime) / 60000)));
        clockDisplay = sport === "football" ? `${mins}'` : "LIVE";
        period = "In Play";
      }

      const odds = extractBookmakerOdds(ev);
      let baseHomeProb = sport === "football" ? 0.42 : 0.5;
      let baseDrawProb = sport === "football" ? 0.28 : sport === "rugby" ? 0.05 : 0;
      if (odds?.home && odds?.away) {
        const invH = 1 / odds.home;
        const invA = 1 / odds.away;
        const invD = odds.draw ? 1 / odds.draw : baseDrawProb;
        const sum = invH + invA + invD;
        if (sum > 0) {
          baseHomeProb = Math.max(0.08, Math.min(0.86, invH / sum));
          baseDrawProb = invD > 0 ? Math.max(0.04, Math.min(0.42, invD / sum)) : 0;
        }
      }

      const fixture = {
        id: `oddsapi-${sport}-${ev.id}`,
        externalId: String(ev.id),
        sport,
        league: ev.sport_title || sport.toUpperCase(),
        country: "International",
        homeTeam,
        awayTeam,
        status,
        minute: status === "live" ? Math.max(1, Math.floor((now - startTime) / 60000)) : 0,
        clockDisplay,
        period,
        homeScore,
        awayScore,
        startTime,
        baseHomeProb,
        baseDrawProb,
        featured: /premier league|champions league|la liga|serie a|nba/i.test(ev.sport_title || ""),
        oddsSource: odds?.bookmaker ? `${odds.bookmaker} (The Odds API)` : "The Odds API",
        isRealFeed: true
      };

      fixture.markets = applyOddsApiMarkets(buildMarketsForFixture(fixture), sport, odds);
      fixture.trends = {};
      fixtures.push(fixture);
    }

    return {
      fixtures,
      source: "The Odds API (Live Bookmakers)",
      requestsRemaining,
      syncedAt: now
    };
  }

  return { fetchFixtures };
}

module.exports = {
  createTheOddsApiProvider,
  mapOddsApiSport,
  extractBookmakerOdds
};
