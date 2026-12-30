"use strict";

const { fetchRealFixtures: fetchEspnFixtures } = require("../liveFeed");
const { createApiFootballProvider } = require("./apiFootball");
const { createTheOddsApiProvider, normalizeTeamKey } = require("./theOddsApi");

function matchKeyForFixture(fx) {
  return `${fx.sport}:${normalizeTeamKey(fx.homeTeam)}|${normalizeTeamKey(fx.awayTeam)}`;
}

function mergeWithRealOdds(primaryFixtures, oddsFixtures) {
  const byMatchKey = new Map();
  for (const ofx of oddsFixtures) {
    byMatchKey.set(matchKeyForFixture(ofx), ofx);
  }
  const seenKeys = new Set();
  const merged = [];
  for (const fx of primaryFixtures) {
    const mk = matchKeyForFixture(fx);
    seenKeys.add(mk);
    const oddsMatch = byMatchKey.get(mk);
    if (oddsMatch && (!fx.oddsSource || !/bookmaker/i.test(fx.oddsSource))) {
      merged.push({
        ...fx,
        baseHomeProb: oddsMatch.baseHomeProb,
        baseDrawProb: oddsMatch.baseDrawProb,
        markets: oddsMatch.markets,
        oddsSource: oddsMatch.oddsSource
      });
    } else {
      merged.push(fx);
    }
  }
  for (const ofx of oddsFixtures) {
    const mk = matchKeyForFixture(ofx);
    if (!seenKeys.has(mk)) {
      seenKeys.add(mk);
      merged.push(ofx);
    }
  }
  return merged;
}

function resolveProviderConfig(env = process.env) {
  const mode = String(env.SPORTS_PROVIDER || "auto").trim().toLowerCase();
  const apiFootballKey = String(env.API_FOOTBALL_KEY || "").trim();
  const apiFootballRapidHost = String(env.API_FOOTBALL_RAPIDAPI_HOST || "").trim();
  const oddsApiKey = String(env.ODDS_API_KEY || "").trim();
  const oddsApiRegions = String(env.ODDS_API_REGIONS || "eu,uk").trim();
  const syncIntervalMs = Math.max(30000, Number(env.SPORTS_SYNC_INTERVAL_MS) || (apiFootballKey || oddsApiKey ? 180000 : 45000));

  const configuredProviders = [];
  if (apiFootballKey) configuredProviders.push("api-football");
  if (oddsApiKey) configuredProviders.push("the-odds-api");
  configuredProviders.push("espn");

  let active = "espn";
  if (mode === "api-football" && apiFootballKey) active = "api-football";
  else if (mode === "the-odds-api" && oddsApiKey) active = "the-odds-api";
  else if (mode === "espn") active = "espn";
  else if (apiFootballKey && oddsApiKey) active = "api-football+the-odds-api";
  else if (apiFootballKey) active = "api-football";
  else if (oddsApiKey) active = "the-odds-api";

  return {
    mode,
    active,
    configuredProviders,
    syncIntervalMs,
    apiFootball: apiFootballKey ? { apiKey: apiFootballKey, rapidApiHost: apiFootballRapidHost } : null,
    theOddsApi: oddsApiKey ? { apiKey: oddsApiKey, regions: oddsApiRegions } : null
  };
}

