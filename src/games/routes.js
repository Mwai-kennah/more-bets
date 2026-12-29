"use strict";

const express = require("express");

function createGamesRouter({ auth, createLimiter, gamesEngine, realWallet = null }) {
  const router = express.Router();
  const playLimiter = createLimiter("casino-games", 180);

  function ensureAllowedMode(req, res, next) {
    const mode = String(req.body?.mode || (realWallet?.config?.realWageringEnabled ? "real" : "demo")).toLowerCase();
    if (mode === "real" && !realWallet?.config?.realWageringEnabled) {
      return res.status(503).json({
        error: "Real-money casino wagering is locked. Set REAL_WAGERING_ENABLED=true and BCLB_LICENSE_NUMBER in .env once certified RNG and Nexus Pay are ready."
      });
    }
    req.body = { ...(req.body || {}), mode: mode === "real" ? "real" : "demo" };
    next();
  }

  router.get("/catalog", (req, res) => {
    res.json(gamesEngine.getCatalog());
  });

  router.get("/history", auth, (req, res) => {
    res.json(gamesEngine.getUserStateAndHistory(req.user.id));
  });

  // Mines
  router.post("/mines/start", playLimiter, auth, ensureAllowedMode, (req, res) => {
    const result = gamesEngine.startMines(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });
  router.post("/mines/pick", playLimiter, auth, (req, res) => {
    const result = gamesEngine.pickMinesTile(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result);
  });
  router.post("/mines/cashout", playLimiter, auth, (req, res) => {
    const result = gamesEngine.cashoutMines(req.user.id);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result);
  });

  // Dice
  router.post("/dice/roll", playLimiter, auth, ensureAllowedMode, (req, res) => {
    const result = gamesEngine.playDice(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });

  // Plinko
  router.post("/plinko/drop", playLimiter, auth, ensureAllowedMode, (req, res) => {
    const result = gamesEngine.playPlinko(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });

  // Spin & Win Wheel
  router.post("/wheel/spin", playLimiter, auth, ensureAllowedMode, (req, res) => {
    const result = gamesEngine.playWheel(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });

  // Penalty Shootout
  router.post("/penalty/start", playLimiter, auth, ensureAllowedMode, (req, res) => {
    const result = gamesEngine.startPenalty(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });
  router.post("/penalty/shoot", playLimiter, auth, (req, res) => {
    const result = gamesEngine.shootPenalty(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result);
  });
  router.post("/penalty/cashout", playLimiter, auth, (req, res) => {
    const result = gamesEngine.cashoutPenalty(req.user.id);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result);
  });

  // Limbo
  router.post("/limbo/play", playLimiter, auth, ensureAllowedMode, (req, res) => {
    const result = gamesEngine.playLimbo(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });

  // Hi-Lo Cards
  router.post("/hilo/start", playLimiter, auth, ensureAllowedMode, (req, res) => {
    const result = gamesEngine.startHiLo(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });
  router.post("/hilo/guess", playLimiter, auth, (req, res) => {
    const result = gamesEngine.guessHiLo(req.user.id, req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result);
  });
  router.post("/hilo/cashout", playLimiter, auth, (req, res) => {
    const result = gamesEngine.cashoutHiLo(req.user.id);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result);
  });

  return router;
}

module.exports = { createGamesRouter };
