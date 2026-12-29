"use strict";

const { buildMarketsForFixture, roundOdds } = require("../catalog");

const LIVE_STATUSES = new Set(["1H", "HT", "2H", "ET", "BT", "P", "LIVE", "INT"]);
const FINISHED_STATUSES = new Set(["FT", "AET", "PEN"]);
const SKIP_STATUSES = new Set(["PST", "CANC", "ABD", "AWD", "WO", "SUSP"]);

function mapApiFootballStatus(shortCode) {
  const code = String(shortCode || "NS").toUpperCase();
  if (SKIP_STATUSES.has(code)) return "skip";
  if (LIVE_STATUSES.has(code)) return "live";
  if (FINISHED_STATUSES.has(code)) return "finished";
  return "upcoming";
}

function buildHeaders(config) {
  if (config.rapidApiHost) {
    return {
      "x-rapidapi-key": config.apiKey,
      "x-rapidapi-host": config.rapidApiHost,
      Accept: "application/json"
    };
  }
  return {
    "x-apisports-key": config.apiKey,
    Accept: "application/json"
  };
}

function getBaseUrl(config) {
  if (config.baseUrl) return config.baseUrl.replace(/\/+$/, "");
  if (config.rapidApiHost) return `https://${config.rapidApiHost}/v3`;
  return "https://v3.football.api-sports.io";
}

function parseDecimal(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 1.01 ? roundOdds(n) : null;
}

function extractOddsFromBets(bets = []) {
  const parsed = {};
  for (const bet of bets) {
    const name = String(bet.name || "").toLowerCase();
    const values = Array.isArray(bet.values) ? bet.values : [];

    if (name === "match winner" || name === "fulltime result" || bet.id === 1 || bet.id === 59) {
      for (const v of values) {
        const lbl = String(v.value || "").toLowerCase();
        const odd = parseDecimal(v.odd);
        if (!odd) continue;
        if (lbl === "home" || lbl === "1") parsed.home = odd;
        else if (lbl === "draw" || lbl === "x") parsed.draw = odd;
        else if (lbl === "away" || lbl === "2") parsed.away = odd;
      }
    } else if (name.includes("double chance") || bet.id === 12 || bet.id === 33) {
      for (const v of values) {
        const lbl = String(v.value || "").toLowerCase().replace(/\s+/g, "");
        const odd = parseDecimal(v.odd);
        if (!odd) continue;
        if (lbl === "home/draw" || lbl === "1x") parsed.dc1X = odd;
        else if (lbl === "home/away" || lbl === "12") parsed.dc12 = odd;
        else if (lbl === "draw/away" || lbl === "x2") parsed.dcX2 = odd;
      }
    } else if (name.includes("both teams score") || name.includes("both teams to score") || bet.id === 8 || bet.id === 69) {
      for (const v of values) {
        const lbl = String(v.value || "").toLowerCase();
        const odd = parseDecimal(v.odd);
        if (!odd) continue;
        if (lbl === "yes" || lbl === "gg") parsed.gg = odd;
        else if (lbl === "no" || lbl === "ng") parsed.ng = odd;
      }
    } else if (name.includes("goals over/under") || name === "over/under line" || bet.id === 5 || bet.id === 36) {
      for (const v of values) {
        const lbl = String(v.value || "").toLowerCase().trim();
        const handicap = String(v.handicap || "").trim();
        const odd = parseDecimal(v.odd);
        if (!odd) continue;
        if (lbl === "over 1.5" || (lbl === "over" && handicap === "1.5")) parsed.over15 = odd;
        else if (lbl === "under 1.5" || (lbl === "under" && handicap === "1.5")) parsed.under15 = odd;
        else if (lbl === "over 2.5" || (lbl === "over" && handicap === "2.5")) parsed.over25 = odd;
        else if (lbl === "under 2.5" || (lbl === "under" && handicap === "2.5")) parsed.under25 = odd;
        else if (lbl === "over 3.5" || (lbl === "over" && handicap === "3.5")) parsed.over35 = odd;
        else if (lbl === "under 3.5" || (lbl === "under" && handicap === "3.5")) parsed.under35 = odd;
      }
    } else if (name.includes("draw no bet") || bet.id === 13) {
      for (const v of values) {
        const lbl = String(v.value || "").toLowerCase();
        const odd = parseDecimal(v.odd);
        if (!odd) continue;
        if (lbl === "home" || lbl === "1") parsed.dnbHome = odd;
        else if (lbl === "away" || lbl === "2") parsed.dnbAway = odd;
      }
    } else if (name === "odd/even" || bet.id === 21) {
      for (const v of values) {
        const lbl = String(v.value || "").toLowerCase();
        const odd = parseDecimal(v.odd);
        if (!odd) continue;
        if (lbl === "odd") parsed.oddGoals = odd;
        else if (lbl === "even") parsed.evenGoals = odd;
      }
    }
  }
  return Object.keys(parsed).length ? parsed : null;
}

