"use strict";

const { buildMarketsForFixture, roundOdds } = require("./catalog");

const ESPN_FEEDS = [
  { sport: "football", slug: "soccer/all", defaultLeague: "World Football", country: "International", windowDays: 0 },
  { sport: "football", slug: "soccer/eng.1", defaultLeague: "Premier League", country: "England", windowDays: 21 },
  { sport: "football", slug: "soccer/esp.1", defaultLeague: "La Liga", country: "Spain", windowDays: 25 },
  { sport: "football", slug: "soccer/ita.1", defaultLeague: "Serie A", country: "Italy", windowDays: 25 },
  { sport: "football", slug: "soccer/ger.1", defaultLeague: "Bundesliga", country: "Germany", windowDays: 28 },
  { sport: "football", slug: "soccer/fra.1", defaultLeague: "Ligue 1", country: "France", windowDays: 25 },
  { sport: "football", slug: "soccer/uefa.champions", defaultLeague: "UEFA Champions League", country: "Europe", windowDays: 35 },
  { sport: "football", slug: "soccer/uefa.europa", defaultLeague: "UEFA Europa League", country: "Europe", windowDays: 35 },
  { sport: "football", slug: "soccer/caf.nations", defaultLeague: "Africa Cup of Nations", country: "Africa", windowDays: 21 },
  { sport: "football", slug: "soccer/ken.1", defaultLeague: "FKF Premier League", country: "Kenya", windowDays: 21 },
  { sport: "basketball", slug: "basketball/nba", defaultLeague: "NBA", country: "USA", windowDays: 7 },
  { sport: "basketball", slug: "basketball/mens-college-basketball", defaultLeague: "NCAA Basketball", country: "USA", windowDays: 3 },
  { sport: "tennis", slug: "tennis/atp", defaultLeague: "ATP Tour", country: "International", windowDays: 14 },
  { sport: "tennis", slug: "tennis/wta", defaultLeague: "WTA Tour", country: "International", windowDays: 14 },
  { sport: "rugby", slug: "rugby/267979", defaultLeague: "Premiership Rugby", country: "England", windowDays: 14 }
];

function americanToDecimal(american) {
  if (american === null || american === undefined || american === "") return null;
  const cleaned = String(american).trim().toUpperCase();
  if (cleaned === "EVEN" || cleaned === "EV") return 2.0;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num === 0) return null;
  if (num > 0) return roundOdds(1 + num / 100);
  return roundOdds(1 + 100 / Math.abs(num));
}

function parseMoneyline(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "string") return americanToDecimal(value);
  if (typeof value === "object") {
    return americanToDecimal(value.moneyLine ?? value.odds ?? value.american);
  }
  return null;
}

function parseEspnOdds(comp) {
  const raw = Array.isArray(comp?.odds) ? comp.odds[0] : null;
  if (!raw) return null;
  const homeDec = parseMoneyline(raw.homeTeamOdds?.moneyLine ?? raw.moneyline?.home?.close?.odds ?? raw.moneyline?.home?.open?.odds);
  const awayDec = parseMoneyline(raw.awayTeamOdds?.moneyLine ?? raw.moneyline?.away?.close?.odds ?? raw.moneyline?.away?.open?.odds);
  const drawDec = parseMoneyline(raw.drawOdds?.moneyLine ?? raw.moneyline?.draw?.close?.odds ?? raw.moneyline?.draw?.open?.odds);
  const overDec = parseMoneyline(raw.overOdds ?? raw.total?.over?.close?.odds);
  const underDec = parseMoneyline(raw.underOdds ?? raw.total?.under?.close?.odds);
  const overUnder = Number.isFinite(Number(raw.overUnder)) ? Number(raw.overUnder) : null;
  const provider = raw.provider?.displayName || raw.provider?.name || "Market Feed";

  if (!homeDec && !awayDec && !drawDec && !overDec && !underDec) return null;
  return { homeDec, drawDec, awayDec, overDec, underDec, overUnder, provider };
}

function deriveProbabilities(sport, parsedOdds) {
  if (parsedOdds && parsedOdds.homeDec && parsedOdds.awayDec) {
    const rawH = 1 / parsedOdds.homeDec;
    const rawA = 1 / parsedOdds.awayDec;
    const rawD = parsedOdds.drawDec ? 1 / parsedOdds.drawDec : (sport === "football" ? 0.27 : sport === "rugby" ? 0.05 : 0);
    const sum = rawH + rawA + rawD;
    if (sum > 0) {
      return {
        baseHomeProb: Math.max(0.08, Math.min(0.86, rawH / sum)),
        baseDrawProb: rawD > 0 ? Math.max(0.04, Math.min(0.42, rawD / sum)) : 0
      };
    }
  }
  if (sport === "football") return { baseHomeProb: 0.42, baseDrawProb: 0.28 };
  if (sport === "rugby") return { baseHomeProb: 0.52, baseDrawProb: 0.05 };
  return { baseHomeProb: 0.5, baseDrawProb: 0 };
}

