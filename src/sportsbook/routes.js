"use strict";

const express = require("express");

function createSportsbookRouter({ auth, admin, audit, createLimiter, sportsEngine, realWallet = null }) {
  const router = express.Router();
  const betLimiter = createLimiter("sports-bets", 40);
  const refreshLimiter = createLimiter("sports-refresh", 12);

  router.get("/meta", (req, res) => {
    const tzOffset = Number(req.query.tzOffset) || 0;
    res.json(sportsEngine.getMeta({ tzOffset }));
  });

  router.post("/refresh", refreshLimiter, async (req, res) => {
    const tzOffset = Number(req.body?.tzOffset) || 0;
    const meta = sportsEngine.getMeta({ tzOffset });
    const last = meta.feed?.lastSyncedAt || 0;
    if (Date.now() - last > 15000 || meta.totalActive === 0) {
      await sportsEngine.syncFromLiveFeed();
    }
    res.json({
      fixtures: sportsEngine.listFixtures({ status: "all", tzOffset }),
      meta: sportsEngine.getMeta({ tzOffset })
    });
  });

  router.get("/fixtures", async (req, res) => {
    const sport = String(req.query.sport || "all").toLowerCase();
    const status = String(req.query.status || "all").toLowerCase();
    const league = String(req.query.league || "");
    const q = String(req.query.q || "");
    const day = String(req.query.day || "all").toLowerCase();
    const tzOffset = Number(req.query.tzOffset) || 0;

    // If user selected a specific future YYYY-MM-DD within next 7 days, load it on-demand (cached)
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      const targetTs = Date.parse(`${day}T00:00:00Z`);
      const diffDays = (targetTs - Date.now()) / 86400000;
      if (Number.isFinite(diffDays) && diffDays >= -1 && diffDays <= 8) {
        await sportsEngine.syncFromLiveFeed({ targetDate: day, mergeOnly: true }).catch(() => {});
      }
    }

    res.json({
      fixtures: sportsEngine.listFixtures({ sport, status, league, q, day, tzOffset }),
      meta: sportsEngine.getMeta({ tzOffset })
    });
  });

  router.get("/fixtures/:id", (req, res) => {
    const fixture = sportsEngine.getFixture(req.params.id);
    if (!fixture) return res.status(404).json({ error: "Match not found." });
    res.json({ fixture });
  });

  router.get("/stream", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const initial = JSON.stringify({
      type: "snapshot",
      timestamp: Date.now(),
      meta: sportsEngine.getMeta(),
      fixtures: sportsEngine.listFixtures({ status: "all" })
    });
    res.write(`data: ${initial}\n\n`);

    const unsubscribe = sportsEngine.subscribe(payload => {
      res.write(`data: ${payload}\n\n`);
    });
    const heartbeat = setInterval(() => {
      res.write(": ping\n\n");
    }, 25000);

    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  });

  router.post("/bets", betLimiter, auth, (req, res) => {
    const mode = String(req.body?.mode || (realWallet?.config?.realWageringEnabled ? "real" : "demo")).toLowerCase();
    if (mode === "real" && !realWallet?.config?.realWageringEnabled) {
      return res.status(503).json({
        error: "Real-money sportsbook wagering is locked. Set REAL_WAGERING_ENABLED=true and BCLB_LICENSE_NUMBER in .env once live feeds and Nexus Pay are ready."
      });
    }
    const result = sportsEngine.placeBet(req.user.id, req.body || {}, { mode: mode === "real" ? "real" : "demo" });
    if (result.error) return res.status(400).json({ error: result.error });
    audit(req, mode === "real" ? "sports.real_bet_placed" : "sports.demo_bet_placed");
    res.status(201).json({ bet: result.bet, demoPts: result.demoPts, credits: result.credits });
  });

  router.get("/bets", auth, (req, res) => {
    const filter = String(req.query.status || "all").toLowerCase();
    res.json(sportsEngine.getUserBets(req.user.id, filter));
  });

  router.post("/bets/:id/simulate", betLimiter, auth, (req, res) => {
    const result = sportsEngine.simulateBetOutcome(req.user.id, req.params.id);
    if (result.error) return res.status(400).json({ error: result.error });
    audit(req, "sports.demo_bet_simulated");
    res.json({ bet: result.bet, demoPts: result.demoPts });
  });

  router.post("/bets/:id/cashout", betLimiter, auth, (req, res) => {
    const result = sportsEngine.cashoutDemoBet(req.user.id, req.params.id);
    if (result.error) return res.status(400).json({ error: result.error });
    audit(req, "sports.bet_cashed_out");
    res.json({ bet: result.bet, demoPts: result.demoPts, credits: result.credits });
  });

  // Booking / Shareable Betslip Codes
  router.post("/book", betLimiter, (req, res) => {
    const result = sportsEngine.bookSlip(req.body?.selections);
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });

  router.get("/book/:code", (req, res) => {
    const result = sportsEngine.loadBookedSlip(req.params.code);
    if (result.error) return res.status(404).json({ error: result.error });
    res.json(result);
  });

  // Weekly Pick-13 Jackpot
  router.get("/jackpot", (req, res) => {
    res.json(sportsEngine.getJackpotCard());
  });

  router.get("/jackpot/entries", auth, (req, res) => {
    res.json({ entries: sportsEngine.listJackpotEntries(req.user.id) });
  });

  router.post("/jackpot/entries", betLimiter, auth, (req, res) => {
    const mode = String(req.body?.mode || (realWallet?.config?.realWageringEnabled ? "real" : "demo")).toLowerCase();
    if (mode === "real" && !realWallet?.config?.realWageringEnabled) {
      return res.status(503).json({ error: "Real-money Jackpot entries are locked until REAL_WAGERING_ENABLED=true is configured." });
    }
    const result = sportsEngine.submitJackpotEntry(req.user.id, req.body?.picks, { mode: mode === "real" ? "real" : "demo" });
    if (result.error) return res.status(400).json({ error: result.error });
    audit(req, mode === "real" ? "sports.jackpot_real_entry" : "sports.jackpot_demo_entry");
    res.status(201).json(result);
  });

  router.post("/jackpot/entries/:id/simulate", betLimiter, auth, (req, res) => {
    const result = sportsEngine.simulateJackpotEntry(req.user.id, req.params.id);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result);
  });

  router.get("/admin/overview", auth, admin, (req, res) => {
    res.json(sportsEngine.getAdminOverview());
  });

  router.post("/admin/fixtures/:id/settle", betLimiter, auth, admin, (req, res) => {
    const result = sportsEngine.settleFixture(req.params.id, req.body?.homeScore, req.body?.awayScore);
    if (result.error) return res.status(400).json({ error: result.error });
    audit(req, "sports.admin_fixture_settled");
    res.json(result);
  });

  return router;
}

module.exports = { createSportsbookRouter };