function applyApiFootballOdds(markets, odds) {
  if (!odds) return markets;
  return markets.map(market => {
    if (market.key === "1X2" && odds.home && odds.draw && odds.away) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "1" ? { ...s, odds: odds.home }
            : s.key === "X" ? { ...s, odds: odds.draw }
              : { ...s, odds: odds.away }
        )
      };
    }
    if (market.key === "DOUBLE_CHANCE" && odds.dc1X && odds.dc12 && odds.dcX2) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "1X" ? { ...s, odds: odds.dc1X }
            : s.key === "12" ? { ...s, odds: odds.dc12 }
              : { ...s, odds: odds.dcX2 }
        )
      };
    }
    if (market.key === "BTTS" && odds.gg && odds.ng) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "gg" ? { ...s, odds: odds.gg } : { ...s, odds: odds.ng }
        )
      };
    }
    if (market.key === "OU_15" && odds.over15 && odds.under15) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "over_1.5" ? { ...s, odds: odds.over15 } : { ...s, odds: odds.under15 }
        )
      };
    }
    if (market.key === "OU_25" && odds.over25 && odds.under25) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "over_2.5" ? { ...s, odds: odds.over25 } : { ...s, odds: odds.under25 }
        )
      };
    }
    if (market.key === "OU_35" && odds.over35 && odds.under35) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "over_3.5" ? { ...s, odds: odds.over35 } : { ...s, odds: odds.under35 }
        )
      };
    }
    if (market.key === "DNB" && odds.dnbHome && odds.dnbAway) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "1" ? { ...s, odds: odds.dnbHome } : { ...s, odds: odds.dnbAway }
        )
      };
    }
    if (market.key === "ODD_EVEN" && odds.oddGoals && odds.evenGoals) {
      return {
        ...market,
        selections: market.selections.map(s =>
          s.key === "odd" ? { ...s, odds: odds.oddGoals } : { ...s, odds: odds.evenGoals }
        )
      };
    }
    return market;
  });
}