function applyRealOddsToMarkets(markets, sport, parsedOdds) {
  if (!parsedOdds) return markets;
  return markets.map(market => {
    if (market.key === "1X2" && parsedOdds.homeDec && parsedOdds.awayDec) {
      return {
        ...market,
        selections: market.selections.map(sel => {
          if (sel.key === "1") return { ...sel, odds: parsedOdds.homeDec };
          if (sel.key === "X" && parsedOdds.drawDec) return { ...sel, odds: parsedOdds.drawDec };
          if (sel.key === "2") return { ...sel, odds: parsedOdds.awayDec };
          return sel;
        })
      };
    }
    if (market.key === "WINNER" && parsedOdds.homeDec && parsedOdds.awayDec) {
      return {
        ...market,
        selections: market.selections.map(sel => {
          if (sel.key === "1") return { ...sel, odds: parsedOdds.homeDec };
          if (sel.key === "2") return { ...sel, odds: parsedOdds.awayDec };
          return sel;
        })
      };
    }
    if (sport === "football" && market.key === "OU_25" && parsedOdds.overUnder === 2.5 && parsedOdds.overDec && parsedOdds.underDec) {
      return {
        ...market,
        selections: market.selections.map(sel => {
          if (sel.key === "over_2.5") return { ...sel, odds: parsedOdds.overDec };
          if (sel.key === "under_2.5") return { ...sel, odds: parsedOdds.underDec };
          return sel;
        })
      };
    }
    return market;
  });
}

function mapStatus(statusObj) {
  const name = String(statusObj?.type?.name || "").toUpperCase();
  if (/POSTPONED|CANCELED|CANCELLED|SUSPENDED|ABANDONED/.test(name)) return "skip";
  const state = String(statusObj?.type?.state || "pre").toLowerCase();
  if (state === "in") return "live";
  if (state === "post") return "finished";
  return "upcoming";
}

function extractClockAndPeriod(statusObj, sport, status) {
  if (status === "finished") {
    return { minute: 0, clockDisplay: statusObj?.type?.shortDetail || "FT", period: "FT" };
  }
  if (status === "upcoming") {
    return { minute: 0, clockDisplay: "", period: "Pre-match" };
  }
  const shortDetail = String(statusObj?.type?.shortDetail || statusObj?.displayClock || "LIVE").trim();
  const displayClock = String(statusObj?.displayClock || "").trim();
  const parsedMin = parseInt(displayClock, 10);
  const minute = Number.isFinite(parsedMin) ? parsedMin : 0;
  let period = shortDetail;
  if (sport === "football") {
    period = statusObj?.type?.shortDetail || (statusObj?.period === 2 ? "2nd Half" : "1st Half");
  } else if (sport === "basketball") {
    period = statusObj?.type?.shortDetail || `Q${statusObj?.period || 1}`;
  }
  return { minute, clockDisplay: shortDetail, period };
}

function normalizeLeagueName(feed, payload, event) {
  const eventLeague = event?.league?.name || event?.season?.slug;
  if (feed.slug !== "soccer/all") {
    return payload?.leagues?.[0]?.name || feed.defaultLeague;
  }
  if (event?.league?.name) return event.league.name;
  if (eventLeague) {
    return String(eventLeague)
      .replace(/^\d{4}(-\d{2,4})?-/, "")
      .replace(/-/g, " ")
      .replace(/\b\w/g, c => c.toUpperCase());
  }
  return feed.defaultLeague;
}

function parseCompetitionEvent(feed, payload, event) {
  // Tennis events often store individual matches in groupings -> competitions
  if (feed.sport === "tennis" && Array.isArray(event?.groupings)) {
    const out = [];
    for (const grp of event.groupings) {
      for (const comp of (grp.competitions || [])) {
        const parsed = parseSingleCompetition(feed, payload, event, comp, `${event.id}-${comp.id}`);
        if (parsed) out.push(parsed);
      }
    }
    return out;
  }

  const comp = Array.isArray(event?.competitions) ? event.competitions[0] : null;
  if (!comp) return [];
  const parsed = parseSingleCompetition(feed, payload, event, comp, String(event.id));
  return parsed ? [parsed] : [];
}