function createProviderManager(options = {}) {
  const config = options.providerConfig || resolveProviderConfig(options.env || process.env);
  const apiFootball = config.apiFootball ? createApiFootballProvider(config.apiFootball) : null;
  const theOddsApi = config.theOddsApi ? createTheOddsApiProvider(config.theOddsApi) : null;
  let apiFootballCooldownUntil = 0;
  let apiFootballLastReason = "";

  async function runEspnFallback({ fetcher, feeds, timeoutMs, targetDate, fallbackReason = null }) {
    const espn = await fetchEspnFixtures({ fetcher, feeds, timeoutMs, targetDate });
    return {
      fixtures: espn.fixtures,
      source: fallbackReason
        ? `ESPN Live Scoreboard (Backup active — ${fallbackReason})`
        : "ESPN Live Scoreboard",
      provider: "espn",
      configuredProviders: config.configuredProviders,
      succeededFeeds: espn.succeededFeeds,
      failedFeeds: espn.failedFeeds,
      requestsRemaining: null,
      fallbackReason,
      error: espn.succeededFeeds === 0 ? "Reconnecting to live sports feeds…" : null,
      syncedAt: espn.syncedAt
    };
  }

  async function sync({ fetcher = global.fetch, feeds, timeoutMs = 12000, now = Date.now(), targetDate = null } = {}) {
    // 1. Combined API-Football + The Odds API (ALL sports including football!) with automatic ESPN live enrichment
    if (config.active === "api-football+the-odds-api" && apiFootball && theOddsApi) {
      const [fbRes, oddsRes] = await Promise.allSettled([
        now < apiFootballCooldownUntil
          ? Promise.reject(new Error(apiFootballLastReason || "API-Football cooling down"))
          : apiFootball.fetchFixtures({ fetcher, timeoutMs, now, targetDate }),
        theOddsApi.fetchFixtures({ fetcher, timeoutMs, now })
      ]);
      const apiFootballFixtures = [];
      const oddsApiFixtures = [];
      let succeededFeeds = 0;
      let failedFeeds = 0;
      let requestsRemaining = null;
      const errors = [];

      if (fbRes.status === "fulfilled" && fbRes.value.fixtures.length > 0) {
        apiFootballFixtures.push(...fbRes.value.fixtures);
        succeededFeeds += 1;
      } else {
        failedFeeds += 1;
        const msg = fbRes.status === "rejected" ? (fbRes.reason?.message || "API-Football unavailable") : "No active API-Football fixtures";
        errors.push(msg);
        if (/limit|plan|token|suspended|access|429|403/i.test(msg)) {
          apiFootballCooldownUntil = now + 10 * 60 * 1000;
          apiFootballLastReason = msg;
        }
      }

      if (oddsRes.status === "fulfilled" && oddsRes.value.fixtures.length > 0) {
        oddsApiFixtures.push(...oddsRes.value.fixtures);
        succeededFeeds += 1;
        if (oddsRes.value.requestsRemaining !== null) {
          requestsRemaining = oddsRes.value.requestsRemaining;
        }
      } else {
        failedFeeds += 1;
        errors.push(oddsRes.status === "rejected" ? (oddsRes.reason?.message || "The Odds API unavailable") : "No Odds API fixtures");
      }

      if (succeededFeeds === 0) {
        return runEspnFallback({ fetcher, feeds, timeoutMs, targetDate, fallbackReason: errors.join("; ") });
      }

      // Overlay real bookmaker odds from The Odds API onto any API-Football matches, and include all Odds API football + NBA + tennis matches
      const merged = apiFootballFixtures.length > 0
        ? mergeWithRealOdds(apiFootballFixtures, oddsApiFixtures)
        : oddsApiFixtures;

      // Hide unpriced minor/youth matches that have no real bookmaker odds (eliminates flat 2.25 placeholders!)
      const hasRealOdds = fx => fx.status === "finished" || /bookmaker|odds api|pinnacle|unibet|bet365|draftkings|fanduel|william|betway/i.test(fx.oddsSource || "");
      const pricedOnly = merged.filter(hasRealOdds);
      const fixtures = pricedOnly.length > 0 ? pricedOnly : merged;

      return {
        fixtures,
        source: apiFootballFixtures.length > 0 ? "API-Football + The Odds API (Live Bookmakers)" : "The Odds API (Live Bookmakers)",
        provider: apiFootballFixtures.length > 0 ? config.active : "the-odds-api",
        configuredProviders: config.configuredProviders,
        succeededFeeds,
        failedFeeds,
        requestsRemaining,
        fallbackReason: errors.length ? errors.join("; ") : null,
        error: null,
        syncedAt: now
      };
    }

    // 2. API-Football primary with automatic ESPN failover (so feed NEVER goes offline on quota/plan errors)
    if (config.active === "api-football" && apiFootball) {
      if (now < apiFootballCooldownUntil) {
        return runEspnFallback({ fetcher, feeds, timeoutMs, targetDate, fallbackReason: apiFootballLastReason });
      }
      try {
        const res = await apiFootball.fetchFixtures({ fetcher, timeoutMs, now, targetDate });
        if (res.fixtures.length > 0) {
          return {
            fixtures: res.fixtures,
            source: res.source,
            provider: "api-football",
            configuredProviders: config.configuredProviders,
            succeededFeeds: 1,
            failedFeeds: 0,
            requestsRemaining: res.requestsRemaining,
            fallbackReason: null,
            error: null,
            syncedAt: res.syncedAt
          };
        }
        // If API-Football returned 0 matches (e.g. free plan doesn't cover current year/date), fail over to ESPN!
        const reason = "API-Football returned 0 fixtures for this date/plan";
        return runEspnFallback({ fetcher, feeds, timeoutMs, targetDate, fallbackReason: reason });
      } catch (err) {
        const msg = err.message || "API-Football unavailable";
        if (/limit|plan|token|suspended|access|429|403/i.test(msg)) {
          apiFootballCooldownUntil = now + 10 * 60 * 1000;
          apiFootballLastReason = msg;
        }
        return runEspnFallback({ fetcher, feeds, timeoutMs, targetDate, fallbackReason: msg });
      }
    }

    // 3. The Odds API primary with automatic ESPN failover
    if (config.active === "the-odds-api" && theOddsApi) {
      try {
        const res = await theOddsApi.fetchFixtures({ fetcher, timeoutMs, now });
        if (res.fixtures.length > 0) {
          return {
            fixtures: res.fixtures,
            source: res.source,
            provider: "the-odds-api",
            configuredProviders: config.configuredProviders,
            succeededFeeds: 1,
            failedFeeds: 0,
            requestsRemaining: res.requestsRemaining,
            fallbackReason: null,
            error: null,
            syncedAt: res.syncedAt
          };
        }
        return runEspnFallback({ fetcher, feeds, timeoutMs, targetDate, fallbackReason: "The Odds API returned 0 fixtures" });
      } catch (err) {
        return runEspnFallback({ fetcher, feeds, timeoutMs, targetDate, fallbackReason: err.message || "The Odds API unavailable" });
      }
    }

    // 4. Default ESPN Live Scoreboard
    return runEspnFallback({ fetcher, feeds, timeoutMs, targetDate });
  }

  return {
    config,
    sync
  };
}

module.exports = {
  resolveProviderConfig,
  createProviderManager
};