function normalizeFixture(item, oddsEntry) {
  const statusShort = item?.fixture?.status?.short;
  const status = mapApiFootballStatus(statusShort);
  if (status === "skip") return null;

  const homeTeam = item?.teams?.home?.name || "";
  const awayTeam = item?.teams?.away?.name || "";
  if (!homeTeam || !awayTeam) return null;

  const elapsed = Number(item?.fixture?.status?.elapsed || 0);
  const homeScore = Math.max(0, Number(item?.goals?.home ?? 0));
  const awayScore = Math.max(0, Number(item?.goals?.away ?? 0));
  const startTime = Date.parse(item?.fixture?.date || "") || Date.now();
  const league = item?.league?.name || "Football";
  const country = item?.league?.country || "International";

  let baseHomeProb = 0.42;
  let baseDrawProb = 0.28;
  const odds = oddsEntry?.parsed || null;
  if (odds?.home && odds?.draw && odds?.away) {
    const invH = 1 / odds.home;
    const invD = 1 / odds.draw;
    const invA = 1 / odds.away;
    const sum = invH + invD + invA;
    if (sum > 0) {
      baseHomeProb = Math.max(0.08, Math.min(0.86, invH / sum));
      baseDrawProb = Math.max(0.05, Math.min(0.42, invD / sum));
    }
  }

  let clockDisplay = "";
  let period = "Pre-match";
  if (status === "live") {
    clockDisplay = statusShort === "HT" ? "HT" : elapsed > 0 ? `${elapsed}'` : statusShort;
    period = statusShort === "HT" ? "Half Time" : statusShort === "1H" ? "1st Half" : statusShort === "2H" ? "2nd Half" : statusShort;
  } else if (status === "finished") {
    clockDisplay = statusShort || "FT";
    period = "FT";
  }

  const featuredLeagues = new Set([
    "Premier League", "La Liga", "Serie A", "Bundesliga", "Ligue 1",
    "UEFA Champions League", "UEFA Europa League", "FKF Premier League",
    "Premier League - Kenya", "Africa Cup of Nations"
  ]);

  const fixture = {
    id: `apifb-football-${item.fixture.id}`,
    externalId: String(item.fixture.id),
    sport: "football",
    league,
    country,
    homeTeam,
    awayTeam,
    status,
    minute: elapsed,
    clockDisplay,
    period,
    homeScore,
    awayScore,
    startTime,
    baseHomeProb,
    baseDrawProb,
    featured: featuredLeagues.has(league),
    oddsSource: oddsEntry?.bookmaker ? `${oddsEntry.bookmaker} (API-Football)` : "API-Football Live",
    isRealFeed: true
  };

  fixture.markets = applyApiFootballOdds(buildMarketsForFixture(fixture), odds);
  fixture.trends = {};
  return fixture;
}

async function fetchJson(fetcher, url, headers, timeoutMs) {
  const response = await fetcher(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  });
  const remaining = response.headers?.get?.("x-ratelimit-requests-remaining");
  if (!response.ok) {
    throw new Error(`API-Football HTTP ${response.status}`);
  }
  const data = await response.json();
  if (data?.errors && ((Array.isArray(data.errors) && data.errors.length) || (!Array.isArray(data.errors) && Object.keys(data.errors).length))) {
    const msg = Array.isArray(data.errors) ? data.errors.join("; ") : Object.values(data.errors).join("; ");
    throw new Error(`API-Football error: ${msg}`);
  }
  return { data, remaining: remaining !== null && remaining !== undefined ? Number(remaining) : null };
}