function parseSingleCompetition(feed, payload, event, comp, rawId) {
  const competitors = Array.isArray(comp?.competitors) ? comp.competitors : [];
  if (competitors.length < 2) return null;

  const home = competitors.find(c => c.homeAway === "home") || competitors[0];
  const away = competitors.find(c => c.homeAway === "away") || competitors[1];
  const homeTeam = home?.team?.displayName || home?.athlete?.displayName || home?.team?.shortDisplayName || "";
  const awayTeam = away?.team?.displayName || away?.athlete?.displayName || away?.team?.shortDisplayName || "";
  if (!homeTeam || !awayTeam || homeTeam === "TBD" || awayTeam === "TBD") return null;

  const statusObj = comp.status || event.status;
  const status = mapStatus(statusObj);
  if (status === "skip") return null;
  const startTime = Date.parse(comp.date || event.date || "") || Date.now();
  const homeScore = Math.max(0, parseInt(home.score, 10) || 0);
  const awayScore = Math.max(0, parseInt(away.score, 10) || 0);
  const { minute, clockDisplay, period } = extractClockAndPeriod(statusObj, feed.sport, status);
  const parsedOdds = parseEspnOdds(comp);
  const { baseHomeProb, baseDrawProb } = deriveProbabilities(feed.sport, parsedOdds);

  const baseFixture = {
    id: `espn-${feed.sport}-${rawId}`,
    externalId: String(rawId),
    sport: feed.sport,
    league: normalizeLeagueName(feed, payload, event),
    country: feed.country,
    homeTeam,
    awayTeam,
    status,
    minute,
    clockDisplay,
    period,
    homeScore,
    awayScore,
    startTime,
    baseHomeProb,
    baseDrawProb,
    featured: /premier league|la liga|laliga|bundesliga|serie a|ligue 1|champions league|nba/i.test(normalizeLeagueName(feed, payload, event)),
    oddsSource: parsedOdds ? parsedOdds.provider : "Derived from live state",
    isRealFeed: true
  };

  const generated = buildMarketsForFixture(baseFixture);
  baseFixture.markets = applyRealOddsToMarkets(generated, feed.sport, parsedOdds);
  baseFixture.trends = {};
  return baseFixture;
}

function formatEspnDate(ts) {
  return new Date(ts).toISOString().slice(0, 10).replace(/-/g, "");
}

async function fetchRealFixtures({ fetcher = global.fetch, feeds = ESPN_FEEDS, timeoutMs = 10000, targetDate = null, now = Date.now() } = {}) {
  const byId = new Map();
  let succeededFeeds = 0;
  let failedFeeds = 0;

  const ordered = [
    ...feeds.filter(f => f.slug === "soccer/all"),
    ...feeds.filter(f => f.slug !== "soccer/all")
  ];

  const results = await Promise.allSettled(
    ordered.map(async feed => {
      let query = "";
      if (targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        query = `?dates=${targetDate.replace(/-/g, "")}`;
      } else if (feed.windowDays && feed.windowDays > 0) {
        const startStr = formatEspnDate(now);
        const endStr = formatEspnDate(now + feed.windowDays * 86400000);
        query = `?dates=${startStr}-${endStr}`;
      }
      const url = `https://site.api.espn.com/apis/site/v2/sports/${feed.slug}/scoreboard${query}`;
      const response = await fetcher(url, {
        headers: { Accept: "application/json", "User-Agent": "MoreBets-Sportsbook/1.0" },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${feed.slug}`);
      const payload = await response.json();
      return { feed, payload };
    })
  );

  for (const res of results) {
    if (res.status !== "fulfilled") {
      failedFeeds += 1;
      continue;
    }
    succeededFeeds += 1;
    const { feed, payload } = res.value;
    const events = Array.isArray(payload?.events) ? payload.events : [];
    // Limit per-league upcoming matches to the next matchday (12 fixtures) so the feed stays fast and balanced
    let addedUpcoming = 0;
    for (const event of events) {
      const parsedList = parseCompetitionEvent(feed, payload, event);
      for (const fx of parsedList) {
        if (fx.status === "upcoming" && feed.slug !== "soccer/all") {
          if (addedUpcoming >= 12) continue;
          addedUpcoming += 1;
        }
        byId.set(fx.id, fx);
      }
    }
  }

  return {
    fixtures: Array.from(byId.values()),
    succeededFeeds,
    failedFeeds,
    syncedAt: Date.now()
  };
}

module.exports = {
  ESPN_FEEDS,
  americanToDecimal,
  parseEspnOdds,
  fetchRealFixtures
};