function createApiFootballProvider(config) {
  let cachedPreOdds = new Map();
  let lastPreOddsFetch = 0;
  const cachedByDate = new Map();

  async function ensureDateFetched(dateStr, { fetcher = global.fetch, timeoutMs = 12000, now = Date.now(), force = false } = {}) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return { items: [], remaining: null };
    const existing = cachedByDate.get(dateStr);
    if (!force && existing && now - existing.fetchedAt < 30 * 60 * 1000) {
      return { items: existing.items, remaining: null };
    }
    const baseUrl = getBaseUrl(config);
    const headers = buildHeaders(config);
    const res = await fetchJson(fetcher, `${baseUrl}/fixtures?date=${dateStr}`, headers, timeoutMs).catch(() => null);
    if (!res) return { items: existing?.items || [], remaining: null };
    const items = Array.isArray(res.data?.response) ? res.data.response : [];
    cachedByDate.set(dateStr, { items, fetchedAt: now });
    return { items, remaining: res.remaining };
  }

  async function ensurePreOddsForDate(dateStr, { fetcher = global.fetch, timeoutMs = 12000, now = Date.now() } = {}) {
    const baseUrl = getBaseUrl(config);
    const headers = buildHeaders(config);
    const preOddsRes = await fetchJson(fetcher, `${baseUrl}/odds?date=${dateStr}`, headers, timeoutMs)
      .catch(() => null);
    if (!preOddsRes) return null;
    for (const entry of (preOddsRes.data?.response || [])) {
      const fxId = entry?.fixture?.id;
      const bookmakers = Array.isArray(entry?.bookmakers) ? entry.bookmakers : [];
      const preferred = bookmakers.find(b => /bet365|1xbet|pinnacle|betway/i.test(b.name || "")) || bookmakers[0];
      if (!fxId || !preferred) continue;
      const parsed = extractOddsFromBets(preferred.bets || []);
      if (parsed) cachedPreOdds.set(String(fxId), { bookmaker: preferred.name, parsed });
    }
    lastPreOddsFetch = now;
    return preOddsRes.remaining;
  }

  async function fetchFixtures({ fetcher = global.fetch, timeoutMs = 12000, now = Date.now(), targetDate = null } = {}) {
    const baseUrl = getBaseUrl(config);
    const headers = buildHeaders(config);
    const today = new Date(now).toISOString().slice(0, 10);
    const tomorrow = new Date(now + 86400000).toISOString().slice(0, 10);

    // Always check real live fixtures first
    const liveRes = await fetchJson(fetcher, `${baseUrl}/fixtures?live=all`, headers, timeoutMs);
    const liveItems = Array.isArray(liveRes.data?.response) ? liveRes.data.response : [];
    let requestsRemaining = liveRes.remaining ?? null;

    // Only call /odds/live when there is at least one live match in play (saves daily quota)
    const liveOddsMap = new Map();
    if (liveItems.length > 0) {
      const liveOddsRes = await fetchJson(fetcher, `${baseUrl}/odds/live`, headers, timeoutMs)
        .catch(() => ({ data: { response: [] }, remaining: null }));
      if (liveOddsRes.remaining !== null) requestsRemaining = liveOddsRes.remaining;
      for (const entry of (liveOddsRes.data?.response || [])) {
        const fxId = entry?.fixture?.id;
        if (!fxId) continue;
        const parsed = extractOddsFromBets(entry.odds || []);
        if (parsed) liveOddsMap.set(String(fxId), { bookmaker: "Live Bookmaker", parsed });
      }
    }

    // Fetch Today + Tomorrow (cached 30 min each), plus any requested specific date on demand
    const datesToLoad = new Set([today, tomorrow]);
    if (targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
      datesToLoad.add(targetDate);
    }

    for (const d of datesToLoad) {
      const r = await ensureDateFetched(d, { fetcher, timeoutMs, now });
      if (r.remaining !== null) requestsRemaining = r.remaining;
    }

    // Prune dates older than yesterday from cache
    const minKeep = new Date(now - 86400000).toISOString().slice(0, 10);
    for (const key of Array.from(cachedByDate.keys())) {
      if (key < minKeep) cachedByDate.delete(key);
    }

    // Refresh pre-match bookmaker odds every 60 minutes
    const shouldRefreshPreOdds = now - lastPreOddsFetch > 60 * 60 * 1000 || cachedPreOdds.size === 0;
    if (shouldRefreshPreOdds) {
      const rem = await ensurePreOddsForDate(today, { fetcher, timeoutMs, now });
      if (rem !== null) requestsRemaining = rem;
    }

    const rawById = new Map();
    for (const entry of cachedByDate.values()) {
      for (const item of entry.items) {
        if (item?.fixture?.id) rawById.set(String(item.fixture.id), item);
      }
    }
    for (const item of liveItems) {
      if (item?.fixture?.id) rawById.set(String(item.fixture.id), item);
    }

    const fixtures = [];
    for (const [fxId, item] of rawById.entries()) {
      const oddsEntry = liveOddsMap.get(fxId) || cachedPreOdds.get(fxId) || null;
      const normalized = normalizeFixture(item, oddsEntry);
      if (normalized) fixtures.push(normalized);
    }

    fixtures.sort((a, b) => {
      if (a.status === "live" && b.status !== "live") return -1;
      if (a.status !== "live" && b.status === "live") return 1;
      if (a.featured !== b.featured) return a.featured ? -1 : 1;
      return a.startTime - b.startTime;
    });

    return {
      fixtures: fixtures.slice(0, 300),
      source: "API-Football (Live Global)",
      requestsRemaining,
      syncedAt: now
    };
  }

  return { fetchFixtures };
}

module.exports = {
  createApiFootballProvider,
  extractOddsFromBets,
  mapApiFootballStatus
};
